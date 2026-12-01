import assert from 'node:assert/strict'
import type { Event } from '../types'
import { crossChatSemanticKey, isAsyncCrossChatMessage, projectTimeline, rowText } from './timeline'
import { sanitizeTimelineEvent, historicalTimelineEvents } from './timeline-memory'
import { reuseStableTimelineRows } from './timeline-row-reuse'
import { timelineTargetIsRepresented, timelineTargetRowIndex } from './timeline-history-navigation'

const message = (seq: number, status: string, patch: Partial<Event> = {}): Event => ({
  id: `message-event-${seq}`, session_id: 'recipient', seq, ts: `2026-09-10T10:00:${String(seq).padStart(2, '0')}Z`,
  type: `chat_conversation_message_${status}`, conversation_mode: 'async_route_v1',
  conversation_id: 'pair-a', message_id: 'message-a', handoff_id: 'message-a', cross_chat_envelope_id: 'message-a',
  source_session_id: 'sender', target_session_id: 'recipient', source_title: 'Research agent', target_title: 'Mobile agent',
  handoff_status: status, handoff_action: 'instruction', handoff_preview: 'Review the keyboard behavior.',
  ...patch,
})
const pending = [message(1, 'received'), message(2, 'queued', { queued_id: 'queued-a' })]
assert.deepEqual(projectTimeline(pending, []), [])
assert.deepEqual(projectTimeline([...pending, message(3, 'cancelled')], []), [], 'cancelled pending messages must remain exclusively in queue history')
assert.deepEqual(projectTimeline([...pending, message(3, 'failed')], []), [], 'unstarted incoming failures must not duplicate pending content')

const active = [
  ...pending,
  message(3, 'started', { queued_id: 'queued-a', handoff_status: 'running' }),
  message(4, 'started', { type: 'turn_started', purpose: 'cross_chat_handoff_delivery', run_id: 'delivery-run', prompt: '[Internal delivery wrapper]', queued_id: 'queued-a' }),
  message(5, 'delivered', { type: 'turn_finished', purpose: 'cross_chat_handoff_delivery', run_id: 'delivery-run', result_text: 'The review is complete.' }),
  message(6, 'delivered'),
]
const rows = projectTimeline(active, [])
assert.equal(rows.length, 2)
assert.equal(rows[0].kind, 'system')
if (rows[0].kind !== 'system') throw new Error('Missing async message')
assert.equal(rows[0].key, 'cross-chat:handoff:message-a')
assert.equal(rows[0].crossChatMessage, true)
assert.equal(rows[0].seq, 3)
assert.equal(rows[0].anchorTs, active[2].ts)
assert.equal(rows[0].event.handoff_status, 'delivered')
assert.deepEqual(rows[0].representedEventIds, ['message-event-1', 'message-event-2', 'message-event-3', 'message-event-6'])
assert.equal(rowText(rows[1]), 'The review is complete.')
assert.equal(rows.some(row => row.kind === 'message' && row.role === 'user'), false)
assert.equal(timelineTargetIsRepresented(rows, { eventId: 'message-event-2', seq: 2 }), true)
assert.equal(timelineTargetRowIndex(rows, { eventId: 'message-event-6', seq: 6 }), 0)
assert.equal(reuseStableTimelineRows(rows, projectTimeline(active, [])), rows, 'unchanged lifecycle projections preserve recycled rows')

const independent = projectTimeline([
  message(1, 'registered', { session_id: 'sender' }),
  message(2, 'started', { session_id: 'sender', source_session_id: 'recipient', target_session_id: 'sender', message_id: 'message-b', handoff_id: 'message-b', cross_chat_envelope_id: 'message-b' }),
  message(3, 'delivered', { session_id: 'sender' }),
], [])
assert.deepEqual(independent.map(row => row.key), ['cross-chat:handoff:message-a', 'cross-chat:handoff:message-b'])
assert.deepEqual(independent.map(row => row.seq), [1, 2], 'replies sharing a conversation remain separately anchored messages')

for (const field of ['cross_chat_envelope_id', 'handoff_id', 'message_id'] as const) {
  const value = message(1, 'registered', { cross_chat_envelope_id: undefined, handoff_id: undefined, message_id: undefined, [field]: 'only-id' })
  assert.equal(crossChatSemanticKey(value), 'cross-chat:handoff:only-id')
}
for (const event of [
  message(1, 'received', { type: 'cross_chat_handoff_received', conversation_mode: undefined }),
  message(1, 'received', { conversation_mode: undefined }),
  message(1, 'future'),
]) {
  assert.equal(isAsyncCrossChatMessage(event), false)
  const projected = projectTimeline([event], [])
  assert.equal(projected.length, 1)
  assert.equal(projected[0].kind === 'system' && projected[0].crossChatMessage, undefined)
}

