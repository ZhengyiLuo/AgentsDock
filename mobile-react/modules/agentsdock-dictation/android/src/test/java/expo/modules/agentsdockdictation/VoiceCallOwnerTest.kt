package expo.modules.agentsdockdictation

import org.junit.After
import org.junit.Assert.*
import org.junit.Test

class VoiceCallOwnerTest {
  @After fun cleanup() {
    VoiceCallOwner.current?.release()
  }

  @Test fun voiceUrlsFollowTheInstalledVariantWithoutChatIdentifiers() {
    assertEquals("agentsdock-dev://voice", voiceReturnUrl("com.zhengyiluo.agentsdock.dev"))
    assertEquals("com.zhengyiluo.ZenithDock://voice", voiceReturnUrl("com.zhengyiluo.agentsdock"))
  }

  @Test fun connectedCueIsOncePerCurrentCallAndNeverDuringEndDrain() {
    val first = VoiceCallOwner {}
    assertFalse(first.takeConnectionCue())
    first.acquire()
    assertTrue(first.takeConnectionCue())
    assertFalse(first.takeConnectionCue())
    first.release()

    val ending = VoiceCallOwner {}
    ending.acquire()
    ending.end()
    assertFalse(ending.takeConnectionCue())
    ending.release()

    val replaced = VoiceCallOwner {}
    replaced.acquire()
    replaced.release()
    val next = VoiceCallOwner {}
    next.acquire()
    assertFalse(replaced.takeConnectionCue())
    assertTrue(next.takeConnectionCue())
  }

  @Test fun oldEndAndTeardownDoNotReachReplacement() {
    val states = mutableListOf<String>()
    val first = VoiceCallOwner { states.add("first:$it") }
    first.acquire()
    val stale = first.nonce
    assertSame(first, VoiceCallOwner.forCommand(stale))
    assertTrue(first.release())
    val second = VoiceCallOwner { states.add("second:$it") }
    second.acquire()
    assertNotEquals(stale, second.nonce)
    assertNull(VoiceCallOwner.forCommand(stale))
    assertNull(VoiceCallOwner.forCommand(null))
    assertFalse(first.release())
    first.end(error = true)
    assertTrue(states.isEmpty())
    VoiceCallOwner.forCommand(second.nonce)?.end()
    assertEquals(listOf("second:closed"), states)
  }

  @Test fun mutingRefreshesOnlyItsOwnIndicator() {
    var updates = 0
    val call = VoiceCallOwner {}
    call.acquire()
    call.refresh = { updates++ }
    call.setMuted(true)
    call.setMuted(true)
    assertTrue(call.muted)
    call.setMuted(false)
    assertFalse(call.muted)
    assertTrue(call.release())
    call.setMuted(true)
    assertFalse(call.muted)
    assertNull(call.refresh)
    assertEquals(2, updates)
  }

  @Test fun permissionLossStopsOnlyTheCurrentCallAndReleasesReferences() {
    val states = mutableListOf<String>()
    val call = VoiceCallOwner { states.add(it); VoiceCallOwner.current?.release() }
    call.acquire()
    assertThrows(IllegalStateException::class.java) { VoiceCallOwner {}.acquire() }
    call.end(error = true)
    call.end()
    assertNull(VoiceCallOwner.current)
    assertEquals(listOf("error"), states)
  }
}
