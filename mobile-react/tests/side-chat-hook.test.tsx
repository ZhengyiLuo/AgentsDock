import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import React, { StrictMode } from 'react'
import { act, create } from 'react-test-renderer'
import { Text } from 'react-native'
import { useSideChat } from '../src/hooks/useSideChat'
import type { SideQuestionInput, SyncedSideChat } from '../src/lib/side-chat'
import { resetComponentStore, setTestClient, useAppStore } from './component-mocks/app-store'
import { AppState } from './component-mocks/react-native'

type Result = ReturnType<typeof useSideChat>
const health = {
  ok: true, server_identity: 'server-a', server_instance_id: 'instance-a',
  capabilities: { side_questions: { available: true, version: 2, native_context: true, sync: true,
    backends: ['codex', 'claude'] as Array<'codex' | 'claude'>, max_question_chars: 4096 } },
}
const document = (revision = 1, session = 'chat-a', side = 'side-a'): SyncedSideChat => ({
  session_id: session, side_chat_id: side, revision, last_request_id: null, exchanges: [],
})
const deleteCapabilities = { ...health, capabilities: { side_questions: { ...health.capabilities.side_questions,
  multiple: true, delete_conversation: true, delete_scope: true, delete_codex_thread: true } } }
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let tree: ReturnType<typeof create> | null = null
let current!: Result
let rendered: Array<{ session: string; revision: number | null; side: string | null }> = []

function Probe({ session = 'chat-a', visible = true }: { session?: string; visible?: boolean }) {
  current = useSideChat(session, visible)
  rendered.push({ session, revision: current.snapshot?.revision ?? null, side: current.snapshot?.side_chat_id ?? null })
  return <Text testID="side-state">{JSON.stringify({ supported: current.supported, available: current.available,
    loading: current.loading, mutating: current.mutating, snapshot: current.snapshot, error: current.error })}</Text>
}

function transport() {
  const observers = new Set<(session: string, revision: number) => void>()
  const calls = { reads: [] as string[], submits: [] as Array<[string, SideQuestionInput]>, stops: [] as string[], clears: [] as string[] }
  const methods = {
    isValidated: true, validationRevision: 1,
    async readSyncedSideChat(session: string) { calls.reads.push(session); return document(1, session) },
    async submitSyncedSideChat(session: string, input: SideQuestionInput): Promise<SyncedSideChat> {
      calls.submits.push([session, input])
      return { ...document(2, session), exchanges: [{ request_id: input.request_id, question: input.question, status: 'running', created_at: 'now', updated_at: 'now' }] }
    },
    async stopSyncedSideChat(session: string, request: string) { calls.stops.push(request); return document(3, session) },
    async clearSyncedSideChat(session: string, side: string) { calls.clears.push(side); return document(4, session, 'side-new') },
    subscribeSideChatChanges(callback: (session: string, revision: number) => void) {
      observers.add(callback)
      return () => { observers.delete(callback) }
    },
  }
  const connection = setTestClient(methods)
  return { calls, observers, methods, connection, emit(session: string, revision: number) {
    for (const callback of observers) callback(session, revision)
  } }
}

const render = async (props: { session?: string; visible?: boolean } = {}) => {
  await act(async () => { tree = create(<Probe {...props} />) })
}

beforeEach(() => {
  rendered = []
  AppState.currentState = 'active'
  resetComponentStore({ activeProfileId: 'profile-a', profileGeneration: 1, connected: true, connecting: false,
    switchingProfileId: null, workspaceAdopting: false, health, selectedSessionId: 'chat-a',
    sessions: [{ id: 'chat-a', backend: 'codex' }, { id: 'chat-b', backend: 'claude' }] as never,
    syncSessionId: 'chat-a', syncStatus: 'live' })
})
afterEach(async () => {
  if (tree) await act(async () => { tree!.unmount() })
  tree = null
  AppState.__emitAppState('active')
})

