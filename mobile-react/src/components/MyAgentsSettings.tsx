import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native'
import { Circle, CircleCheck, MessageSquarePlus, RefreshCw } from 'lucide-react-native'
import { SETTINGS_AGENTS, settingsAgentAvailable } from '../lib/settings-agents'
import { customProviderAvailable, customProviderSupported, providerAccountSelection } from '../lib/provider-selection'
import { useAppStore } from '../store/useAppStore'
import { fontWeight, radius, spacing, typography, usePalette } from '../theme'
import { Text } from './AppText'
import { BackendMark } from './BackendMark'

import { t } from '../i18n'
import type { NamedProviderAccount } from '../types'

export function MyAgentsSettings({ onChatCreated }: { onChatCreated?: () => void }) {
  const profileId = useAppStore(state => state.activeProfileId)
  const generation = useAppStore(state => state.profileGeneration)
  return <ScopedMyAgentsSettings key={`${profileId}:${generation}`} onChatCreated={onChatCreated} />
}

function ScopedMyAgentsSettings({ onChatCreated }: { onChatCreated?: () => void }) {
  const colors = usePalette()
  const health = useAppStore(state => state.health)
  const runtime = useAppStore(state => state.runtime)
  const connected = useAppStore(state => state.connected && !state.connecting && !state.switchingProfileId && !state.workspaceAdopting)
  const serverName = useAppStore(state => state.profiles.find(profile => profile.id === state.activeProfileId)?.name)
  const refresh = useAppStore(state => state.refreshRuntime)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [creating, setCreating] = useState<string | null>(null)
  const serverGeneration = useAppStore(state => state.profileGeneration)
  const [createError, setCreateError] = useState<string | null>(null)
  const creatingRef = useRef(false)
  const createChat = async (account: NamedProviderAccount) => {
    if (creatingRef.current) return
    creatingRef.current = true
    setCreating(account.id)
    setCreateError(null)
    try {
      const state = useAppStore.getState()
      const created = await state.createSession({
        title: 'New chat', folder: state.chatDefaults.folder || 'General',
        cwd: state.chatDefaults.cwd || state.health?.default_cwd || '',
        ...providerAccountSelection(account),
      }, serverGeneration)
      if (!mounted.current) return
      if (created) onChatCreated?.()
      else setCreateError(useAppStore.getState().error || t('Could not start chat'))
    } catch (error) {
      if (mounted.current) setCreateError(error instanceof Error ? error.message : t('Could not start chat'))
    } finally {
      creatingRef.current = false
      if (mounted.current) setCreating(null)
    }
  }
  const inFlight = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const recheck = async () => {
    if (!connected || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setFailed(false)
    try {
      await refresh()
      if (mounted.current) setFailed(Boolean(useAppStore.getState().error))
    } catch {
      if (mounted.current) setFailed(true)
    } finally {
      inFlight.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return <View testID="settings-my-agents" style={styles.page}>
    <View style={styles.header}>
      <Text numberOfLines={1} style={[styles.serverName, { color: colors.muted }]}>{serverName || 'Server'}</Text>
      <Pressable testID="settings-agents-recheck" accessibilityRole="button" accessibilityLabel="Recheck agents" accessibilityState={{ busy, disabled: busy || !connected }} disabled={busy || !connected} onPress={() => void recheck()} style={({ pressed }) => [styles.recheck, { backgroundColor: colors.raised, opacity: !connected ? 0.4 : pressed ? 0.65 : 1 }]}>
        {busy ? <ActivityIndicator size="small" color={colors.muted} /> : <RefreshCw size={16} color={colors.muted} />}
        <Text style={[typography.label, { color: colors.text }]} localize>Recheck</Text>
      </Pressable>
    </View>
    <View>{SETTINGS_AGENTS.map(agent => {
      const available = connected && !failed && settingsAgentAvailable(health, runtime, agent.id)
      const configured = runtime?.backends[agent.id]?.custom_provider?.configured === true
      const apiAvailable = connected && !failed && customProviderAvailable(health, runtime, agent.id)
      const accounts = runtime?.provider_accounts?.filter(account => account.backend === agent.id) ?? []
      return <View key={agent.id} testID={`settings-agent-${agent.id}`} style={[styles.row, { borderColor: colors.border }]}>
        <View style={styles.agentHeader}>
          <View style={[styles.mark, !available && !apiAvailable && { opacity: 0.4 }]}><BackendMark backend={agent.id} size={22} /></View>
          <Text style={[styles.name, { color: available || apiAvailable ? colors.text : colors.muted }]}>{agent.name}</Text>
        </View>
        {agent.id !== 'gemini' ? <ConnectionStatus testID={`settings-agent-${agent.id}-native`} name="Native" available={available} /> : null}
        {configured ? <ConnectionStatus testID={`settings-agent-${agent.id}-custom`} name="Custom API" available={apiAvailable} /> : null}
        {accounts.map(account => <Pressable key={account.id} testID={`new-chat-account-${account.id}`}
          accessibilityRole="button" accessibilityLabel={t('New chat with {account}', { account: account.name })}
          disabled={!connected || Boolean(creating)} onPress={() => void createChat(account)}
          style={({ pressed }) => [styles.account, { backgroundColor: pressed ? colors.raised : 'transparent' }]}>
          <Text style={[typography.body, styles.name, { color: colors.text }]}>{account.name}</Text>
          {creating === account.id ? <ActivityIndicator color={colors.blue} /> : <MessageSquarePlus size={18} color={colors.blue} />}
        </Pressable>)}
      </View>
    })}</View>
    {createError && connected ? <Text accessibilityRole="alert" style={[typography.caption, { color: colors.red }]}>{createError}</Text> : null}
    {!connected || failed ? <Text accessibilityRole="text" style={[typography.caption, { color: colors.muted }]} localize>{!connected ? 'Server offline' : 'Could not check agents. Try again.'}</Text> : null}
    {connected && !customProviderSupported(health, 'codex') && !customProviderSupported(health, 'claude') ? <Text style={[typography.caption, { color: colors.muted }]} localize>Update AgentsServer to see Custom API connections.</Text> : null}
    <Text style={[typography.caption, { color: colors.muted }]} localize>Manage accounts and APIs on your server machine.</Text>
  </View>
}

function ConnectionStatus({ testID, name, available }: { testID: string; name: string; available: boolean }) {
  const colors = usePalette()
  return <View testID={testID} accessible accessibilityLabel={`${name}, ${available ? 'available' : 'not available'}`} style={styles.connection}>
    <Text style={[typography.label, styles.name, { color: available ? colors.text : colors.muted }]}>{name}</Text>
    {available ? <CircleCheck size={18} color={colors.green} /> : <Circle size={18} color={colors.muted} />}
  </View>
}

const styles = StyleSheet.create({
  page: { gap: spacing.lg },
  header: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  serverName: { ...typography.label, fontWeight: fontWeight.medium, flex: 1 },
  recheck: { minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.md, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  row: { gap: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: spacing.md },
  agentHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  connection: { minHeight: 28, paddingLeft: 36, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  account: { minHeight: 44, paddingLeft: 36, paddingRight: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  mark: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  name: { ...typography.body, flex: 1 },
})
