import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AgentServerClient, AgentServerClientDisposedError, AgentServerClientUnvalidatedError, ServerError,
} from './AgentServerClient'

const base = 'https://fixture.invalid/mount'
const voices = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }]

test('Codex voice reads and explicit selections use the native account route and no browser credentials', async t => {
  const client = new AgentServerClient(base, 'fixture')
  t.after(() => client.dispose())
  const request = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, base + '/api/sessions/chat_1/voice/settings')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    const write = init.method === 'POST'
    assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
      'x-agentsdock-token': 'fixture', ...(write ? { 'content-type': 'application/json' } : {}),
    })
    if (write) assert.deepEqual(JSON.parse(String(init.body)), { voice: 'b' })
    else {
      assert.equal(init.method ?? 'GET', 'GET')
      assert.equal(init.body, undefined)
    }
    return Response.json({ selected: write ? 'b' : 'a', voices })
  })
  assert.deepEqual(await client.voiceSettings('chat_1'), { selected: 'a', voices })
  assert.deepEqual(await client.selectVoice('chat_1', 'b'), { selected: 'b', voices })
  assert.equal(request.mock.callCount(), 2)
})

test('voice settings reject invalid input, malformed results and account conflicts without retrying', async t => {
  const client = new AgentServerClient(base, 'fixture')
  t.after(() => client.dispose())
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ detail: 'Account changed' }, { status: 409 }))
  await assert.rejects(client.voiceSettings('../bad'), /Invalid voice chat/)
  await assert.rejects(client.selectVoice('chat', ''), /Invalid Codex voice/)
  await assert.rejects(client.selectVoice('chat', 'a'.repeat(129)), /Invalid Codex voice/)
  assert.equal(request.mock.callCount(), 0)
  await assert.rejects(client.selectVoice('chat', 'b'), (error: unknown) => error instanceof ServerError && error.status === 409)
  assert.equal(request.mock.callCount(), 1)
  for (const result of [null, { voices }, { selected: 'a', voices: [] }, { selected: 'a', voices: [{ id: 'a', name: 1 }] }]) {
    request.mock.mockImplementation(async () => Response.json(result))
    await assert.rejects(client.voiceSettings('chat'), /invalid voice settings/)
  }
})

test('voice settings never accept an unvalidated request or a late selection after disposal', async t => {
  const client = new AgentServerClient(base, 'fixture', { requireValidation: true })
  const response = Promise.withResolvers<Response>()
  const request = t.mock.method(globalThis, 'fetch', () => response.promise)
  await assert.rejects(client.voiceSettings('chat'), AgentServerClientUnvalidatedError)
  assert.equal(request.mock.callCount(), 0)
  client.markValidated()
  const pending = client.selectVoice('chat', 'b')
  client.dispose()
  response.resolve(Response.json({ selected: 'b', voices }))
  await assert.rejects(pending, AgentServerClientDisposedError)
})
