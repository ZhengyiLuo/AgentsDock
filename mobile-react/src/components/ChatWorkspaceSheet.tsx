import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Layers, MessageSquare, Plus, RefreshCw, Search, type LucideIcon } from 'lucide-react-native'
import { availableWorkspaceSlot, workspaceChatIds, type SharedWorkspace } from '../lib/chat-workspaces'
import { dismissAppKeyboard } from '../lib/app-keyboard'
import { isWelcomeSession } from '../lib/welcome-session'
import { isUnread } from '../lib/format'
import { compareSessions } from '../lib/session-order'
import { t } from '../i18n'
import { useAppStore } from '../store/useAppStore'
import { radius, spacing, typography, usePalette } from '../theme'
import { Text, TextInput } from './AppText'
import { useWorkspaceDropdown } from './ChatWorkspaceMenu'
import { PageSheetSafeArea } from './PageSheetSafeArea'
import { IconButton, SheetCloseButton } from './ui'
import { workspaceDisplayName, type ChatWorkspaceNavigation, type WorkspacePage } from './ChatWorkspaceNavigation'

export function ChatWorkspaceSheet({ navigation, page }: { navigation: ChatWorkspaceNavigation; page: WorkspacePage }) {
  const colors = usePalette()
  const { catalog, setPage } = navigation
  const dropdown = useWorkspaceDropdown()
  const tools = useSyncExternalStore(dropdown.subscribe, dropdown.snapshot)
  const pendingTool = useRef<{ id: string; owner: string } | null>(null)
  const [dismissing, setDismissing] = useState(false)
  const fromChat = 'fromChat' in page ? page.fromChat : undefined
  const groupDropdown = page.kind === 'switcher' && Boolean(fromChat && navigation.active)
  const sessions = useAppStore(state => state.sessions)
  const sessionsById = useMemo(() => new Map(sessions.map(session => [session.id, session])), [sessions])
  const switchable = useMemo(() => catalog.workspaces.filter(item =>
    workspaceChatIds(item).some(id => sessionsById.has(id))), [catalog.workspaces, sessionsById])
  const active = useAppStore(state => state.activeSessionIds)
  const workspace = 'id' in page ? catalog.workspaces.find(item => item.id === page.id) : undefined
  const [input, setInput] = useState('')
  const nameField = useRef<TextInput>(null)
  // On iOS the focus command applies selectTextOnFocus. Mount-time autoFocus
  // only opens the keyboard and leaves the caret at the end of the old name.
  useEffect(() => {
    if (page.kind === 'rename') nameField.current?.focus()
  }, [page.kind])
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const operation = useRef(0)
  useEffect(() => () => { operation.current++; pendingTool.current = null }, [])
  const memberIds = workspace ? workspaceChatIds(workspace) : []
  const currentMember = workspace && navigation.active?.id === workspace.id ? navigation.members[navigation.index] : undefined
  const matches = useMemo(() => {
    if (page.kind !== 'add') return []
    const term = query.trim().toLocaleLowerCase()
    return sessions.filter(session => !session.archived && !isWelcomeSession(session.id) && session.title.toLocaleLowerCase().includes(term)).sort(compareSessions)
  }, [page.kind, query, sessions])

  function navigate(next: WorkspacePage | null) {
    operation.current++
    inFlight.current = false
    setBusy(false)
    setError('')
    setInput(next?.kind === 'rename' ? next.initialTitle : '')
    setQuery('')
    dismissAppKeyboard()
    setPage(next)
  }
  function back() {
    if (page.kind === 'add' || page.kind === 'rename') navigate({ kind: 'members', id: page.id, fromChat })
    else if (page.kind === 'members' && fromChat && navigation.active) navigate({ kind: 'switcher', fromChat })
    else if ((page.kind === 'switcher' || page.kind === 'create') && page.sessionId) navigate({ kind: 'for-chat', sessionId: page.sessionId })
    else if (page.kind === 'list' || page.kind === 'for-chat' || page.kind === 'switcher') navigate(null)
    else navigate({ kind: 'list' })
  }
  async function submit(write: () => Promise<SharedWorkspace>, focusChat?: string) {
    if (inFlight.current || catalog.status !== 'ready') return
    inFlight.current = true
    const request = ++operation.current
    setBusy(true)
    setError('')
    try {
      const item = await write()
      if (request !== operation.current || (focusChat && useAppStore.getState().selectedSessionId !== focusChat)) return
      if (focusChat && workspaceChatIds(item).includes(focusChat)) navigation.openMember(item, focusChat)
      else if (page.kind !== 'members' || page.id !== item.id) navigate({ kind: 'members', id: item.id, fromChat })
    } catch (cause) {
      if (request === operation.current) setError(cause instanceof Error ? t(cause.message) : t('Could not save workspace.'))
    } finally {
      if (request === operation.current) { inFlight.current = false; setBusy(false) }
    }
  }

  // Present chat details, search and provider sheets after UIKit finishes
  // dismissing this sheet. Recheck the owning chat and server at dispatch.
  function finishTool() {
    const tool = pendingTool.current
    if (!tool) return
    pendingTool.current = null
    setPage(null)
    dropdown.run(tool.id, tool.owner)
  }
  function selectTool(id: string) {
    const owner = dropdown.owner()
    if (!owner || pendingTool.current) return
    pendingTool.current = { id, owner }
    if (Platform.OS === 'ios') setDismissing(true)
    else finishTool()
  }

  const nameChanged = page.kind === 'rename' ? !!workspace && input.trim() !== page.initialTitle : !!input.trim()
  function saveName() {
    if (!nameChanged) return
    if (page.kind === 'rename') void submit(() => catalog.renameWorkspace(page.id, input))
    if (page.kind === 'create') void submit(() => catalog.createWorkspace(input.trim(), page.sessionId), page.sessionId)
  }

  function displayName(item: SharedWorkspace) {
    return workspaceDisplayName(item, sessionsById.get(item.panes.primary ?? '')?.title)
  }

  const automaticName = page.kind === 'rename' && workspace ? displayName({ ...workspace, title: null }) : undefined
  const rootPage = page.kind === 'list' || page.kind === 'for-chat' || (page.kind === 'switcher' && !page.sessionId)
  const title = page.kind === 'switcher' ? t('Switch workspace') : page.kind === 'for-chat' ? t('Chat workspaces') : page.kind === 'create' ? t('New workspace') : page.kind === 'add' ? t('Add chat') :
    page.kind === 'rename' ? t('Rename workspace') : workspace ? displayName(workspace) : t('Workspaces')
  const writable = catalog.status === 'ready' && !busy
  const notice = catalog.status === 'unsupported' ? t('Update AgentsServer to use chat workspaces.')
    : catalog.status === 'offline' ? t('Reconnect to change workspaces.')
    : catalog.status === 'error' ? t('Could not load workspaces.') : ''
  return <Modal visible={!dismissing} onDismiss={finishTool} animationType="slide" presentationStyle="pageSheet" onRequestClose={back} supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}>
    <PageSheetSafeArea testID="chat-workspaces-sheet" accessibilityViewIsModal onAccessibilityEscape={back} top={Platform.OS !== 'ios'} style={{ backgroundColor: colors.background }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.fill}>
        <View style={styles.handle} accessibilityElementsHidden />
        <View style={[styles.sheetHeader, { borderColor: colors.border }]}>
          {!rootPage ? <IconButton icon={ChevronLeft} testID="workspace-sheet-back" label="Back" onPress={back} /> : null}
          <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]} numberOfLines={1}>{title}</Text>
          {groupDropdown && navigation.active ? <Pressable testID="workspace-manage-chats" accessibilityRole="button"
            onPress={() => navigation.active && navigate({ kind: 'members', id: navigation.active.id, fromChat })}
            style={({ pressed }) => [styles.textButton, { opacity: pressed ? 0.65 : 1 }]}>
            <Text style={[styles.rowTitle, { color: colors.blue }]}>{t('Manage chats')}</Text>
          </Pressable> : null}
          {page.kind === 'members' && workspace ? <Pressable testID="workspace-rename" accessibilityRole="button"
            accessibilityLabel={t('Rename workspace')} disabled={!writable} accessibilityState={{ disabled: !writable }}
            onPress={() => navigate({ kind: 'rename', id: workspace.id, initialTitle: workspace.title?.trim() || '', fromChat })}
            style={({ pressed }) => [styles.textButton, { opacity: !writable ? 0.48 : pressed ? 0.65 : 1 }]}>
            <Text style={[styles.rowTitle, { color: colors.blue }]}>{t('Rename')}</Text>
          </Pressable> : null}
          <SheetCloseButton testID="workspace-sheet-close" onPress={() => navigate(null)} />
        </View>
        {notice || error ? <View style={styles.notice}>
          <Text accessibilityLiveRegion="polite" style={[styles.fill, { color: colors.muted }]}>{error || notice}</Text>
          {catalog.status === 'error' ? <IconButton icon={RefreshCw} label="Retry" testID="workspace-retry" onPress={catalog.refresh} /> : null}
        </View> : null}
        {page.kind === 'add' && workspace ? <>
          <View style={[styles.search, { backgroundColor: colors.raised }]}>
            <Search size={17} color={colors.muted} />
            <TextInput testID="workspace-picker-search" accessibilityLabel={t('Search chats')} placeholder={t('Search chats')} placeholderTextColor={colors.muted}
              value={query} onChangeText={setQuery} clearButtonMode="while-editing" autoCapitalize="none" autoCorrect={false} style={[styles.input, { color: colors.text }]} />
          </View>
          <FlatList data={matches} keyExtractor={session => session.id} keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.content} ListEmptyComponent={<Text style={{ color: colors.muted }}>{t('No matching chats')}</Text>}
            renderItem={({ item }) => {
              const exists = memberIds.includes(item.id)
              return <WorkspaceRow testID={'workspace-candidate-' + item.id} title={item.title} subtitle={exists ? t('Already in workspace') : item.folder || item.backend}
                icon={MessageSquare} trailing={exists ? Check : Plus} disabled={!writable || exists || !availableWorkspaceSlot(workspace)} onPress={() => void submit(() => catalog.addChat(workspace.id, item.id))} />
            }} />
        </> : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
          {page.kind === 'switcher' ? <>
            {catalog.status === 'loading' ? <ActivityIndicator color={colors.blue} /> : null}
            {switchable.map(item => {
              const selected = navigation.active?.id === item.id
              return <WorkspaceRow key={item.id} testID={'workspace-switch-' + item.id} icon={Layers} title={displayName(item)}
                trailing={selected ? Check : undefined} selected={selected}
                onPress={() => void navigation.openWorkspace(item)} />
            })}
            {catalog.status === 'ready' && !switchable.length ? <Text style={[styles.count, { color: colors.muted }]}>
              {catalog.workspaces.length ? t('No workspaces with available chats') : t('No workspaces')}
            </Text> : null}
            {groupDropdown && tools.length ? <>
              <Text accessibilityRole="header" style={[styles.fieldLabel, { color: colors.muted }]}>{t('Chat actions')}</Text>
              {tools.map(tool => <WorkspaceRow key={tool.id} testID={'workspace-action-' + tool.id} title={tool.title}
                icon={tool.icon} disabled={tool.disabled} onPress={() => selectTool(tool.id)} />)}
            </> : null}
          </> : page.kind === 'for-chat' ? <>
            <WorkspaceRow testID="workspaces-new" title={t('New workspace with this chat')} icon={Plus} action disabled={!writable}
              onPress={() => navigate({ kind: 'create', sessionId: page.sessionId })} />
            {catalog.status === 'loading' ? <ActivityIndicator color={colors.blue} /> : null}
            {catalog.workspaces.map(item => {
              const included = workspaceChatIds(item).includes(page.sessionId)
              const full = !availableWorkspaceSlot(item)
              return <WorkspaceRow key={item.id} testID={'workspace-for-chat-' + item.id} icon={Layers}
                title={displayName(item)} trailing={included ? ChevronRight : full ? undefined : Plus}
                subtitle={included ? t('Open with this chat') : full ? t('Workspace full') : t('Add this chat')}
                disabled={busy || (!included && (!writable || full))}
                onPress={() => {
                  if (included) navigation.openMember(item, page.sessionId)
                  else void submit(() => catalog.addChat(item.id, page.sessionId), page.sessionId)
                }} />
            })}
            <WorkspaceRow testID="workspace-browse-all" title={t('Browse all workspaces')} icon={Layers} trailing={ChevronRight}
              onPress={() => navigate({ kind: 'switcher', sessionId: page.sessionId })} />
          </> : page.kind === 'list' ? <>
            <WorkspaceRow testID="workspaces-new" title={t('New workspace')} icon={Plus} action disabled={!writable} onPress={() => navigate({ kind: 'create' })} />
            {catalog.status === 'loading' ? <ActivityIndicator color={colors.blue} /> : null}
            {catalog.workspaces.map(item => <WorkspaceRow key={item.id} testID={'workspace-row-' + item.id}
              icon={Layers} title={displayName(item)} subtitle={chatCount(workspaceChatIds(item).length)}
              trailing={ChevronRight} onPress={() => workspaceChatIds(item).some(id => sessionsById.has(id))
                ? void navigation.openWorkspace(item) : navigate({ kind: 'members', id: item.id })} />)}
          </> : page.kind === 'create' || (page.kind === 'rename' && workspace) ? <>
            <Text style={[styles.fieldLabel, { color: colors.text }]}>{t('Workspace name')}</Text>
            <TextInput ref={nameField} testID="workspace-name-input" accessibilityLabel={t('Workspace name')} placeholder={automaticName ?? t('Workspace name')} placeholderTextColor={colors.muted}
              value={input} onChangeText={setInput} editable={!busy} autoFocus={page.kind === 'create'} selectTextOnFocus={page.kind === 'rename'} autoCorrect={false} returnKeyType="done"
              onSubmitEditing={saveName} style={[styles.nameInput, { backgroundColor: colors.raised, color: colors.text }]} />
            {automaticName ? <Text style={[styles.count, { color: colors.muted }]}>
              {t('Leave blank to use “{name}”.', { name: automaticName })}
            </Text> : null}
            <WorkspaceRow testID={page.kind === 'rename' ? 'workspace-rename-save' : 'workspace-create'}
              title={page.kind === 'rename' ? t('Save') : t('Create workspace')} icon={page.kind === 'rename' ? Check : Plus}
              action disabled={!writable || !nameChanged} onPress={saveName} />
          </> : workspace ? <>
            <Text style={[styles.count, { color: colors.muted }]}>{t('{count} of 4 chats', { count: memberIds.length })}</Text>
            {memberIds.map((id, index) => {
              const session = sessionsById.get(id)
              const title = session?.title || t('Unavailable chat')
              const previous = memberIds[index - 1]
              const next = memberIds[index + 1]
              const current = navigation.active?.id === workspace.id && navigation.members[navigation.index] === id
              const status = session ? [active.has(id) ? t('Running') : '', isUnread(session) ? t('Unread') : ''].filter(Boolean).join(' · ') : ''
              return <WorkspaceRow key={id} testID={'workspace-member-' + id} title={title} subtitle={status || session?.backend}
                icon={current ? Check : MessageSquare} selected={current} disabled={!session} onPress={() => navigation.openMember(workspace, id)}
                accessory={<View style={styles.memberActions}>
                  {memberIds.length > 1 ? <>
                    <IconButton testID={'workspace-move-up-' + id} icon={ChevronUp} label={t('Move up') + ', ' + title}
                      disabled={!writable || !previous} onPress={() => void submit(() => catalog.moveChatBefore(workspace.id, id, previous))} />
                    <IconButton testID={'workspace-move-down-' + id} icon={ChevronDown} label={t('Move down') + ', ' + title}
                      disabled={!writable || !next} onPress={() => void submit(() => catalog.moveChatBefore(workspace.id, next, id))} />
                  </> : null}
                  <Pressable testID={'workspace-remove-' + id} accessibilityRole="button"
                    accessibilityLabel={t('Remove {chat} from workspace', { chat: title })}
                    accessibilityHint={t('Keeps the conversation in Chats')} accessibilityState={{ disabled: !writable }} disabled={!writable}
                    onPress={() => void submit(() => catalog.removeChat(workspace.id, id))}
                    style={({ pressed }) => [styles.textButton, { opacity: !writable ? 0.48 : pressed ? 0.65 : 1 }]}>
                    <Text style={[styles.rowTitle, { color: colors.red }]}>{t('Remove')}</Text>
                  </Pressable>
                </View>} />
            })}
            <WorkspaceRow testID="workspace-add-chat" title={t('Add chat')} icon={Plus} action
              disabled={!writable || !availableWorkspaceSlot(workspace)} onPress={() => navigate({ kind: 'add', id: workspace.id, fromChat })} />
            {currentMember ? <WorkspaceRow testID="workspace-chat-options" icon={Layers} trailing={ChevronRight} title={t('Chat workspaces')}
              onPress={() => navigate({ kind: 'for-chat', sessionId: currentMember })} /> : null}
          </> : <Text style={{ color: colors.muted }}>{t('This workspace is no longer available.')}</Text>}
        </ScrollView>}
      </KeyboardAvoidingView>
    </PageSheetSafeArea>
  </Modal>
}

