import assert from 'node:assert/strict'
import test from 'node:test'
import type { Health, Session } from '../types'
import { client, useAppStore } from './useAppStore'

// Exercise the real turn transport with synthetic responses only. Accepted
// sends must never return to the composer merely because reconciliation fails.
const session: Session = { id: 'send-reconciliation', title: 'Synthetic send', backend: 'codex' }
const health: Health = { ok: true, server_identity: 'uninitialized', server_instance_id: 'synthetic-boot' }
const originalFetch = globalThis.fetch
const originalSync = useAppStore.getState().syncSelectedSession
const admittedFile = { id: 'sent-file', filename: 'sent.txt' }
const nextFile = { id: 'next-file', filename: 'next.txt' }
const requests: Array<{ path: string; method: string }> = []
const bodies: Array<Record<string, unknown>> = []
const nativeHealth: Health = { ...health, capabilities: {
  codex_turn_steer_v1: { available: true }, claude_turn_followup_v1: { available: true },
} }
let syncs = 0
let respond: () => Promise<Response>
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(yes => { resolve = yes })
  return { promise, resolve }
}
function reset() {
  client.markValidated()
  requests.length = 0
  bodies.length = 0
  syncs = 0
  useAppStore.setState({ initialized: true, serverConfigured: true, activeProfileId: 'uninitialized', profileGeneration: 0,
    connected: true, connecting: false, switchingProfileId: null, workspaceAdopting: false, selectedSessionId: session.id,
    sessions: [session], health, runtime: null, drafts: { [session.id]: 'Submitted message' },
    uploads: { [session.id]: [admittedFile] }, uploadPending: {}, uploadFailed: {},
    chatReferencesBySession: {}, teamReferencesBySession: {}, snapshots: {}, historyWindow: null,
    activeSessionIds: new Set(), stoppingSessionIds: new Set(), sendingSessionIds: new Set(), sendErrorsBySession: {}, turnAdmissionTokens: {}, error: null,
    syncSelectedSession: async () => { syncs += 1 },
  })
}
const send = (steer = false) => useAppStore.getState().sendPrompt(steer, 0, session.id)

