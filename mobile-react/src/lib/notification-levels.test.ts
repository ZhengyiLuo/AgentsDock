import assert from 'node:assert/strict'
import test from 'node:test'
import type { Event, Session } from '../types'
import { notificationForEvent, notificationForSessionUpdate, ordinaryNotificationPreview, sessionAttentionLevel } from './notification-levels'

const session = (patch: Partial<Session> = {}): Session => ({ id: 'chat', title: 'QA chat', backend: 'codex', ...patch })
const event = (type: string, patch: Partial<Event> = {}): Event => ({ id: `event-${type}`, seq: 4, session_id: 'chat', type, ts: '2026-10-20T12:00:00Z', run_id: 'run-a', ...patch })

test('unread levels clear after the chat is opened, while preserving explicit agent priority', () => {
  assert.equal(sessionAttentionLevel(session()), null)
  assert.equal(sessionAttentionLevel(session({ manual_unread: true })), 'normal')
  assert.equal(sessionAttentionLevel(session({ latest_agent_event_seq: 5, last_read_agent_event_seq: 2 })), 'normal')
  assert.equal(sessionAttentionLevel(session({ latest_agent_event_seq: 5, last_read_agent_event_seq: 2, latest_agent_event_type: 'job_finished' })), 'normal')
  assert.equal(sessionAttentionLevel(session({ latest_agent_event_seq: 5, last_read_agent_event_seq: 2, codex_goal: { status: 'complete', updatedAt: 1_792_548_756 } as Session['codex_goal'] })), 'normal')
  assert.equal(sessionAttentionLevel(session({ latest_agent_event_seq: 5, last_read_agent_event_seq: 2, codex_goal_status: 'complete', codex_goal_updated_at: 1_792_548_756 })), 'normal')
  assert.equal(sessionAttentionLevel(session({ latest_agent_event_seq: 5, last_read_agent_event_seq: 2, codex_goal: { status: 'complete', updatedAt: 1_792_548_756 } as Session['codex_goal'], codex_goal_status: 'active' })), 'normal')
  assert.equal(sessionAttentionLevel(session({ latest_agent_event_seq: 6, last_read_agent_event_seq: 5, last_read_agent_event_at: '2026-10-21T02:13:00Z', codex_goal: { status: 'complete', updatedAt: 1_792_548_756 } as Session['codex_goal'] })), 'normal')
  assert.equal(sessionAttentionLevel(session({ codex_needs_user_action: true })), null)
  assert.equal(sessionAttentionLevel(session({ manual_unread: true, codex_needs_user_action: true })), 'normal')
  assert.equal(sessionAttentionLevel(session({ manual_unread: true, unread_notification_level: 'important', latest_agent_event_type: 'assistant_text' })), 'important')
  assert.equal(sessionAttentionLevel(session({ manual_unread: true, unread_notification_level: null, codex_needs_user_action: true, latest_agent_event_type: 'job_finished' })), 'normal')
  assert.equal(sessionAttentionLevel(session({ manual_unread: true, emergency_alert: { id: 'alert', status: 'active', severity: 'critical', message: 'Test incident', raised_at: '2026-10-20T12:00:00Z' } })), 'emergency')
  assert.equal(sessionAttentionLevel(session({ emergency_alert: { id: 'alert', status: 'acknowledged', severity: 'critical', message: 'Test incident', raised_at: '2026-10-20T12:00:00Z' } })), null)
})

