import { create } from 'zustand'
import { startVoiceCall } from '../api/voice-call'
import { liveVoiceProfile, supportsDictation, voiceBinding, type Caption } from '../lib/chat-voice'
import { requestedSessionRuntime } from '../lib/provider-selection'
import { geminiVoiceKey, readGeminiVoice } from '../lib/gemini-voice'
import { voiceStartup, type VoiceTiming } from '../lib/voice-timing'
import { client, useAppStore } from './useAppStore'

// A call belongs to the original server, account and session. The selected
// chat can change or unmount without moving the call or its transcripts.
function voiceTarget(sessionId: string, state = useAppStore.getState()) {
  const saved = state.sessions.find(chat => chat.id === sessionId)
  if (!saved || saved.archived) return null
  const session = requestedSessionRuntime(saved)
  const call = liveVoiceProfile(session, state.health, state.runtime)
  const binding = [state.activeProfileId, state.profileGeneration, sessionId, ...voiceBinding(session, state.runtime)]
  return {
    dictation: supportsDictation(session.backend),
    call,
    voiceSettings: call?.channel === 'events' ? 'gemini' as const
      : call && state.health?.capabilities?.codex_voice_v1?.account_settings === true ? 'codex' as const : null,
    owner: JSON.stringify(binding),
    key: JSON.stringify([...binding, state.health?.server_identity, state.health?.server_instance_id,
      client.validationRevision, call?.channel]),
  }
}

export function selectedVoiceTarget(sessionId: string) {
  const state = useAppStore.getState()
  if (state.selectedSessionId !== sessionId || state.switchingProfileId || state.workspaceAdopting) return null
  return voiceTarget(sessionId, state)
}

export function selectedGeminiKey(sessionId: string) {
  const state = useAppStore.getState()
  const session = state.sessions.find(s => s.id === sessionId)
  if (!state.activeProfileId || !session || session.backend !== 'gemini') return null
  return geminiVoiceKey(state.activeProfileId, session, state.runtime)
}

interface ActiveCall {
  sessionId: string
  owner: string
  provider: string
  end: () => void
  toggleMute: () => void
}
interface CallState {
  timing: VoiceTiming | null
  active: ActiveCall | null
  connected: boolean
  muted: boolean
  captions: Caption[]
  error: { scope: string; message: string } | null
}
const idle: CallState = { active: null, connected: false, muted: false, captions: [], error: null, timing: null }

// Deliberately transient. Captions shouldn't invalidate unrelated chat UI or
// be written into the local workspace cache on every speech fragment.
export const useLiveVoiceCall = create<CallState>(() => idle)

// Only retain the most recent attempt, in memory. Never attach diagnostic
// data to a transcript, an analytics event, or the chat's persisted state.
export const useLastVoiceTiming = create<{ owner: string; timing: VoiceTiming } | null>(() => null)

// System surfaces carry no chat, account, or server identifiers. Resolve
// their return action only against the live, in-memory owner.
export function returnToVoiceChat(openChat: (id: string) => void) {
  const active = useLiveVoiceCall.getState().active
  const state = useAppStore.getState()
  if (active && !state.switchingProfileId && !state.workspaceAdopting
    && voiceTarget(active.sessionId, state)?.owner === active.owner) openChat(active.sessionId)
}

export function beginLiveVoiceCall(sessionId: string, scope: string) {
  const target = selectedVoiceTarget(sessionId)
  if (!target?.call || target.key !== scope || !client.isValidated || useLiveVoiceCall.getState().active) return
  const connection = client
  const lifetime = connection.voiceLifetimeSignal
  const origin = useAppStore.getState().health
  const owner = target.owner
  const profile = target.call
  const timing = voiceStartup(result => {
    if (!current()) return
    useLiveVoiceCall.setState({ timing: result })
    if (!result.waiting) useLastVoiceTiming.setState({ owner, timing: result }, true)
  })
  let transport: ReturnType<typeof startVoiceCall> | undefined
  function current() {
    const state = useAppStore.getState()
    return useLiveVoiceCall.getState().active === active && client === connection && !lifetime.aborted
      && (!state.health || (state.health.server_identity === origin?.server_identity
        && state.health.server_instance_id === origin?.server_instance_id))
      && voiceTarget(sessionId, state)?.owner === owner
  }
  const revoked = () => finish()
  function finish(message?: string) {
    if (useLiveVoiceCall.getState().active !== active) return
    lifetime.removeEventListener('abort', revoked)
    unsubscribe()
    useLiveVoiceCall.setState({ ...idle, error: message ? { scope, message } : null })
    transport?.end()
  }
  const active: ActiveCall = {
    sessionId, owner, provider: target.call.label,
    end: () => finish(),
    toggleMute() {
      const state = useLiveVoiceCall.getState()
      if (!current() || !transport || !state.connected) return
      transport.mute(!state.muted)
      if (current()) useLiveVoiceCall.setState({ muted: !state.muted })
    },
  }
  // Chat sync can reconnect while the WebRTC connection remains healthy.
  // Only a change to the actual owner invalidates this call.
  const unsubscribe = useAppStore.subscribe(() => { if (!current()) finish() })
  lifetime.addEventListener('abort', revoked)
  useLiveVoiceCall.setState({ ...idle, active })
  function connect(voice?: string) {
    if (!current()) return
    transport = startVoiceCall(connection, sessionId, { ...profile, voice }, current, event => {
      if (!current()) return
      if (event.state === 'captions') useLiveVoiceCall.setState({ captions: event.captions })
      else if (event.state === 'connected') useLiveVoiceCall.setState({ connected: true })
      else finish(event.error === 'permission' ? 'Allow microphone access in Settings to start a call.'
        : event.error ? 'Voice call unavailable. Check your connection and provider account.' : undefined)
    }, undefined, timing)
  }
  const key = profile.channel === 'events' ? selectedGeminiKey(sessionId) : null
  if (key) void readGeminiVoice(key).then(connect, () => connect())
  else connect()
}
