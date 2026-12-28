import assert from 'node:assert/strict'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, create } from 'react-test-renderer'
import { Info } from 'lucide-react-native'
import { Modal, StyleSheet } from './component-mocks/react-native'
import { createWorkspaceDropdown, WorkspaceDropdownContext } from '../src/components/ChatWorkspaceMenu'
import { ChatWorkspaceSheet } from '../src/components/ChatWorkspaceSheet'
import { useChatWorkspaceNavigation } from '../src/components/ChatWorkspaceNavigation'
import { ChatNavigationShortcuts } from '../src/components/ChatNavigationShortcuts'
import { type WorkspaceSnapshot } from '../src/lib/chat-workspaces'
import { resetComponentStore, setTestClient, useAppStore } from './component-mocks/app-store'
import type { Session } from '../src/types'

const remembered = new Map<string, string>()
let choiceRead: Promise<string | null> | undefined
let lastChatRead: Promise<string | null> | undefined
AsyncStorage.setItem = async (key, value) => { remembered.set(key, value) }
AsyncStorage.getItem = async key => {
  if (key.startsWith('agentsdock:workspace-for-chat:') && choiceRead) return choiceRead
  if (key.startsWith('agentsdock:workspace-last-chat:') && lastChatRead) return lastChatRead
  return remembered.get(key) ?? null
}
let receiveLayout!: (value: WorkspaceSnapshot) => void
let loadGate: Promise<void> | undefined
let saveGate: Promise<void> | null = null
let saves = 0
let snapshot: WorkspaceSnapshot = { revision: 0, document: { workspaces: [] } }
const sessions = ['A', 'B', 'C', 'D', 'E', 'F'].map(id => ({ id, title: 'Chat ' + id, backend: 'codex' })) as Session[]
resetComponentStore({ sessions, profiles: [], selectSession: async id => { useAppStore.setState({ selectedSessionId: id }) } })
setTestClient({
  watchWorkspaceLayout: onChange => { receiveLayout = onChange; return () => {} },
  workspaceLayout: async () => { await loadGate; return snapshot },
  saveWorkspaceLayout: async (revision, document) => {
    saves++
    if (saveGate) await saveGate
    assert.equal(revision, snapshot.revision)
    snapshot = { revision: revision + 1, document }
    return { snapshot, conflict: false }
  },
})

