import type { Event, Health, QueuedCrossChatDeliveryIdentity, QueuedTurn } from '../types'
import { crossChatCapabilityVersion, crossChatHandoffsAvailable, exactQueuedDeliverySkipAvailable } from './chat-references'
import { isAsyncCrossChatMessage } from './timeline'
import { isQueuedTurnAdmission } from './queue-admission'

export { isNativeGoalSteerEvent, isQueuedTurnAdmission } from './queue-admission'

export function isUserQueuedTurn(turn: QueuedTurn): boolean {
  return turn.purpose !== 'handoff_digest'
    && turn.purpose !== 'handoff_digest_delivery'
    && turn.purpose !== 'cross_chat_handoff_delivery'
    && turn.purpose !== 'secure_peer_handoff_delivery'
}

export function isCrossChatDeliveryQueuedTurn(turn: QueuedTurn): boolean {
  return turn.purpose === 'cross_chat_handoff_delivery'
}

export function isDeliveryBarrierQueuedTurn(turn: QueuedTurn): boolean {
  return turn.claude_followup_pending === true
    || turn.purpose === 'cross_chat_handoff_delivery'
    || turn.purpose === 'secure_peer_handoff_delivery'
}

export function isVisibleQueuedTurn(turn: QueuedTurn): boolean {
  // Delivery lifecycle belongs to the chronological timeline. Keep delivery
  // turns in the raw queue for FIFO fencing, but never duplicate them in the
  // user-editable composer shelf.
  return isUserQueuedTurn(turn) || isAsyncQueuedChatMessage(turn)
}

export function isAsyncQueuedChatMessage(turn: QueuedTurn): boolean {
  return turn.purpose === 'cross_chat_handoff_delivery' && turn.conversation_mode === 'async_route_v1'
}

/** Bind Skip to one advertised durable owner, never to position or prompt text. */
export function queuedDeliverySkipIdentity(turn: QueuedTurn, health: Health | null | undefined): QueuedCrossChatDeliveryIdentity | null {
  if (!turn.queued_id.trim() || turn.promoted || !crossChatHandoffsAvailable(health)) return null
  if (turn.purpose === 'secure_peer_handoff_delivery') {
    const envelope = turn.secure_peer_envelope_id?.trim()
    return crossChatCapabilityVersion(health) >= 10
      && health?.capabilities?.cross_chat_handoffs_v1?.features?.exact_queued_peer_delivery_skip === true
      && envelope ? { secure_peer_envelope_id: envelope } : null
  }
  if (turn.purpose !== 'cross_chat_handoff_delivery' || !exactQueuedDeliverySkipAvailable(health)) return null
  const envelope = turn.cross_chat_envelope_id?.trim() || null
  const exchange = turn.cross_chat_exchange_id?.trim() || null
  const leg = turn.cross_chat_exchange_leg_id?.trim() || null
  return envelope || (exchange && leg)
    ? { cross_chat_envelope_id: envelope, cross_chat_exchange_id: exchange, cross_chat_exchange_leg_id: leg }
    : null
}

/** Public lifecycle events trigger an authoritative queue read only in the target chat. */
export function crossChatQueueRefreshSessionId(event: Event): string | null {
  if (!event.queued_id || event.session_id !== event.target_session_id) return null
  return event.type.startsWith('cross_chat_handoff_') || event.type.startsWith('cross_chat_exchange_leg_') || isAsyncCrossChatMessage(event)
    ? event.session_id : null
}

/** Older snapshots can retain the promotion flag after Stop has paused it. */
export function isQueuedTurnStarting(turn: QueuedTurn): boolean {
  return turn.promoted === true && turn.paused !== true
}

/** A Stop can mention queued items absent from a partial local snapshot. */
export function pausedQueueNeedsRefresh(turns: readonly QueuedTurn[], event: Event): boolean {
  if (event.type !== 'turn_queue_paused') return false
  const ids = event.queued_ids ?? (event.queued_id ? [event.queued_id] : [])
  return ids.some(id => !turns.some(turn => turn.queued_id === id))
}

