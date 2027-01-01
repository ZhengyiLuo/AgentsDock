import { useEffect, useRef, useState } from 'react'
import { AppState, PermissionsAndroid, Platform, Pressable, StyleSheet, View } from 'react-native'
import { requireOptionalNativeModule } from 'expo-modules-core'
import { Check, Mic, MicOff, Phone, PhoneOff, X } from 'lucide-react-native'
import { startVoiceCall } from '../api/voice-call'
import { t } from '../i18n'
import { liveVoiceProfile, supportsDictation, voiceBinding, type Caption } from '../lib/chat-voice'
import { requestedSessionRuntime } from '../lib/provider-selection'
import { client, useAppStore } from '../store/useAppStore'
import { radius, spacing, typography, usePalette } from '../theme'
import { Text } from './AppText'
import { IconButton } from './ui'

interface SpeechEvent {
  id: string
  state: 'listening' | 'partial' | 'final' | 'error' | 'cancelled'
  text?: string
  code?: 'permission' | 'unavailable' | 'noSpeech' | 'interrupted' | 'busy' | 'failed'
}
interface SpeechModule {
  start(id: string, locale: string): Promise<void>
  stop(id: string): Promise<void>
  cancel(id: string): Promise<void>
  addListener(event: 'onDictation', listener: (event: SpeechEvent) => void): { remove(): void }
}
type Activity = {
  scope: string
  id: string
  kind: 'dictation' | 'call'
  cleanup: () => void
  call?: ReturnType<typeof startVoiceCall>
}
const speech = Platform.OS === 'web' ? null : requireOptionalNativeModule<SpeechModule>('AgentsDockDictation')
const speechErrors = {
  permission: 'Allow microphone and speech recognition in Settings to dictate.',
  unavailable: 'Speech recognition is unavailable for this language or device.',
  noSpeech: 'No speech detected. Try again.',
  interrupted: 'Dictation was interrupted.',
  busy: 'The microphone is in use.',
  failed: 'Could not start dictation. Try again.',
}
let sequence = 0

// Only subscribe to session changes while the microphone is in use. A
// provider account or endpoint can change without changing the chat ID.
function binding(sessionId: string, state = useAppStore.getState()) {
  const saved = state.sessions.find(chat => chat.id === sessionId)
  if (!saved || saved.archived || state.selectedSessionId !== sessionId || state.switchingProfileId || state.workspaceAdopting) return null
  const session = requestedSessionRuntime(saved)
  const call = liveVoiceProfile(session, state.health, state.runtime)
  return {
    dictation: supportsDictation(session.backend) && !!speech,
    call,
    key: JSON.stringify([state.activeProfileId, state.profileGeneration, sessionId,
      state.health?.server_identity, state.health?.server_instance_id, client.validationRevision,
      ...voiceBinding(session, state.runtime), call?.channel]),
  }
}

