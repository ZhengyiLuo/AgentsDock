import assert from 'node:assert/strict'
import { AppState as NativeAppState } from 'react-native'
import * as Notifications from 'expo-notifications'
import type { Event, PublicServerProfile, Session, TimelinePage } from '../types'
import { client, useAppStore } from './useAppStore'
import { useLanguageStore } from './useLanguageStore'

const notices = Notifications as typeof Notifications & {
  __scheduledNotifications(): Array<{ identifier: string; content: { title: string; body: string; data: Record<string, string> } }>
  __handleNotification(notification: unknown): Promise<{ shouldShowBanner: boolean }>
}
const appState = NativeAppState as typeof NativeAppState & { __emitAppState(value: string): void }
const base: Session = { id: 'notification-qa', title: 'Notification QA', backend: 'codex', latest_event_seq: 1, latest_agent_event_seq: 1, last_read_agent_event_seq: 1 }
let remote = { ...base }
let terminal: Event | null = null
let receive!: (event: Event) => void
const initialClient = client
const original = { page: client.sessionPage, stream: client.stream, files: client.files, read: client.markRead, health: client.health, sessions: client.sessions, registerPush: client.registerPushSubscription }
const health = { ok: true, server_identity: 'uninitialized', api_contract_version: 9, capabilities: { mobile_completion_push_v1: { available: true } } }
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
const event = (seq: number, patch: Partial<Event> = {}): Event => ({ id: `event-${seq}`, session_id: base.id, seq, ts: new Date().toISOString(), type: 'turn_finished', exit_code: 0, run_id: `run-${seq}`, ...patch })

client.markValidated()
client.sessionPage = async (_id, options) => {
  if (options?.before) {
    assert.equal(options.visible, false, 'terminal metadata without result text must not be filtered out')
    assert.equal(options.limit, 1, 'completion lookup does not download the transcript')
  }
  return { session: remote, events: options?.before && terminal ? [terminal] : [], queued_turns: [], total: 0, has_more: false, latest_seq: remote.latest_event_seq, semantic_paging: true } as TimelinePage
}
client.files = async () => ({ files: [], total: 0, offset: 0, limit: 60, has_more: false })
client.markRead = async () => remote
client.health = async () => health
client.sessions = async () => [remote]
client.stream = (_id, _after, onEvent, onState) => { receive = onEvent; onState(true); return () => {} }