test('hidden and unsupported views perform no reads, subscriptions, or mutations', async () => {
  const api = transport()
  await render({ visible: false })
  assert.equal(current.supported, true)
  assert.equal(current.available, false)
  await act(async () => { await current.submit('No invisible send'); await current.clear(); await current.stop('any') })
  await act(async () => {
    useAppStore.setState({ health: { ...health, capabilities: {} } })
    tree!.update(<Probe visible />)
  })
  assert.equal(current.supported, false)
  assert.deepEqual(api.calls, { reads: [], submits: [], stops: [], clears: [] })
  assert.equal(api.observers.size, 0)
})

test('remove preserves sibling drafts, user selection and subsequent list state across a stale read', async () => {
  const api = transport()
  const initial = ['one', 'two', 'three', 'four'].map(id => ({ ...document(1, 'chat-a', id), conversation_id: 'tab_' + id }))
  let chats = initial
  const oldRead = deferred<SyncedSideChat[]>(), deleting = deferred<SyncedSideChat[]>()
  let deferRead = false
  const requests: unknown[] = []
  api.connection.listSyncedSideChats = async () => deferRead ? oldRead.promise : chats
  api.connection.readSyncedSideChat = async (_session, id) => chats.find(chat => chat.side_chat_id === id)!
  api.connection.removeSyncedSideChat = async (...args) => { requests.push(args); return deleting.promise }
  useAppStore.setState({ health: deleteCapabilities })
  await render()
  await act(async () => current.select('two'))
  current.drafts.set('two', 'discard on confirmation')
  current.drafts.set('three', 'keep this')
  let refresh!: Promise<void>, remove!: Promise<boolean>
  deferRead = true
  await act(async () => { refresh = current.refresh() })
  await act(async () => { remove = current.remove('two', 'local') })
  assert.equal(current.removingId, 'two')
  assert.equal(await current.remove('two', 'local'), false)
  await act(async () => current.select('four'))
  chats = initial.filter(chat => chat.side_chat_id !== 'two')
  await act(async () => { deleting.resolve(chats); assert.equal(await remove, true) })
  deferRead = false
  await act(async () => { oldRead.resolve(initial); await refresh })
  assert.deepEqual(requests, [['chat-a', 'two', 'local']])
  assert.equal(current.selectedId, 'four')
  assert.deepEqual(current.chats, chats)
  assert.equal(current.drafts.has('two'), false)
  assert.equal(current.drafts.get('three'), 'keep this')
  await act(async () => {
    api.connection.removeSyncedSideChat = async () => [initial[0], initial[2]]
    assert.equal(await current.remove('four', 'local'), true)
  })
  assert.equal(current.selectedId, 'three')
})

test('after a switch to Claude only side chats with saved Codex forks can remove Codex history', async () => {
  const api = transport()
  const first = { ...document(), has_codex_forks: true }
  const liveClaude: SyncedSideChat = { ...document(1, 'chat-a', 'claude-only'), exchanges: [
    { request_id: 'r', question: 'Claude side question', status: 'running', backend: 'claude', created_at: 'now', updated_at: 'now' },
  ] }
  let chats = [first, liveClaude]
  const deletes: string[] = []
  api.connection.listSyncedSideChats = async () => chats
  api.connection.removeSyncedSideChat = async (_session, id, scope) => {
    deletes.push(`${id}/${scope}`)
    chats = chats.filter(chat => chat.side_chat_id !== id)
    return chats
  }
  useAppStore.setState({ health: deleteCapabilities })
  await render()
  await act(async () => useAppStore.setState({ sessions: useAppStore.getState().sessions.map(s => ({ ...s, backend: 'claude' })) }))
  assert.equal(current.removesCodexHistory, true)
  await act(async () => { assert.equal(await current.remove(first.side_chat_id, 'provider'), true) })
  assert.equal(current.selectedId, liveClaude.side_chat_id)
  assert.equal(current.removesCodexHistory, false)
  assert.equal(await current.remove(liveClaude.side_chat_id, 'provider'), false)
  assert.deepEqual(deletes, [`${first.side_chat_id}/provider`])
})

