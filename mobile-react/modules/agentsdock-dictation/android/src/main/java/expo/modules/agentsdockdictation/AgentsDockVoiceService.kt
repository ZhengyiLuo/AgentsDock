package expo.modules.agentsdockdictation

import android.Manifest
import android.app.AppOpsManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper

private const val CHANNEL = "agentsdock.voice"
private const val NOTIFICATION = 0x414456
private const val END = "agentsdock.voice.END"
private const val OWNER = "owner"

// Keep an explicitly started WebRTC call alive when the screen locks. No
// microphone, network connection or chat data is created by this service.
class AgentsDockVoiceService : Service() {
  private var serving: VoiceCallOwner? = null
  private val main = Handler(Looper.getMainLooper())
  private val permissions = AppOpsManager.OnOpChangedListener { op, pkg ->
    if (op == AppOpsManager.OPSTR_RECORD_AUDIO && pkg == packageName) {
      main.post { if (!canRecord()) serving?.end(error = true) }
    }
  }

  override fun onBind(intent: Intent?) = null

  override fun onCreate() {
    super.onCreate()
    getSystemService(AppOpsManager::class.java).startWatchingMode(
      AppOpsManager.OPSTR_RECORD_AUDIO, packageName, permissions,
    )
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val owner = VoiceCallOwner.forCommand(intent?.getStringExtra(OWNER))
    if (owner == null) {
      if (VoiceCallOwner.current == null) stopSelf(startId)
      return START_NOT_STICKY
    }
    if (intent?.action == END) {
      owner.end()
      return START_NOT_STICKY
    }
    serving = owner
    if (!canRecord()) {
      owner.end(error = true)
      return START_NOT_STICKY
    }
    try {
      val notifications = getSystemService(NotificationManager::class.java)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        notifications.createNotificationChannel(NotificationChannel(
          CHANNEL, getString(R.string.agentsdock_voice_channel), NotificationManager.IMPORTANCE_LOW,
        ))
      }
      val notice = notification(owner)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        startForeground(NOTIFICATION, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
      } else {
        startForeground(NOTIFICATION, notice)
      }
      owner.refresh = {
        if (notifications.areNotificationsEnabled()) notifications.notify(NOTIFICATION, notification(owner))
      }
    } catch (_: RuntimeException) {
      // Permission or visibility can change after the foreground activity's
      // start request. Never leave an unowned recording session behind.
      owner.end(error = true)
    }
    return START_NOT_STICKY
  }

  @Suppress("DEPRECATION")
  private fun canRecord(): Boolean {
    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return false
    // Android may revoke the app-op without changing the package's runtime
    // permission. Read the raw mode to keep while-in-use grants valid.
    val ops = getSystemService(AppOpsManager::class.java)
    val uid = applicationInfo.uid
    val mode = when {
      Build.VERSION.SDK_INT >= 36 -> ops.checkOpRawNoThrow(AppOpsManager.OPSTR_RECORD_AUDIO, uid, packageName, null)
      Build.VERSION.SDK_INT >= 29 -> ops.unsafeCheckOpRawNoThrow(AppOpsManager.OPSTR_RECORD_AUDIO, uid, packageName)
      else -> ops.checkOpNoThrow(AppOpsManager.OPSTR_RECORD_AUDIO, uid, packageName)
    }
    return mode != AppOpsManager.MODE_IGNORED && mode != AppOpsManager.MODE_ERRORED
  }

  @Suppress("DEPRECATION")
  private fun notification(owner: VoiceCallOwner): Notification {
    // The action identity must be unique. PendingIntent ignores extras.
    val end = Intent(this, javaClass).setAction(END).addCategory(owner.nonce).putExtra(OWNER, owner.nonce)
    val action = PendingIntent.getService(this, 0, end, PendingIntent.FLAG_IMMUTABLE)
    // A launcher tap only foregrounds the current chat. A VIEW intent also
    // reaches the active React Native scene, which knows the call's owner.
    val launch = Intent(Intent.ACTION_VIEW, Uri.parse(voiceReturnUrl(packageName)))
      .setPackage(packageName)
      .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, CHANNEL)
                  else Notification.Builder(this)
    return builder.apply {
      setSmallIcon(R.drawable.agentsdock_voice_mic)
      setContentTitle(getString(if (owner.muted) R.string.agentsdock_voice_muted else R.string.agentsdock_voice_active))
      setContentText(getString(R.string.agentsdock_voice_return))
      setCategory(Notification.CATEGORY_CALL)
      setOngoing(true)
      setOnlyAlertOnce(true)
      setWhen(owner.startedAt)
      setUsesChronometer(true)
      setContentIntent(PendingIntent.getActivity(this@AgentsDockVoiceService, 0, launch,
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
      addAction(android.R.drawable.ic_menu_close_clear_cancel, getString(R.string.agentsdock_voice_end), action)
    }.build()
  }

  override fun onDestroy() {
    getSystemService(AppOpsManager::class.java).stopWatchingMode(permissions)
    serving?.end(error = true)
    serving = null
    super.onDestroy()
  }

  companion object {
    internal fun start(context: Context, owner: VoiceCallOwner) {
      owner.acquire()
      val intent = Intent(context, AgentsDockVoiceService::class.java).putExtra(OWNER, owner.nonce)
      val started = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent)
                    else context.startService(intent)
      checkNotNull(started)
    }

    internal fun stop(context: Context, owner: VoiceCallOwner) {
      if (owner.release()) context.stopService(Intent(context, AgentsDockVoiceService::class.java))
    }
  }
}