const busyEvents: Event[] = []
for (const next of [
  message(1, 'started', { type: 'turn_started', run_id: 'busy-run', prompt: 'Finish existing work' }),
  message(2, 'received'), message(3, 'queued'),
  message(4, 'delivered', { type: 'assistant_text', run_id: 'busy-run', text: 'Existing result' }),
  message(5, 'delivered', { type: 'turn_finished', run_id: 'busy-run', result_text: 'Existing result' }),
  message(6, 'started'),
  message(7, 'started', { type: 'turn_started', purpose: 'cross_chat_handoff_delivery', run_id: 'delivery-run', prompt: '[Internal delivery wrapper]' }),
  message(8, 'delivered', { type: 'turn_finished', purpose: 'cross_chat_handoff_delivery', run_id: 'delivery-run', result_text: 'Message handled' }),
  message(9, 'delivered'),
]) {
  busyEvents.push(next)
  const hydrated = JSON.parse(JSON.stringify(busyEvents.map(sanitizeTimelineEvent))) as Event[]
  assert.deepEqual(projectTimeline(busyEvents.map(sanitizeTimelineEvent), []), projectTimeline(historicalTimelineEvents(hydrated.map(sanitizeTimelineEvent)), []), 'live events and hydrated history must agree at every delivery transition')
}
const busyRows = projectTimeline(busyEvents, [])
assert.equal(busyRows.findIndex(row => row.kind === 'system' && row.crossChatMessage), 2)
assert.equal(busyRows[2].seq, 6)
assert.deepEqual(busyRows.filter(row => row.kind === 'message').map(rowText), ['Finish existing work', 'Existing result', 'Message handled'])

const prepended = projectTimeline([message(0, 'received'), ...active], [])
assert.equal(prepended[0].key, rows[0].key)
assert.equal(prepended[0].seq, rows[0].seq, 'older pending packets must not move an admitted message')
const sparse = projectTimeline([message(10, 'delivered')], [])
assert.equal(sparse[0].seq, 10, 'compact history may use delivered as its earliest retained admission')
const cancelledAfterStart = projectTimeline([message(1, 'started'), message(2, 'cancelled')], [])
assert.equal(cancelledAfterStart.length, 1)
assert.equal(cancelledAfterStart[0].seq, 1)
assert.equal(cancelledAfterStart[0].kind === 'system' && cancelledAfterStart[0].event.handoff_status, 'cancelled')

const replacement = active.map(value => value.seq === 1 ? { ...value, handoff_preview: 'Updated retained preview' } : value)
assert.notEqual(reuseStableTimelineRows(rows, projectTimeline(replacement, []))[0], rows[0], 'an earlier lifecycle replacement must refresh the current card')
console.log('async cross-chat timeline regressions passed')

