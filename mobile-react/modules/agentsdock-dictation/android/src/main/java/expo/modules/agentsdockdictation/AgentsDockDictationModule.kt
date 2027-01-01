package expo.modules.agentsdockdictation

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class AgentsDockDictationModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  @Volatile private var active: Session? = null
  private var background = false
  @Volatile private var destroyed = false

  override fun definition() = ModuleDefinition {
    Name("AgentsDockDictation")
    Events("onDictation")

    AsyncFunction("start") { id: String, locale: String ->
      start(id, locale)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stop") { id: String ->
      active?.takeIf { it.id == id }?.stop()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancel") { id: String ->
      active?.takeIf { it.id == id }?.finish("cancelled")
    }.runOnQueue(Queues.MAIN)

    OnActivityEntersForeground { background = false }
    OnActivityEntersBackground {
      background = true
      active?.finish("error", code = "interrupted")
    }
    OnActivityDestroys { active?.finish("cancelled") }
    OnStopObserving("onDictation") {
      val owner = active
      main.post { owner?.finish("cancelled") }
    }
    OnDestroy {
      // Expo can dispose the module off the Android main thread.
      destroyed = true
      main.post { active?.finish("cancelled") }
    }
  }

  private fun emit(id: String, state: String, text: String? = null, code: String? = null) {
    if (destroyed) return
    val payload = mutableMapOf("id" to id, "state" to state)
    if (text != null) payload["text"] = text
    if (code != null) payload["code"] = code
    sendEvent("onDictation", payload)
  }

  private fun start(id: String, locale: String) {
    if (destroyed || active?.id == id) return
    if (active != null) return emit(id, "error", code = "busy")
    val activity = appContext.currentActivity
    if (background || activity == null || activity.isFinishing || activity.isDestroyed) {
      return emit(id, "error", code = "interrupted")
    }
    val context = activity.applicationContext
    if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      return emit(id, "error", code = "permission")
    }
    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
      putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
      if (locale.isNotBlank()) putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale.replace('_', '-'))
    }
    try {
      val recognizer = when {
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && SpeechRecognizer.isOnDeviceRecognitionAvailable(context) ->
          SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        SpeechRecognizer.isRecognitionAvailable(context) -> SpeechRecognizer.createSpeechRecognizer(context)
        else -> return emit(id, "error", code = "unavailable")
      }
      val session = Session(id, recognizer)
      active = session
      session.listen(intent)
    } catch (error: RuntimeException) {
      val code = if (error is SecurityException) "permission" else "unavailable"
      active?.finish("error", code = code) ?: emit(id, "error", code = code)
    }
  }

  // Callbacks may arrive after cancel/destroy. Each recognizer has its own
  // listener and only the currently owned listener can change the draft.
  private inner class Session(val id: String, val recognizer: SpeechRecognizer) : RecognitionListener {
    private var listening = false
    private var stopping = false
    private var partial = ""
    private val timeout = Runnable {
      if (stopping) complete() else finish("error", code = "interrupted")
    }

    fun listen(intent: Intent) {
      recognizer.setRecognitionListener(this)
      main.postDelayed(timeout, 15_000)
      recognizer.startListening(intent)
    }

    fun stop() {
      if (stopping) return
      awaitResult()
      try {
        recognizer.stopListening()
      } catch (_: RuntimeException) {
        finish("error", code = "interrupted")
      }
    }

    fun finish(state: String, text: String? = null, code: String? = null) {
      if (active !== this) return
      active = null
      main.removeCallbacks(timeout)
      if (state != "final") runCatching { recognizer.cancel() }
      runCatching { recognizer.destroy() }
      emit(id, state, text, code)
    }

    private fun markListening() {
      if (active !== this || stopping || listening) return
      listening = true
      main.removeCallbacks(timeout)
      emit(id, "listening")
    }

    private fun awaitResult() {
      if (active !== this || stopping) return
      stopping = true
      main.removeCallbacks(timeout)
      main.postDelayed(timeout, 4_000)
    }

    private fun transcript(results: Bundle?) =
      results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()

    override fun onPartialResults(partialResults: Bundle?) {
      if (active !== this) return
      markListening()
      val text = transcript(partialResults)
      if (text.isNotEmpty() && text != partial) {
        partial = text
        emit(id, "partial", text)
      }
    }

    private fun complete(text: String = partial) {
      if (text.isEmpty()) finish("error", code = "noSpeech") else finish("final", text)
    }

    override fun onResults(results: Bundle?) = complete(transcript(results).ifEmpty { partial })

    override fun onError(error: Int) {
      val code = when (error) {
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission"
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT, SpeechRecognizer.ERROR_NO_MATCH -> return complete()
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY, SpeechRecognizer.ERROR_TOO_MANY_REQUESTS -> "busy"
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE,
        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "unavailable"
        SpeechRecognizer.ERROR_AUDIO, SpeechRecognizer.ERROR_CLIENT, SpeechRecognizer.ERROR_SERVER_DISCONNECTED -> "interrupted"
        else -> "failed"
      }
      finish("error", code = code)
    }

    override fun onReadyForSpeech(params: Bundle?) = markListening()
    override fun onBeginningOfSpeech() = markListening()
    override fun onEndOfSpeech() = awaitResult()
    override fun onRmsChanged(rmsdB: Float) = Unit
    override fun onBufferReceived(buffer: ByteArray?) = Unit
    override fun onEvent(eventType: Int, params: Bundle?) = Unit
  }
}
