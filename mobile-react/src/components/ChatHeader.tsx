import { useState } from 'react'
import { RailTool } from './RailTool'
import type { WorkspaceHeaderActions } from './ChatWorkspaceHeader'
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native'
import { Image } from 'expo-image'
import { ArrowLeft, ChevronDown, Ellipsis, FolderOpen, Layers, PanelLeft, PanelRight, RefreshCw, Search, Server } from 'lucide-react-native'
import { useAppStore } from '../store/useAppStore'
import { radius, spacing, typography, usePalette } from '../theme'
import { backendLabel, runtimeSummary } from '../lib/format'
import { t } from '../i18n'
import { isWelcomeSession } from '../lib/welcome-session'
import { Text } from './AppText'
import { CodexContextIndicator, CodexStatusButton } from './CodexControls'
import { ClaudeContextIndicator } from './ClaudeContextIndicator'
import { IconButton } from './ui'
import { useWorkspaceChatActions, WorkspaceChatActionSlot } from './WorkspaceSideChatRail'

export function ChatHeader({ sessionId, workspace, onOpenChatWorkspaces, compact, contentWidth, sidebarVisible = true, onToggleSidebar, inlineInspectorAvailable, onBack, onOptions, onSearch, onFiles, onToggleInspector, onSetupServer, onInspectCodexControls }: { workspace?: WorkspaceHeaderActions; onOpenChatWorkspaces?: () => void; onInspectCodexControls: () => void; sessionId: string; compact: boolean; contentWidth?: number; sidebarVisible?: boolean; onToggleSidebar?: () => void; inlineInspectorAvailable: boolean; onBack: () => void; onOptions: () => void; onSearch: () => void; onFiles: () => void; onToggleInspector: () => void; onSetupServer: () => void }) {
  const colors = usePalette()
  const [titleWidth, setTitleWidth] = useState(0)
  const inRail = Boolean(useWorkspaceChatActions())
  const dense = compact || (contentWidth != null && contentWidth < 600)
  const condensed = !inRail && dense && (contentWidth ?? 0) < 500
  const session = useAppStore(state => state.sessions.find(value => value.id === sessionId))
  const connected = useAppStore(state => state.connected)
  const connecting = useAppStore(state => state.connecting)
  const syncSessionId = useAppStore(state => state.syncSessionId)
  const syncStatus = useAppStore(state => state.syncStatus)
  const syncError = useAppStore(state => state.syncError)
  const syncRetryAttempt = useAppStore(state => state.syncRetryAttempt)
  const retryConnection = useAppStore(state => state.retryConnection)
  if (!session) return null
  if (isWelcomeSession(sessionId)) return <View style={[styles.root, { backgroundColor: colors.background, borderColor: colors.border }]}>
    {compact ? <IconButton icon={ArrowLeft} onPress={onBack} label="Chats" /> : null}
    {!compact && onToggleSidebar ? <IconButton icon={PanelLeft} onPress={onToggleSidebar} label={sidebarVisible ? 'Hide sidebar' : 'Show sidebar'} selected={sidebarVisible} testID="chat-toggle-sidebar" /> : null}
    <Image source={require('../../assets/icon.png')} contentFit="contain" style={styles.welcomeIcon} />
    <View style={styles.titleWrap}><Text style={[styles.title, { color: colors.text }]} numberOfLines={1} localize>Welcome to AgentsDock</Text><Text style={[styles.subtitle, { color: colors.muted }]} numberOfLines={1} localize>Local guide · no server connected</Text></View>
    <Pressable testID="welcome-setup-server" accessibilityRole="button" accessibilityLabel="Set up your server" onPress={onSetupServer} style={({ pressed }) => [styles.setup, { backgroundColor: colors.blue, opacity: pressed ? 0.72 : 1 }]}><Server size={16} color="white" /><Text style={styles.setupText} localize>Set up</Text></Pressable>
  </View>
  const selectedStatus = syncSessionId === sessionId ? syncStatus : 'cached'
  const status = !connected ? (connecting ? 'reconnecting' : 'offline') : selectedStatus
  const statusLabel = status === 'live' ? 'Live'
    : status === 'syncing' ? 'Syncing'
      : status === 'reconnecting' ? (syncRetryAttempt > 0 ? `Retrying ${syncRetryAttempt}/6` : 'Retrying')
        : status === 'error' ? (syncRetryAttempt > 0 ? `Retry ${syncRetryAttempt}/6` : 'Sync paused')
          : status === 'offline' ? 'Offline'
            : 'Cached'
  const visibleStatusLabel = status === 'reconnecting' && syncRetryAttempt > 0
    ? t('Retrying {attempt}/6', { attempt: syncRetryAttempt })
    : status === 'error' && syncRetryAttempt > 0
      ? t('Retry {attempt}/6', { attempt: syncRetryAttempt })
      : t(statusLabel)
  const statusColor = status === 'live' ? colors.green
    : status === 'error' || status === 'offline' ? colors.red
      : status === 'syncing' || status === 'reconnecting' ? colors.orange
        : colors.muted
  const isSpinning = status === 'syncing' || status === 'reconnecting'
  const visibleSyncError = status !== 'live' && syncError ? syncError.replace(/\s+/g, ' ').trim().slice(0, 120) : ''
  const handleStatusPress = () => {
    if (status === 'live') onOptions()
    else void retryConnection()
  }
  const providerSessionId = session.session_id || session.codex_thread_id || session.claude_session_id || session.cursor_session_id
  const sessionDetail = runtimeSummary(session, t) + (providerSessionId ? ` · ${t('session')} ${providerSessionId.slice(0, 12)}` : '')
  const toolbarTitle = workspace && condensed ? backendLabel(session.backend) : session.title
  const toolbarDetail = workspace && condensed ? session.model?.trim() : sessionDetail
  const openChatWorkspaces = workspace?.onManage ?? onOpenChatWorkspaces
  const navigation = <>
    {compact ? <IconButton icon={ArrowLeft} onPress={onBack} label="Chats" /> : null}
    {!compact && onToggleSidebar ? <IconButton icon={PanelLeft} onPress={onToggleSidebar} label={sidebarVisible ? 'Hide sidebar' : 'Show sidebar'} selected={sidebarVisible} testID="chat-toggle-sidebar" /> : null}
    {openChatWorkspaces ? <Pressable testID={workspace ? 'chat-workspace-manage' : 'chat-workspaces-open'} accessibilityRole="button"
      accessibilityLabel={workspace ? t('Manage workspace chats') : t('Chat workspaces, {chat}', { chat: session.title })} accessibilityHint={sessionDetail} onPress={openChatWorkspaces}
      onLayout={event => { const width = Math.round(event.nativeEvent.layout.width); setTitleWidth(current => current === width ? current : width) }}
      style={({ pressed }) => [styles.titleWrap, styles.titleButton, { opacity: pressed ? 0.65 : 1 }]}>
      <Text style={[styles.title, workspace && condensed && styles.condensedTitle, { color: colors.text }]} numberOfLines={1}>{toolbarTitle}</Text>
      <View style={styles.workspaceLink}>
        {!condensed || titleWidth >= 105 ? <Layers size={13} color={colors.blue} /> : null}
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} style={[styles.linkText, { color: colors.blue }]}>{workspace ? t('Manage') : t('Workspaces')}</Text>
        {!condensed || titleWidth >= 78 ? <ChevronDown size={12} color={colors.blue} /> : null}
        {(!dense || inRail || workspace) && toolbarDetail ? <Text numberOfLines={1} style={[styles.linkDetail, { color: colors.muted }]}> · {toolbarDetail}</Text> : null}</View>
      {visibleSyncError ? <Text style={[styles.subtitle, { color: colors.orange }]} numberOfLines={1}>{visibleSyncError}</Text> : null}
    </Pressable> : <View style={styles.titleWrap}>
      <Text style={[styles.title, condensed && styles.condensedTitle, { color: colors.text }]} numberOfLines={1}>{toolbarTitle}</Text>
      {visibleSyncError || toolbarDetail ? <Text style={[styles.subtitle, { color: visibleSyncError ? colors.orange : colors.muted }]} numberOfLines={1}>{visibleSyncError || toolbarDetail}</Text> : null}
    </View>}
  </>
  const actions = <>
    <WorkspaceChatActionSlot slot="tools">
      {inRail ? <>
        <RailTool icon={RefreshCw} label="Refresh" accessibilityLabel="Refresh" testID="chat-refresh" onPress={() => void retryConnection()} />
        <RailTool icon={Search} label="Find" accessibilityLabel="Find in chat" testID="chat-search" onPress={onSearch} />
        <RailTool icon={FolderOpen} label="Files" accessibilityLabel="Browse workspace files" testID="chat-workspace-files" onPress={onFiles} />
      </> : <>
        {!dense ? <IconButton icon={RefreshCw} onPress={() => void retryConnection()} label="Refresh" testID="chat-refresh" /> : null}
        <IconButton icon={Search} onPress={onSearch} label="Find in chat" testID="chat-search" />
        <IconButton icon={FolderOpen} onPress={onFiles} label="Browse workspace files" testID="chat-workspace-files" />
      </>}
    </WorkspaceChatActionSlot>
    {inlineInspectorAvailable ? <IconButton icon={PanelRight} onPress={onToggleInspector} label="Toggle details" /> : null}
    <CodexContextIndicator onInspect={onInspectCodexControls} />
    <ClaudeContextIndicator />
    <CodexStatusButton compact={dense} onInspect={onInspectCodexControls} />
    <WorkspaceChatActionSlot slot="sync"><Pressable testID="chat-details" accessibilityRole="button" accessibilityLabel={`${visibleStatusLabel}. ${syncError ? `${syncError}. ` : ''}${t(status === 'live' ? 'Open chat details' : 'Retry chat sync')}`} onPress={handleStatusPress} style={[styles.online, dense && !inRail && styles.onlineCompact, inRail && styles.onlineRail, { backgroundColor: colors.raised }]}>
      {isSpinning ? <ActivityIndicator size="small" color={statusColor} style={styles.spinner} /> : <View style={[styles.dot, { backgroundColor: statusColor }]} />}
      <Text style={[styles.statusLabel, { color: colors.text }]} numberOfLines={1}>{visibleStatusLabel}</Text>
      {!dense && !inRail ? <Ellipsis size={14} color={colors.muted} /> : null}
    </Pressable></WorkspaceChatActionSlot>
  </>
  const surface = { backgroundColor: colors.background, borderColor: colors.border }
  return <View style={[styles.root, condensed && styles.condensed, surface]}>{navigation}{actions}</View>
}