const mailbox = (seq: number, status: string, patch: Partial<Event> = {}) => message(seq, status, {
  delivery_mode: 'mailbox', handoff_status: 'stored', inbox_state: 'unread', received_at: '2026-10-05T11:00:00Z', ...patch,
})
const arrival = mailbox(2, 'received')
const read = mailbox(4, 'read', { inbox_state: 'read' })
const ordinaryTurn: Event = { id: 'mobile-prompt', seq: 3, session_id: 'recipient', ts: arrival.ts, type: 'turn_started', run_id: 'mobile-post', prompt: '@Research agent please review' }
const peerReply = mailbox(5, 'registered', { source_session_id: 'recipient', target_session_id: 'sender', message_id: 'response', cross_chat_envelope_id: 'response', handoff_id: 'response' })
for (const packets of [
  [arrival], [arrival, ordinaryTurn], [arrival, ordinaryTurn, read], [arrival, ordinaryTurn, read, peerReply],
]) {
  const live = projectTimeline(packets, [])
  const restored: Event[] = JSON.parse(JSON.stringify(packets.map(sanitizeTimelineEvent)))
  assert.deepEqual(projectTimeline(historicalTimelineEvents(restored), []), live)
  const first = live[0]
  assert.ok(first?.kind === 'system' && first.crossChatMessage && first.seq === 2 && first.anchorTs === arrival.received_at)
  if (packets.includes(ordinaryTurn)) assert.ok(live[1]?.kind === 'message' && live[1].role === 'user')
  if (packets.includes(peerReply)) assert.ok(live[2]?.kind === 'system' && live[2].key === 'cross-chat:handoff:response')
  assert.equal(live.filter(value => value.key === first.key).length, 1)
}
assert.equal(projectTimeline([mailbox(8, 'mailbox_migrated')], []).length, 1)
assert.deepEqual(projectTimeline([arrival, read, mailbox(6, 'deleted', { inbox_state: 'deleted' }), mailbox(7, 'received')], []), [])
assert.equal(isAsyncCrossChatMessage(message(1, 'read')), false)
assert.equal(isAsyncCrossChatMessage(mailbox(1, 'deleted', { conversation_mode: undefined })), false)
// A bounded native cache can evict the arrival but retain the actual read
// receipt. Its server-recorded arrival time and message identity survive.
const externalRead = { ...read, source_session_id: 'extpeer_reader', source_title: 'External reader' }
const cachedRead = historicalTimelineEvents(JSON.parse(JSON.stringify([sanitizeTimelineEvent(externalRead)])))
const readOnlyRows = projectTimeline(cachedRead, [])
assert.equal(readOnlyRows.length, 1)
const cachedRow = readOnlyRows[0]
assert.ok(cachedRow.kind === 'system' && cachedRow.mailboxMessages?.length === 1)
assert.equal(cachedRow.anchorTs, read.received_at)
assert.equal(cachedRow.event.handoff_preview, read.handoff_preview)
assert.equal(cachedRow.event.source_title, 'External reader')
assert.deepEqual(projectTimeline([{ ...read, received_at: null }], []), [])
assert.deepEqual(projectTimeline([{ ...read, type: 'chat_conversation_message_deleted', inbox_state: 'deleted' }], []), [])

// Imported/legacy handoff status packets can share the envelope’s key. They
// must not take over its direction, body or rendering after a newer sync.
const oldStatus = message(7, 'delivered', { type: 'cross_chat_handoff_delivered', conversation_mode: undefined,
  handoff_preview: 'Legacy status detail', message: 'Delivery finished.' })
for (const receipt of [arrival, { ...arrival, type: 'chat_conversation_message_registered', session_id: 'sender' }]) {
  const [card] = projectTimeline([receipt, oldStatus], [])
  assert.ok(card.kind === 'system' && card.crossChatMessage)
  assert.equal(card.event, receipt)
  assert.deepEqual(card.events, [receipt])
  assert.equal(card.mailboxMessages?.length, receipt === arrival ? 1 : undefined)
  assert.ok(timelineTargetIsRepresented([card], { eventId: oldStatus.id, seq: oldStatus.seq }))
}
const legacyLeg = (seq: number, id: string, incoming: boolean) => message(seq, 'delivered', {
  type: 'cross_chat_exchange_leg_delivered', conversation_mode: undefined, exchange_id: 'exchange',
  exchange_leg_id: id, exchange_leg_kind: incoming ? 'reply' : 'request', exchange_leg_status: 'delivered',
  source_session_id: incoming ? 'sender' : 'recipient', target_session_id: incoming ? 'recipient' : 'sender',
})
const legacyPackets = [legacyLeg(2, 'sent', false), ordinaryTurn, legacyLeg(4, 'reply', true)]
const legRows = projectTimeline(legacyPackets, [])
assert.deepEqual(legRows.map(value => value.kind === 'system' ? value.crossChatLegId : value.kind), ['sent', 'message', 'reply'])
assert.equal(timelineTargetRowIndex(legRows, { eventId: legacyPackets[2].id, seq: 4 }), 2)
const newReceipt = (seq: number, sender = 'sender') => mailbox(seq, 'received', {
  message_id: `in-${seq}`, handoff_id: `in-${seq}`, cross_chat_envelope_id: `in-${seq}`, source_session_id: sender,
})
const burst = [arrival, newReceipt(3), { ...ordinaryTurn, seq: 4 }, newReceipt(5), newReceipt(6, 'other-peer')]
const groups = projectTimeline(burst, [])
assert.deepEqual(groups.map(value => value.kind === 'system' ? value.mailboxMessages?.length : value.kind), [2, 'message', 1, 1])
assert.equal(timelineTargetRowIndex(groups, { eventId: burst[1].id, seq: 3 }), 0)
assert.equal(timelineTargetRowIndex(groups, { eventId: 'history-alias', seq: 3 }), 0)
assert.equal(reuseStableTimelineRows(groups, projectTimeline(burst, [])), groups)
assert.notEqual(reuseStableTimelineRows(groups, projectTimeline(burst.map(value => value.seq === 3 ? { ...value, handoff_preview: 'New preview' } : value), []))[0], groups[0])
