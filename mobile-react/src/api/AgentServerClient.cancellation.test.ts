import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AgentServerClient, AgentServerClientDisposedError, ServerError } from './AgentServerClient'

const nativeCancellation = () => new Error('fetch failed: FetchRequestCanceledException: Fetch request has been canceled (at Expo/NativeResponse.swift:63)')
const originalFetch = globalThis.fetch

function untilAbort(signal: AbortSignal, error: () => Error): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(error())
    else signal.addEventListener('abort', () => reject(error()), { once: true })
  })
}

async function withClient(run: (client: AgentServerClient) => Promise<void>) {
  const client = new AgentServerClient('https://sync.example')
  try { await run(client) }
  finally { client.dispose(); globalThis.fetch = originalFetch }
}

for (const [label, error] of [
  ['Expo cancellation', nativeCancellation],
  ['standard abort', () => new DOMException('The operation was aborted.', 'AbortError')],
] as const) {
  await test(`deadline normalizes ${label} without exposing native details`, () => withClient(async client => {
    globalThis.fetch = (_, init) => untilAbort(init!.signal!, error)
    await assert.rejects(client.health(10), { name: 'AgentServerRequestTimeoutError', message: 'The server request timed out. Please try again.' })
    assert.equal(client.isDisposed, false)
  }))
}

await test('caller cancellation retains its reason even when Expo discards it', () => withClient(async client => {
  globalThis.fetch = (_, init) => untilAbort(init!.signal!, nativeCancellation)
  const controller = new AbortController()
  const reason = new Error('superseded probe')
  const request = client.health(1000, controller.signal)
  controller.abort(reason)
  await assert.rejects(request, error => error === reason)
}))

await test('disposed requests cannot leak a native cancellation', () => withClient(async client => {
  globalThis.fetch = (_, init) => untilAbort(init!.signal!, nativeCancellation)
  const request = client.health()
  client.dispose()
  await assert.rejects(request, AgentServerClientDisposedError)
}))

await test('timeout covers a stalled response body, not only response headers', () => withClient(async client => {
  globalThis.fetch = async (_, init) => ({
    ok: true, status: 200,
    json: () => untilAbort(init!.signal!, nativeCancellation),
  }) as Response
  let guard: ReturnType<typeof setTimeout> | undefined
  try {
    await assert.rejects(Promise.race([
      client.health(10),
      new Promise((_, reject) => { guard = setTimeout(() => reject(new Error('Body was not bounded')), 200) }),
    ]), { name: 'AgentServerRequestTimeoutError' })
  } finally { clearTimeout(guard) }
}))

await test('disposing during body download still rejects as a stale client', () => withClient(async client => {
  let bodyStarted!: () => void
  const started = new Promise<void>(resolve => { bodyStarted = resolve })
  globalThis.fetch = async (_, init) => ({ ok: true, status: 200, json: () => {
    bodyStarted()
    return untilAbort(init!.signal!, nativeCancellation)
  } }) as Response
  const request = client.health()
  await started
  client.dispose()
  let guard: ReturnType<typeof setTimeout> | undefined
  try {
    await assert.rejects(Promise.race([request, new Promise((_, reject) => {
      guard = setTimeout(() => reject(new Error('Body scope detached too early')), 200)
    })]), AgentServerClientDisposedError)
  } finally { clearTimeout(guard) }
}))

await test('unexpected native cancellation is retryable interruption, not intentional cancellation', () => withClient(async client => {
  for (const message of [nativeCancellation().message, 'fetch failed: Fetch request has been canceled']) {
    globalThis.fetch = async () => { throw new Error(message) }
    await assert.rejects(client.health(), { name: 'AgentServerRequestInterruptedError', message: 'The connection was interrupted. Please try again.' })
  }
}))

await test('iOS connection failures become retryable without exposing the Expo exception', () => withClient(async client => {
  for (const reason of [
    'fetch failed: UnexpectedException: The network connection was lost. (at ExpoModulesCore/Promise.swift:56)',
    'fetch failed: The Internet connection appears to be offline.',
    'Network request failed',
    'fetch failed: UnexpectedException: Could not connect to the server. (at ExpoModulesCore/Promise.swift:56)',
  ]) {
    globalThis.fetch = async () => { throw new TypeError(reason) }
    await assert.rejects(client.health(), { name: 'AgentServerRequestInterruptedError', message: 'The connection was interrupted. Please try again.' })
  }
  const certificate = new Error('fetch failed: UnexpectedException: The certificate for this server is invalid. (at ExpoModulesCore/Promise.swift:56)')
  globalThis.fetch = async () => { throw certificate }
  await assert.rejects(client.health(), error => error === certificate)
}))

