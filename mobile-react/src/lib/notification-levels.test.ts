import assert from 'node:assert/strict'
import test from 'node:test'
import type { Event, Session } from '../types'
import { completionSequence, notificationForEvent, notificationForSessionUpdate, sessionAttentionLevel } from './notification-levels'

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
  assert.equal(notificationForEvent(event('assistant_text'), session()), null)
  assert.equal(notificationForEvent(event('turn_finished'), session()), null)
  assert.equal(notificationForEvent(event('codex_goal_updated', { goal: { status: 'complete' } as Event['goal'] }), session())?.level, 'normal')
  assert.equal(notificationForEvent(event('codex_goal_updated', { goal: { status: 'active' } as Event['goal'] }), session()), null)
  assert.deepEqual(notificationForEvent(event('codex_interaction_requested', { interaction_id: 'request-a' }), session()), { level: 'normal', title: 'QA chat · Action required', body: 'The agent needs your input.', key: 'interaction:request-a' })
  assert.equal(notificationForEvent(event('job_finished'), session())?.level, 'normal')
  assert.equal(notificationForEvent(event('job_finished'), session({ unread_notification_level: null }))?.level, 'normal')
  assert.equal(notificationForEvent(event('job_error'), session())?.level, 'normal')
  assert.equal(notificationForEvent(event('file_uploaded'), session()), null)
  assert.equal(notificationForEvent(event('emergency_alert_raised', { emergency_alert_id: 'alert-a', message: 'Test incident' }), session())?.level, 'emergency')
  assert.deepEqual(notificationForEvent(event('agent_notification', { notification_level: 'important', message: 'Please review the result' }), session()), { level: 'important', title: 'QA chat · Important', body: 'Please review the result', key: 'agent-notification:4' })
  assert.equal(notificationForEvent(event('assistant_text', { seq: 6 }), session({ unread_notification_level: 'important', unread_notification_seq: 4 })), null)
  assert.equal(notificationForEvent(event('turn_started'), session()), null)
})

test('list refresh notices only newly arrived messages and newly urgent states', () => {
  const before = session({ latest_agent_event_seq: 3, last_read_agent_event_seq: 3 })
  assert.equal(notificationForSessionUpdate(undefined, before), null)
  assert.equal(notificationForSessionUpdate(before, before), null)
  assert.equal(notificationForSessionUpdate(before, { ...before, latest_agent_event_seq: 4 }), null)
  assert.equal(notificationForSessionUpdate(before, { ...before, latest_agent_event_seq: 4, latest_agent_event_type: 'job_finished' })?.level, 'normal')
  assert.equal(notificationForSessionUpdate(before, { ...before, latest_agent_event_seq: 4, latest_agent_event_type: 'job_finished', unread_notification_level: null })?.level, 'normal')
  const completedGoal = { status: 'complete', updatedAt: 1_792_548_756 } as Session['codex_goal']
  assert.equal(notificationForSessionUpdate(before, { ...before, latest_agent_event_seq: 4, codex_goal: completedGoal })?.level, 'normal')
  assert.equal(notificationForSessionUpdate({ ...before, codex_goal: completedGoal }, { ...before, latest_agent_event_seq: 4, codex_goal: completedGoal, last_read_agent_event_at: '2026-10-21T02:13:00Z' }), null)
  assert.equal(notificationForSessionUpdate(before, { ...before, codex_needs_user_action: true })?.level, 'normal')
  assert.equal(notificationForSessionUpdate(before, { ...before, emergency_alert: { id: 'alert', status: 'active', severity: 'critical', message: 'Test incident', raised_at: '2026-10-20T12:00:00Z' } })?.level, 'emergency')
  const important = { ...before, latest_agent_event_seq: 4, latest_agent_event_type: 'agent_notification', unread_notification_level: 'important' as const, unread_notification_seq: 4, latest_notification_level: 'important' as const, latest_notification_message: 'Review now' }
  assert.deepEqual(notificationForSessionUpdate(before, important), { level: 'important', title: 'QA chat · Important', body: 'Review now', key: 'agent-notification:4' })
  assert.deepEqual(notificationForSessionUpdate(before, { ...important, latest_agent_event_seq: 7, latest_agent_event_type: 'turn_finished' }), { level: 'important', title: 'QA chat · Important', body: 'Review now', key: 'agent-notification:4' })
  assert.equal(notificationForSessionUpdate(important, { ...important, latest_agent_event_seq: 7, latest_agent_event_type: 'turn_finished' }), null)
  assert.equal(notificationForSessionUpdate({ ...before, codex_needs_user_action: true }, { ...before, codex_needs_user_action: true }), null)
})

