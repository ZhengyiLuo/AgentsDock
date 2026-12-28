import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ChatWorkspaceController } from './chat-workspace-controller'
import { availableWorkspaceSlot, editWorkspaceDocument, parseWorkspaceSnapshot, workspaceChatIds, type SharedWorkspace, type WorkspaceDocument, type WorkspaceSnapshot } from './chat-workspaces'

const remote: SharedWorkspace = {
  id: 'shared', title: 'Mac', paneCount: 3, threePaneLayout: 'columns',
  panes: { primary: 'a', secondary: null, tertiary: 'c', quaternary: 'retained' },
}
const doc: WorkspaceDocument = { workspaces: [remote] }
const snap = (revision: number, document: WorkspaceDocument): WorkspaceSnapshot => ({ revision, document })

test('shared pane mutations preserve the original desktop document, hidden assignments and order', () => {
  const result = editWorkspaceDocument(doc, { kind: 'add', workspaceId: 'shared', sessionId: 'b' })
  const group = result.workspaces[0]
  assert.deepEqual(workspaceChatIds(group), ['a', 'b', 'c', 'retained'])
  assert.equal(availableWorkspaceSlot(group), false)
  assert.equal(availableWorkspaceSlot(remote), true)
  assert.equal(group.threePaneLayout, 'columns')
  assert.equal(group.paneCount, 3)
  assert.equal(editWorkspaceDocument(result, { kind: 'add', workspaceId: 'shared', sessionId: 'retained' }), result)
  assert.throws(() => editWorkspaceDocument(result, { kind: 'add', workspaceId: 'shared', sessionId: 'fifth' }), /four chats/)
  assert.throws(() => parseWorkspaceSnapshot(snap(0, { workspaces: [remote, remote] })), /invalid/)
  assert.throws(() => parseWorkspaceSnapshot({ revision: '2', document: doc }), /invalid/)
})

class Server {
  current = snap(1, doc)
  listener?: (snapshot: WorkspaceSnapshot) => void
  beforeWrite?: () => void
  loseReceipt = false
  writes = 0
  async workspaceLayout(): Promise<WorkspaceSnapshot | null> { return this.current }
  async saveWorkspaceLayout(revision: number, document: WorkspaceDocument) {
    this.beforeWrite?.()
    if (revision !== this.current.revision) return { snapshot: this.current, conflict: true }
    this.current = snap(revision + 1, document)
    this.writes++
    if (this.loseReceipt) { this.loseReceipt = false; throw new Error('Timed out') }
    return { snapshot: this.current, conflict: false }
  }
  watchWorkspaceLayout(listener: (snapshot: WorkspaceSnapshot) => void) {
    this.listener = listener
    return () => { this.listener = undefined }
  }
}
async function connect(server: Server) {
  const controller = new ChatWorkspaceController(server, () => true)
  controller.start()
  await controller.refresh()
  return controller
}

test('moving a tab swaps occupied panes only and a lost receipt cannot reverse it', async () => {
  const server = new Server()
  const controller = await connect(server)
  server.loseReceipt = true
  await assert.rejects(controller.moveChatBefore('shared', 'c', 'a'), /Timed out/)
  const moved = await controller.moveChatBefore('shared', 'c', 'a')
  assert.deepEqual(moved, { ...remote, panes: { ...remote.panes, primary: 'c', tertiary: 'a' } })
  assert.equal(server.writes, 1)
  assert.deepEqual(workspaceChatIds(remote), ['a', 'c', 'retained'])
  assert.deepEqual(await controller.moveChatBefore('shared', 'a', 'c'), remote)
  controller.stop()
})

test('moving a tab retries a remote rename but rejects stale neighbors or missing chats', async () => {
  const server = new Server()
  const controller = await connect(server)
  const renamed = { ...remote, title: 'Renamed' }
  const other = { ...remote, id: 'other' }
  server.beforeWrite = () => {
    server.beforeWrite = undefined
    server.current = snap(2, { workspaces: [other, renamed] })
  }
  const moved = await controller.moveChatBefore('shared', 'retained', 'c')
  assert.deepEqual(moved, { ...renamed, panes: { ...remote.panes, tertiary: 'retained', quaternary: 'c' } })
  assert.deepEqual(server.current.document.workspaces, [other, moved])
  const inserted = { ...moved, panes: { ...moved.panes, secondary: 'new' } }
  server.beforeWrite = () => {
    server.beforeWrite = undefined
    server.current = snap(4, { workspaces: [other, inserted] })
  }
  await assert.rejects(controller.moveChatBefore('shared', 'retained', 'a'), /workspace changed/)
  await assert.rejects(controller.moveChatBefore('shared', 'new', 'gone'), /workspace changed/)
  assert.equal(server.writes, 1)
  assert.deepEqual(controller.getState().workspaces, [other, inserted])
  controller.stop()
})

test('renaming after a peer edit preserves pane assignments and order, and clearing restores the automatic name', async () => {
  const server = new Server()
  const controller = await connect(server)
  const other = { ...remote, id: 'other' }
  const moved = { ...remote, panes: { secondary: 'c', tertiary: 'b' } }
  server.beforeWrite = () => {
    server.beforeWrite = undefined
    server.current = snap(2, { workspaces: [other, moved] })
  }
  const renamed = await controller.renameWorkspace(remote.id, '  Launch  ')
  assert.deepEqual(renamed, { ...moved, title: 'Launch' })
  assert.deepEqual(server.current.document.workspaces, [other, renamed])
  server.loseReceipt = true
  await assert.rejects(controller.renameWorkspace(remote.id, '   '), /Timed out/)
  assert.equal((await controller.renameWorkspace(remote.id, '')).title, null)
  assert.equal(server.writes, 2)
  await assert.rejects(controller.renameWorkspace('gone', 'Name'), /no longer available/)
  controller.stop()
})