test('a lost scoped acknowledgement rechecks the original ID and leaves a fresh last tab', async () => {
  const api = transport(), first = document(), fresh = document(0, 'chat-a', 'replacement')
  let chats = [first], count = 0
  api.connection.listSyncedSideChats = async () => chats
  api.connection.removeSyncedSideChat = async (_session, id, scope) => {
    assert.equal(id, first.side_chat_id); assert.equal(scope, 'local')
    count++
    chats = [fresh]
    if (count === 1) throw Error('lost acknowledgement')
    return chats
  }
  useAppStore.setState({ health: deleteCapabilities })
  await render()
  current.drafts.set(first.side_chat_id, 'old draft')
  await act(async () => { assert.equal(await current.remove(first.side_chat_id, 'local'), true) })
  assert.equal(count, 2)
  assert.equal(current.selectedId, fresh.side_chat_id)
  assert.equal(current.drafts.size, 0)
  const stale = current.remove
  await act(async () => useAppStore.setState({ health: { ...deleteCapabilities, capabilities: {
    side_questions: { ...deleteCapabilities.capabilities.side_questions, delete_scope: false } } } }))
  assert.equal(await stale(fresh.side_chat_id, 'local'), false)
  assert.equal(count, 2)
})

test('a list sampled before a lost deletion acknowledgement cannot resurrect its target', async () => {
  const api = transport(), target = document(), kept = document(1, 'chat-a', 'kept')
  const stale = deferred<SyncedSideChat[]>(), lost = deferred<SyncedSideChat[]>()
  const initial = [target, kept]
  let reads = 0, attempts = 0
  api.connection.listSyncedSideChats = async () => {
    reads++
    if (reads === 1) return initial
    if (reads === 2) return stale.promise
    return [kept]
  }
  api.connection.removeSyncedSideChat = async (_session, id, scope) => {
    assert.equal(id, target.side_chat_id)
    assert.equal(scope, 'local')
    attempts++
    return attempts === 1 ? lost.promise : [kept]
  }
  useAppStore.setState({ health: deleteCapabilities })
  await render()
  let remove!: Promise<boolean>, refresh!: Promise<void>
  await act(async () => {
    remove = current.remove(target.side_chat_id, 'local')
    refresh = current.refresh()
  })
  await act(async () => { lost.reject(Error('lost acknowledgement')) })
  await act(async () => {
    stale.resolve(initial)
    await refresh
    assert.equal(await remove, true)
  })
  assert.equal(attempts, 2)
  assert.equal(reads, 3)
  assert.deepEqual(current.chats, [kept])
  assert.equal(current.error, null)
})

test('initial live mount reads once; only own newer invalidations refresh', async () => {
  const api = transport()
  await render()
  assert.deepEqual(api.calls.reads, ['chat-a'])
  assert.equal(current.snapshot?.revision, 1)
  assert.equal(api.observers.size, 1)
  await act(async () => { api.emit('chat-b', 8); api.emit('chat-a', 1); api.emit('chat-a', 0) })
  assert.equal(api.calls.reads.length, 1)
  await act(async () => { api.emit('chat-a', 2) })
  assert.equal(api.calls.reads.length, 2)
  await act(async () => { tree!.update(<Probe />) })
  assert.equal(api.calls.reads.length, 2, 'ordinary rerenders must not poll')
})

test('background invalidations are silent; foreground reconciles once', async () => {
  const api = transport()
  await render()
  await act(async () => { AppState.__emitAppState('background'); api.emit('chat-a', 3); api.emit('chat-a', 4) })
  assert.equal(api.calls.reads.length, 1)
  await act(async () => { AppState.__emitAppState('active') })
  assert.equal(api.calls.reads.length, 2)
  assert.equal(current.error, null)
})

test('a view mounted while backgrounded defers its initial read until foreground', async () => {
  AppState.currentState = 'background'
  const api = transport()
  await render()
  assert.equal(api.calls.reads.length, 0, 'background mounting must not fetch side history')
  await act(async () => { AppState.__emitAppState('active') })
  assert.equal(api.calls.reads.length, 1)
  assert.equal(current.snapshot?.revision, 1)
})

test('live reconnect reconciles but repeated live status does not poll', async () => {
  const api = transport()
  await render()
  await act(async () => { useAppStore.setState({ syncStatus: 'reconnecting' }) })
  assert.equal(api.calls.reads.length, 1)
  await act(async () => { useAppStore.setState({ syncStatus: 'live' }) })
  assert.equal(api.calls.reads.length, 2)
  await act(async () => { useAppStore.setState({ syncStatus: 'live' }) })
  assert.equal(api.calls.reads.length, 2)
})