function chatCount(count: number) {
  return count === 1 ? t('1 chat') : t('{count} chats', { count })
}

function WorkspaceRow({ testID, title, subtitle, onPress, icon: Icon, trailing: Trailing, selected = false, disabled = false, action = false, accessory }: {
  testID: string; title: string; subtitle?: string | null; onPress: () => void; icon: LucideIcon; trailing?: LucideIcon; selected?: boolean; disabled?: boolean; action?: boolean; accessory?: ReactElement
}) {
  const colors = usePalette()
  const button = <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={subtitle ? title + ', ' + subtitle : title}
    accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.row, accessory && styles.memberButton, { borderColor: colors.border, opacity: disabled ? 0.48 : pressed ? 0.65 : 1 }]}>
    <Icon size={19} color={action || (selected && accessory) ? colors.blue : colors.muted} />
    <View style={styles.fill}>
      <Text numberOfLines={2} style={[styles.rowTitle, { color: action ? colors.blue : colors.text }]}>{title}</Text>
      {subtitle ? <Text numberOfLines={1} style={[styles.rowSubtitle, { color: colors.muted }]}>{subtitle}</Text> : null}
    </View>
    {Trailing ? <Trailing size={17} color={selected ? colors.blue : colors.muted} /> : null}
  </Pressable>
  return accessory ? <View style={[styles.memberRow, { borderColor: colors.border }]}>{button}{accessory}</View> : button
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  handle: { width: 36, height: 5, borderRadius: radius.round, backgroundColor: '#88888866', marginTop: 8, alignSelf: 'center' },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.md, minHeight: 56, borderBottomWidth: StyleSheet.hairlineWidth },
  heading: { ...typography.title, fontWeight: '700', flex: 1 },
  content: { paddingHorizontal: spacing.md, paddingBottom: spacing.xl },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingVertical: spacing.sm, paddingHorizontal: spacing.xs, gap: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth },
  memberRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  memberButton: { flexGrow: 1, flexShrink: 1, flexBasis: 168, borderBottomWidth: 0 },
  memberActions: { flexDirection: 'row', alignItems: 'center', marginLeft: 'auto' },
  textButton: { minWidth: 44, minHeight: 44, paddingHorizontal: spacing.sm, justifyContent: 'center', alignItems: 'center' },
  rowTitle: { ...typography.label, fontWeight: '600' },
  rowSubtitle: { ...typography.caption, marginTop: 2 },
  count: { ...typography.caption, paddingVertical: spacing.md },
  fieldLabel: { ...typography.label, marginTop: spacing.lg, marginBottom: spacing.xs },
  nameInput: { borderRadius: radius.md, minHeight: 46, paddingHorizontal: spacing.md, ...typography.body },
  input: { flex: 1, minWidth: 0, minHeight: 44, ...typography.body },
  search: { margin: spacing.md, paddingHorizontal: spacing.md, borderRadius: radius.md, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  notice: { flexDirection: 'row', alignItems: 'center', padding: spacing.md },
})
