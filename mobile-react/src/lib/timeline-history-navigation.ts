import type { TimelineRow } from './timeline'

export interface TimelineNavigationTarget {
  eventId: string
  seq: number
}

/**
 * Live chats keep their bottom edge stable while new rows arrive. A detached
 * search window has the opposite invariant: its selected result must stay put
 * while Markdown and native selectable-text rows finish measuring.
 */
export const LIVE_TIMELINE_MAINTAIN_VISIBLE_POSITION = {
  startRenderingFromBottom: true,
  autoscrollToBottomThreshold: -1,
} as const

export const SEARCH_TIMELINE_MAINTAIN_VISIBLE_POSITION = {
  disabled: true,
} as const

const BOOKMARK_TIMELINE_MAINTAIN_VISIBLE_POSITION = { autoscrollToBottomThreshold: -1 } as const

export function timelineMaintainVisiblePosition(searchTargetAlignmentLocked: boolean, reopeningBookmark = false) {
  return searchTargetAlignmentLocked
    ? SEARCH_TIMELINE_MAINTAIN_VISIBLE_POSITION
    : reopeningBookmark ? BOOKMARK_TIMELINE_MAINTAIN_VISIBLE_POSITION : LIVE_TIMELINE_MAINTAIN_VISIBLE_POSITION
}

export type TimelineReadingPosition =
  | { kind: 'latest' }
  | { kind: 'row'; key: string; fraction: number; offsetInRow: number; nativePoint?: { width: number; key: string; offset: number } }

// Anchor the text at the top of the viewport. A negative offset preserves the
// visible part of the list header or the gap before the next row.
export function timelineReadingPosition(
  rows: readonly { key: string }[],
  visible: { startIndex: number; endIndex: number },
  layoutAt: (index: number) => { y: number; height: number; isHeightMeasured?: boolean } | undefined,
  viewportTop: number,
  viewport?: { width: number; height: number },
): Extract<TimelineReadingPosition, { kind: 'row' }> | null {
  const anchor = (index: number, layout: { y: number; height: number }) => {
    const offsetInRow = viewportTop - layout.y
    const position = { kind: 'row' as const, key: rows[index]!.key, fraction: Math.max(0, offsetInRow / layout.height), offsetInRow }
    if (!viewport) return position
    // A measured row boundary is a stable screen landmark. Virtualized rows
    // above it can have different estimated heights when reopened from the top.
    for (let i = index; i < rows.length; i++) {
      const cell = layoutAt(i)
      if (!cell || cell.y >= viewportTop + viewport.height) break
      if (cell.isHeightMeasured && cell.y >= viewportTop) {
        return { ...position, nativePoint: { width: viewport.width, key: rows[i]!.key, offset: viewportTop - cell.y } }
      }
    }
    // A single tall row can cover the entire viewport.
    return { ...position, nativePoint: { width: viewport.width, key: position.key, offset: offsetInRow } }
  }
  // FlashList's predicted visible indices can disagree with UIKit's offset
  // during a fling. Accept a negative offset only in the first-item header
  // or a gap actually bounded by the previous row.
  for (let index = Math.max(0, visible.startIndex); index <= Math.min(rows.length - 1, visible.endIndex); index++) {
    const layout = layoutAt(index)
    if (!layout || layout.height <= 0 || viewportTop >= layout.y + layout.height) continue
    if (viewportTop < layout.y && index > 0) {
      const previous = layoutAt(index - 1)
      if (!previous || previous.height <= 0 || viewportTop < previous.y + previous.height) break
    }
    return anchor(index, layout)
  }
  // The projected range missed the viewport. Use the first row whose bottom
  // crosses the actual offset. Incomplete layout information is not a bookmark.
  let low = 0
  let high = rows.length - 1
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const layout = layoutAt(middle)
    if (!layout || layout.height <= 0) return null
    if (viewportTop >= layout.y + layout.height) low = middle + 1
    else high = middle - 1
  }
  const layout = low < rows.length ? layoutAt(low) : undefined
  return layout && layout.height > 0 ? anchor(low, layout) : null
}

export function timelineBookmarkTarget(position: Extract<TimelineReadingPosition, { kind: 'row' }>,
  rows: readonly { key: string }[], width: number) {
  const point = position.nativePoint
  if (point && Math.abs(point.width - width) < 2) {
    const index = rows.findIndex(row => row.key === point.key)
    if (index >= 0) return { index, pixelOffset: point.offset }
  }
  return { index: rows.findIndex(row => row.key === position.key), pixelOffset: null }
}

