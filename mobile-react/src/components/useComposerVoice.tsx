import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, AppState, PermissionsAndroid, Platform, StyleSheet, View } from 'react-native'
import { requireOptionalNativeModule } from 'expo-modules-core'
import { Check, Mic, Phone, X } from 'lucide-react-native'
import { beginLiveVoiceCall, selectedVoiceTarget, useLastVoiceTiming, useLiveVoiceCall } from '../store/liveVoiceCall'
import { formatDuration, LiveConnectionDetails, LiveVoiceSettings } from './LiveVoiceSettings'
import { LiveVoicePanel } from './LiveVoiceCall'
import { t } from '../i18n'
import { insertDictation } from '../lib/chat-voice'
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
interface DictationTarget {
  draft: string
  selection: { start: number; end: number }
  commit: (value: ReturnType<typeof insertDictation>) => boolean
  restoreSelection: () => void
}
type Activity = {
  scope: string
  id: string
  cleanup: () => void
  target?: DictationTarget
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

export function useComposerVoice(sessionId: string, disabled: boolean, offline: boolean, prepareInsert: () => DictationTarget) {
  const colors = usePalette()
  const scope = selectedVoiceTarget(sessionId)
  const activeCall = useLiveVoiceCall(state => state.active)
  const last = useLastVoiceTiming(state => state?.owner === scope?.owner ? state?.timing : null)
  const callError = useLiveVoiceCall(state => state.error)
  const owner = useRef<Activity | null>(null)
  const [phase, setPhase] = useState<'waiting' | 'listening' | 'finishing' | null>(null)
  const [partial, setPartial] = useState<ReturnType<typeof insertDictation> | null>(null)
  const [error, setError] = useState('')
  const clear = (message = '') => {
    const old = owner.current
    owner.current = null
    old?.cleanup()
    setPhase(null)
    setPartial(null)
    setError(message)
  }
  useEffect(() => {
    setPhase(null)
    setPartial(null)
    setError('')
    return () => {
      const old = owner.current
      owner.current = null
      old?.cleanup()
    }
  }, [scope?.key])
  const begin = (kind: 'dictation' | 'call') => {
    if (disabled || owner.current || useLiveVoiceCall.getState().active || !scope || selectedVoiceTarget(sessionId)?.key !== scope.key) return
    setError('')
    if (kind === 'call') {
      if (!offline && client.isValidated) beginLiveVoiceCall(sessionId, scope.key)
      return
    }
    if (!speech) { clear(speechErrors.unavailable); return }
    useLiveVoiceCall.setState({ error: null })
    const id = 'mic-' + Date.now() + '-' + (++sequence)
    const activity: Activity = { id, scope: scope.key, cleanup: () => {} }
    owner.current = activity
    const current = () => owner.current === activity && selectedVoiceTarget(sessionId)?.key === activity.scope
    const before = useAppStore.getState().drafts[sessionId] ?? ''
    const unsubscribe = useAppStore.subscribe(state => {
      if (owner.current !== activity) return
      if (!current() || (state.drafts[sessionId] ?? '') !== before) clear()
    })
    const background = AppState.addEventListener('change', state => {
      if (state === 'background' && owner.current === activity) clear()
    })
    let listener: { remove(): void } | undefined
    activity.cleanup = () => {
      unsubscribe()
      background.remove()
      listener?.remove()
      void speech.cancel(id).catch(() => {})
    }
    const target = activity.target = prepareInsert()
    const insert = (text: string) => insertDictation(target.draft, target.selection, text)
    setPhase('waiting')
    listener = speech.addListener('onDictation', event => {
      if (event.id !== id || !current()) return
      switch (event.state) {
        case 'listening': setPhase('listening'); break
        // Each hypothesis replaces the previous one against the same
        // selection. It is local to this field until accepted.
        case 'partial': setPartial(event.text?.trim() ? insert(event.text) : null); break
        case 'error': clear(speechErrors[event.code ?? 'failed']); break
        case 'cancelled': clear(); break
        case 'final':
          clear()
          if (event.text?.trim()) target.commit(insert(event.text))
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
    if (!activity || phase !== 'listening') return
    setPhase('finishing')
    void speech?.stop(activity.id).catch(() => { if (owner.current === activity) clear(speechErrors.failed) })
  }
  const listening = phase === 'listening'
  const dictating = owner.current?.scope === scope?.key && (phase === 'waiting' || phase === 'finishing' || listening)
  const preview = dictating ? partial : null
  const acceptPreview = () => {
    const activity = owner.current
    if (!activity?.target || !preview || selectedVoiceTarget(sessionId)?.key !== activity.scope) return false
    clear()
    return activity.target.commit(preview)
  }
  const edit = () => {
    if (owner.current) clear()
  }
  const cancelDictation = () => {
    const target = owner.current?.target
    clear()
    target?.restoreSelection()
  }
  const placeholder = dictating ? t(listening ? 'Listening…' : phase === 'waiting' ? 'Starting dictation…' : 'Finishing dictation…') : null
  const message = error || (callError && callError.scope === scope?.key ? callError.message : '')
  const showDictation = !!scope?.dictation && !!speech
  const showCall = !!scope?.call && !offline
  const idle = !phase && !disabled && !activeCall && (showDictation || showCall)
  const buttons = dictating ? <View style={styles.buttons}>
    <IconButton testID="chat-voice-cancel" icon={X} label="Cancel dictation" onPress={cancelDictation} />
    {listening
      ? <IconButton testID="chat-dictate-finish" icon={Check} selected label="Finish dictation" onPress={finishDictation} />
      : <ActivityIndicator accessibilityLabel={placeholder ?? undefined} color={colors.blue} style={styles.progress} />}
  </View> : idle ? <View style={styles.buttons}>
    {showDictation ? <IconButton testID="chat-dictate" icon={Mic} label="Dictate message" onPress={() => begin('dictation')} /> : null}
    {showCall ? <IconButton testID="chat-call" icon={Phone} label={t('Start Live with {provider}', { provider: scope!.call!.label })} onPress={() => begin('call')} /> : null}
  </View> : null
  const panel = activeCall && activeCall.owner === scope?.owner ? <LiveVoicePanel /> : message ?
    <View testID="chat-voice-panel" style={[styles.panel, { backgroundColor: colors.raised }]}>
      <Text accessibilityLiveRegion="polite" style={[styles.copy, typography.label, { color: colors.red }]}>{t(message)}</Text>
      <IconButton testID="chat-voice-cancel" icon={X} label="Dismiss"
        onPress={() => { clear(); useLiveVoiceCall.setState({ error: null }) }} />
    </View> : null
  return { buttons, panel, dictating, preview, placeholder, edit, acceptPreview,
    settings: idle && showCall && scope?.voiceSettings
      ? <LiveVoiceSettings key={scope.key} sessionId={sessionId} scope={scope.key} provider={scope.voiceSettings} /> : null,
    timing: last ? { label: formatDuration(last.total), details: <LiveConnectionDetails timing={last} /> } : null,
    inset: dictating ? 94 : idle ? (Number(showDictation) + Number(showCall)) * 44 + 6 : 0 }
}

const styles = StyleSheet.create({
  buttons: { position: 'absolute', top: 1, right: 3, flexDirection: 'row', zIndex: 2 },
  progress: { width: 44, height: 44 },
  panel: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.md, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  copy: { flex: 1, minWidth: 0 },
})