test('profile generation and client replacement fence pending history and remove old observers', async () => {
  const stale = deferred<SyncedSideChat>()
  const first = transport()
  first.connection.readSyncedSideChat = session => { first.calls.reads.push(session); return stale.promise }
  await render()
  let second!: ReturnType<typeof transport>
  await act(async () => {
    second = transport()
    second.connection.readSyncedSideChat = async session => { second.calls.reads.push(session); return document(7, session, 'side-second') }
    useAppStore.setState({ activeProfileId: 'profile-b', profileGeneration: 2,
      health: { ...health, server_identity: 'server-b', server_instance_id: 'instance-b' } })
  })
  assert.equal(first.observers.size, 0)
  assert.equal(second.observers.size, 1)
  assert.equal(current.snapshot?.side_chat_id, 'side-second')
  await act(async () => { stale.resolve(document(900, 'chat-a', 'side-stale')) })
  assert.equal(current.snapshot?.revision, 7)
  assert(!rendered.some(state => state.side === 'side-stale'))
  await act(async () => { first.emit('chat-a', 1000) })
  assert.equal(second.calls.reads.length, 1)
})

test('validation revocation blocks actions immediately and drops prior history on render', async () => {
  const api = transport()
  await render()
  const staleSubmit = current.submit
  Object.defineProperty(api.connection, 'isValidated', { value: false, configurable: true })
  Object.defineProperty(api.connection, 'validationRevision', { value: 2, configurable: true })
  await act(async () => { assert.equal(await staleSubmit('No stale send'), false); tree!.update(<Probe />) })
  assert.equal(current.available, false)
  assert.equal(current.snapshot, null)
  assert.equal(api.observers.size, 0)
  assert.equal(api.calls.submits.length, 0)
  Object.defineProperty(api.connection, 'isValidated', { value: true, configurable: true })
  await act(async () => { tree!.update(<Probe />) })
  assert.equal(api.calls.reads.length, 2)
  assert.equal(current.available, true)
})

test('session navigation never displays pending history from the previous chat', async () => {
  const stale = deferred<SyncedSideChat>()
  const api = transport()
  api.connection.readSyncedSideChat = async session => {
    api.calls.reads.push(session)
    return session === 'chat-a' ? stale.promise : document(2, session, 'side-b')
  }
  await render()
  await act(async () => {
    useAppStore.setState({ selectedSessionId: 'chat-b', syncSessionId: 'chat-b' })
    tree!.update(<Probe session="chat-b" />)
  })
  assert.equal(current.snapshot?.session_id, 'chat-b')
  await act(async () => { stale.resolve(document(9)) })
  assert.equal(current.snapshot?.side_chat_id, 'side-b')
  assert(!rendered.some(state => state.session === 'chat-b' && state.side === 'side-a'))
  assert.equal(api.observers.size, 1)
})

test('closing or unmounting during a submitted answer preserves remote work', async () => {
  const pending = deferred<SyncedSideChat>()
  const api = transport()
  api.connection.submitSyncedSideChat = (session, input) => { api.calls.submits.push([session, input]); return pending.promise }
  await render()
  let submitted!: Promise<boolean>
  await act(async () => { submitted = current.submit('Keep running') })
  assert.equal(current.mutating, true)
  await act(async () => { tree!.update(<Probe visible={false} />) })
  assert.equal(current.snapshot, null)
  assert.equal(api.observers.size, 0)
  await act(async () => {
    const request = api.calls.submits[0][1]
    pending.resolve({ ...document(2), exchanges: [{ request_id: request.request_id, question: request.question,
      status: 'running', created_at: 'now', updated_at: 'now' }] })
    assert.equal(await submitted, false)
    tree!.unmount(); tree = null
    AppState.__emitAppState('background'); AppState.__emitAppState('active')
  })
  assert.deepEqual(api.calls.stops, [])
  assert.deepEqual(api.calls.clears, [])
  assert.equal(api.calls.reads.length, 1)
})

