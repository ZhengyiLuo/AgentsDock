import assert from 'node:assert/strict'
import { AppState } from 'react-native'
import { AgentServerClient } from '../api/AgentServerClient'
import { createStoredServerProfile } from '../lib/server-profiles'
import { loadCachedSessions, loadWorkspacePreferences, saveCachedSessions, saveProfileSettings, saveProfileToken, saveWorkspacePreferences } from '../storage/cache'
import { useAppStore } from './useAppStore'
import type { Session } from '../types'

const first: Session = { id: 'first', title: 'First chat', backend: 'codex' }
const last: Session = { id: 'last', title: 'Previous chat', backend: 'claude' }
const created: Session = { id: 'new', title: 'New chat', backend: 'codex' }
const profiles = ['launch', 'legacy', 'recover', 'manual', 'fresh'].map(id =>
  createStoredServerProfile({ serverURL: `https://${id}.example`, serverIdentity: `server-${id}` }, id))
const state = useAppStore.getState
const original = { fetch: globalThis.fetch, interval: globalThis.setInterval, stream: AgentServerClient.prototype.stream }
const app = AppState as typeof AppState & { __emitAppState(value: string): void }
const details: string[] = []
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
const list = () => json({ sessions: [first, last] })
let reply: () => Promise<Response> = async () => list()

function holdList() {
  let signal!: () => void
  let release!: (response: Response) => void
  const requested = new Promise<void>(resolve => { signal = resolve })
  const response = new Promise<Response>(resolve => { release = resolve })
  reply = () => { signal(); return response }
  return { requested, release }
}

function checkRoute(selected: string | null, open: boolean, pending: string | null = null) {
  const { selectedSessionId, mobileChatOpen, pendingRestoreId } = state()
  assert.deepEqual({ selectedSessionId, mobileChatOpen, pendingRestoreId }, {
    selectedSessionId: selected, mobileChatOpen: open, pendingRestoreId: pending,
  }, `Wrong destination on ${state().activeProfileId}`)
}