test('system notifications have distinct copy and stable per-action keys', () => {
  assert.deepEqual(notificationForEvent(event('assistant_text'), session()), { level: 'normal', title: 'QA chat', body: 'You got a new message.', key: 'run:run-a' })
  assert.equal(notificationForEvent(event('turn_finished'), session()), null)
  assert.equal(notificationForEvent(event('codex_goal_updated', { goal: { status: 'complete' } as Event['goal'] }), session())?.level, 'normal')
  assert.equal(notificationForEvent(event('codex_goal_updated', { goal: { status: 'active' } as Event['goal'] }), session()), null)
  assert.deepEqual(notificationForEvent(event('codex_interaction_requested', { interaction_id: 'request-a' }), session()), { level: 'normal', title: 'Action needed · QA chat', body: 'The agent needs your input.', key: 'interaction:request-a' })
  assert.equal(notificationForEvent(event('job_finished'), session())?.level, 'normal')
  assert.equal(notificationForEvent(event('job_finished'), session({ unread_notification_level: null }))?.level, 'normal')
  assert.equal(notificationForEvent(event('job_error'), session())?.level, 'normal')
  assert.equal(notificationForEvent(event('file_uploaded'), session()), null)
  assert.equal(notificationForEvent(event('emergency_alert_raised', { emergency_alert_id: 'alert-a', message: 'Test incident' }), session())?.level, 'emergency')
  assert.deepEqual(notificationForEvent(event('agent_notification', { notification_level: 'important', message: 'Please review the result' }), session()), { level: 'important', title: 'Important · QA chat', body: 'Please review the result', key: 'agent-notification:4' })
  assert.equal(notificationForEvent(event('assistant_text', { seq: 6 }), session({ unread_notification_level: 'important', unread_notification_seq: 4 })), null)
  assert.equal(notificationForEvent(event('turn_started'), session()), null)
})

test('list refresh notices only newly arrived messages and newly urgent states', () => {
  const before = session({ latest_agent_event_seq: 3, last_read_agent_event_seq: 3 })
  assert.equal(notificationForSessionUpdate(undefined, before), null)
  assert.equal(notificationForSessionUpdate(before, before), null)
  assert.equal(notificationForSessionUpdate(before, { ...before, latest_agent_event_seq: 4 })?.level, 'normal')
  assert.equal(notificationForSessionUpdate(before, { ...before, latest_agent_event_seq: 4, latest_agent_event_type: 'job_finished' })?.level, 'normal')
  assert.equal(notificationForSessionUpdate(before, { ...before, latest_agent_event_seq: 4, latest_agent_event_type: 'job_finished', unread_notification_level: null })?.level, 'normal')
  const completedGoal = { status: 'complete', updatedAt: 1_792_548_756 } as Session['codex_goal']
  assert.equal(notificationForSessionUpdate(before, { ...before, latest_agent_event_seq: 4, codex_goal: completedGoal })?.level, 'normal')
  assert.equal(notificationForSessionUpdate({ ...before, codex_goal: completedGoal }, { ...before, latest_agent_event_seq: 4, codex_goal: completedGoal, last_read_agent_event_at: '2026-10-21T02:13:00Z' })?.level, 'normal')
  assert.equal(notificationForSessionUpdate(before, { ...before, codex_needs_user_action: true })?.level, 'normal')
  assert.equal(notificationForSessionUpdate(before, { ...before, emergency_alert: { id: 'alert', status: 'active', severity: 'critical', message: 'Test incident', raised_at: '2026-10-20T12:00:00Z' } })?.level, 'emergency')
  const important = { ...before, latest_agent_event_seq: 4, latest_agent_event_type: 'agent_notification', unread_notification_level: 'important' as const, unread_notification_seq: 4, latest_notification_level: 'important' as const, latest_notification_message: 'Review now' }
  assert.deepEqual(notificationForSessionUpdate(before, important), { level: 'important', title: 'Important · QA chat', body: 'Review now', key: 'agent-notification:4' })
  assert.deepEqual(notificationForSessionUpdate(before, { ...important, latest_agent_event_seq: 7, latest_agent_event_type: 'turn_finished' }), { level: 'important', title: 'Important · QA chat', body: 'Review now', key: 'agent-notification:4' })
  assert.equal(notificationForSessionUpdate(important, { ...important, latest_agent_event_seq: 7, latest_agent_event_type: 'turn_finished' }), null)
  assert.equal(notificationForSessionUpdate({ ...before, codex_needs_user_action: true }, { ...before, codex_needs_user_action: true }), null)
})