for (const restoredInstance of ['instance-a', 'instance-after-restart']) test(`same-owner reconnect (${restoredInstance}) retains an uncertain receipt without a duplicate POST`, async () => {
  const api = transport()
  api.connection.submitSyncedSideChat = async (session, input) => {
    api.calls.submits.push([session, input])
    throw new Error('The acknowledgment connection was lost')
  }
  api.connection.readSyncedSideChat = async session => {
    api.calls.reads.push(session)
    if (api.calls.reads.length === 1) return document()
    if (api.calls.reads.length === 2) throw new Error('History reconciliation is temporarily unavailable')
    const submitted = api.calls.submits[0][1]
    return { ...document(3), last_request_id: submitted.request_id, exchanges: [{
      request_id: submitted.request_id, question: submitted.question, answer: 'The accepted answer',
      status: 'completed', created_at: 'now', updated_at: 'later',
    }] }
  }
  await render()
  const draft = restoredInstance === 'instance-a' ? 'Question with uncertain acknowledgment' : 'A newer unsent draft'
  current.drafts.set('side-a', draft)
  await act(async () => { assert.equal(await current.submit('Question with uncertain acknowledgment'), false) })
  assert.equal(api.calls.submits.length, 1)
  assert.equal(api.calls.reads.length, 2, 'a lost acknowledgment gets one reconciliation, never automatic POST replay')
  const requestId = api.calls.submits[0][1].request_id
  await act(async () => {
    useAppStore.setState({ health: null, connected: false, connecting: true, syncStatus: 'reconnecting' })
  })
  assert.equal(current.available, false)
  assert.equal(current.snapshot, null, 'previous history must not remain visible without an authenticated scope')
  assert.equal(api.observers.size, 0)
  await act(async () => {
    useAppStore.setState({ health: { ...health, server_instance_id: restoredInstance }, connected: true, connecting: false, syncStatus: 'live' })
  })
  assert.equal(useAppStore.getState().profileGeneration, 1)
  assert.equal(current.snapshot?.last_request_id, requestId)
  assert.equal(current.drafts.get('side-a'), restoredInstance === 'instance-a' ? undefined : draft)
  assert.equal(current.snapshot?.exchanges[0].status, 'completed')
  assert.equal(api.calls.reads.length, 3)
  let accepted = false
  await act(async () => { accepted = await current.submit('Question with uncertain acknowledgment') })
  assert.equal(api.calls.submits.length, 1, 'explicit same-question retry must acknowledge the accepted receipt, not issue a new POST')
  assert.equal(accepted, true)
})

test('StrictMode effect replay cleans old listeners and ignores superseded read completion', async () => {
  const api = transport()
  const reads: Array<ReturnType<typeof deferred<SyncedSideChat>>> = []
  api.connection.readSyncedSideChat = session => {
    api.calls.reads.push(session)
    const pending = deferred<SyncedSideChat>()
    reads.push(pending)
    return pending.promise
  }
  await act(async () => { tree = create(<StrictMode><Probe /></StrictMode>) })
  assert.equal(api.observers.size, 1)
  assert.equal(reads.length, 2, 'React strict effects should exercise cleanup and reactivation')
  await act(async () => { reads[1].resolve(document(2, 'chat-a', 'side-current')) })
  assert.equal(current.snapshot?.side_chat_id, 'side-current')
  await act(async () => { reads[0].resolve(document(900, 'chat-a', 'side-retired')) })
  assert.equal(current.snapshot?.side_chat_id, 'side-current')
  assert(!rendered.some(state => state.side === 'side-retired'))
  await act(async () => { tree!.unmount(); tree = null })
  assert.equal(api.observers.size, 0)
  await act(async () => { AppState.__emitAppState('background'); AppState.__emitAppState('active'); api.emit('chat-a', 901) })
  assert.equal(api.calls.reads.length, 2)
  assert.deepEqual(api.calls.stops, [])
  assert.deepEqual(api.calls.clears, [])
})