try {
  await useLanguageStore.getState().hydrate()
  await useLanguageStore.getState().setPreference('en')
  appState.__emitAppState('active')
  useAppStore.setState({ initialized: true, activeProfileId: 'uninitialized', profiles: [{ id: 'uninitialized', serverIdentity: 'uninitialized', serverConfigured: true } as PublicServerProfile], profileGeneration: 0, serverConfigured: true, connected: true, connecting: false, workspaceAdopting: false, health, sessions: [base], selectedSessionId: base.id, snapshots: {}, syncStatus: 'cached', liveConnected: false })
  const registeredLocales: string[] = []
  let finishRegistration!: () => void
  client.registerPushSubscription = async value => {
    registeredLocales.push(value.locale)
    if (registeredLocales.length === 1) await new Promise<void>(resolve => { finishRegistration = resolve })
    return { ok: true, expires_at: 9999 }
  }
  await useLanguageStore.getState().setPreference('zh-CN')
  await flush()
  assert.deepEqual(registeredLocales, ['zh-CN'], 'changing the app language updates remote push without reconnecting')
  await useLanguageStore.getState().setPreference('en')
  await flush()
  assert.deepEqual(registeredLocales, ['zh-CN'], 'locale writes are serialized while a previous registration is pending')
  finishRegistration()
  await flush()
  assert.deepEqual(registeredLocales, ['zh-CN', 'en'], 'the final remote locale matches the current app language')
  await useAppStore.getState().selectSession(base.id)
  receive(event(2, { type: 'assistant_text', text: 'Working' }))
  assert.equal(notices.__scheduledNotifications().length, 0, 'progress is not completion')
  receive(event(3))
  await flush()
  assert.equal(notices.__scheduledNotifications().length, 1, 'selected, previously read chat still gets completion')
  assert.match(notices.__scheduledNotifications()[0].content.title, /Notification QA/)
  assert.equal(notices.__scheduledNotifications()[0].content.data.sessionId, base.id)
  assert.equal(notices.__scheduledNotifications()[0].content.data.serverIdentity, 'profile:uninitialized')
  const localNotice = notices.__scheduledNotifications()[0]
  assert.equal((await notices.__handleNotification({ request: { content: { data: {
    ...localNotice.content.data, notificationKey: localNotice.identifier,
  } } } })).shouldShowBanner, false, 'remote delivery after the local banner is suppressed')
  assert.equal((await notices.__handleNotification({ request: { content: { data: {
    ...localNotice.content.data, notificationKey: 'removed-profile-notice', profileId: 'removed',
  } } } })).shouldShowBanner, false, 'a removed profile cannot display a foreground push')
  receive(event(3))
  receive(event(4, { run_id: 'run-3' }))
  await flush()
  assert.equal(notices.__scheduledNotifications().length, 1, 'stream replay and duplicate run completion are deduplicated')
  receive(event(5, { exit_code: 1 }))
  receive(event(6, { stopped: true }))
  receive(event(7, { imported: true }))
  await flush()
  assert.equal(notices.__scheduledNotifications().length, 1)
  receive(event(8))
  await flush()
  assert.equal(notices.__scheduledNotifications().length, 2, 'another task in the same chat notifies again')

  useAppStore.setState({ selectedSessionId: null })
  terminal = event(9)
  remote = { ...base, latest_event_seq: 9, latest_agent_event_seq: 9, latest_agent_event_type: 'turn_finished' }
  await useAppStore.getState().refreshSessions()
  await flush()
  assert.equal(notices.__scheduledNotifications().length, 3, 'a list-only chat validates the terminal event and notifies')
  await useAppStore.getState().refreshSessions()
  await flush()
  assert.equal(notices.__scheduledNotifications().length, 3, 'repeated list refresh does not notify again')
  terminal = event(10, { exit_code: 1 })
  remote = { ...remote, latest_event_seq: 10, latest_agent_event_seq: 10 }
  await useAppStore.getState().refreshSessions()
  await flush()
  assert.equal(notices.__scheduledNotifications().length, 3, 'a summary terminal is not assumed successful')
  terminal = event(11, { session_id: 'different-chat' })
  remote = { ...remote, latest_event_seq: 11, latest_agent_event_seq: 11 }
  await useAppStore.getState().refreshSessions()
  await flush()
  assert.equal(notices.__scheduledNotifications().length, 3, 'a mismatched terminal is not attributed to this chat')
  terminal = event(12)
  remote = { ...remote, latest_event_seq: 12, latest_event_type: 'turn_finished', latest_agent_event_type: 'assistant_text' }
  await useAppStore.getState().refreshSessions()
  await flush()
  assert.equal(notices.__scheduledNotifications().length, 4, 'a textless completion is discovered from lifecycle metadata')
  assert.equal(useAppStore.getState().sessions[0].last_read_agent_event_seq, 1, 'delivery does not mark an unopened chat read')

  let resolvePage!: (page: TimelinePage) => void
  client.sessionPage = () => new Promise(resolve => { resolvePage = resolve })
  remote = { ...remote, latest_event_seq: 13 }
  await useAppStore.getState().refreshSessions()
  await flush()
  await useAppStore.getState().removeServerProfile('uninitialized')
  resolvePage({ session: remote, events: [event(13)] } as TimelinePage)
  await flush()
  assert.equal(notices.__scheduledNotifications().length, 4, 'a late response after switching connection scope cannot notify')
  console.log('task completion stream, summary, duplicate, failure, and routing regressions passed')
} finally {
  appState.__emitAppState('background')
  await useAppStore.getState().selectSession(null)
  initialClient.sessionPage = original.page
  initialClient.stream = original.stream
  initialClient.files = original.files
  initialClient.markRead = original.read
  initialClient.health = original.health
  initialClient.sessions = original.sessions
  initialClient.registerPushSubscription = original.registerPush
}