test('assistant previews use bounded, single-line visible text and preserve the run key', () => {
  const reply = event('assistant_text', { text: '## Ready\n\n- **Review** the [report](/private/project/report.pdf) and `summary`.' })
  assert.deepEqual(notificationForEvent(reply, session()), {
    level: 'normal', title: 'QA chat', body: 'Ready Review the report and summary.', key: 'run:run-a',
  })
  const long = event('assistant_text', { text: 'a'.repeat(158) + '😀' + 'x'.repeat(500) })
  assert.equal(ordinaryNotificationPreview(long), 'a'.repeat(158) + '…')
  assert.equal(ordinaryNotificationPreview(event('turn_finished', { result_text: '已完成。' })), '已完成。')
  assert.equal(notificationForEvent(event('turn_finished', { result_text: '已完成。' }), session()), null)
})

test('ordinary notifications never borrow previews from internal fields or envelopes', () => {
  const fallback = 'You got a new message.'
  const privateFields = { prompt: 'private prompt', output: 'tool output', message: 'system message', result_text: 'mismatched result' }
  for (const patch of [
    privateFields, { text: ' \n\u200b\t' }, { text: '<system-reminder>private reminder</system-reminder>' },
    { text: '[AgentsDock delivery kind=reply leg=2/2 origin=route]\ninternal' },
    { text: '<codex_internal_context source="goal">Continue working toward the active thread goal. <objective>Internal</objective></codex_internal_context>' },
    { text: 'internal', metadata_only: true }, { text: 'internal', provider_generated: true },
    { text: 'Unread peer mail is available in this chat. Use the provider.' },
    { text: 'user_delegation.source_user_instruction: private' },
    { text: 'private reasoning', phase: 'analysis' },
  ]) {
    assert.equal(notificationForEvent(event('assistant_text', patch), session())?.body, fallback)
  }
  assert.equal(ordinaryNotificationPreview(event('assistant_text', { text: 'Published.\n<task-notification>internal' })), 'Published.')
  for (const type of ['reasoning_summary', 'tool_finished', 'turn_started', 'file_uploaded']) {
    assert.equal(ordinaryNotificationPreview(event(type, { ...privateFields, text: 'internal' })), null)
  }
  assert.equal(ordinaryNotificationPreview(event('turn_finished', { text: 'private', prompt: 'private' })), null)
})

test('only a verified incoming mailbox receipt can preview its timeline text', () => {
  const receipt = event('chat_conversation_message_received', {
    conversation_mode: 'async_route_v1', delivery_mode: 'mailbox', handoff_status: 'stored', inbox_state: 'unread',
    source_session_id: 'sender', target_session_id: 'chat', conversation_id: 'pair',
    message_id: 'msg', cross_chat_envelope_id: 'msg', handoff_id: 'msg',
    handoff_preview: 'Review complete.\n  已完成。', message: 'Agent mail stored in the chat inbox.',
    prompt: 'internal prompt', message_body: 'not the timeline preview', text: 'wrong field',
  })
  assert.equal(ordinaryNotificationPreview(receipt), 'Review complete. 已完成。')
  const patches: Partial<Event>[] = [
    { conversation_mode: null }, { delivery_mode: null }, { handoff_status: 'queued' }, { inbox_state: 'deleted' },
    { inbox_state: 'cancelled' }, { inbox_state: 'read' }, { target_session_id: 'other' },
    { source_session_id: 'chat' }, { source_session_id: null }, { conversation_id: null }, { message_id: 'other' },
    { handoff_id: 'other' }, { cross_chat_envelope_id: null }, { exchange_id: 'exchange' },
    { metadata_only: true }, { provider_generated: true }, { imported: true }, { forked: true },
    { type: 'chat_conversation_message_registered' }, { type: 'chat_conversation_message_read' },
    { type: 'chat_conversation_message_deleted' }, { type: 'cross_chat_handoff_received' },
    { handoff_preview: null }, { handoff_preview: '   ' }, { handoff_preview: 'Bearer private' },
    { handoff_preview: 'https://example.com/report?token=private' }, { handoff_preview: '/private/report.pdf' },
    { handoff_preview: 'key.pem' }, { handoff_preview: 'user_delegation.source_user_instruction' },
    { handoff_preview: '[AgentsDock provider authority]' }, { handoff_preview: '<analysis>internal</analysis>' },
    { handoff_preview: 'Unread peer mail is available in this chat.' },
  ]
  for (const patch of patches) assert.equal(ordinaryNotificationPreview({ ...receipt, ...patch }), null, JSON.stringify(patch))
})