export function useComposerVoice(sessionId: string, disabled: boolean, offline: boolean, prepareInsert: () => (text: string) => void) {
  const colors = usePalette()
  const scope = binding(sessionId)
  const owner = useRef<Activity | null>(null)
  const [phase, setPhase] = useState<'waiting' | 'listening' | 'finishing' | 'connecting' | 'connected' | null>(null)
  const [partial, setPartial] = useState('')
  const [captions, setCaptions] = useState<Caption[]>([])
  const [muted, setMuted] = useState(false)
  const [error, setError] = useState('')
  const clear = (message = '') => {
    const old = owner.current
    owner.current = null
    old?.cleanup()
    setPhase(null)
    setPartial('')
    setCaptions([])
    setMuted(false)
    setError(message)
  }
  useEffect(() => {
    setPhase(null)
    setPartial('')
    setCaptions([])
    setMuted(false)
    setError('')
    return () => {
      const old = owner.current
      owner.current = null
      old?.cleanup()
    }
  }, [scope?.key])
  const begin = (kind: Activity['kind']) => {
    if (disabled || owner.current || !scope || binding(sessionId)?.key !== scope.key) return
    if (kind === 'call' && (!scope.call || offline || !client.isValidated)) return
    const id = 'mic-' + Date.now() + '-' + (++sequence)
    const activity: Activity = { id, kind, scope: scope.key, cleanup: () => {} }
    owner.current = activity
    const current = () => owner.current === activity && binding(sessionId)?.key === activity.scope
    setError('')
    const before = useAppStore.getState().drafts[sessionId] ?? ''
    const unsubscribe = useAppStore.subscribe(state => {
      if (owner.current !== activity) return
      if (!current() || (kind === 'call' && (!state.connected || state.connecting || !client.isValidated))
        || (kind === 'dictation' && (state.drafts[sessionId] ?? '') !== before)) clear()
    })
    const background = AppState.addEventListener('change', state => {
      if (state === 'background' && owner.current === activity) clear()
    })
    let listener: { remove(): void } | undefined
    activity.cleanup = () => {
      unsubscribe()
      background.remove()
      listener?.remove()
      if (kind === 'dictation') void speech?.cancel(id).catch(() => {})
      activity.call?.end()
    }
    if (kind === 'call' && scope.call) {
      setPhase('connecting')
      activity.call = startVoiceCall(client, sessionId, scope.call, current, event => {
        if (!current()) return
        if (event.state === 'captions') setCaptions(event.captions)
        else if (event.state === 'connected') setPhase('connected')
        else clear(event.error === 'permission' ? 'Allow microphone access in Settings to start a call.'
          : event.error ? 'Voice call unavailable. Check your connection and provider account.' : '')
      })
      return
    }
    if (!speech) { clear(speechErrors.unavailable); return }
    const insert = prepareInsert()
    setPhase('waiting')
    listener = speech.addListener('onDictation', event => {
      if (event.id !== id || !current()) return
      switch (event.state) {
        case 'listening': setPhase('listening'); break
        case 'partial': setPartial(event.text ?? ''); break
        case 'error': clear(speechErrors[event.code ?? 'failed']); break
        case 'cancelled': clear(); break
        case 'final':
          clear()
          if (event.text?.trim()) insert(event.text)
          break
      }
    })
    void (async () => {
      if (Platform.OS === 'android') {
        const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO)
        if (!current()) return
        if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
          clear('Allow microphone access in Settings to dictate.')
          return
        }
      }
      if (current()) await speech.start(id, '')
    })().catch(() => { if (current()) clear(speechErrors.failed) })
  }
  const finishDictation = () => {
    const activity = owner.current
    if (!activity || activity.kind !== 'dictation' || phase !== 'listening') return
    setPhase('finishing')
    void speech?.stop(activity.id).catch(() => { if (owner.current === activity) clear(speechErrors.failed) })
  }
  const listening = phase === 'listening'
  const dictating = phase === 'waiting' || phase === 'finishing' || listening
  const calling = phase === 'connecting' || phase === 'connected'
  const showCall = !!scope?.call && !offline
  const idle = !phase && !disabled && (scope?.dictation || showCall)
  const buttons = idle ? <View style={styles.buttons}>
    {scope?.dictation ? <IconButton testID="chat-dictate" icon={Mic} label="Dictate message" onPress={() => begin('dictation')} /> : null}
    {showCall ? <IconButton testID="chat-call" icon={Phone} label={scope!.call!.label} onPress={() => begin('call')} /> : null}
  </View> : null
  const panel = (phase && owner.current?.scope === scope?.key) || error ? <View testID="chat-voice-panel" style={[styles.panel, { backgroundColor: colors.raised }]}>
    <View style={styles.copy}>
      <Text accessibilityLiveRegion="polite" style={[typography.label, { color: error ? colors.red : colors.text }]}>
        {error ? t(error) : calling
          ? [scope?.call?.label, phase === 'connecting' ? t('Connecting…') : muted ? t('Muted') : t('Live')].join(' · ')
          : t(listening ? 'Listening…' : phase === 'waiting' ? 'Starting dictation…' : 'Finishing dictation…')}
      </Text>
      {partial ? <Text numberOfLines={2} ellipsizeMode="head" style={{ color: colors.text }}>{partial}</Text> : null}
      {captions.filter(row => row.text || row.preview).slice(-2).map(row =>
        <Text key={row.id} numberOfLines={2} ellipsizeMode="head" style={{ color: colors.text }}>
          {t(row.role === 'user' ? 'You' : 'Assistant') + ' · ' + row.text + row.preview}
        </Text>)}
    </View>
    {listening ? <IconButton testID="chat-dictate-finish" icon={Check} label="Finish dictation" onPress={finishDictation} /> : null}
    {phase === 'connected' ? <IconButton testID="chat-call-mute" icon={muted ? MicOff : Mic} label={muted ? 'Unmute microphone' : 'Mute microphone'}
      onPress={() => { owner.current?.call?.mute(!muted); setMuted(!muted) }} /> : null}
    {calling ? <Pressable testID="chat-call-end" accessibilityRole="button" accessibilityLabel={t('End call')}
      style={[styles.end, { backgroundColor: colors.red }]} onPress={() => clear()}><PhoneOff size={19} color="#fff" /></Pressable>
      : <IconButton testID="chat-voice-cancel" icon={X} label={dictating ? 'Cancel dictation' : 'Dismiss'} onPress={() => clear()} />}
  </View> : null
  return { buttons, panel, dictating, inset: idle ? (Number(!!scope?.dictation) + Number(showCall)) * 44 + 6 : 0 }
}

const styles = StyleSheet.create({
  buttons: { position: 'absolute', top: 1, right: 3, flexDirection: 'row', zIndex: 2 },
  panel: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.md, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  copy: { flex: 1, minWidth: 0, gap: spacing.xs },
  end: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.round },
})