await test('Expo native timeout is classified as a retryable timeout', () => withClient(async client => {
  globalThis.fetch = async () => { throw new Error('fetch failed: The request timed out.') }
  await assert.rejects(client.health(), {
    name: 'AgentServerRequestTimeoutError',
    message: 'The server request timed out. Please try again.',
  })
}))

await test('a native body reader that never settles after abort cannot strand the request', { timeout: 1000 }, () => withClient(async client => {
  globalThis.fetch = async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }) as Response
  await assert.rejects(client.health(10), { name: 'AgentServerRequestTimeoutError' })
}))

await test('pre-canceled calls do no network work', () => withClient(async client => {
  globalThis.fetch = async () => { assert.fail('A canceled probe reached fetch') }
  const controller = new AbortController()
  const reason = new Error('probe no longer needed')
  controller.abort(reason)
  await assert.rejects(client.health(10, controller.signal), error => error === reason)
}))

await test('a stalled 401 body preserves the HTTP rejection and late completion has no side effects', async () => {
  let finishBody!: (value: unknown) => void
  let reports = 0
  const client = new AgentServerClient('https://sync.example', '', {
    requireValidation: true, onServerError: () => { reports += 1 },
  })
  client.markValidated()
  try {
    globalThis.fetch = async () => ({ ok: false, status: 401, json: () => new Promise(resolve => { finishBody = resolve }) }) as Response
    await assert.rejects(client.health(10), error => error instanceof ServerError && error.status === 401)
    assert.equal(client.isValidated, false)
    assert.equal(reports, 1)
    finishBody({ detail: 'late rejection' })
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(client.isValidated, false)
    assert.equal(reports, 1)
  } finally { client.dispose(); globalThis.fetch = originalFetch }
})

await test('normal completion clears its timer and keeps real server errors intact', () => withClient(async client => {
  let signal!: AbortSignal
  globalThis.fetch = async (_, init) => {
    signal = init!.signal!
    return new Response(JSON.stringify({ ok: true }))
  }
  assert.equal((await client.health(10)).ok, true)
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(signal.aborted, false)
  for (const status of [401, 403, 500]) {
    globalThis.fetch = async () => new Response(JSON.stringify({ detail: 'server rejection' }), { status })
    await assert.rejects(client.health(), error => error instanceof ServerError && error.status === status && error.message === 'server rejection')
  }
  const unknown = new Error('Unexpected application failure')
  globalThis.fetch = async () => { throw unknown }
  await assert.rejects(client.health(), error => error === unknown)
}))

await test('a failed mutation is never automatically replayed', () => withClient(async client => {
  let calls = 0
  globalThis.fetch = async () => { calls += 1; throw nativeCancellation() }
  await assert.rejects(client.markRead('chat', 1), { name: 'AgentServerRequestInterruptedError' })
  assert.equal(calls, 1)
}))

await test('received turn success survives an unreadable body, without retrying the POST', () => withClient(async client => {
  for (const body of ['not JSON', 'null', '{}', '{"session":{"id":"wrong-chat"}}', '{"session":{"id":"chat"},"event":{"session_id":"other"}}']) {
    let calls = 0
    globalThis.fetch = async () => { calls++; return new Response(body, { status: 200 }) }
    await assert.rejects(client.sendTurn('chat', 'Hello', []), { name: 'AgentServerTurnAcceptedError' })
    assert.equal(calls, 1)
  }
}))

await test('native turn modes are single-use admissions and a queue ID never authorizes automatic Run now', () => withClient(async client => {
  const requests: unknown[] = []
  globalThis.fetch = async (input, init) => {
    assert.equal(new URL(String(input)).pathname, '/api/sessions/chat/turns')
    assert.equal(init?.method, 'POST')
    requests.push(JSON.parse(String(init?.body)))
    return Response.json({ session: { id: 'chat' }, queued: true, queued_id: 'new' })
  }
  for (const mode of ['steer', 'followup'] as const) {
    const delivery = client.retainTurnDelivery('chat')
    await delivery.sendTurn('', ['one'], 'model', 'high', ['interactive'], [], [], mode)
    assert.deepEqual(requests.at(-1), {
      delivery_mode: mode, prompt: '', file_ids: ['one'], model: 'model', effort: 'high', client_capabilities: ['interactive'],
    })
    await assert.rejects(delivery.sendTurn('duplicate', []), /cannot submit/)
    await assert.rejects(delivery.queue(), /no pending queue lookup/)
    await assert.rejects(delivery.runQueuedNow('new'), /outside the submitted turn/)
    delivery.release()
  }
  assert.equal(requests.length, 2)
}))