let nav!: ReturnType<typeof useChatWorkspaceNavigation>
let chatOpens = 0
let shortcutOpens = 0
const dropdown = createWorkspaceDropdown()
function Host() {
  nav = useChatWorkspaceNavigation(() => { chatOpens++ })
  return <WorkspaceDropdownContext.Provider value={dropdown}>
    {nav.page ? <ChatWorkspaceSheet navigation={nav} page={nav.page} />
      : <ChatNavigationShortcuts navigation={nav} onOpen={() => { shortcutOpens++ }} />}
  </WorkspaceDropdownContext.Provider>
}
let tree!: ReturnType<typeof create>
await act(async () => { tree = create(<Host />) })
const host = (id: string) => tree.root.find(node => typeof node.type === 'string' && node.props.testID === id)
const press = (id: string) => act(async () => { const node = host(id); assert.notEqual(node.props.disabled, true, id); node.props.onPress() })
try {
  await act(async () => nav.setPage({ kind: 'list' }))
  await press('workspaces-new')
  assert.equal(host('workspace-create').props.disabled, true)
  await act(async () => host('workspace-name-input').props.onChangeText(' Ship '))
  await press('workspace-create')
  const group = snapshot.document.workspaces[0]
  assert.equal(group.title, 'Ship')
  assert.equal(nav.page?.kind, 'members')
  assert.equal(nav.page && 'id' in nav.page && nav.page.id, group.id)
  for (const session of sessions.slice(0, 4)) {
    await press('workspace-add-chat')
    if (session.id === 'B') {
      assert.equal(host('workspace-candidate-A').props.disabled, true)
      await act(async () => host('workspace-picker-search').props.onChangeText('Chat B'))
      assert.throws(() => host('workspace-candidate-E'))
    }
    await press('workspace-candidate-' + session.id)
    assert.equal(nav.page?.kind, 'members')
  }
  assert.equal(host('workspace-add-chat').props.disabled, true)
  assert.equal(snapshot.revision, 5)
  await press('workspace-member-B')
  assert.equal(nav.page, null)
  assert.equal(nav.index, 1)
  await act(async () => nav.setPage({ kind: 'members', id: group.id, fromChat: 'B' }))
  assert.equal(host('workspace-move-up-A').props.disabled, true)
  assert.equal(host('workspace-move-down-D').props.disabled, true)
  for (const direction of ['up', 'down']) {
    const button = host('workspace-move-' + direction + '-B')
    assert.equal(button.props.accessibilityLabel, 'Move ' + direction + ', Chat B')
    const style = StyleSheet.flatten(button.props.style({ pressed: false }))
    assert.ok(style.width >= 44 && style.height >= 44)
  }
  let finishMove!: () => void
  saveGate = new Promise(resolve => { finishMove = resolve })
  const beforeMove = saves
  await act(async () => {
    const move = host('workspace-move-up-B').props.onPress
    move()
    move()
  })
  assert.equal(saves, beforeMove + 1)
  assert.equal(host('workspace-move-down-C').props.disabled, true)
  assert.equal(host('workspace-remove-A').props.disabled, true)
  await act(async () => finishMove())
  saveGate = null
  assert.equal(nav.page?.kind, 'members')
  assert.deepEqual(nav.members, ['B', 'A', 'C', 'D'])
  assert.equal(nav.index, 0)
  assert.equal(host('workspace-move-up-B').props.disabled, true)
  await press('workspace-move-down-B')
  assert.equal(nav.page?.kind, 'members')
  assert.deepEqual(nav.members, ['A', 'B', 'C', 'D'])
  assert.equal(nav.index, 1)
  assert.equal(useAppStore.getState().selectedSessionId, 'B')
  assert.equal(chatOpens, 1, 'moving the selected chat must never navigate or reset its timeline')
  await press('workspace-sheet-close')
  const synced = JSON.stringify(snapshot)
  await act(async () => nav.step(1))
  assert.equal(useAppStore.getState().selectedSessionId, 'C')
  await act(async () => nav.step(-1))
  assert.equal(useAppStore.getState().selectedSessionId, 'B')
  assert.equal(JSON.stringify(snapshot), synced, 'changing focus must leave the shared layout alone')
  assert.equal(chatOpens, 3)
  await act(async () => useAppStore.setState({ selectedSessionId: 'E' }))
  assert.equal(nav.active, undefined, 'an unassigned chat stays ungrouped')
  await act(async () => useAppStore.setState({ selectedSessionId: 'B' }))
  assert.equal(nav.active?.id, group.id, 'a selected chat automatically gets its workspace')
  assert.equal(nav.index, 1)
  assert.equal(chatOpens, 3, 'resolving membership does not navigate or reopen a chat')
  await act(async () => nav.setPage({ kind: 'for-chat', sessionId: 'B' }))
  const beforeOpen = snapshot.revision
  await press('workspace-for-chat-' + group.id)
  assert.equal(nav.active?.id, group.id)
  assert.equal(nav.index, 1)
  assert.equal(snapshot.revision, beforeOpen, 'opening an existing membership must not write')
  await act(async () => { useAppStore.setState({ selectedSessionId: 'E' }); nav.setPage({ kind: 'for-chat', sessionId: 'E' }) })
  assert.equal(host('workspace-for-chat-' + group.id).props.disabled, true, 'full group cannot accept current chat')
  await press('workspaces-new')
  await act(async () => host('workspace-name-input').props.onChangeText('Research'))
  await press('workspace-create')
  const created = snapshot.document.workspaces[1]
  assert.equal(created.panes.primary, 'E')
  assert.equal(snapshot.revision, beforeOpen + 1, 'create with current chat is a single server edit')
  assert.equal(nav.active?.id, created.id)
  await act(async () => { useAppStore.setState({ selectedSessionId: 'B' }); nav.setPage({ kind: 'for-chat', sessionId: 'B' }) })
  await press('workspace-for-chat-' + created.id)
  assert.equal(snapshot.document.workspaces[1].panes.secondary, 'B')
  assert.equal(nav.active?.id, created.id)
  assert.equal(nav.index, 1)
  await act(async () => { nav.setPage({ kind: 'for-chat', sessionId: 'B' }) })
  await press('workspaces-new')
  await act(async () => host('workspace-name-input').props.onChangeText('Later'))
  let finishSave!: () => void
  saveGate = new Promise(resolve => { finishSave = resolve })
  const beforeDoubleTap = saves
  await act(async () => { host('workspace-create').props.onPress(); host('workspace-create').props.onPress() })
  assert.equal(saves, beforeDoubleTap + 1)
  await act(async () => { useAppStore.setState({ selectedSessionId: 'D' }); finishSave() })
  assert.equal(nav.page, null)
  assert.equal(useAppStore.getState().selectedSessionId, 'D')
  await act(async () => useAppStore.setState({ selectedSessionId: 'B' }))
  assert.equal(nav.page, null, 'revisiting a chat must not reopen its abandoned workspace form')
  assert.equal(nav.active?.id, group.id, 'shared chat stays in the workspace of the previous chat')
  const research = snapshot.document.workspaces.find(item => item.id === created.id)!
  const ship = snapshot.document.workspaces.find(item => item.id === group.id)!
  await act(async () => nav.openMember(research, 'B'))
  await act(async () => useAppStore.setState({ selectedSessionId: 'F' }))
  assert.equal(nav.active, undefined)
  await act(async () => useAppStore.setState({ selectedSessionId: 'B' }))
  assert.equal(nav.active?.id, created.id, 'the last chosen membership is restored after visiting an ungrouped chat')
  const previousSaves = saves
  const previousOpens = chatOpens

  // Restore the server catalog and the device preference independently.
  await act(async () => tree.unmount())
  let finishLoad!: () => void
  let finishChoice!: (value: string | null) => void
  loadGate = new Promise(resolve => { finishLoad = resolve })
  choiceRead = new Promise(resolve => { finishChoice = resolve })
  await act(async () => { tree = create(<Host />) })
  assert.equal(nav.active, undefined)
  await act(async () => finishLoad())
  assert.equal(nav.active?.id, group.id, 'display tabs from the first group while the stored preference is pending')
  assert.equal(nav.index, 1)
  const preferenceKey = 'agentsdock:workspace-for-chat:' + JSON.stringify(['profile-a', null, 'B'])
  assert.equal(remembered.get(preferenceKey), created.id, 'a provisional group cannot overwrite the previous choice')
  await act(async () => finishChoice(created.id))
  choiceRead = undefined
  assert.equal(nav.active?.id, created.id)
  assert.equal(nav.index, 1)
  assert.equal(chatOpens, previousOpens)
  assert.equal(saves, previousSaves)

  await act(async () => useAppStore.setState({ activeProfileId: 'profile-b', profileGeneration: 2 }))
  assert.equal(nav.active?.id, group.id, 'another server cannot reuse the device choice of the same chat ID')
  await act(async () => tree.unmount())
  choiceRead = new Promise(resolve => { finishChoice = resolve })
  await act(async () => { tree = create(<Host />) })
  assert.equal(nav.active?.id, group.id)
  await act(async () => nav.openMember(research, 'B'))
  await act(async () => finishChoice(group.id))
  choiceRead = undefined
  assert.equal(nav.active?.id, created.id, 'explicit selection wins over a stale device read')
  const selectedBeforePeerEdit = useAppStore.getState().selectedSessionId
  const move = async (workspaces: WorkspaceSnapshot['document']['workspaces']) => act(async () => {
    snapshot = { revision: snapshot.revision + 1, document: { workspaces } }
    receiveLayout(snapshot)
  })
  await move([research, ship])
  assert.equal(nav.active?.id, created.id, 'reordering workspaces retains the chosen membership')
  await move([ship])
  assert.equal(nav.active?.id, group.id, 'a peer removing the active group moves the chat into its other group')
  await move([])
  assert.equal(nav.active, undefined)
  assert.equal(useAppStore.getState().selectedSessionId, selectedBeforePeerEdit, 'membership updates never change the chat')
  assert.equal(saves, previousSaves, 'ordinary navigation and peer updates send no shared-layout writes')

  const empty = { ...ship, id: 'empty', title: 'Empty', panes: {} }
  const missing = { ...ship, id: 'missing', title: 'Missing', panes: { primary: 'gone' } }
  const unnamed = { ...ship, id: 'unnamed', title: ' ', panes: { primary: 'A' } }
  const main = { ...ship, id: 'workspace-main', title: null, panes: { primary: 'C' } }
  const anotherUnnamed = { ...ship, id: 'another-unnamed', title: null, panes: { primary: 'D' } }
  const secondaryOnly = { ...ship, id: 'secondary-only', title: null, panes: { secondary: 'C' } }
  const numbered = { ...ship, id: 'numbered', title: 'Workspace 4', panes: { primary: 'A' } }
  const groups = [ship, research, empty, missing, unnamed, main, anotherUnnamed, secondaryOnly, numbered]
  await move(groups)
  await act(async () => nav.openMember(ship, 'D'))
  await act(async () => nav.openMember(research, 'E'))
  await act(async () => nav.setPage({ kind: 'switcher' }))
  const destinations = [ship, research, unnamed, main, anotherUnnamed, secondaryOnly, numbered]
  const names = ['Ship', 'Research', 'Chat A', 'Default workspace', 'Chat D', 'Workspace', 'Workspace 4']
  assert.deepEqual(destinations.map(item => host('workspace-switch-' + item.id).props.accessibilityLabel), names)
  assert.equal(host('workspace-switch-' + research.id).props.accessibilityState.selected, true)
  assert.equal(host('workspace-switch-' + ship.id).props.accessibilityState.selected, false)
  assert.throws(() => host('workspace-switch-empty'))
  assert.throws(() => host('workspace-switch-missing'))
  assert.equal(host('workspace-switch-unnamed').props.disabled, false)
  for (const absent of ['workspace-member-E', 'workspace-member-D', 'workspaces-new', 'workspace-add-chat', 'workspace-chat-options', 'workspace-sheet-back']) {
    assert.throws(() => host(absent), absent)
  }
  const renderedLabels = tree.root.findAll(node => node.type === 'Text').map(node => node.children.join(''))
  assert.deepEqual(renderedLabels, ['Switch workspace', ...names])
  await move([...groups].reverse())
  assert.equal(host('workspace-switch-unnamed').props.accessibilityLabel, 'Chat A')
  await press('workspace-switch-unnamed')
  assert.equal(nav.activeName, 'Chat A')
  await act(async () => useAppStore.setState({ sessions: sessions.map(item => item.id === 'A' ? { ...item, title: 'Renamed A' } : item) }))
  assert.equal(nav.activeName, 'Renamed A')
  await act(async () => nav.setPage({ kind: 'for-chat', sessionId: 'A' }))
  assert.match(host('workspace-for-chat-unnamed').props.accessibilityLabel, /^Renamed A,/)
  assert.ok(host('workspace-for-chat-empty'), 'empty workspace remains available to add a chat')
  await press('workspace-sheet-close')
  await act(async () => nav.setPage({ kind: 'list' }))
  assert.match(host('workspace-row-unnamed').props.accessibilityLabel, /^Renamed A,/)
  await press('workspace-row-empty')
  assert.ok(host('workspace-add-chat'), 'empty workspace remains manageable')
  const beforeRename = snapshot.revision
  await press('workspace-rename')
  assert.equal(host('workspace-name-input').props.value, 'Empty')
  assert.equal(host('workspace-rename-save').props.disabled, true)
  await act(async () => host('workspace-name-input').props.onChangeText('Discard me'))
  await press('workspace-sheet-back')
  assert.equal(snapshot.revision, beforeRename)
  await press('workspace-sheet-close')
  await act(async () => nav.setPage({ kind: 'members', id: anotherUnnamed.id }))
  assert.ok(tree.root.find(node => node.type === 'Text' && node.props.accessibilityRole === 'header' && node.children[0] === 'Chat D'))
  await press('workspace-sheet-close')
  await act(async () => nav.openMember(research, 'E'))
  await act(async () => nav.setPage({ kind: 'switcher' }))
  const beforeSame = chatOpens
  await press('workspace-switch-' + research.id)
  assert.equal(nav.page, null)
  assert.equal(chatOpens, beforeSame, 'choosing the current workspace preserves the open timeline')
  await act(async () => nav.setPage({ kind: 'switcher' }))
  await press('workspace-switch-' + ship.id)
  assert.equal(nav.active?.id, ship.id)
  assert.equal(useAppStore.getState().selectedSessionId, 'D', 'switching restores the last available member')
  assert.equal(nav.page, null)

  await act(async () => useAppStore.setState({ selectedSessionId: 'F' }))
  await act(async () => nav.setPage({ kind: 'for-chat', sessionId: 'F' }))
  await press('workspace-browse-all')
  assert.equal(nav.page?.kind, 'switcher')
  assert.equal(host('workspace-switch-' + ship.id).props.accessibilityState.selected, false)
  await press('workspace-sheet-back')
  assert.deepEqual(nav.page, { kind: 'for-chat', sessionId: 'F' })
  assert.ok(host('workspaces-new'))
  await press('workspace-browse-all')
  await act(async () => useAppStore.setState({ sessions: sessions.filter(item => item.id !== 'D' && item.id !== 'A') }))
  await press('workspace-switch-' + ship.id)
  assert.equal(useAppStore.getState().selectedSessionId, 'B', 'falls back to the first available pane when the remembered chat disappears')
  assert.equal(nav.active?.id, ship.id)

  let finishSwitch!: (value: string | null) => void
  lastChatRead = new Promise(resolve => { finishSwitch = resolve })
  await act(async () => nav.setPage({ kind: 'switcher' }))
  await press('workspace-switch-' + research.id)
  await move(groups.map(item => item.id === research.id ? { ...item, panes: {} } : item))
  await act(async () => finishSwitch('E'))
  lastChatRead = undefined
  assert.equal(nav.page?.kind, 'switcher', 'a workspace emptied during selection does not open its membership manager')
  assert.throws(() => host('workspace-switch-' + research.id))
  assert.equal(useAppStore.getState().selectedSessionId, 'B')
  await move([empty, missing])
  assert.ok(tree.root.find(node => node.type === 'Text' && node.children[0] === 'No workspaces with available chats'))
  assert.equal(saves, previousSaves, 'switching workspaces never changes the shared layout')
  const solo = { ...ship, id: 'solo', title: 'Solo', panes: { primary: 'B', secondary: 'missing' } }
  await move([solo, research])
  await act(async () => nav.openMember(solo, 'B'))
  let detailOpens = 0
  const unpublish = dropdown.publish('solo/B', [{ id: 'details', title: 'Chat details', icon: Info, run: () => detailOpens++ }], () => true)
  await act(async () => nav.setPage({ kind: 'switcher', fromChat: 'B' }))
  assert.ok(host('workspace-action-details'))
  await press('workspace-action-details')
  const modal = tree.root.findByType(Modal)
  assert.equal(modal.props.visible, false)
  assert.equal(detailOpens, 0, 'a second iOS sheet waits until the workspace sheet has dismissed')
  await act(async () => modal.props.onDismiss())
  assert.equal(nav.page, null)
  assert.equal(detailOpens, 1)
  await act(async () => nav.setPage({ kind: 'switcher', fromChat: 'B' }))
  await press('workspace-manage-chats')
  assert.equal(host('workspace-member-missing').props.disabled, true)
  await press('workspace-rename')
  await act(async () => host('workspace-name-input').props.onChangeText('  Release notes  '))
  const beforeRenameSave = saves
  await act(async () => {
    host('workspace-rename-save').props.onPress()
    host('workspace-name-input').props.onSubmitEditing()
  })
  assert.equal(saves, beforeRenameSave + 1)
  assert.equal(nav.page?.kind, 'members')
  assert.equal(nav.activeName, 'Release notes')
  assert.equal(useAppStore.getState().selectedSessionId, 'B')
  await press('workspace-sheet-back')
  assert.equal(host('workspace-switch-solo').props.accessibilityLabel, 'Release notes')
  await press('workspace-manage-chats')
  await press('workspace-rename')
  await act(async () => host('workspace-name-input').props.onChangeText(' '))
  await press('workspace-rename-save')
  assert.equal(nav.activeName, 'Chat B')
  await press('workspace-rename')
  assert.equal(host('workspace-name-input').props.value, '')
  assert.equal(host('workspace-name-input').props.placeholder, 'Chat B')
  assert.equal(host('workspace-rename-save').props.disabled, true)
  await press('workspace-sheet-back')
  assert.equal(host('workspace-remove-missing').props.disabled, false)
  await press('workspace-remove-missing')
  assert.throws(() => host('workspace-member-missing'))
  assert.throws(() => host('workspace-move-up-B'), 'single member has no move controls')
  assert.ok(host('workspace-remove-B'))
  await press('workspace-sheet-back')
  assert.equal(nav.page?.kind, 'switcher')
  await press('workspace-manage-chats')
  const prior = saves
  await act(async () => {
    const remove = host('workspace-remove-B')
    assert.equal(remove.props.accessibilityLabel, 'Remove Chat B from workspace')
    remove.props.onPress()
    remove.props.onPress()
  })
  assert.equal(saves, prior + 1)
  assert.equal(nav.page?.kind, 'members')
  assert.equal(nav.active?.id, research.id, 'removal preserves the open chat in its other workspace')
  assert.equal(useAppStore.getState().selectedSessionId, 'B')
  assert.ok(host('workspace-add-chat'))
  await press('workspace-add-chat')
  await press('workspace-candidate-B')
  assert.ok(host('workspace-remove-B'))
  await act(async () => useAppStore.setState({ selectedSessionId: 'F' }))
  assert.equal(nav.page, null, 'an externally selected chat dismisses management for the prior chat')
  unpublish()

  const keyboardSaves = saves
  await act(async () => useAppStore.setState({ sessions }))
  const keyboardGroups = [
    { ...ship, panes: { primary: 'A', secondary: 'unavailable', tertiary: 'C' } },
    empty, missing, { ...research, panes: { primary: 'D', secondary: 'E' } },
  ]
  await move(keyboardGroups)
  const keys = () => tree.root.find(node => node.type === 'ChatNavigationKeys')
  const invoke = (name: string) => act(async () => keys().props.onCommand(name))
  const selected = () => useAppStore.getState().selectedSessionId
  assert.deepEqual(Object.keys(keys().props.labels), ['switchChat'])
  await invoke('switchChat')
  await act(async () => tree.root.find(node => node.type === 'ChatSwitcherKeys').props.onCommand('escape'))
  assert.throws(() => host('chat-switcher-input'))
  assert.equal(shortcutOpens, 0)
  assert.equal(selected(), 'F')
  await invoke('switchChat')
  await press('chat-switcher-row-A')
  assert.equal(selected(), 'A')
  assert.equal(nav.active?.id, ship.id)
  assert.ok(keys().props.labels.nextChat && keys().props.labels.nextWorkspace)
  await invoke('nextChat')
  assert.equal(selected(), 'C', 'skip missing chats')
  await invoke('nextChat')
  assert.equal(selected(), 'C', 'do not wrap chat positions')
  assert.equal(shortcutOpens, 2)
  await invoke('previousChat')
  assert.equal(selected(), 'A')
  await invoke('previousWorkspace')
  assert.equal(nav.active?.id, research.id, 'wrap in catalog order')
  await invoke(selected() === 'D' ? 'nextChat' : 'previousChat')
  const rememberedChat = selected()
  await invoke('nextWorkspace')
  assert.equal(selected(), 'A', 'restore the last chat in the destination workspace')
  await invoke('nextWorkspace')
  assert.equal(selected(), rememberedChat, 'skip empty and unavailable workspaces')
  let resolveLastChat!: (id: string) => void
  lastChatRead = new Promise(resolve => { resolveLastChat = resolve })
  await invoke('previousWorkspace')
  await invoke('switchChat')
  await act(async () => resolveLastChat('C'))
  assert.equal(selected(), rememberedChat, 'a delayed workspace read must not override opening the picker')
  await press('chat-switcher-close')
  lastChatRead = undefined
  const previousCommand = keys().props.onCommand
  await act(async () => useAppStore.setState({ profileGeneration: 3 }))
  await act(async () => previousCommand('switchChat'))
  assert.throws(() => host('chat-switcher-input'), 'ignore a shortcut from an old connection')
  assert.equal(saves, keyboardSaves, 'shortcuts never edit shared workspace membership')
} finally { await act(async () => tree.unmount()) }
console.log('Workspace creation, duplicate/capacity limits, member navigation and local focus passed.')