/** Sparse lifecycle updates cannot supply a missing item; position hints cannot prove removal. */
export function queueSnapshotRequiresRefresh(event: Event, current: readonly QueuedTurn[]): boolean {
  if (event.type === 'turn_deferred' && event.send_when_idle === true && event.queued_id) {
    return !current.some(turn => turn.queued_id === event.queued_id)
  }
  if (event.type !== 'queue_snapshot' || !Array.isArray(event.positions)) return false
  const ids = new Set<string>()
  for (const item of event.positions) {
    if (!item || typeof item.queued_id !== 'string' || !item.queued_id.trim()
      || item.queued_id !== item.queued_id.trim() || ids.has(item.queued_id)
      || !Number.isSafeInteger(item.position) || item.position < 0) return true
    ids.add(item.queued_id)
  }
  return ids.size !== current.length || current.some(turn => !ids.has(turn.queued_id))
}

export function queuedTurnHasEarlierDeliveryBarrier(turns: readonly QueuedTurn[], queuedId: string): boolean {
  const ordered = orderedQueuedTurns(turns)
  const index = ordered.findIndex(turn => turn.queued_id === queuedId)
  return index > 0 && ordered.slice(0, index).some(isDeliveryBarrierQueuedTurn)
}

export function queuedMoveCrossesDeliveryBarrier(
  turns: readonly QueuedTurn[],
  queuedIdOrIndex: string | number,
  direction: 'up' | 'down',
): boolean {
  const queuedId = typeof queuedIdOrIndex === 'number' ? turns[queuedIdOrIndex]?.queued_id : queuedIdOrIndex
  if (!queuedId) return false
  const ordered = orderedQueuedTurns(turns)
  const index = ordered.findIndex(turn => turn.queued_id === queuedId)
  if (index < 0) return false
  const adjacent = ordered[index + (direction === 'up' ? -1 : 1)]
  return Boolean(adjacent && (isDeliveryBarrierQueuedTurn(ordered[index]) || isDeliveryBarrierQueuedTurn(adjacent)))
}

