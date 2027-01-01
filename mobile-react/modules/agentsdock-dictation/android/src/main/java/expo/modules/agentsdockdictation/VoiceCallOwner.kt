package expo.modules.agentsdockdictation

import java.util.UUID

internal fun voiceReturnUrl(packageName: String): String =
  if (packageName.endsWith(".dev")) "agentsdock-dev://voice" else "com.zhengyiluo.ZenithDock://voice"

// The notification carries only a per-call nonce, never a chat ID or URL.
// All ownership transitions and socket operations run on the main queue.
internal class VoiceCallOwner(private val finish: (String) -> Unit) {
  val nonce: String = UUID.randomUUID().toString()
  val startedAt = System.currentTimeMillis()
  var muted = false
    private set
  var refresh: (() -> Unit)? = null
  private var cuePending = true

  fun takeConnectionCue(): Boolean {
    if (current !== this || !cuePending) return false
    cuePending = false
    return true
  }

  fun setMuted(value: Boolean) {
    if (current !== this || value == muted) return
    muted = value
    refresh?.invoke()
  }

  fun acquire() {
    check(current == null)
    current = this
  }

  fun release(): Boolean {
    if (current !== this) return false
    current = null
    refresh = null
    return true
  }

  fun end(error: Boolean = false) {
    cuePending = false
    if (current === this) finish(if (error) "error" else "closed")
  }

  companion object {
    var current: VoiceCallOwner? = null
      private set

    fun forCommand(nonce: String?): VoiceCallOwner? = current?.takeIf { it.nonce == nonce }
  }
}
