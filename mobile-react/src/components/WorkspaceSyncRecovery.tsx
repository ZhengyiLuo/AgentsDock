import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native'
import { RefreshCw, Settings } from 'lucide-react-native'
import { isServerSetupRequired } from '../lib/first-launch'
import { useAppStore } from '../store/useAppStore'
import { fontWeight, spacing, typography, usePalette } from '../theme'
import { Text } from './AppText'
import { IconButton } from './ui'

type Workspace = ReturnType<typeof useAppStore.getState>

function recoveryTitle(state: Workspace) {
  if (!state.initialized || !state.activeProfileId || state.switchingProfileId || state.workspaceAdopting || isServerSetupRequired(state)) return null
  const profile = state.profiles.find(item => item.id === state.activeProfileId)
  if (profile?.lastConnectionError) {
    if (profile.connectionState === 'offline') return 'Server offline'
    if (profile.connectionState === 'degraded') return 'Chat list out of date'
  }
  if (!state.selectedSessionId || state.syncSessionId !== state.selectedSessionId) return null
  if (state.syncStatus === 'reconnecting' && state.syncRetryAt != null) return 'Reconnecting to chat…'
  if (state.syncStatus === 'error') return 'Chat sync paused'
  if ((state.syncStatus === 'offline' || state.syncStatus === 'reconnecting') && (state.syncError || state.syncRetryAttempt > 0)) return 'Chat sync paused'
  return null
}

// When the global error describes this failure, show its detail alongside the action.
export function workspaceSyncError(state: Workspace) {
  if (!state.error || state.pendingServerUpdate || !recoveryTitle(state)) return null
  const profile = state.profiles.find(item => item.id === state.activeProfileId)
  const timelineError = state.selectedSessionId && state.syncSessionId === state.selectedSessionId ? state.syncError : null
  return state.error === profile?.lastConnectionError || state.error === timelineError ? state.error : null
}

function openingSelectedStream(state: Workspace) {
  return state.connected && !state.liveConnected && state.selectedSessionId != null &&
    state.syncSessionId === state.selectedSessionId && state.syncStatus === 'syncing'
}

export function WorkspaceSyncRecovery({ onSettings }: { onSettings?: () => void }) {
  const title = useAppStore(recoveryTitle)
  const detail = useAppStore(workspaceSyncError)
  const profileId = useAppStore(state => state.activeProfileId)
  const generation = useAppStore(state => state.profileGeneration)
  const sessionId = useAppStore(state => state.selectedSessionId)
  const connecting = useAppStore(state => state.connecting)
  const colors = usePalette()
  const inFlight = useRef(false)
  const openingStream = useAppStore(openingSelectedStream)
  const [phase, setPhase] = useState<'request' | 'stream' | null>(null)
  const retrying = phase === 'request' || (phase === 'stream' && openingStream)
  useEffect(() => {
    if (phase === 'stream' && !openingStream) setPhase(null)
  }, [openingStream, phase])

  async function resync() {
    const current = useAppStore.getState()
    if (inFlight.current || current.connecting || current.activeProfileId !== profileId || current.profileGeneration !== generation ||
        current.selectedSessionId !== sessionId || !recoveryTitle(current)) return
    inFlight.current = true
    setPhase('request')
    try {
      await current.retryConnection()
    } finally {
      inFlight.current = false
      // A manual socket restart returns as soon as the handshake begins.
      setPhase(openingSelectedStream(useAppStore.getState()) ? 'stream' : null)
    }
  }

  if (!title && !retrying) return null
  const busy = retrying || connecting
  return <View style={[styles.strip, { backgroundColor: colors.surface, borderColor: colors.border }]}>
    <Text style={[styles.status, { color: colors.text }]} numberOfLines={2} localize={!detail}>
      {detail ?? title ?? 'Syncing'}
    </Text>
    {detail && onSettings ? <IconButton icon={Settings} size={16} onPress={onSettings} label="Settings" /> : null}
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} disabled={busy}
      testID="workspace-resync" onPress={() => void resync()}
      style={({ pressed }) => [styles.action, { opacity: pressed ? 0.65 : 1 }]}>
      {busy ? <ActivityIndicator size="small" color={colors.blue} /> : <RefreshCw size={16} color={colors.blue} />}
      <Text style={[styles.label, { color: colors.blue }]} localize>{busy ? 'Resyncing…' : 'Resync'}</Text>
    </Pressable>
  </View>
}

const styles = StyleSheet.create({
  strip: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth },
  status: { flex: 1, paddingVertical: spacing.xs, ...typography.label },
  action: { minHeight: 44, minWidth: 88, paddingHorizontal: spacing.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs },
  label: { ...typography.label, fontWeight: fontWeight.semibold },
})