try {
  globalThis.fetch = async (input, init) => {
    const request = { path: new URL(String(input)).pathname, method: init?.method ?? 'GET' }
    requests.push(request)
    assert.equal(request.method, 'POST')
    assert.equal(request.path, `/api/sessions/${session.id}/turns`)
    bodies.push(JSON.parse(String(init?.body)))
    return respond()
  }

  for (const [backend, deliveryMode] of [['codex', 'steer'], ['claude', 'followup']] as const) {
    await test(`${backend} sends a single attachment-only ${deliveryMode} to its original active chat even after selection changes`, async () => {
      reset()
      const target = { ...session, backend }
      useAppStore.setState({
        health: nativeHealth, sessions: [target], activeSessionIds: new Set([session.id]), drafts: { [session.id]: '' },
      })
      const admissionToken = useAppStore.getState().beginTurnAdmission(session.id)!
      useAppStore.setState({ selectedSessionId: 'other', error: 'Other status' })
      const finish = deferred<void>()
      respond = async () => { await finish.promise; return json({ session: target, queued: true, queued_id: 'queued' }) }
      const deliver = () => useAppStore.getState().sendPrompt(true, 0, session.id, { admissionToken, deliveryMode })
      const sending = deliver()
      assert.equal(await deliver(), false)
      finish.resolve()
      assert.equal(await sending, true)
      const { client_request_id, ...body } = bodies[0]
      assert.equal(typeof client_request_id, 'string')
      assert.match(String(client_request_id), /^[A-Za-z0-9_-]{8,128}$/)
      assert.deepEqual(body, { prompt: '', file_ids: [admittedFile.id], model: '', effort: '', delivery_mode: deliveryMode })
      assert.equal(requests.length, 1)
      assert.equal(useAppStore.getState().error, 'Other status')
      assert.deepEqual(useAppStore.getState().uploads[session.id], [])
      assert.equal(syncs, 0)
    })

    await test(`${backend} uses one ordinary POST for unsupported or inactive ${deliveryMode}, with no Run now`, async () => {
      for (const reason of ['missing', 'disabled', 'wrong-backend', 'idle', 'stopping']) {
        reset()
        const target: Session = { ...session, backend: reason === 'wrong-backend' ? (backend === 'codex' ? 'claude' : 'codex') : backend }
        useAppStore.setState({
          sessions: [target],
          health: reason === 'missing' ? health : reason === 'disabled' ? { ...health, capabilities: {
            codex_turn_steer_v1: { available: false }, claude_turn_followup_v1: { available: false },
          } } : nativeHealth,
          activeSessionIds: new Set([reason === 'idle' ? 'other' : session.id]),
          stoppingSessionIds: new Set(reason === 'stopping' ? [session.id] : []),
        })
        respond = async () => json({ session: target, queued: true, queued_id: 'queued' })
        assert.equal(await useAppStore.getState().sendPrompt(true, 0, session.id, { deliveryMode }), true, reason)
        assert.equal(requests.length, 1, reason)
        assert.equal(Object.hasOwn(bodies[0], 'delivery_mode'), false, reason)
        assert.equal(Object.hasOwn(bodies[0], 'client_request_id'), reason !== 'missing' && reason !== 'disabled', reason)
        assert.equal(useAppStore.getState().error, null, reason)
      }
    })
  }

  for (const [backend, nativeMode] of [['codex', 'steer'], ['claude', 'followup']] as const) {
    for (const initiallyRunning of [false, true]) {
      await test(`${backend} retries exactly the same request when the chat becomes ${initiallyRunning ? 'idle' : 'active'}`, async () => {
        reset()
        const target: Session = { ...session, backend }
        useAppStore.setState({ health: nativeHealth, sessions: [target] })
        const deliver = (running: boolean) => {
          useAppStore.setState({ activeSessionIds: new Set(running ? [session.id] : []) })
          return useAppStore.getState().sendPrompt(false, 0, session.id, { deliveryMode: running ? nativeMode : undefined })
        }
        respond = async () => { throw new TypeError('Reply lost') }
        assert.equal(await deliver(initiallyRunning), false)
        assert.equal(bodies[0].delivery_mode, initiallyRunning ? nativeMode : undefined)
        assert.equal(typeof bodies[0].client_request_id, 'string')
        respond = async () => json({ session: target, queued: true, queued_id: 'already-accepted' })
        assert.equal(await deliver(!initiallyRunning), true)
        assert.deepEqual(bodies[1], bodies[0])
        assert.equal(requests.length, 2)
        assert.equal(useAppStore.getState().drafts[session.id], '')
      })
    }
  }

  await test('ordinary Send, explicit Queue and Send now keep separate pending admissions even with identical drafts', async () => {
    reset()
    useAppStore.setState({ health: { ...nativeHealth, server_identity: 'action-test' }, activeSessionIds: new Set([session.id]) })
    const state = useAppStore.getState()
    const ordinary = () => state.sendPrompt(false, 0, session.id, { deliveryMode: 'steer' })
    const queue = () => state.sendPrompt(false, 0, session.id, { queueOnly: true })
    const sendNow = () => state.sendPrompt(true, 0, session.id)
    respond = async () => json({ acceptance: 'pending', retry_same_request: true, request_id: bodies.at(-1)?.client_request_id }, 202)
    for (const deliver of [ordinary, queue, sendNow, ordinary, queue, sendNow]) assert.equal(await deliver(), false)
    assert.equal(requests.length, 6)
    assert.deepEqual(bodies.slice(3), bodies.slice(0, 3))
    assert.deepEqual(bodies.slice(0, 3).map(body => body.delivery_mode), ['steer', undefined, undefined])
    assert.equal(new Set(bodies.map(body => body.client_request_id)).size, 3)
    assert.equal(useAppStore.getState().drafts[session.id], 'Submitted message')
    respond = async () => json({ session, queued: true, queued_id: 'new' })
    assert.equal(await state.sendPrompt(true, 0, session.id, { queueOnly: true, deliveryMode: 'steer' }), true)
    assert.deepEqual(bodies[6], bodies[1])
    assert.equal(requests.length, 7)
  })

  for (const deliveryMode of [undefined, 'steer'] as const) {
    await test(`${deliveryMode ?? 'ordinary send'} retries pending and lost HTTP replies only on request, reusing the same durable ID`, async () => {
      reset()
      useAppStore.setState({ health: nativeHealth, activeSessionIds: new Set([session.id]) })
      const deliver = () => useAppStore.getState().sendPrompt(Boolean(deliveryMode), 0, session.id, { deliveryMode })
      respond = async () => json({ acceptance: 'pending', retry_same_request: true, request_id: bodies.at(-1)?.client_request_id }, 202)
      assert.equal(await deliver(), false)
      assert.equal(requests.length, 1)
      assert.match(useAppStore.getState().error ?? '', /still accepting/)
      assert.equal(useAppStore.getState().drafts[session.id], 'Submitted message')
      assert.deepEqual(useAppStore.getState().uploads[session.id], [admittedFile])
      assert.equal(typeof bodies[0].client_request_id, 'string')
      assert.match(String(bodies[0].client_request_id), /^[A-Za-z0-9_-]{8,128}$/)
      assert.equal(bodies[0].delivery_mode, deliveryMode)
      respond = async () => { throw new TypeError('Synthetic transport failure') }
      assert.equal(await deliver(), false)
      assert.equal(requests.length, 2)
      assert.deepEqual(bodies[1], bodies[0])
      respond = async () => json({ session, queued: true, queued_id: 'same-turn' })
      assert.equal(await deliver(), true)
      assert.equal(requests.length, 3)
      assert.deepEqual(bodies[2], bodies[0])
      assert.equal(useAppStore.getState().drafts[session.id], '')
      const acceptedId = bodies[0].client_request_id
      reset()
      useAppStore.setState({ health: nativeHealth, activeSessionIds: new Set([session.id]) })
      assert.equal(await deliver(), true)
      assert.notEqual(bodies[0].client_request_id, acceptedId)
      assert.equal(requests.length, 1)
    })
  }

  await test('edited messages and different servers never reuse a pending request ID', async () => {
    reset()
    useAppStore.setState({ health: nativeHealth })
    respond = async () => { throw new TypeError('Synthetic transport failure') }
    assert.equal(await send(), false)
    useAppStore.setState({ drafts: { [session.id]: 'Revised' } })
    assert.equal(await send(), false)
    useAppStore.setState({ health: { ...nativeHealth, server_identity: 'different' } })
    assert.equal(await send(), false)
    assert.equal(requests.length, 3)
    assert.equal(new Set(bodies.map(body => body.client_request_id)).size, 3)
  })

  for (const result of ['delivery_held', 'delivery_uncertain'] as const) {
    await test(`${result} settles the admission without replaying it or consuming the next draft`, async () => {
      reset()
      const target: Session = { ...session, backend: 'claude' }
      useAppStore.setState({ sessions: [target], health: nativeHealth, activeSessionIds: new Set([session.id]) })
      const finish = deferred<void>()
      respond = async () => { await finish.promise; return json({ session: target, [result]: true, queued: true, queued_id: 'held' }) }
      const sending = useAppStore.getState().sendPrompt(true, 0, session.id, { deliveryMode: 'followup' })
      useAppStore.setState({ drafts: { [session.id]: 'Next message' }, uploads: { [session.id]: [admittedFile, nextFile] } })
      finish.resolve()
      assert.equal(await sending, true)
      const state = useAppStore.getState()
      assert.equal(state.drafts[session.id], 'Next message')
      assert.deepEqual(state.uploads[session.id], [nextFile])
      assert.match(state.sendErrorsBySession[session.id] ?? '', result === 'delivery_held' ? /held this follow-up/ : /Claude did not confirm receipt/)
      assert.equal(state.error, state.sendErrorsBySession[session.id])
      assert.equal(state.turnAdmissionTokens[session.id], undefined)
      assert.equal(requests.length, 1)
      assert.equal(syncs, 1)
    })
  }

  for (const failure of ['revoked-reading-response', 'invalid-response', 'invalid-envelope'] as const) {
    for (const steer of [false, true]) {
      await test(`${steer ? 'Steer' : 'Send'} retains acceptance after ${failure} without restoring or replaying the submitted draft`, async () => {
        reset()
        const finish = deferred<void>()
        const reading = deferred<void>()
        respond = async () => {
          if (failure !== 'revoked-reading-response') await finish.promise
          if (failure === 'invalid-response') return new Response('not valid JSON', { status: 200 })
          if (failure === 'invalid-envelope') return json(null)
          const response = json({ session, queued: true, queued_id: 'accepted-queued-id' })
          if (failure === 'revoked-reading-response') {
            response.json = async () => { reading.resolve(); await finish.promise; return { session } }
          }
          return response
        }
        const sending = send(steer)
        assert.equal(useAppStore.getState().drafts[session.id], '')
        if (failure === 'revoked-reading-response') await reading.promise
        useAppStore.getState().setSessionDraft(session.id, 'Keep newer dictation', 0)
        const newlyPickedSameId = { ...admittedFile }
        useAppStore.setState({ uploads: { [session.id]: [admittedFile, nextFile, newlyPickedSameId] } })
        const revoke = failure.startsWith('revoked-')
        if (revoke) client.revokeValidation()
        finish.resolve()
        assert.equal(await sending, false, 'the response projection is unavailable even though submission succeeded')
        assert.equal(useAppStore.getState().drafts[session.id], 'Keep newer dictation', 'HTTP success must not restore the submitted text')
        assert.deepEqual(useAppStore.getState().uploads[session.id], [nextFile, newlyPickedSameId])
        assert.match(useAppStore.getState().error ?? '', /accepted.*[Rr]efresh.*before sending it again/u)
        assert.equal(requests.length, 1, 'neither another send nor queue steering is safe from an unusable response')
        assert.equal(syncs, revoke ? 0 : 1, 'read recovery requires a validated connection')
        assert.equal(useAppStore.getState().sendingSessionIds.size, 0)
        assert.equal(useAppStore.getState().turnAdmissionTokens[session.id], undefined)
      })
    }
  }

  for (const replacement of ['identity', 'profile', 'generation', 'selection'] as const) {
    await test(`a received acceptance never projects into a changed ${replacement}`, async () => {
      reset()
      const finish = deferred<void>()
      respond = async () => { await finish.promise; return new Response('invalid JSON', { status: 200 }) }
      const sending = send()
      useAppStore.setState({ drafts: { [session.id]: 'Replacement draft' }, uploads: { [session.id]: [nextFile] },
        error: 'Keep replacement status',
        ...(replacement === 'identity' ? { health: { ...health, server_identity: 'replacement-server' } } : {}),
        ...(replacement === 'profile' ? { activeProfileId: 'replacement-profile' } : {}),
        ...(replacement === 'generation' ? { profileGeneration: 1 } : {}),
        ...(replacement === 'selection' ? { selectedSessionId: 'another-chat' } : {}),
      })
      finish.resolve()
      assert.equal(await sending, false)
      assert.equal(useAppStore.getState().drafts[session.id], 'Replacement draft')
      assert.deepEqual(useAppStore.getState().uploads[session.id], [nextFile])
      assert.equal(useAppStore.getState().error, 'Keep replacement status')
      assert.equal(requests.length, 1)
      assert.equal(syncs, 0)
    })
  }

  await test('a permission failure after switching chats belongs to the admitted draft', async () => {
    reset()
    const token = useAppStore.getState().beginTurnAdmission(session.id)!
    await useAppStore.getState().selectSession('other', 0)
    useAppStore.getState().reportTurnAdmissionError(session.id, token, 'Permission update failed')
    assert.equal(useAppStore.getState().error, null)
    assert.equal(useAppStore.getState().sendErrorsBySession[session.id], 'Permission update failed')
    assert.equal(useAppStore.getState().drafts[session.id], 'Submitted message')
    useAppStore.getState().endTurnAdmission(session.id, token)
    useAppStore.getState().reportTurnAdmissionError(session.id, token, 'Stale error')
    assert.equal(useAppStore.getState().sendErrorsBySession[session.id], 'Permission update failed')
    assert.equal(requests.length, 0)
  })

  for (const accepted of [true, false]) {
    await test(`switching chat during a delayed ${accepted ? 'success' : 'failure'} keeps delivery in its origin`, async () => {
      reset()
      const finish = deferred<void>()
      respond = async () => { await finish.promise; return accepted ? json({ session }) : json({ detail: 'Retry this message' }, 409) }
      const token = useAppStore.getState().beginTurnAdmission(session.id)!
      await useAppStore.getState().selectSession('other', 0)
      useAppStore.setState({ drafts: { ...useAppStore.getState().drafts, other: 'Other draft' }, error: 'Other status' })
      assert.equal(await useAppStore.getState().sendPrompt(false, 0, session.id), false, 'stale callbacks cannot send')
      const sending = useAppStore.getState().sendPrompt(false, 0, session.id, { admissionToken: token })
      assert.equal(requests.length, 1, 'an already admitted send survives navigation during preflight')
      finish.resolve()
      assert.equal(await sending, accepted)
      const state = useAppStore.getState()
      assert.equal(state.selectedSessionId, 'other')
      assert.equal(state.error, 'Other status')
      assert.equal(state.drafts.other, 'Other draft')
      assert.equal(state.drafts[session.id], accepted ? '' : 'Submitted message')
      assert.equal(Boolean(state.sendErrorsBySession[session.id]), !accepted)
      assert.deepEqual(state.uploads[session.id], accepted ? [] : [admittedFile])
      assert.equal(syncs, 1, 'completion cannot reload the destination chat')
      await state.selectSession(session.id, 0)
      useAppStore.getState().clearError()
      assert.equal(useAppStore.getState().sendErrorsBySession[session.id], undefined)
    })
  }

  await test('a definite server rejection restores admitted text alongside newer typing', async () => {
    reset()
    const finish = deferred<void>()
    respond = async () => { await finish.promise; return json({ detail: 'Message rejected' }, 409) }
    const sending = send()
    useAppStore.getState().setSessionDraft(session.id, 'Keep newer typing', 0)
    finish.resolve()
    assert.equal(await sending, false)
    assert.equal(useAppStore.getState().drafts[session.id], 'Submitted message\n\nKeep newer typing')
    assert.deepEqual(useAppStore.getState().uploads[session.id], [admittedFile])
    assert.match(useAppStore.getState().error ?? '', /Message rejected/u)
    assert.equal(requests.length, 1)
  })

  await test('a transport failure without a received success does not claim the message was accepted or retry it', async () => {
    reset()
    respond = async () => { throw new Error('Synthetic transport unavailable') }
    assert.equal(await send(), false)
    assert.equal(useAppStore.getState().drafts[session.id], 'Submitted message')
    assert.deepEqual(useAppStore.getState().uploads[session.id], [admittedFile])
    assert.equal(useAppStore.getState().error, 'Synthetic transport unavailable')
    assert.equal(requests.length, 1)
  })
} finally {
  client.markValidated()
  globalThis.fetch = originalFetch
  useAppStore.setState({ syncSelectedSession: originalSync })
}
