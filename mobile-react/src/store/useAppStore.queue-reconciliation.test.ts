import assert from 'node:assert/strict'
import test from 'node:test'
import { ServerError } from '../api/AgentServerClient'
import type { Event, Health, QueuedTurn, Session, TimelinePage } from '../types'
import { client, useAppStore } from './useAppStore'

const session: Session = { id: 'queue-reconciliation', title: 'Queue reconciliation', backend: 'codex' }
const health: Health = { ok: true, server_identity: 'uninitialized', server_instance_id: 'queue-test', api_contract_version: 8 }
const first: QueuedTurn = { queued_id: 'first', session_id: session.id, prompt: 'Same message', file_ids: [] }
const second: QueuedTurn = { ...first, queued_id: 'second' }
const original = {
  page: client.sessionPage, queue: client.queue, stream: client.stream, update: client.updateQueued,
  run: client.runQueuedNow, send: client.sendTurn, remove: client.removeQueued, move: client.moveQueued, fetch: globalThis.fetch,
  markRead: useAppStore.getState().markRead, refreshSessions: useAppStore.getState().refreshSessions,
  sync: useAppStore.getState().syncSelectedSession,
}
let emit!: (event: Event) => void
let seq = 100
let publicQueue: QueuedTurn[] = []
let queueCalls = 0
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(yes => { resolve = yes })
  return { promise, resolve }
}
function page(turns = publicQueue, latest = seq): TimelinePage {
  return { session, events: [], queued_turns: turns, has_more: false, before: null, total: 0, latest_seq: latest }
}
function event(type: string, patch: Partial<Event> = {}): Event {
  seq += 1
  return { id: `event-${seq}`, session_id: session.id, seq, type, ts: '2026-09-11T00:00:00Z', ...patch }
}
function queuedIds() { return useAppStore.getState().snapshots[session.id].queuedTurns.map(turn => turn.queued_id) }
async function flush() { for (let i = 0; i < 30; i += 1) await Promise.resolve() }
function reset(turns: QueuedTurn[] = [first]) {
  client.markValidated()
  seq += 100
  publicQueue = turns
  queueCalls = 0
  client.queue = async () => { queueCalls += 1; return publicQueue }
  client.sessionPage = async () => page()
  client.updateQueued = async () => {}
  client.runQueuedNow = async () => ({ ok: true })
  client.sendTurn = original.send
  client.removeQueued = original.remove
  client.moveQueued = original.move
  useAppStore.setState({
    initialized: true, activeProfileId: 'uninitialized', profileGeneration: 0,
    connected: true, connecting: false, switchingProfileId: null, workspaceAdopting: false, health,
    sessions: [session], selectedSessionId: session.id, error: null, syncError: null,
    queuedRunStatus: {}, pendingQueuedRunIds: new Set(), activeSessionIds: new Set(),
    snapshots: { [session.id]: { session, events: [], queuedTurns: turns, files: [], filesTotal: 0, hasMore: false, latestSeq: seq, cachedAt: Date.now() } },
    markRead: async () => {}, refreshSessions: async () => {}, syncSelectedSession: original.sync,
  })
}