export function updateQueuedTurns(current: QueuedTurn[], event: Event): QueuedTurn[] {
  if ((event.type === 'turn_queued' || event.type === 'turn_queue_delivery_fenced') && event.queued_id) {
    const fenced = event.type === 'turn_queue_delivery_fenced'
    const waitingForClaude = fenced && event.claude_followup_pending === true
    const sendWhenIdle = fenced
      ? current.find(turn => turn.queued_id === event.queued_id)?.send_when_idle
      : event.send_when_idle
    const prompt = event.display_prompt ?? event.prompt ?? event.request_prompt ?? ''
    const turn: QueuedTurn = {
      queued_id: event.queued_id,
      session_id: event.session_id,
      prompt,
      display_prompt: prompt,
      file_ids: event.display_file_ids ?? event.file_ids ?? [],
      backend: event.backend,
      model: event.model,
      effort: event.effort,
      position: event.position ?? (fenced ? 0 : null),
      purpose: event.purpose,
      digest_job_id: event.digest_job_id,
      source_session_id: event.source_session_id,
      target_session_id: event.target_session_id,
      source_title: event.source_title,
      conversation_mode: event.conversation_mode,
      cross_chat_envelope_id: event.cross_chat_envelope_id,
      cross_chat_exchange_id: event.cross_chat_exchange_id,
      cross_chat_exchange_leg_id: event.cross_chat_exchange_leg_id,
      cross_chat_exchange_status: event.cross_chat_exchange_status,
      secure_peer_envelope_id: event.secure_peer_envelope_id,
      promoted: fenced ? false : event.promoted,
      ...(sendWhenIdle !== undefined && { send_when_idle: !fenced && !event.paused && sendWhenIdle }),
      chat_references: event.chat_references,
      team_references: event.team_references,
      created_at: event.ts,
      ...(waitingForClaude && { claude_followup_pending: true }),
      paused: fenced ? !waitingForClaude : event.paused,
      pause_reason: fenced ? (waitingForClaude ? null : 'delivery_uncertain') : event.pause_reason,
    }
    return [...current.filter(value => value.queued_id !== turn.queued_id), turn].sort(queueSort)
  }
  if ((event.type === 'turn_unqueued' || isQueuedTurnAdmission(event)) && event.queued_id) {
    return removeQueuedIds(current, new Set([event.queued_id]))
  }
  if (event.type === 'turn_queue_run_now' && event.queued_id) {
    const remaining = removeQueuedIds(current, new Set(event.superseded_queued_ids ?? []))
    const index = remaining.findIndex(turn => turn.queued_id === event.queued_id)
    if (index < 0 || isQueuedTurnStarting(remaining[index])) return remaining
    const next = remaining.slice()
    next[index] = { ...next[index], promoted: true, paused: false, pause_reason: null }
    if (next[index].send_when_idle) next[index].send_when_idle = false
    return next
  }
  if (event.type === 'turn_queue_updated' && event.queued_id) {
    return current.map(value => value.queued_id === event.queued_id ? {
      ...value,
      prompt: event.prompt ?? value.prompt,
      display_prompt: event.prompt ?? value.display_prompt,
      file_ids: event.file_ids ?? value.file_ids,
      chat_references: event.chat_references ?? value.chat_references,
      team_references: event.team_references ?? value.team_references,
      position: event.position ?? value.position,
      paused: event.paused ?? value.paused,
      pause_reason: event.pause_reason ?? value.pause_reason,
    } : value).sort(queueSort)
  }
  if (event.type === 'turn_queue_paused') {
    const ids = new Set(event.queued_ids ?? (event.queued_id ? [event.queued_id] : []))
    let changed = false
    const next = current.map(value => {
      if (!ids.has(value.queued_id)) return value
      const pauseReason: QueuedTurn['pause_reason'] = value.pause_reason === 'delivery_uncertain' ? 'delivery_uncertain' : 'stopped'
      if (value.paused === true && value.promoted !== true && !value.send_when_idle && !value.claude_followup_pending && value.pause_reason === pauseReason) return value
      changed = true
      return { ...value, paused: true, promoted: false, pause_reason: pauseReason,
        ...(value.claude_followup_pending && { claude_followup_pending: false }),
        ...(value.send_when_idle && { send_when_idle: false }) }
    })
    return changed ? next : current
  }
  const waitingId = event.type === 'turn_deferred' && event.send_when_idle === true ? event.queued_id : null
  if (waitingId || (Array.isArray(event.positions) && event.positions.length)) {
    const positions = new Map((Array.isArray(event.positions) ? event.positions : [])
      .filter(value => value && typeof value.queued_id === 'string'
        && Number.isSafeInteger(value.position) && value.position >= 0)
      .map(value => [value.queued_id, value.position]))
    let changed = false
    const next = current.map(turn => {
      const position = positions.get(turn.queued_id) ?? turn.position
      const markWaiting = turn.queued_id === waitingId && (!turn.send_when_idle || turn.paused || turn.promoted)
      if (!markWaiting && position === turn.position) return turn
      changed = true
      return markWaiting
        ? { ...turn, position, send_when_idle: true, paused: false, pause_reason: null, promoted: false }
        : { ...turn, position }
    })
    return changed ? next.sort(queueSort) : current
  }
  return current
}

export function resolveNewQueuedTurn(prompt: string, previousIds: ReadonlySet<string>, turns: readonly QueuedTurn[]): string | null {
  const created = turns.filter(turn => !previousIds.has(turn.queued_id))
  const cleanPrompt = prompt.trim()
  return created.find(turn => (turn.display_prompt || turn.prompt).trim() === cleanPrompt)?.queued_id
    ?? (created.length === 1 ? created[0].queued_id : null)
}

function queueSort(left: QueuedTurn, right: QueuedTurn): number {
  return (left.position ?? Number.MAX_SAFE_INTEGER) - (right.position ?? Number.MAX_SAFE_INTEGER)
}

function removeQueuedIds(current: QueuedTurn[], ids: ReadonlySet<string>): QueuedTurn[] {
  return current.some(turn => ids.has(turn.queued_id))
    ? current.filter(turn => !ids.has(turn.queued_id))
    : current
}

function orderedQueuedTurns(turns: readonly QueuedTurn[]): QueuedTurn[] {
  return [...turns].sort(queueSort)
}