const styles = StyleSheet.create({
  condensed: { minHeight: 56, gap: 2 },
  condensedTitle: { fontSize: 15 },
  titleButton: { minHeight: 44, justifyContent: 'center' },
  workspaceLink: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  linkText: { ...typography.caption, flexShrink: 1 },
  linkDetail: { ...typography.caption, flex: 1, minWidth: 0 },
  root: { minHeight: 68, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  titleWrap: { flex: 1, minWidth: 0, paddingLeft: spacing.xs }, title: { ...typography.title, fontWeight: '600' }, subtitle: { ...typography.caption, marginTop: spacing.xs },
  online: { minHeight: 44, borderRadius: radius.md, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs, flexShrink: 0 },
  onlineRail: { flexDirection: 'column', alignSelf: 'stretch', paddingHorizontal: 2, paddingVertical: 4, gap: 3 },
  onlineCompact: { minWidth: 60, paddingHorizontal: spacing.sm },
  statusLabel: { ...typography.caption, fontWeight: '600', flexShrink: 0 },
  dot: { width: 9, height: 9, borderRadius: radius.round, flexShrink: 0 },
  spinner: { width: 20, height: 20, flexShrink: 0 },
  welcomeIcon: { width: 32, height: 32, borderRadius: radius.md, flexShrink: 0 },
  setup: { minHeight: 44, borderRadius: radius.md, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs, flexShrink: 0 },
  setupText: { ...typography.label, color: 'white', fontWeight: '600' },
})
