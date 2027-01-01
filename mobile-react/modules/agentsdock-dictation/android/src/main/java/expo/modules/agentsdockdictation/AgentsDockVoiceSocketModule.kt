package expo.modules.agentsdockdictation

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import java.net.URI
import java.util.concurrent.TimeUnit

private const val VOICE_PROTOCOL = "agentsdock.voice.v1"
private const val PROTOCOL_HEADER = "Sec-WebSocket-Protocol"
private val tokenProtocol = Regex("agentsdock-token[.][A-Za-z0-9_-]+")
private val voicePath = Regex("(?:/[A-Za-z0-9._~-]+)*/api/sessions/[A-Za-z0-9_-]+/voice/ws")

class AgentsDockVoiceSocketModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  @Volatile private var active: Connection? = null
  @Volatile private var destroyed = false
  private var background = false

  // React Native adds browser headers to its shared socket. Keep this native
  // endpoint isolated from browser cookies, redirects and logging interceptors.
  private val client by lazy {
    OkHttpClient.Builder()
      .cookieJar(CookieJar.NO_COOKIES)
      .followRedirects(false)
      .followSslRedirects(false)
      .retryOnConnectionFailure(false)
      .connectTimeout(12, TimeUnit.SECONDS)
      .pingInterval(20, TimeUnit.SECONDS)
      .build()
  }

  override fun definition() = ModuleDefinition {
    Name("AgentsDockVoiceSocket")
    Events("onVoiceSocket")

    AsyncFunction("open") { id: String, url: String, protocols: List<String> ->
      open(id, url, protocols)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("send") { id: String, text: String ->
      val connection = active
      if (connection != null && connection.id == id) connection.send(text)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("setMuted") { id: String, muted: Boolean ->
      active?.takeIf { it.id == id }?.call?.setMuted(muted)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("callConnected") { id: String ->
      if (!destroyed) active?.takeIf { it.id == id }?.callConnected()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("close") { id: String ->
      active?.takeIf { it.id == id }?.finish("closed", graceful = true)
    }.runOnQueue(Queues.MAIN)

    OnActivityEntersForeground {
      background = false
      active?.let {
        if (it.context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
          it.finish("error")
        }
      }
    }
    OnActivityEntersBackground { background = true }
    OnActivityDestroys { active?.finish("closed") }
    OnStopObserving("onVoiceSocket") {
      val owner = active
      main.post { owner?.finish("closed", graceful = true) }
    }
    OnDestroy {
      destroyed = true
      main.post { active?.finish("closed") }
    }
  }

  private fun emit(id: String, state: String, data: String? = null) {
    if (destroyed) return
    val event = mutableMapOf("id" to id, "state" to state)
    if (state == "open") event["protocol"] = VOICE_PROTOCOL
    if (data != null) event["data"] = data
    sendEvent("onVoiceSocket", event)
  }

  private fun open(id: String, url: String, protocols: List<String>) {
    if (destroyed) return
    val activity = appContext.currentActivity
    if (active != null || background || activity == null || activity.isFinishing || activity.isDestroyed ||
      activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED ||
      id.isBlank() || protocols.size != 2 || protocols[0] != VOICE_PROTOCOL ||
      protocols[1].length > 8192 || !tokenProtocol.matches(protocols[1])) {
      return emit(id, "error")
    }
    try {
      val uri = URI(url)
      if ((uri.scheme != "ws" && uri.scheme != "wss") || uri.host.isNullOrEmpty() ||
        (uri.port != -1 && uri.port !in 1..65535) || uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null ||
        !voicePath.matches(uri.rawPath.orEmpty()) || uri.normalize().rawPath != uri.rawPath) {
        return emit(id, "error")
      }
      val request = Request.Builder().url(url).header(PROTOCOL_HEADER, protocols.joinToString(", ")).build()
      val connection = Connection(id, activity.applicationContext)
      active = connection
      AgentsDockVoiceService.start(connection.context, connection.call)
      connection.socket = client.newWebSocket(request, connection)
    } catch (_: Exception) {
      // Parser and transport exceptions may echo a URL or a header.
      active?.finish("error") ?: emit(id, "error")
    }
  }

  private inner class Connection(val id: String, val context: Context) : WebSocketListener() {
    private val endAfterDrain = Runnable { finish("closed", graceful = true) }
    val call = VoiceCallOwner { state ->
      if (state == "closed") {
        // Let the existing End path stop the microphone immediately and flush
        // pending captions. Still clean up if the JS runtime has gone away.
        emit(id, "endRequested")
        main.postDelayed(endAfterDrain, 2000)
      } else finish(state)
    }
    var socket: WebSocket? = null
    private var opened = false
    private var cue: ToneGenerator? = null
    private val releaseCue = Runnable {
      val tone = cue ?: return@Runnable
      cue = null
      try { tone.release() } catch (_: RuntimeException) { /* Optional feedback. */ }
    }

    // The WebRTC connection can arrive well after the signaling socket opens.
    // Use its existing call stream without requesting audio focus or routing.
    fun callConnected() {
      if (!opened || !call.takeConnectionCue()) return
      try {
        val tone = ToneGenerator(AudioManager.STREAM_VOICE_CALL, 25)
        cue = tone
        if (tone.startTone(ToneGenerator.TONE_PROP_BEEP, 85) && main.postDelayed(releaseCue, 180)) return
      } catch (_: RuntimeException) {
        // Audio feedback is optional on devices without a tone generator.
      }
      releaseCue.run()
    }

    fun send(text: String) {
      if (!opened || text.length > 65536 || text.toByteArray().size > 65536 || socket?.send(text) != true) finish("error")
    }

    fun finish(state: String, graceful: Boolean = false) {
      if (active !== this) return
      active = null
      main.removeCallbacks(endAfterDrain)
      main.removeCallbacks(releaseCue)
      releaseCue.run()
      AgentsDockVoiceService.stop(context, call)
      val ws = socket
      socket = null
      if (ws != null && !(graceful && opened && ws.close(1000, null))) ws.cancel()
      emit(id, state)
    }

    override fun onOpen(webSocket: WebSocket, response: Response) {
      val accepted = response.headers(PROTOCOL_HEADER) == listOf(VOICE_PROTOCOL)
      main.post {
        if (active !== this) return@post
        if (!accepted) return@post finish("error")
        opened = true
        emit(id, "open")
      }
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
      if (text.length > 131072 || text.toByteArray().size > 131072) {
        main.post { finish("error") }
      } else {
        main.post { if (active === this && opened) emit(id, "message", text) }
      }
    }

    override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
      main.post { finish("error") }
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
      main.post { finish(if (code == 1000) "closed" else "error", graceful = true) }
    }

    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
      main.post { finish(if (code == 1000) "closed" else "error") }
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
      main.post { finish("error") }
    }
  }
}