await test('received success with a stalled body stays accepted when the transport deadline expires', () => withClient(async client => {
  const setTimer = globalThis.setTimeout
  globalThis.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
    setTimer(handler, delay === 30_000 ? 10 : delay, ...args)) as typeof setTimeout
  try {
    globalThis.fetch = async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }) as Response
    await assert.rejects(client.sendTurn('chat', 'Hello', []), { name: 'AgentServerTurnAcceptedError' })
  } finally { globalThis.setTimeout = setTimer }
}))

await test('a rejection or pre-response failure never claims turn acceptance', () => withClient(async client => {
  globalThis.fetch = async () => new Response(JSON.stringify({ detail: 'Rejected' }), { status: 409 })
  await assert.rejects(client.sendTurn('chat', 'Hello', []), error => error instanceof ServerError && error.status === 409)
  globalThis.fetch = async () => { throw nativeCancellation() }
  await assert.rejects(client.sendTurn('chat', 'Hello', []), { name: 'AgentServerRequestInterruptedError' })
}))

await test('navigation cancels ordinary reads but finishes one submitted turn and its own queue continuation at the original server', async () => {
  const client = new AgentServerClient('https://origin.example', 'original-token', { requireValidation: true })
  const requests: string[] = []
  let acknowledge!: (response: Response) => void
  try {
    assert.throws(() => client.retainTurnDelivery('chat'), { name: 'AgentServerClientUnvalidatedError' })
    client.markValidated()
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      assert.equal(url.origin, 'https://origin.example')
      requests.push(url.pathname)
      if (url.pathname === '/api/health') return untilAbort(init!.signal!, nativeCancellation)
      assert.equal(new Headers(init!.headers).get('X-ZenithDock-Token'), 'original-token')
      assert.equal(init?.redirect, 'error')
      if (url.pathname.endsWith('/turns')) return new Promise(resolve => { acknowledge = resolve })
      assert.equal(url.pathname, '/api/sessions/chat/queue/new/run-now')
      return Response.json({ queued_id: 'new', accepted: true })
    }
    const pendingRead = client.health()
    const delivery = client.retainTurnDelivery('chat')
    const unused = client.retainTurnDelivery('other')
    const pendingSend = delivery.sendTurn('Follow up', [])
    client.disposeForNavigation()
    assert.equal(client.isDisposed, true)
    await assert.rejects(pendingRead, AgentServerClientDisposedError)
    await assert.rejects(client.health(), AgentServerClientDisposedError)
    await assert.rejects(client.sendTurn('other', 'No', []), AgentServerClientDisposedError)
    await assert.rejects(unused.sendTurn('No', []), AgentServerClientDisposedError)
    acknowledge(Response.json({ session: { id: 'chat' }, queued_id: 'new', queued: true }))
    assert.equal((await pendingSend).queued_id, 'new')
    await assert.rejects(delivery.runQueuedNow('unrelated'), /outside the submitted turn/)
    await assert.rejects(delivery.queue(), /no pending queue lookup/)
    await delivery.runQueuedNow('new')
    await assert.rejects(delivery.runQueuedNow('new'), /outside the submitted turn/)
    delivery.release()
    unused.release()
    await assert.rejects(delivery.runQueuedNow('new'), AgentServerClientDisposedError)
    assert.deepEqual(requests, ['/api/health', '/api/sessions/chat/turns', '/api/sessions/chat/queue/new/run-now'])
  } finally { client.dispose(); globalThis.fetch = originalFetch }
})