test('lost receipts and simultaneous requests leave one creation and four distinct assignments', async () => {
  const server = new Server()
  const controller = await connect(server)
  server.loseReceipt = true
  await assert.rejects(controller.createWorkspace('Release'), /Timed out/)
  const group = await controller.createWorkspace('Release')
  assert.equal(server.current.document.workspaces.length, 2)
  assert.equal(server.writes, 1)
  await Promise.all(['a', 'b', 'c', 'd'].map(id => controller.addChat(group.id, id)))
  const current = server.current.document.workspaces[1]
  assert.equal(current.paneCount, 4)
  assert.deepEqual(workspaceChatIds(current), ['a', 'b', 'c', 'd'])
  await controller.addChat(group.id, 'a')
  await assert.rejects(controller.addChat(group.id, 'e'), /four chats/)
  assert.equal(server.writes, 5)
  controller.stop()
})

test('concurrent desktop changes retain unrelated workspaces and can take the last slot', async () => {
  const server = new Server()
  const controller = await connect(server)
  server.beforeWrite = () => {
    server.beforeWrite = undefined
    server.current = snap(2, { workspaces: [{ ...remote, title: 'Renamed on Mac' }, { ...remote, id: 'other' }] })
  }
  await controller.addChat('shared', 'last')
  assert.equal(server.current.document.workspaces[0].title, 'Renamed on Mac')
  assert.equal(server.current.document.workspaces[1].id, 'other')
  server.listener?.(snap(1, doc))
  assert.equal(controller.getState().workspaces.length, 2)
  server.beforeWrite = () => {
    server.beforeWrite = undefined
    server.current = snap(4, { workspaces: server.current.document.workspaces.map(workspace => ({
      ...workspace, panes: { ...workspace.panes, secondary: 'desktop-won' },
    })) })
  }
  await assert.rejects(controller.addChat('other', 'mobile'), /four chats/)
  assert.equal(server.current.document.workspaces[1].panes.secondary, 'desktop-won')
  const oldFeed = server.listener
  controller.stop()
  oldFeed?.(snap(8, { workspaces: [] }))
  assert.equal(controller.getState().workspaces.length, 2)
  assert.equal(server.listener, undefined)
})

test('removal follows the chat across a desktop pane move and preserves other memberships and geometry', async () => {
  const server = new Server()
  const controller = await connect(server)
  const other = { ...remote, id: 'other' }
  const moved = { ...remote, title: 'Renamed', panes: { primary: 'replacement', tertiary: 'c', quaternary: 'a' } }
  server.beforeWrite = () => {
    server.beforeWrite = undefined
    server.current = snap(2, { workspaces: [other, moved] })
  }
  const removed = await controller.removeChat('shared', 'a')
  assert.deepEqual(removed, { ...moved, panes: { ...moved.panes, quaternary: null } })
  assert.deepEqual(server.current.document.workspaces, [other, removed])
  assert.equal(server.writes, 1)
  await controller.removeChat('shared', 'a')
  assert.equal(server.writes, 1)
  controller.stop()
})

test('removing the last chat clears duplicate assignments and retries a lost receipt without a second edit', async () => {
  const server = new Server()
  const duplicate = { ...remote, panes: { primary: 'a', quaternary: 'a' } }
  server.current = snap(1, { workspaces: [duplicate] })
  const controller = await connect(server)
  server.loseReceipt = true
  await assert.rejects(controller.removeChat('shared', 'a'), /Timed out/)
  const empty = await controller.removeChat('shared', 'a')
  assert.deepEqual(empty, { ...duplicate, panes: { primary: null, quaternary: null } })
  assert.deepEqual(server.current.document.workspaces, [empty])
  assert.deepEqual(workspaceChatIds(empty), [])
  assert.equal(server.writes, 1)
  const filled = await controller.addChat('shared', 'b')
  assert.deepEqual(filled.panes, { primary: 'b', quaternary: null })
  controller.stop()
})

test('late responses after changing profile cannot publish or navigate into the new server', async () => {
  const server = new Server()
  let current = true
  const controller = new ChatWorkspaceController(server, () => current)
  controller.start()
  await controller.refresh()
  server.beforeWrite = () => { current = false }
  await assert.rejects(controller.addChat('shared', 'late'), /Reconnect/)
  assert.deepEqual(controller.getState().workspaces, [remote])
  controller.stop()
})

test('404 leaves workspace controls unsupported and a later refresh can discover an upgraded server', async () => {
  const server = new Server()
  server.workspaceLayout = async () => null
  const controller = await connect(server)
  assert.equal(controller.getState().status, 'unsupported')
  assert.equal(server.listener, undefined)
  server.workspaceLayout = async () => snap(0, { workspaces: [] })
  await controller.refresh()
  assert.equal(controller.getState().status, 'ready')
  assert.equal(typeof server.listener, 'function')
  controller.stop()
})
