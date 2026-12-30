import assert from 'node:assert/strict'
import test from 'node:test'
import { __scheduledNotifications } from '../../tests/mocks/expo-notifications'
import { createStoredServerProfile } from '../lib/server-profiles'
import type { Event, Session, TimelinePage } from '../types'
import { client, useAppStore } from './useAppStore'
import { useNotificationPreviewStore } from './useNotificationPreviewStore'

test('session refresh schedules exact unread previews and checks privacy again after an in-flight lookup', async () => {
  const original = { health: client.health, sessions: client.sessions, sessionPage: client.sessionPage, markRead: client.markRead }
  const profile = createStoredServerProfile({ serverURL: 'https://fixture.example', serverIdentity: 'fixture' }, 'uninitialized')
  const generic = 'You got a new message.'
  let chat: Session = { id: 'chat', title: 'Chat', backend: 'codex', latest_agent_event_seq: 1, last_read_agent_event_seq: 1 }
  let finishPage: ((page: TimelinePage) => void) | undefined
  const requests: Parameters<typeof client.sessionPage>[] = []
  const settle = () => new Promise<void>(resolve => setImmediate(resolve))
  const bodies = () => __scheduledNotifications.splice(0).map(request => request.content.body)
  const reply = (patch: Partial<Event> = {}): Event => ({
    id: 'reply', seq: chat.latest_agent_event_seq!, type: 'assistant_text', session_id: chat.id, ts: '', text: 'A visible reply.', ...patch,
  })

  client.health = async () => ({ ok: true, server_identity: 'fixture', api_contract_version: 9 })
  client.sessions = async () => [chat]
  client.sessionPage = (...args) => {
    requests.push(args)
    return new Promise(resolve => { finishPage = resolve })
  }
  client.markRead = async (_id, seq) => ({ ...chat, last_read_agent_event_seq: seq })
  useAppStore.setState({
    connected: true, initialized: true, serverConfigured: true, profileGeneration: 0, activeProfileId: profile.id,
    profiles: [{ ...profile, cachedUnreadCount: 0, connectionState: 'online' }], sessions: [chat], selectedSessionId: null,
  })

  async function refresh(type = 'assistant_text') {
    chat = { ...chat, latest_agent_event_seq: chat.latest_agent_event_seq! + 1, latest_agent_event_type: type }
    await useAppStore.getState().refreshSessions()
    await settle()
  }
  async function beginLookup(type = 'assistant_text') {
    const start = requests.length
    await refresh(type)
    assert.deepEqual(requests.slice(start), [[chat.id, { after: chat.latest_agent_event_seq! - 1, limit: 1, tail: false, visible: true }]])
    assert.deepEqual(bodies(), [], 'notification should wait for the requested event')
  }
  async function deliver(events: Event[], pageChat = chat) {
    assert.ok(finishPage)
    finishPage({ session: pageChat, events, has_more: false, queued_turns: [] })
    finishPage = undefined
    await settle()
  }

  try {
    await beginLookup()
    await deliver([reply()])
    assert.deepEqual(bodies(), ['A visible reply.'])
    await useAppStore.getState().refreshSessions()
    assert.equal(requests.length, 1, 'the same summary cursor should not fetch twice')
    assert.deepEqual(bodies(), [])

    const cachedReply = reply({ seq: chat.latest_agent_event_seq! + 1, type: 'artifact_created', artifact: { id: 'file', filename: '/private/out/report.pdf' } })
    useAppStore.setState({ snapshots: { [chat.id]: { session: chat, events: [cachedReply], files: [], filesTotal: 0, queuedTurns: [], hasMore: false, cachedAt: 1 } } })
    await refresh('artifact_created')
    assert.deepEqual(bodies(), ['report.pdf'])
    assert.equal(requests.length, 1, 'an exact snapshot match should avoid the network')

    await useNotificationPreviewStore.getState().setEnabled(false)
    await refresh()
    assert.deepEqual(bodies(), [generic])
    assert.equal(requests.length, 1, 'a device with previews disabled should never fetch the content')

    await useNotificationPreviewStore.getState().setEnabled(true)
    await beginLookup()
    await useNotificationPreviewStore.getState().setEnabled(false)
    await deliver([reply()])
    assert.deepEqual(bodies(), [generic], 'opting out while fetching must redact the pending alert')

    await useNotificationPreviewStore.getState().setEnabled(true)
    await beginLookup()
    useAppStore.setState({ selectedSessionId: chat.id, mobileChatOpen: true })
    await deliver([reply()])
    assert.deepEqual(bodies(), [], 'opening the chat cancels pending delivery')
    useAppStore.setState({ selectedSessionId: null, mobileChatOpen: false })

    await beginLookup()
    await useAppStore.getState().markRead(chat.id)
    await deliver([reply()])
    assert.deepEqual(bodies(), [], 'marking the chat read cancels pending delivery')

    for (const patch of [{ session_id: 'other' }, { seq: 1 }, { type: 'turn_started' }]) {
      await beginLookup()
      await deliver([reply(patch)])
      assert.deepEqual(bodies(), [generic], 'an unrelated event must never supply notification content')
    }
    await beginLookup()
    await deliver([], chat)
    assert.deepEqual(bodies(), [generic])
    await beginLookup()
    await deliver([reply()], { ...chat, id: 'other' })
    assert.deepEqual(bodies(), [generic], 'page ownership must match the summary')
  } finally {
    Object.assign(client, original)
  }
})