try {
  await saveProfileSettings({ schemaVersion: 2, activeProfileId: 'launch', profiles, fontScale: 1 })
  for (const profile of profiles) {
    const namespace = profile.serverIdentity!
    await saveProfileToken(profile.id, profile.credentialVersion, 'fixture-token')
    await saveCachedSessions(namespace, profile.id === 'legacy' ? [first, last] : [first])
    if (profile.id !== 'fresh') {
      await saveWorkspacePreferences(namespace, {
        selectedSessionId: last.id, folderOrder: [], collapsedFolders: [], drafts: {},
        ...(profile.id === 'legacy' ? {} : { chatOpen: true }),
      })
    }
  }
  globalThis.setInterval = (() => 1) as unknown as typeof setInterval
  AgentServerClient.prototype.stream = (_id, _after, _event, onState) => {
    onState(true)
    return () => {}
  }
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const id = url.hostname.split('.')[0]
    if (url.pathname === '/api/health') return json({ ok: true, server_identity: `server-${id}`, api_contract_version: 9, active_sessions: [] })
    if (url.pathname === '/api/sessions') return init?.method === 'POST' ? json({ session: created }) : reply()
    if (url.pathname === '/api/jobs') return json({ jobs: [] })
    if (url.pathname === '/api/runtime/catalog') return json({ backends: {} })
    const session = [first, last, created].find(chat => url.pathname === `/api/sessions/${chat.id}`)
    if (session) {
      details.push(`${id}/${session.id}`)
      return json({ session, events: [], queued_turns: [], latest_seq: 0, event_count: 0 })
    }
    if (url.pathname.endsWith('/files')) return json({ files: [], total: 0, offset: 0, limit: 60, has_more: false })
    return json({ detail: 'Unexpected request' }, 404)
  }

  // A new chat can already be saved even though the cached session list predates it.
  const cold = holdList()
  const initializing = state().initialize()
  await cold.requested
  checkRoute(null, false, last.id)
  assert.deepEqual(details, [], 'do not load another chat while resolving the saved ID')
  cold.release(list())
  await initializing
  checkRoute(last.id, true)
  assert.deepEqual(details, ['launch/last'])

  // Back retains the selected chat for New Chat defaults but leaves the list visible.
  state().setMobileChatOpen(false)
  checkRoute(last.id, false)
  reply = async () => list()
  await state().switchServerProfile('legacy')
  checkRoute(last.id, true)
  await state().reconnect()
  assert.equal((await loadWorkspacePreferences('server-launch')).chatOpen, false)
  await state().switchServerProfile('launch')
  await state().reconnect()
  checkRoute(last.id, false)
  state().setMobileChatOpen(true)
  checkRoute(last.id, true)

  // A failed list must not replace the desired chat when background saving runs.
  reply = async () => json({ detail: 'Temporarily unavailable' }, 503)
  await state().switchServerProfile('recover')
  await state().reconnect()
  checkRoute(null, false, last.id)
  assert.equal((await loadWorkspacePreferences('server-launch')).chatOpen, true)
  app.__emitAppState('background')
  const saved = await loadWorkspacePreferences('server-recover')
  assert.equal(saved.selectedSessionId, last.id)
  assert.equal(saved.chatOpen, true)
  const retry = holdList()
  app.__emitAppState('active')
  await retry.requested
  const refreshing = state().refreshSessions()
  retry.release(list())
  await refreshing
  checkRoute(last.id, true)

  // A row tapped while the list is in flight takes precedence over restoration.
  const late = holdList()
  await state().switchServerProfile('manual')
  await late.requested
  const reconnecting = state().reconnect()
  checkRoute(null, false, last.id)
  await state().selectSession(first.id)
  state().setMobileChatOpen(true)
  checkRoute(first.id, true)
  late.release(list())
  await reconnecting
  checkRoute(first.id, true)
  assert.ok(!details.includes('manual/last'))

  reply = async () => list()
  await state().switchServerProfile('fresh')
  await state().reconnect()
  checkRoute(first.id, false)
  await state().switchServerProfile('manual')
  await state().reconnect()
  checkRoute(first.id, true)

  // A stale list cannot roll back a move. Ordering updates must not restore
  // the server's older version of the title or change the current chat.
  const oldOrder = holdList()
  const refreshingOrder = state().refreshSessions()
  await oldOrder.requested
  const fetchBeforeMove = globalThis.fetch
  let orderRequests = 0
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.pathname !== '/api/sessions/last/order') return fetchBeforeMove(input, init)
    orderRequests++
    assert.equal(init?.method, 'POST')
    assert.deepEqual(JSON.parse(String(init?.body)), { target_id: first.id, placement: 'before' })
    return json({ sessions: [{ ...last, sort_order: 1 }, { ...first, title: 'Older title', sort_order: 2 }] })
  }
  await state().reorderSession(last.id, first.id, 'before', state().profileGeneration)
  oldOrder.release(list())
  await refreshingOrder
  checkRoute(first.id, true)
  assert.equal(state().sessions.find(chat => chat.id === first.id)?.title, first.title)
  assert.equal((await loadCachedSessions('server-manual')).find(chat => chat.id === last.id)?.sort_order, 1)
  useAppStore.setState({ activeSessionIds: new Set([first.id, last.id]) })
  await state().reorderSession(last.id, first.id, 'after', state().profileGeneration, 'running')
  assert.deepEqual((await loadWorkspacePreferences('server-manual')).statusChatOrder?.running, [first.id, last.id])
  assert.equal(orderRequests, 1)
  globalThis.fetch = fetchBeforeMove

  // A request started before Create must not wipe the new row or its resume target.
  const oldList = holdList()
  const updating = state().refreshSessions()
  await oldList.requested
  assert.ok(await state().createSession({ title: created.title, backend: created.backend, folder: 'General', cwd: '' }))
  oldList.release(list())
  await updating
  checkRoute(created.id, true)
  assert.ok(state().sessions.some(chat => chat.id === created.id))
  assert.ok((await loadCachedSessions('server-manual')).some(chat => chat.id === created.id))

  // An authoritative list fetched later can confirm that the chat is gone.
  reply = async () => list()
  await state().reconnect()
  checkRoute(first.id, false)
  console.log('Cold chat restore, Back, server isolation, retry and newer selection passed')
} finally {
  app.__emitAppState('background')
  globalThis.fetch = original.fetch
  globalThis.setInterval = original.interval
  AgentServerClient.prototype.stream = original.stream
}