test('saved side tabs preserve ownership during concurrent replies, clears, foreign updates and remount', async () => {
  const api = transport()
  const one = { ...document(19), conversation_id: 'default' }
  let two = { ...document(0, 'chat-a', 'created'), conversation_id: 'side_created' }
  let chats = [one]
  const secondRead = deferred<SyncedSideChat>()
  let late = false
  const start = deferred<SyncedSideChat>()
  let question: SideQuestionInput | undefined
  const targeted: string[] = []
  api.connection.listSyncedSideChats = async () => chats
  api.connection.createSyncedSideChat = async (_session, id) => {
    two = { ...two, side_chat_id: id }; chats = [one, two]; return two
  }
  api.connection.readSyncedSideChat = async (_session, id) => {
    targeted.push(id!)
    if (late && id === two.side_chat_id) return secondRead.promise
    return chats.find(chat => chat.side_chat_id === id)!
  }
  api.connection.submitSyncedSideChat = async (_session, input) => { question = input; return start.promise }
  await act(async () => useAppStore.setState({ health: { ...health, capabilities: { side_questions: { ...health.capabilities.side_questions, multiple: true } } } }))
  await render()
  assert.deepEqual(current.chats, [one])
  const staleFirst = current.submit
  await act(async () => current.create())
  assert.equal(current.selectedId, two.side_chat_id)
  assert.equal(await staleFirst('stale first tab'), false)
  let sending!: Promise<boolean>
  await act(async () => { sending = current.submit('Second tab only') })
  assert.equal(question?.side_chat_id, two.side_chat_id)
  await act(async () => current.select(one.side_chat_id))
  assert.equal(current.mutating, false)
  const request = question!
  two = { ...two, revision: 1, last_request_id: request.request_id,
    exchanges: [{ request_id: request.request_id, question: request.question, status: 'running', created_at: 'now', updated_at: 'now' }] }
  chats = [one, two]
  await act(async () => { start.resolve(two); assert.equal(await sending, true) })
  assert.equal(current.snapshot?.side_chat_id, one.side_chat_id)
  assert.equal(current.chats[1].exchanges[0].status, 'running')
  late = true
  await act(async () => { for (const fn of api.observers) (fn as (s: string, n: number, id: string) => void)('chat-a', 2, two.side_chat_id) })
  assert.equal(targeted.at(-1), two.side_chat_id, 'a sibling must compare its own revision, not the selected revision 19')
  const completed = { ...two, revision: 2, exchanges: [{ ...two.exchanges[0], status: 'completed' as const, answer: 'Right tab' }] }
  await act(async () => secondRead.resolve(completed))
  assert.deepEqual(current.snapshot, one)
  assert.equal(current.chats[1].exchanges[0].answer, 'Right tab')
  late = false; chats = [one, completed]
  await act(async () => current.select(two.side_chat_id))
  const staleClear = current.clear
  current.drafts.set(two.side_chat_id, 'draft before clear')
  current.drafts.set(one.side_chat_id, 'unrelated draft')
  chats = [one, { ...two, side_chat_id: 'rotated', revision: 3, exchanges: [], last_request_id: null }]
  await act(async () => current.refresh())
  assert.equal(current.drafts.has(two.side_chat_id), false)
  assert.equal(current.drafts.get(one.side_chat_id), 'unrelated draft')
  assert.equal(current.selectedId, 'rotated', 'clear rotates only this generation and retains tab selection')
  await act(async () => staleClear())
  assert.deepEqual(api.calls.clears, [])
  await act(async () => tree!.unmount())
  await render()
  assert.equal(current.selectedId, 'rotated')
  assert.equal(current.chats[0].revision, 19)
})

test('uncertain creation retries with the same client id and never destroys the original chat', async () => {
  const api = transport()
  const ids: string[] = []
  const one = document()
  Object.assign(api.connection, {
    listSyncedSideChats: async () => [one],
    createSyncedSideChat: async (_s: string, id: string) => {
      ids.push(id)
      if (ids.length === 1) throw new Error('timeout')
      return document(0, 'chat-a', id)
    },
  })
  useAppStore.setState({ health: { ...health, capabilities: { side_questions: { ...health.capabilities.side_questions, multiple: true } } } })
  await render()
  await act(async () => current.create())
  assert.equal(current.error, 'timeout')
  assert.deepEqual(current.chats, [one])
  await act(async () => current.create())
  assert.equal(ids[0], ids[1])
  assert.equal(current.selectedId, ids[0])
  assert.equal(current.chats.length, 2)
})