export function timelineRestoredRowOffset(position: Extract<TimelineReadingPosition, { kind: 'row' }>,
  rows: readonly { key: string }[], layoutAt: (index: number) => { y: number; height: number } | undefined,
  firstItemOffset: number, target = timelineBookmarkTarget(position, rows, 0)) {
  const layout = target.index >= 0 ? layoutAt(target.index) : undefined
  if (!layout || layout.height <= 0) return null
  const delta = target.pixelOffset ?? (position.offsetInRow < 0 ? position.offsetInRow : position.fraction * layout.height)
  return Math.max(0, firstItemOffset + layout.y + delta)
}

/**
 * Locate a search result in a projected semantic timeline. Exact event/file
 * identity wins; compact history can replace that packet with another event
 * from the same logical row, so sequence containment is the durable fallback.
 */
export function timelineTargetRowIndex(
  rows: readonly TimelineRow[],
  target: TimelineNavigationTarget,
): number {
  const represented = representedTimelineTargetRowIndex(rows, target)
  if (represented >= 0) return represented

  // A semantic page may retain only a nearby representative for a matched
  // trace. Match the Mac behavior by choosing the first row at/after the
  // anchor, falling back to the last row for an end-of-chat result.
  const after = rows.findIndex(row => timelineRowSequenceRange(row)[1] >= target.seq)
  return after >= 0 ? after : rows.length - 1
}

/** Refuse to claim a search hit loaded when the bounded page omitted it. */
export function timelineTargetIsRepresented(
  rows: readonly TimelineRow[],
  target: TimelineNavigationTarget,
): boolean {
  return representedTimelineTargetRowIndex(rows, target) >= 0
}

export function timelineRowSequenceRange(row: TimelineRow): readonly [number, number] {
  const sequences = [row.seq]
  if (row.kind === 'message' || row.kind === 'trace' || row.kind === 'progress' || row.kind === 'job') {
    for (const event of row.events) if (Number.isFinite(event.seq)) sequences.push(event.seq)
  } else if (row.kind === 'system') {
    if (Number.isFinite(row.event.seq)) sequences.push(row.event.seq)
    for (const seq of row.representedEventSeqs ?? []) if (Number.isFinite(seq)) sequences.push(seq)
  } else {
    for (const file of row.files) if (Number.isFinite(file.seq)) sequences.push(file.seq!)
  }
  return [Math.min(...sequences), Math.max(...sequences)]
}

/** A detached search window's local bottom is never the live edge. */
export function shouldShowTimelineLatest(
  rowCount: number,
  nearBottom: boolean,
  detachedHistory: boolean,
): boolean {
  return rowCount > 0 && (detachedHistory || !nearBottom)
}

export function shouldShowInitialTimelineLoading({
  rowCount,
  loading,
  hasKnownHistory,
  syncStatus,
}: {
  rowCount: number
  loading: boolean
  hasKnownHistory: boolean
  syncStatus: 'idle' | 'cached' | 'syncing' | 'live' | 'reconnecting' | 'offline' | 'error'
}): boolean {
  if (rowCount > 0) return false
  if (loading || syncStatus === 'syncing' || syncStatus === 'reconnecting') return true
  return hasKnownHistory && syncStatus === 'cached'
}

/** Older-page publication must not masquerade as new live output. */
export function liveTimelineAdvanced(previousSeq: number, nextSeq: number): boolean {
  return Number.isFinite(nextSeq) && nextSeq > previousSeq
}

function timelineRowIds(row: TimelineRow): string[] {
  if (row.kind === 'message' && row.representedEventIds) return [...row.representedEventIds, ...row.events.map(event => event.id)]
  if (row.kind === 'message' || row.kind === 'trace' || row.kind === 'progress' || row.kind === 'job') {
    return row.events.map(event => event.id)
  }
  if (row.kind === 'system') return row.representedEventIds ?? [row.event.id]
  return row.files.map(file => file.id)
}

function representedTimelineTargetRowIndex(
  rows: readonly TimelineRow[],
  target: TimelineNavigationTarget,
): number {
  const exact = rows.findIndex(row => timelineRowIds(row).includes(target.eventId))
  if (exact >= 0) return exact
  return rows.findIndex(row => {
    if (row.kind === 'message' || row.kind === 'trace' || row.kind === 'progress') {
      const [start, end] = timelineRowSequenceRange(row)
      return start <= target.seq && target.seq <= end
    }
    // Scheduled-job cards aggregate separate historical runs. Their overall
    // min/max range can span events that the bounded page did not load, so a
    // target sequence must be represented by an actual event in that card.
    if (row.kind === 'job') return row.events.some(event => event.seq === target.seq)
    if (row.kind === 'system') return row.event.seq === target.seq || Boolean(row.representedEventSeqs?.includes(target.seq))
    return row.files.some(file => file.seq === target.seq)
  })
}
