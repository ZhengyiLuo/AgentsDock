import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AgentServerClient } from './AgentServerClient'

await test('mailbox pages and delete receipts stay bound to the requested chat and message', async () => {
  const session = 'scope/chat', id = 'letter/#1'
  const message = {
    message_id: id, source_session_id: 'peer', source_title: 'Peer',
    target_session_id: session, conversation_id: 'pair', conversation_mode: 'async_route_v1',
    delivery_mode: 'mailbox', state: 'unread', body: 'Hello', body_chars: 5,
    body_sha256: 'a'.repeat(64), message_revision: 0, reply_to_message_id: null,
    created_at: '2026-11-29T22:00:00Z', received_at: '2026-11-29T22:00:00Z', read_at: null,
  }
  const page = { session_id: session, messages: [message], senders: [], has_more: true, next_cursor: '20' }
  const deleted = { ok: true, session_id: session, message_id: id, state: 'deleted' }
  const client = new AgentServerClient('https://fixture.invalid', 'fixture-token')
  const fetch = globalThis.fetch
  let answer: unknown = page
  const calls: { url: string; method: string }[] = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method || 'GET' })
    return new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } })
  }
  try {
    assert.deepEqual(await client.chatInbox(session, '10', 2), page)
    assert.deepEqual(calls[0], { url: 'https://fixture.invalid/api/sessions/scope%2Fchat/inbox?limit=2&cursor=10', method: 'GET' })
    await assert.rejects(client.chatInbox(session, '1&other'), /page request/)
    await assert.rejects(client.chatInbox(session, null, 26), /page request/)
    assert.equal(calls.length, 1)
    for (const invalid of [{ ...page, session_id: 'other' }, { ...page, messages: [message, message] },
      { ...page, messages: [{ ...message, target_session_id: 'other' }] }, { ...page, next_cursor: null }]) {
      answer = invalid
      await assert.rejects(client.chatInbox(session), /Invalid chat inbox/)
    }
    answer = deleted
    assert.deepEqual(await client.deleteChatInboxMessage(session, id), deleted)
    assert.deepEqual(calls.at(-1), { url: 'https://fixture.invalid/api/sessions/scope%2Fchat/inbox/letter%2F%231', method: 'DELETE' })
    for (const invalid of [{ ...deleted, message_id: 'other' }, { ...deleted, session_id: 'other' }, { ...deleted, state: 'read' }]) {
      answer = invalid
      await assert.rejects(client.deleteChatInboxMessage(session, id), /deletion receipt/)
    }
  } finally { client.dispose(); globalThis.fetch = fetch }
})
