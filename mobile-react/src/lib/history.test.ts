import type { Event, Snapshot } from '../types'
import { retainedSemanticDetails, SNAPSHOT_CACHE_VERSION, shouldReplaceCachedTimeline } from './history'

function assertEqual(actual: boolean, expected: boolean): void {
  if (actual !== expected) throw new Error(`Expected ${expected}, received ${actual}`)
}

function event(seq: number, sessionId = 'chat-1'): Event {
  return { id: `event-${seq}`, seq, session_id: sessionId, type: 'assistant_text', ts: '2026-07-14T00:00:00Z', text: String(seq) }
}

function snapshot(events: Event[], latestSeq = events.at(-1)?.seq ?? 0): Snapshot {
  return {
    cacheVersion: SNAPSHOT_CACHE_VERSION,
    session: { id: 'chat-1', title: 'Chat', backend: 'codex' },
    events,
    queuedTurns: [],
    files: [],
    filesTotal: 0,
    hasMore: true,
    latestSeq,
    cachedAt: Date.now(),
  }
}

// A stray recent event must not make a stale, disconnected cache window look valid.
assertEqual(
  shouldReplaceCachedTimeline(snapshot([event(10), event(1_000)]), [event(900), event(950)], 1_000, true, true),
  true,
)

// An overlapping full tail can safely retain pages the user already loaded above it.
assertEqual(
  shouldReplaceCachedTimeline(snapshot([event(700), event(900)]), [event(900), event(950)], 950, true, true),
  false,
)

const legacy = snapshot([event(10), event(900)])
delete legacy.cacheVersion
assertEqual(shouldReplaceCachedTimeline(legacy, [event(900), event(950)], 950, true, true), true)

assertEqual(shouldReplaceCachedTimeline(snapshot([event(900)]), [event(20)], 20, false, true), true)
assertEqual(shouldReplaceCachedTimeline(snapshot([event(10)]), [], 0, false, true), true)
assertEqual(shouldReplaceCachedTimeline(snapshot([event(10)]), [event(20)], 20, true, false), false)

const start = { ...event(1), type: 'turn_started', run_id: 'a' }
const answer = { ...event(2), run_id: 'a' }
const terminal = { ...event(3), type: 'turn_finished', run_id: 'a' }
const cached = snapshot([start, answer, terminal])
const sampled = [start, terminal]
assertEqual(retainedSemanticDetails(cached, sampled, 3)[0] === answer, true)
for (const [prior, page, seq] of [
  [cached, sampled, 2],
  [cached, [], 3],
  [{ ...cached, cacheVersion: 0 }, sampled, 3],
  [cached, [{ ...start, session_id: 'other' }, terminal], 3],
  [cached, [{ ...start, imported: true }, terminal], 3],
  [cached, [{ ...start, prompt: 'Edited question' }, terminal], 3],
  [cached, [start, { ...terminal, id: 'new-final', seq: 4 }], 4],
  [cached, [start, { ...terminal, result_text: 'Replacement' }], 3],
  [cached, [start, { ...start, id: 'another-start' }, terminal], 3],
  [cached, [start, { ...answer, text: '' }, terminal], 3],
  [cached, [start, { ...answer, id: 'correction' }, terminal], 3],
  [snapshot([start, { ...answer, session_id: 'other' }, terminal]), sampled, 3],
  [snapshot([start, { ...answer, type: 'raw_event' }, terminal]), sampled, 3],
  [snapshot([start, { ...answer, type: 'turn_queued' }, terminal]), sampled, 3],
] as Array<[Snapshot, Event[], number]>) {
  assertEqual(retainedSemanticDetails(prior, page, seq).length === 0, true)
}
console.log('history reconciliation regressions passed')
