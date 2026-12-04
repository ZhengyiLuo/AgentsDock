import assert from 'node:assert/strict'
import { act, create } from 'react-test-renderer'
import { ChatWorkspaceSheet } from '../src/components/ChatWorkspaceSheet'
import { useChatWorkspaceNavigation } from '../src/components/ChatWorkspaceNavigation'
import { type WorkspaceSnapshot } from '../src/lib/chat-workspaces'
import { resetComponentStore, setTestClient, useAppStore } from './component-mocks/app-store'
import type { Session } from '../src/types'

let saveGate: Promise<void> | null = null
let saves = 0
let snapshot: WorkspaceSnapshot = { revision: 0, document: { workspaces: [] } }
const sessions = ['A', 'B', 'C', 'D', 'E'].map(id => ({ id, title: 'Chat ' + id, backend: 'codex' })) as Session[]
resetComponentStore({ sessions, profiles: [], selectSession: async id => { useAppStore.setState({ selectedSessionId: id }) } })
setTestClient({
  watchWorkspaceLayout: () => () => {},
  workspaceLayout: async () => snapshot,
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
function Host() {
  nav = useChatWorkspaceNavigation(() => { chatOpens++ })
  return nav.page ? <ChatWorkspaceSheet navigation={nav} page={nav.page} /> : null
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
  assert.deepEqual(nav.page, { kind: 'members', id: group.id })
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
  const synced = JSON.stringify(snapshot)
  await act(async () => nav.step(1))
  assert.equal(useAppStore.getState().selectedSessionId, 'C')
  await act(async () => nav.step(-1))
  assert.equal(useAppStore.getState().selectedSessionId, 'B')
  assert.equal(JSON.stringify(snapshot), synced, 'changing focus must leave the shared layout alone')
  assert.equal(chatOpens, 3)
  await act(async () => nav.leaveWorkspace())
  assert.equal(nav.active, undefined)
  await act(async () => nav.setPage({ kind: 'for-chat', sessionId: 'B' }))
  const beforeOpen = snapshot.revision
  await press('workspace-for-chat-' + group.id)
  assert.equal(nav.active?.id, group.id)
  assert.equal(nav.index, 1)
  assert.equal(snapshot.revision, beforeOpen, 'opening an existing membership must not write')
  await act(async () => { nav.leaveWorkspace(); useAppStore.setState({ selectedSessionId: 'E' }); nav.setPage({ kind: 'for-chat', sessionId: 'E' }) })
  assert.equal(host('workspace-for-chat-' + group.id).props.disabled, true, 'full group cannot accept current chat')
  await press('workspaces-new')
  await act(async () => host('workspace-name-input').props.onChangeText('Research'))
  await press('workspace-create')
  const created = snapshot.document.workspaces[1]
  assert.equal(created.panes.primary, 'E')
  assert.equal(snapshot.revision, beforeOpen + 1, 'create with current chat is a single server edit')
  assert.equal(nav.active?.id, created.id)
  await act(async () => { nav.leaveWorkspace(); useAppStore.setState({ selectedSessionId: 'B' }); nav.setPage({ kind: 'for-chat', sessionId: 'B' }) })
  await press('workspace-for-chat-' + created.id)
  assert.equal(snapshot.document.workspaces[1].panes.secondary, 'B')
  assert.equal(nav.active?.id, created.id)
  assert.equal(nav.index, 1)
  await act(async () => { nav.leaveWorkspace(); nav.setPage({ kind: 'for-chat', sessionId: 'B' }) })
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
} finally { await act(async () => tree.unmount()) }
console.log('Workspace creation, duplicate/capacity limits, member navigation and local focus passed.')