test('successful terminal events notify for every provider, independently of unread priority', () => {
  for (const backend of ['codex', 'claude', 'cursor', 'opencode', 'gemini'] as const) {
    const notice = notificationForEvent(event('turn_finished', { exit_code: 0 }), session({ backend, unread_notification_level: 'important', unread_notification_seq: 2 }))
    assert.deepEqual(notice, { level: 'normal', title: 'QA chat · Task complete', body: 'The agent finished this task.', key: 'turn-complete:run-a', completion: true })
    assert.equal(notificationForEvent(event('turn_finished', { exit_code: 0, seq: 9 }), session())?.key, notice?.key)
    assert.notEqual(notificationForEvent(event('turn_finished', { exit_code: 0, run_id: 'run-b' }), session())?.key, notice?.key)
  }
  const translated = notificationForEvent(event('turn_finished', { exit_code: 0 }), session(), text => `zh:${text}`)
  assert.equal(translated?.title, 'QA chat · zh:Task complete')
  assert.equal(translated?.body, 'zh:The agent finished this task.')
})

test('never label failures, stops, imported history, or internal operations as completed tasks', () => {
  for (const patch of [{}, { exit_code: null }, { exit_code: 1 }, { exit_code: 0, stopped: true }, { exit_code: 0, is_error: true }, { exit_code: 0, error: 'failed' }, { exit_code: 0, imported: true }, { exit_code: 0, run_id: 'import_old' }, { exit_code: 0, purpose: 'codex_compaction' }, { exit_code: 0, purpose: 'scheduled_job' }]) {
    assert.equal(notificationForEvent(event('turn_finished', patch), session()), null)
  }
  assert.equal(notificationForEvent(event('turn_stopped', { exit_code: 0 }), session()), null)
  assert.equal(notificationForEvent(event('artifact_created'), session()), null)
})

test('completion titles retain the actual chat name in either app language', () => {
  const translate = (text: string) => text === 'Task complete' ? '\u4efb\u52a1\u5b8c\u6210' : text
  for (const title of ['mobile', '\u4e2d\u6587\u4f1a\u8bdd', 'A long project name '.repeat(8)]) {
    for (const localize of [(text: string) => text, translate]) {
      const notice = notificationForEvent(event('turn_finished', { exit_code: 0 }), session({ title }), localize)
      assert.equal(notice?.title, `${title} \u00b7 ${localize('Task complete')}`)
    }
  }
})

test('action-required titles follow the chat name for explicit provider requests', () => {
  for (const provider of ['codex', 'claude', 'gemini']) {
    const request = event(`${provider}_interaction_requested`, { interaction_id: 'approval-a' })
    const notice = notificationForEvent(request, session())
    assert.equal(notice?.title, 'QA chat · Action required')
    assert.equal(notice?.key, 'interaction:approval-a')
    assert.equal(notice?.completion, undefined)
    assert.equal(notificationForEvent({ ...request, imported: true }, session()), null)
    const translated = notificationForEvent(request, session(), text => text === 'Action required' ? '\u9700\u8981\u4f60\u5904\u7406' : text)
    assert.equal(translated?.title, 'QA chat · \u9700\u8981\u4f60\u5904\u7406')
  }
  assert.equal(notificationForSessionUpdate(session(), session({ codex_needs_user_action: true }))?.title, 'QA chat · Action required')
  assert.equal(notificationForEvent(event('assistant_text', { message: 'Action required' }), session()), null)
})

test('list completion discovery excludes initial history and requires a newly observed terminal sequence', () => {
  const before = session({ latest_agent_event_seq: 3 })
  const done = session({ latest_agent_event_seq: 4, latest_agent_event_type: 'turn_finished' })
  assert.equal(completionSequence(undefined, done), null)
  assert.equal(completionSequence(before, done), 4)
  assert.equal(completionSequence(done, done), null)
  assert.equal(completionSequence(done, before), null)
  assert.equal(completionSequence(before, { ...done, latest_agent_event_type: 'assistant_text' }), null)
  assert.equal(completionSequence({ ...before, latest_event_seq: 3 }, { ...before, latest_event_seq: 4, latest_event_type: 'turn_finished' }), 4, 'empty terminal text still completes a task')
})
