import type { Event, Snapshot } from '../types'
import { isAcceptedNativeInput } from './queue-admission'

// Version 5 drops caches created before provider-only prompt suffixes were
// removed ahead of mobile truncation. A fresh server page can sanitize the
// complete record; a legacy cache may contain only an unverifiable fragment.
export const SNAPSHOT_CACHE_VERSION = 5

export function snapshotLatestSeq(snapshot?: Snapshot): number {
  let latest = snapshot?.latestSeq ?? 0
  for (const event of snapshot?.events ?? []) latest = Math.max(latest, event.seq)
  return latest
}

// Imports and repeated starts can share a run ID across distinct prompts.
// Don't join those by run ID or undo server-side history repairs.
function ordinaryTurnStarts(events: Event[], sessionId: string): Map<string, Event | null> {
  const starts = new Map<string, Event | null>()
  for (const event of events) {
    const run = event.run_id
    if (event.type !== 'turn_started' || !run?.trim()) continue
    const ambiguous = starts.has(run) || run.startsWith('import_') || event.imported
      || event.job_id || event.session_id !== sessionId || !event.id
    starts.set(run, ambiguous ? null : event)
  }
  return starts
}

// Semantic pages select turns, then sample their activity to a shared event
// budget. Missing detail inside an unchanged turn isn't a deletion. The page
// still owns turn membership, corrections, controls and the paging cursor.
export function retainedSemanticDetails(
  previous: Snapshot | undefined,
  incoming: Event[],
  latestSeq: number,
): Event[] {
  if (!previous?.events.length || previous.cacheVersion !== SNAPSHOT_CACHE_VERSION
    || !incoming.length || !Number.isFinite(latestSeq) || latestSeq < snapshotLatestSeq(previous)) return []

  const ids = new Set(incoming.map(event => event.id))
  const sequences = new Set(incoming.map(event => event.seq))
  const starts = ordinaryTurnStarts(incoming, previous.session.id)
  const priorStarts = ordinaryTurnStarts(previous.events, previous.session.id)
  const terminals = new Map(incoming
    .filter(event => event.type === 'turn_finished' || event.type === 'turn_stopped')
    .map(event => [event.run_id, event]))
  for (const event of previous.events) {
    if (event.type !== 'turn_finished' || !event.run_id) continue
    const terminal = terminals.get(event.run_id)
    if (terminal && (terminal.id !== event.id || terminal.seq !== event.seq
      || (terminal.result_text ?? '') !== (event.result_text ?? ''))) starts.delete(event.run_id)
  }
  return previous.events.filter(event => {
    const run = event.run_id
    if (!run || event.session_id !== previous.session.id
      || event.imported || event.job_id || ids.has(event.id) || sequences.has(event.seq)) return false
    const start = starts.get(run)
    const prior = priorStarts.get(run)
    if (!start || !prior || start.id !== prior.id || start.seq !== prior.seq
      || start.purpose !== prior.purpose || start.backend !== prior.backend
      || (start.prompt ?? '') !== (prior.prompt ?? '') || (start.display_prompt ?? '') !== (prior.display_prompt ?? '')
      || event.seq <= start.seq || event.seq > latestSeq) return false
    return event.type === 'assistant_text' || event.type === 'reasoning_summary'
      || event.type === 'reasoning_text' || event.type === 'tool_started' || event.type === 'tool_finished'
      || event.type === 'turn_finished' || isAcceptedNativeInput(event)
  })
}

/**
 * A full-tail response is the server's authoritative newest visible window.
 * Preserve locally loaded older pages only when they overlap that window.
 */
export function shouldReplaceCachedTimeline(
  current: Snapshot | undefined,
  incoming: Event[],
  latestSeq: number | null | undefined,
  hasMore: boolean,
  fullTail: boolean,
): boolean {
  if (!current?.events.length || !fullTail) return false

  // Snapshots written before session-scoped reconciliation can contain a
  // disconnected history window. One overlapping live event is not enough to
  // prove that legacy history belongs to the authoritative server tail.
  if (current.cacheVersion !== SNAPSHOT_CACHE_VERSION) return true

  const currentLatest = snapshotLatestSeq(current)
  if (latestSeq != null && latestSeq < currentLatest) return true

  if (!incoming.length) return !hasMore

  const currentSeqs = new Set(current.events.map(event => event.seq))
  return !incoming.some(event => currentSeqs.has(event.seq))
}