try {
  globalThis.fetch = async () => { throw new Error('Queue tests must never contact a live server') }
  client.stream = (_id, _after, onEvent, onState) => { emit = onEvent; onState(true); return () => {} }
  reset()
  await original.sync('recovery')

  for (const winner of ['pending', 'consumed', 'removed'] as const) {
    await test(`late initial Claude queue receipt cannot overwrite a live ${winner} follow-up`, async () => {
      reset([])
      const claude: Session = { ...session, backend: 'claude' }
      useAppStore.setState({
        sessions: [claude], activeSessionIds: new Set([session.id]), drafts: { [session.id]: first.prompt },
        health: { ...health, capabilities: { claude_turn_followup_v1: { available: true } } },
        syncSelectedSession: async () => {},
      })
      const receipt = deferred<void>()
      const queued = event('turn_queued', { queued_id: first.queued_id, backend: 'claude', prompt: first.prompt })
      let submits = 0
      client.sendTurn = async (...args) => {
        submits++
        assert.equal(args[8], 'followup')
        await receipt.promise
        return { session: claude, queued: true, event: queued, queued_id: first.queued_id }
      }
      const sending = useAppStore.getState().sendPrompt(true, 0, session.id, { deliveryMode: 'followup' })
      await flush()
      assert.equal(submits, 1)
      if (winner === 'removed') {
        emit(event('turn_unqueued', { queued_id: first.queued_id }))
      } else {
        emit(event('turn_queue_delivery_fenced', {
          backend: 'claude', queued_id: first.queued_id, claude_followup_pending: true, prompt: first.prompt,
        }))
        if (winner === 'consumed') emit(event('turn_steered', {
          queued_id: first.queued_id, backend: 'claude', run_id: 'run', native_steer: true,
          native_followup: true, provider_user_authored: true, provider_message_id: 'msg', prompt: first.prompt,
        }))
      }
      receipt.resolve()
      assert.equal(await sending, true)
      await flush()
      assert.deepEqual(queuedIds(), winner === 'pending' ? [first.queued_id] : [])
      if (winner === 'pending') assert.equal(useAppStore.getState().snapshots[session.id].queuedTurns[0].claude_followup_pending, true)
      assert.equal(submits, 1)
    })
  }

  await test('pending Claude input accepts normal sends, exact Send now and Remove but blocks edits and reordering', async () => {
    const waiting = { ...first, claude_followup_pending: true }
    reset([waiting, second])
    const claude: Session = { ...session, backend: 'claude' }
    useAppStore.setState({
      sessions: [claude], activeSessionIds: new Set([session.id]), drafts: { [session.id]: 'Additional message' },
      health: { ...health, capabilities: { claude_turn_followup_v1: { available: true } } },
      syncSelectedSession: async () => {},
    })
    const requests: string[] = []
    client.sendTurn = async (...args) => { requests.push(`submit:${args[1]}`); return { session: claude } }
    client.updateQueued = async () => { requests.push('edit') }
    client.moveQueued = async () => { requests.push('move') }
    client.runQueuedNow = async (_sessionId, id) => {
      requests.push(`run:${id}`)
      return { ok: true, native_followup: true, run_id: 'current-run', queued_id: id }
    }
    client.removeQueued = async (_sessionId, id) => {
      requests.push(`remove:${id}`)
      publicQueue = [second]
    }
    const state = useAppStore.getState()
    assert.equal(await state.sendPrompt(false, 0, session.id), true)
    assert.equal(await state.updateQueued(session.id, first.queued_id, 'Edited', [], 0), false)
    assert.equal(await state.moveQueued(session.id, first.queued_id, 'down', 0), false)
    assert.equal(await state.moveQueued(session.id, second.queued_id, 'up', 0), false)
    assert.equal(await state.runQueuedNow(session.id, second.queued_id, 0), false)
    const run = state.runQueuedNow(session.id, first.queued_id, 0)
    const duplicate = state.runQueuedNow(session.id, first.queued_id, 0)
    assert.equal(await state.removeQueued(session.id, first.queued_id, 0), false)
    assert.equal(await run, true)
    assert.equal(await duplicate, true)
    assert.equal(await state.removeQueued(session.id, first.queued_id, 0), true)
    assert.deepEqual(requests, ['submit:Additional message', 'run:first', 'remove:first'])
    assert.deepEqual(queuedIds(), [second.queued_id])
  })

  await test('Claude admission during permission preflight prevents a second Run now', async () => {
    reset([{ ...first, claude_followup_pending: true }])
    useAppStore.setState({ sessions: [{ ...session, backend: 'claude' }], syncSelectedSession: async () => {} })
    let posts = 0
    client.runQueuedNow = async () => { posts++; return { ok: true } }
    const run = useAppStore.getState().runQueuedNow(session.id, first.queued_id, 0)
    emit(event('turn_steered', {
      queued_id: first.queued_id, backend: 'claude', run_id: 'run', native_steer: true,
      native_followup: true, provider_user_authored: true, provider_message_id: 'msg', prompt: first.prompt,
    }))
    assert.equal(await run, true)
    assert.equal(posts, 0)
    assert.deepEqual(queuedIds(), [])
  })

  await test('a delayed timeline page cannot resurrect a message admitted by the live stream', async () => {
    reset()
    const pendingPage = deferred<TimelinePage>()
    const stale = page([first])
    client.sessionPage = () => pendingPage.promise
    const pending = original.sync('recovery')
    publicQueue = []
    emit(event('turn_started', { queued_id: first.queued_id }))
    assert.deepEqual(queuedIds(), [])
    pendingPage.resolve(stale)
    await pending
    await flush()
    assert.deepEqual(queuedIds(), [])
  })

  await test('a delayed empty page preserves a distinct newly queued message with identical text', async () => {
    reset([])
    const pendingPage = deferred<TimelinePage>()
    const stale = page([])
    client.sessionPage = () => pendingPage.promise
    const pending = original.sync('recovery')
    publicQueue = [second]
    emit(event('turn_queued', { queued_id: second.queued_id, prompt: second.prompt }))
    pendingPage.resolve(stale)
    await pending
    await flush()
    assert.deepEqual(queuedIds(), ['second'])
  })

  await test('a no-op drain also invalidates an older timeline queue response', async () => {
    reset([])
    const pendingPage = deferred<TimelinePage>()
    const stale = page([first])
    client.sessionPage = () => pendingPage.promise
    const pending = original.sync('recovery')
    emit(event('turn_started', { queued_id: first.queued_id }))
    pendingPage.resolve(stale)
    await pending
    await flush()
    assert.deepEqual(queuedIds(), [])
  })

  await test('empty and partial snapshot membership triggers an authoritative queue refresh', async () => {
    reset([first, second])
    publicQueue = [second]
    emit(event('queue_snapshot', { positions: [{ queued_id: 'second', position: 0 }] }))
    await flush()
    assert.deepEqual(queuedIds(), ['second'])
    publicQueue = []
    emit(event('queue_snapshot', { positions: [] }))
    await flush()
    assert.deepEqual(queuedIds(), [])
    assert.equal(queueCalls, 2)
  })

  await test('matching snapshot membership requires no redundant queue read', async () => {
    reset([first, second])
    emit(event('queue_snapshot', { positions: [{ queued_id: 'second', position: 0 }, { queued_id: 'first', position: 1 }] }))
    await flush()
    assert.deepEqual(queuedIds(), ['second', 'first'])
    assert.equal(queueCalls, 0)
  })

  await test('malformed position hints cannot crash ingestion or prevent authoritative queue repair', async () => {
    reset()
    publicQueue = []
    emit(event('queue_snapshot', { positions: [null, { queued_id: 'first', position: -1 }] as unknown as Event['positions'] }))
    await flush()
    assert.deepEqual(queuedIds(), [])
    assert.equal(queueCalls, 1)
  })

  await test('native goal steering clears only the acknowledged message and its queued banner', async () => {
    reset([first, second])
    useAppStore.setState({ queuedRunStatus: { [session.id]: { queued_id: 'first', tone: 'info', message: 'Still queued' } } })
    emit(event('turn_steered', { queued_id: 'first', native_goal_steer: true, native_steer: true, backend: 'codex', purpose: 'codex_goal_resume', provider_user_authored: true, run_id: 'native-run' }))
    assert.deepEqual(queuedIds(), ['second'])
    assert.equal(useAppStore.getState().queuedRunStatus[session.id], undefined)
  })

  await test('queue edit refresh retries if a delivery arrives during its HTTP read', async () => {
    reset()
    useAppStore.setState({ syncSelectedSession: async () => {} })
    const pendingQueue = deferred<QueuedTurn[]>()
    client.queue = async () => { queueCalls += 1; return queueCalls === 1 ? pendingQueue.promise : publicQueue }
    const pending = useAppStore.getState().updateQueued(session.id, 'first', 'Edited', [], 0)
    await flush()
    publicQueue = []
    emit(event('turn_started', { queued_id: 'first' }))
    pendingQueue.resolve([first])
    assert.equal(await pending, true)
    assert.deepEqual(queuedIds(), [])
    assert.equal(queueCalls, 2)
  })

  await test('run-now refresh cannot turn a delivered message back into a queued failure', async () => {
    reset()
    useAppStore.setState({ syncSelectedSession: async () => {} })
    const pendingQueue = deferred<QueuedTurn[]>()
    client.queue = async () => { queueCalls += 1; return queueCalls === 1 ? pendingQueue.promise : publicQueue }
    const pending = useAppStore.getState().runQueuedNow(session.id, 'first', 0)
    await flush()
    publicQueue = []
    emit(event('turn_started', { queued_id: 'first' }))
    pendingQueue.resolve([first])
    assert.equal(await pending, true)
    assert.deepEqual(queuedIds(), [])
    assert.equal(useAppStore.getState().queuedRunStatus[session.id], undefined)
  })

  await test('an accepted promotion stays visible and cannot be sent again before admission', async () => {
    reset([first, second])
    let posts = 0
    client.runQueuedNow = async () => { posts++; return { ok: true, queued_id: first.queued_id } }
    publicQueue = [{ ...first, promoted: true }, second]
    assert.equal(await useAppStore.getState().runQueuedNow(session.id, first.queued_id), true)
    assert.equal(useAppStore.getState().queuedRunStatus[session.id], undefined)
    assert.deepEqual(queuedIds(), ['first', 'second'])
    assert.equal(await useAppStore.getState().runQueuedNow(session.id, first.queued_id), false)
    assert.equal(await useAppStore.getState().runQueuedNow(session.id, second.queued_id), false)
    assert.equal(posts, 1)
    emit(event('turn_started', { queued_id: first.queued_id }))
    assert.deepEqual(queuedIds(), ['second'])
  })

  await test('an exact live admission settles Run now without another read or restarting a finished timer', async () => {
    for (const kind of ['success', 'rejection', 'uncertain'] as const) {
      reset()
      let refreshes = 0
      useAppStore.setState({ syncSelectedSession: async () => { refreshes += 1 } })
      const receipt = deferred<void>()
      client.runQueuedNow = async () => {
        await receipt.promise
        if (kind !== 'success') throw new ServerError(409, 'Late receipt', { delivery_uncertain: kind === 'uncertain' })
        return { ok: true, queued_id: first.queued_id }
      }
      const pending = useAppStore.getState().runQueuedNow(session.id, first.queued_id)
      await flush()
      emit(event('turn_started', { queued_id: first.queued_id }))
      emit(event('turn_finished'))
      publicQueue = []
      const beforeReceipt = queueCalls
      const beforeRefresh = refreshes
      receipt.resolve()
      assert.equal(await pending, true)
      assert.equal(queueCalls, beforeReceipt)
      assert.equal(refreshes, beforeRefresh)
      assert.equal(useAppStore.getState().activeSessionIds.has(session.id), false)
    }
  })

  await test('a receipt still reconciles a superseded sibling even if the selected run is already visible', async () => {
    reset([first, second])
    const receipt = deferred<void>()
    client.runQueuedNow = async () => { await receipt.promise; return { ok: true, superseded_queued_ids: [second.queued_id] } }
    const pending = useAppStore.getState().runQueuedNow(session.id, first.queued_id)
    await flush()
    emit(event('turn_started', { queued_id: first.queued_id }))
    assert.deepEqual(queuedIds(), [second.queued_id])
    publicQueue = []
    receipt.resolve()
    assert.equal(await pending, true)
    assert.deepEqual(queuedIds(), [])
    assert.equal(queueCalls, 1)
  })

  await test('when another client removes a queued item, a rejected Run now does not start a timer', async () => {
    reset()
    useAppStore.setState({ syncSelectedSession: async () => {} })
    const receipt = deferred<void>()
    client.runQueuedNow = async () => { await receipt.promise; throw new ServerError(404, 'Queue item not found') }
    const pending = useAppStore.getState().runQueuedNow(session.id, first.queued_id)
    await flush()
    publicQueue = []
    emit(event('turn_unqueued', { queued_id: first.queued_id }))
    receipt.resolve()
    assert.equal(await pending, false)
    assert.equal(useAppStore.getState().activeSessionIds.has(session.id), false)
    assert.deepEqual(queuedIds(), [])
    assert.equal(useAppStore.getState().queuedRunStatus[session.id], undefined)
  })

  await test('an authoritative timeline watermark rejects older queued packets, not newer ones', async () => {
    reset([])
    const covered = seq + 10
    client.sessionPage = async () => page([], covered)
    await original.sync('recovery')
    emit(event('turn_queued', { queued_id: 'first', prompt: first.prompt }))
    assert.deepEqual(queuedIds(), [])
    await flush()
    assert.equal(queueCalls, 1, 'covered signals are confirmed because queue snapshots are not atomically versioned')
    assert.deepEqual(queuedIds(), [])
    seq = covered
    publicQueue = [second]
    emit(event('turn_queued', { queued_id: 'second', prompt: second.prompt }))
    assert.deepEqual(queuedIds(), ['second'])
  })

  await test('late deferred or unsuccessful run-now responses never label an absent message still queued', async () => {
    for (const response of [{ ok: true, deferred: true }, { ok: false }]) {
      reset()
      useAppStore.setState({ syncSelectedSession: async () => {} })
      const pendingResponse = deferred<typeof response>()
      client.runQueuedNow = () => pendingResponse.promise
      const pending = useAppStore.getState().runQueuedNow(session.id, 'first', 0)
      await flush()
      publicQueue = []
      emit(event('turn_started', { queued_id: 'first' }))
      pendingResponse.resolve(response)
      assert.equal(await pending, false, 'absence alone does not prove this button started the message')
      assert.deepEqual(queuedIds(), [])
      assert.equal(useAppStore.getState().queuedRunStatus[session.id], undefined)
    }
  })

  await test('uncertain delivery warnings clear on exact admission, not on unrelated messages or cancellation', async () => {
    reset([first, second])
    const status = { queued_id: 'first', tone: 'error' as const, delivery_uncertain: true, message: 'Delivery not confirmed' }
    useAppStore.setState({ queuedRunStatus: { [session.id]: status } })
    emit(event('turn_started', { queued_id: 'second' }))
    assert.equal(useAppStore.getState().queuedRunStatus[session.id], status)
    emit(event('turn_unqueued', { queued_id: 'first' }))
    assert.equal(useAppStore.getState().queuedRunStatus[session.id], status)
    emit(event('turn_started', { queued_id: 'first' }))
    assert.equal(useAppStore.getState().queuedRunStatus[session.id], undefined)
  })

  await test('a late uncertainty error cannot overwrite exact admission or reactivate completed work', async () => {
    for (const acknowledged of [true, false]) {
      reset()
      useAppStore.setState({ syncSelectedSession: async () => {} })
      const responseReady = deferred<void>()
      client.runQueuedNow = async () => {
        await responseReady.promise
        throw new ServerError(409, 'Delivery could not be confirmed', { delivery_uncertain: true })
      }
      const pending = useAppStore.getState().runQueuedNow(session.id, 'first', 0)
      await flush()
      publicQueue = []
      if (acknowledged) {
        emit(event('turn_started', { queued_id: 'first' }))
        emit(event('turn_finished'))
      } else emit(event('turn_unqueued', { queued_id: 'first' }))
      responseReady.resolve()
      assert.equal(await pending, acknowledged)
      assert.deepEqual(queuedIds(), [])
      assert.equal(useAppStore.getState().activeSessionIds.has(session.id), false)
      assert.equal(Boolean(useAppStore.getState().queuedRunStatus[session.id]?.delivery_uncertain), !acknowledged)
    }
  })

  await test('an overtaken sparse queue read retries even when the drain was a local no-op', async () => {
    reset([])
    const pendingQueue = deferred<QueuedTurn[]>()
    client.queue = async () => { queueCalls += 1; return queueCalls === 1 ? pendingQueue.promise : publicQueue }
    emit(event('queue_snapshot', { positions: [{ queued_id: 'first', position: 0 }] }))
    emit(event('turn_started', { queued_id: 'first' }))
    pendingQueue.resolve([first])
    await flush()
    assert.deepEqual(queuedIds(), [])
    assert.equal(queueCalls, 2)
  })

  await test('workspace adoption blocks queue mutations before they are sent', async () => {
    reset()
    let mutations = 0
    client.updateQueued = async () => { mutations += 1 }
    useAppStore.setState({ workspaceAdopting: true })
    assert.equal(await useAppStore.getState().updateQueued(session.id, 'first', 'Edited', [], 0), false)
    assert.equal(mutations, 0)
    assert.equal(queueCalls, 0)
  })

  await test('server restart and revoked validation discard a pending queue read', async () => {
    for (const change of ['restart', 'validation'] as const) {
      reset()
      useAppStore.setState({ syncSelectedSession: async () => {} })
      const pendingQueue = deferred<QueuedTurn[]>()
      client.queue = () => pendingQueue.promise
      const pending = useAppStore.getState().updateQueued(session.id, 'first', 'Edited', [], 0)
      await flush()
      if (change === 'restart') useAppStore.setState({ health: { ...health, server_instance_id: 'restarted' } })
      else client.revokeValidation()
      pendingQueue.resolve([])
      assert.equal(await pending, false)
      assert.deepEqual(queuedIds(), ['first'])
    }
  })
} finally {
  client.sessionPage = original.page
  client.queue = original.queue
  client.stream = original.stream
  client.updateQueued = original.update
  client.runQueuedNow = original.run
  client.sendTurn = original.send
  client.removeQueued = original.remove
  client.moveQueued = original.move
  globalThis.fetch = original.fetch
  useAppStore.setState({ connected: false, markRead: original.markRead, refreshSessions: original.refreshSessions, syncSelectedSession: original.sync })
}
