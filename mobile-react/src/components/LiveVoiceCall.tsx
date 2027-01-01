import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native'
import { Mic, MicOff, Phone, PhoneOff } from 'lucide-react-native'
import { t } from '../i18n'
import { voiceStages } from '../lib/voice-timing'
import { useLiveVoiceCall } from '../store/liveVoiceCall'
import { useAppStore } from '../store/useAppStore'
import { radius, spacing, typography, usePalette } from '../theme'
import { Text } from './AppText'
import { IconButton } from './ui'

function CallControls({ prefix }: { prefix: string }) {
  const colors = usePalette()
  const active = useLiveVoiceCall(state => state.active)
  const muted = useLiveVoiceCall(state => state.muted)
  const connected = useLiveVoiceCall(state => state.connected)
  if (!active) return null
  return <>
    {connected && <IconButton testID={prefix + '-mute'} icon={muted ? MicOff : Mic}
      label={muted ? 'Unmute microphone' : 'Mute microphone'} selected={muted} onPress={active.toggleMute} />}
    <Pressable testID={prefix + '-end'} accessibilityRole="button" accessibilityLabel={t('End call')}
      style={styles.hangup} onPress={active.end}>
      <View style={[styles.end, { backgroundColor: colors.red }]}><PhoneOff size={17} color="#fff" /></View>
    </Pressable>
  </>
}

function useStatus() {
  const connected = useLiveVoiceCall(state => state.connected)
  const muted = useLiveVoiceCall(state => state.muted)
  const waiting = useLiveVoiceCall(state => state.timing?.waiting)
  return t(!connected ? waiting ? voiceStages[waiting] : 'Connecting…' : muted ? 'Muted' : 'Live')
}

export function LiveVoicePanel() {
  const colors = usePalette()
  const active = useLiveVoiceCall(state => state.active)
  const captions = useLiveVoiceCall(state => state.captions)
  const connected = useLiveVoiceCall(state => state.connected)
  const muted = useLiveVoiceCall(state => state.muted)
  const status = useStatus()
  if (!active) return null
  return <View testID="chat-voice-panel" style={[styles.panel, { backgroundColor: colors.raised }]}>
    <View style={styles.copy}>
      <View style={styles.status}>
        {connected ? <View testID="chat-live-indicator" style={[styles.dot, { backgroundColor: muted ? colors.orange : colors.green }]} />
          : <ActivityIndicator size="small" color={colors.blue} />}
        <Text accessibilityLiveRegion="polite" style={[typography.body, styles.statusText, { color: colors.text }]}>
          {active.provider + ' · ' + status}
        </Text>
      </View>
      {captions.filter(row => row.text || row.preview).slice(-2).map(row =>
        <Text key={row.id} numberOfLines={2} ellipsizeMode="head" style={{ color: colors.text }}>
          {t(row.role === 'user' ? 'You' : 'Assistant') + ' · ' + row.text + row.preview}
        </Text>)}
    </View>
    <CallControls prefix="chat-call" />
  </View>
}

export function LiveVoiceBar({ visibleChat, openChat }: { visibleChat: string | null; openChat: (id: string) => void }) {
  const colors = usePalette()
  const active = useLiveVoiceCall(state => state.active)
  const status = useStatus()
  const title = useAppStore(state => active ? state.sessions.find(chat => chat.id === active.sessionId)?.title : undefined)
  if (!active || visibleChat === active.sessionId) return null
  const name = title || active.provider
  return <View testID="voice-bar" style={[styles.bar, { backgroundColor: colors.surface, borderColor: colors.border }]}>
    <Pressable testID="voice-bar-return" accessibilityRole="button" style={styles.return}
      accessibilityLabel={[t('Return to voice chat'), name, status].join(', ')}
      onPress={() => { if (useLiveVoiceCall.getState().active === active) openChat(active.sessionId) }}>
      <Phone size={17} color={colors.green} />
      <Text style={[styles.title, typography.label, { color: colors.text }]} numberOfLines={1}>{name}</Text>
      <Text style={{ color: colors.muted }} numberOfLines={1}>{status}</Text>
    </Pressable>
    <CallControls prefix="voice-bar" />
  </View>
}

const styles = StyleSheet.create({
  status: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  statusText: { flexShrink: 1, fontWeight: '600' },
  dot: { width: 9, height: 9, borderRadius: radius.round },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  return: { flex: 1, minWidth: 0, minHeight: 44, paddingHorizontal: spacing.sm, gap: spacing.sm, flexDirection: 'row', alignItems: 'center' },
  title: { flexShrink: 1 },
  panel: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.md, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  copy: { flex: 1, minWidth: 0, gap: spacing.xs },
  hangup: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  end: { width: 36, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: radius.round },
})