await test('an explicitly admitted Send now survives navigation only for its selected queue ID', () => withClient(async client => {
  const delivery = client.retainTurnDelivery('chat', { queuedId: 'chosen' })
  const calls: string[][] = []
  client.runQueuedNow = async (sessionId, queuedId) => {
    calls.push([sessionId, queuedId])
    return { accepted: true } as Awaited<ReturnType<typeof client.runQueuedNow>>
  }
  await assert.rejects(delivery.sendTurn('unrelated', []), /cannot submit/)
  client.disposeForNavigation()
  await assert.rejects(delivery.runQueuedNow('different'), /outside the submitted turn/)
  await delivery.runQueuedNow('chosen')
  await assert.rejects(delivery.runQueuedNow('chosen'), /outside the submitted turn/)
  assert.deepEqual(calls, [['chat', 'chosen']])
  delivery.release()
}))

await test('a legacy receipt can steer only a unique newly queued matching user turn', () => withClient(async client => {
  const actions: string[] = []
  let ambiguous = false
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname
    actions.push(path)
    if (path.endsWith('/turns')) return Response.json({ session: { id: 'chat' }, queued: true })
    if (path.endsWith('/run-now')) return Response.json({ accepted: true })
    assert.equal(init?.redirect, 'error')
    const existing = { prompt: 'Echo', queued_id: 'old' }
    return Response.json({ session: { id: 'chat' }, queued_turns: [
      existing, { ...existing, queued_id: 'foreign', session_id: 'other' },
      { ...existing, queued_id: 'pending', claude_followup_pending: true },
      { ...existing, queued_id: 'agent', purpose: 'cross_chat_handoff_delivery' },
      { ...existing, queued_id: 'different', prompt: 'Different' }, { ...existing, queued_id: 'mine' },
      ...(ambiguous ? [{ ...existing, queued_id: 'also-matching' }] : []),
    ] })
  }
  for (const duplicate of [false, true]) {
    ambiguous = duplicate
    const delivery = client.retainTurnDelivery('chat', { previousQueuedIds: new Set(['old']) })
    await delivery.sendTurn(' Echo ', [])
    if (duplicate) client.disposeForNavigation()
    await delivery.queue()
    await assert.rejects(delivery.queue(), /no pending queue lookup/)
    for (const id of ['old', 'agent', 'different', 'foreign', 'pending']) {
      await assert.rejects(delivery.runQueuedNow(id), /outside the submitted turn/)
    }
    if (duplicate) await assert.rejects(delivery.runQueuedNow('mine'), /outside the submitted turn/)
    else await delivery.runQueuedNow('mine')
    delivery.release()
  }
  assert.equal(actions.filter(path => path.endsWith('/run-now')).length, 1)
}))

for (const action of ['release', 'dispose', 'configure', 'revoke'] as const) {
  await test(action + ' cancels an outstanding retained turn after navigation', () => withClient(async client => {
    let signal!: AbortSignal
    globalThis.fetch = async (_, init) => { signal = init!.signal!; return untilAbort(signal, nativeCancellation) }
    const delivery = client.retainTurnDelivery('chat')
    const sent = delivery.sendTurn('draft', [])
    client.disposeForNavigation()
    assert.equal(signal.aborted, false)
    if (action === 'release') delivery.release()
    if (action === 'dispose') client.dispose()
    if (action === 'configure') assert.throws(() => client.configure('https://other.example', 'other'), AgentServerClientDisposedError)
    if (action === 'revoke') client.revokeValidation()
    await assert.rejects(sent, AgentServerClientDisposedError)
    assert.equal(signal.aborted, true)
    await assert.rejects(delivery.queue(), AgentServerClientDisposedError)
  }))
}

await test('a 401 from a retained request revokes every old delivery without reporting into the next profile', async () => {
  let reports = 0
  const client = new AgentServerClient('https://origin.example', '', {
    onAuthorizationFailure: () => { reports++ }, onServerError: () => { reports++ },
  })
  try {
    let rejectCredentials!: (response: Response) => void
    globalThis.fetch = async (input, init) => String(input).includes('/unauthorized/')
      ? new Promise(resolve => { rejectCredentials = resolve })
      : untilAbort(init!.signal!, nativeCancellation)
    const pending = client.retainTurnDelivery('other').sendTurn('other', [])
    const unauthorized = client.retainTurnDelivery('unauthorized').sendTurn('test', [])
    client.disposeForNavigation()
    rejectCredentials(Response.json({ detail: 'expired' }, { status: 401 }))
    await assert.rejects(unauthorized, error => error instanceof ServerError && error.status === 401)
    await assert.rejects(pending, AgentServerClientDisposedError)
    assert.equal(reports, 0)
  } finally { client.dispose(); globalThis.fetch = originalFetch }
})