test('cross-chat summaries use translated status labels without exposing the body', () => {
  for (const [type, label] of [
    ['chat_conversation_message_received', 'Incoming cross-chat delivery'],
    ['chat_conversation_message_registered', 'Sent'],
    ['chat_conversation_message_read', 'Read by agent'],
    ['chat_conversation_message_deleted', 'Deleted'],
    ['chat_conversation_message_cancelled', 'Cancelled'],
    ['chat_conversation_message_failed', 'Delivery failed'],
    ['cross_chat_handoff_received', 'Agent conversation'],
  ]) {
    const summary = session({ latest_agent_event_seq: 4, latest_agent_event_type: type, latest_notification_message: 'private' })
    assert.equal(notificationForSessionUpdate(session(), summary, key => 'translated ' + key, false)?.body, 'translated ' + label)
  }
})

test('artifact previews use only the published filename', () => {
  const artifact = { id: 'a', filename: '/private/out/daily summary.pdf', title: 'Private title', text: 'Private document' }
  assert.equal(notificationForEvent(event('artifact_created', { artifact }), session())?.body, 'daily summary.pdf')
  assert.equal(ordinaryNotificationPreview(event('artifact_created', { file: { ...artifact, filename: 'C:\\private\\output.csv' } })), 'output.csv')
  for (const patch of [
    { text: 'contents', message: 'unrelated' }, { artifact: { ...artifact, filename: '', path: '/secret/path' } },
    { artifact: { ...artifact, filename: 'https://host/report.pdf?token=private' } },
    { artifact: { ...artifact, session_id: 'another session' } },
  ]) assert.equal(notificationForEvent(event('artifact_created', patch), session())?.body, 'You got a new message.')
})

test('hiding previews uses localized generic bodies for replies, files, and custom alerts', () => {
  const translate = (value: string) => 'translated ' + value
  const generic = translate('You got a new message.')
  const emergencyBody = translate('The agent raised an emergency alert.')
  const alert = { id: 'alarm', status: 'active', message: 'Private alarm', severity: 'critical', raised_at: '2026-10-20T12:00:00Z' } as const
  for (const value of [
    event('assistant_text', { text: 'private answer' }),
    event('artifact_created', { artifact: { id: 'a', filename: 'private.pdf' } }),
    event('agent_notification', { notification_level: 'important', message: 'private notice' }),
  ]) assert.equal(notificationForEvent(value, session(), translate, false)?.body, generic)
  const emergency = event('emergency_alert_raised', { message: 'explicit private alert', emergency_alert: alert })
  assert.equal(notificationForEvent(emergency, session(), translate, false)?.body, emergencyBody)
  assert.equal(notificationForSessionUpdate(session(), session({ emergency_alert: alert }), translate, false)?.body, emergencyBody)
  const summary = session({ latest_agent_event_seq: 4, unread_notification_seq: 4, unread_notification_level: 'important', latest_notification_level: 'important', latest_notification_message: 'private notice' })
  assert.equal(notificationForSessionUpdate(session(), summary, translate, false)?.body, generic)
  assert.equal(notificationForEvent(event('job_finished'), session(), translate, false)?.body, translate('A scheduled task finished.'))
})
