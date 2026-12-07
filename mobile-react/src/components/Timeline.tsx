import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref, type RefObject } from 'react'
import { Keyboard, NativeScrollEvent, NativeSyntheticEvent, Platform, Pressable, StyleSheet, View, type LayoutChangeEvent, type ViewProps } from 'react-native'
import { FlashList, type FlashListRef } from '@shopify/flash-list'
import { ArrowDown, ArrowUp, RefreshCw } from 'lucide-react-native'
import { codexLifecycleSemanticKey, isHandoffDigestEvent, isTimelineError, projectPresentableHistory, projectTimeline, type TimelineRow } from '../lib/timeline'
import { shouldFinishTimelineKeyboardDismissal } from '../lib/keyboard-gesture'
import { liveTimelineAdvanced, shouldShowInitialTimelineLoading, shouldShowTimelineLatest, timelineMaintainVisiblePosition, timelineBookmarkTarget, timelineReadingPosition, timelineRestoredRowOffset, timelineTargetRowIndex, type TimelineReadingPosition } from '../lib/timeline-history-navigation'
import { mergeHistoryWithLiveSnapshot } from '../lib/timeline-memory'
import { reuseStableTimelineRows } from '../lib/timeline-row-reuse'
import { useAppStore } from '../store/useAppStore'
import { radius, spacing, usePalette } from '../theme'
import { Text } from './AppText'
import { Loading } from './ui'
import { TimelineRowView } from './TimelineRows'
import { TranscriptVerticalScroll } from './TranscriptHorizontalScroll'

const TOP_LOAD_TRIGGER = 140
// FlashList's iOS default is 250. Keeping the default-sized render window
// avoids mounting extra Markdown/UITextView trees during a long fling.
const TIMELINE_DRAW_DISTANCE = 250
// Bound recycled UITextView/Markdown/media trees after a long fling. Row-local
// state uses FlashList's semantic-key-aware recycling hooks.
const MAX_RECYCLED_TIMELINE_ITEMS = 18
const TIMELINE_BOTTOM_PADDING = 68
const BOOKMARK_REVEAL_LIMIT_MS = 900

// Keep only the user's reading location when compact navigation releases a
// chat or a workspace switches members. No messages or view instances are held.
const recentReadingPositions = new Map<string, Extract<TimelineReadingPosition, { kind: 'row' }>>()

export interface TimelineHandle { preserveForWorkspaceSheet(): void }

export function Timeline({ ref, holdPosition, sessionId, panelLayout, panelCovered = false, scrollRequest, keyboardVisible, keyboardSettleRequest, bottomInset, onReview }: { ref?: Ref<TimelineHandle>; holdPosition: RefObject<boolean>; sessionId: string; panelLayout?: string; panelCovered?: boolean; scrollRequest: number; keyboardVisible: boolean; keyboardSettleRequest: number; bottomInset: number; onReview: (runId: string) => void }) {
  const colors = usePalette()
  const liveSnapshot = useAppStore(state => state.snapshots[sessionId])
  const selectedSession = useAppStore(state => state.sessions.find(session => session.id === sessionId))
  const profileGeneration = useAppStore(state => state.profileGeneration)
  const historyWindow = useAppStore(state => state.historyWindow)
  const exitHistory = useAppStore(state => state.exitHistory)
  const matchingHistoryWindow = historyWindow?.profileGeneration === profileGeneration && historyWindow.sessionId === sessionId
    ? historyWindow
    : null
  const projectedHistoryRows = useMemo(
    () => matchingHistoryWindow
      ? projectPresentableHistory(matchingHistoryWindow.snapshot.events, matchingHistoryWindow.snapshot.files)
      : null,
    [matchingHistoryWindow?.snapshot.events, matchingHistoryWindow?.snapshot.files],
  )
  // A compact/failed older-page request can contain transport events without
  // any rows a person can see. Never let that empty window mask a newer live
  // snapshot; the exact failure otherwise looks "Live" while the chat is blank.
  const activeHistoryWindow = matchingHistoryWindow && projectedHistoryRows
    ? matchingHistoryWindow
    : null
  const snapshot = useMemo(
    () => activeHistoryWindow
      ? activeHistoryWindow.detached
        ? activeHistoryWindow.snapshot
        : mergeHistoryWithLiveSnapshot(activeHistoryWindow.snapshot, liveSnapshot)
      : liveSnapshot,
    [activeHistoryWindow, liveSnapshot],
  )
  const loading = useAppStore(state => state.loadingSessionId === sessionId)
  const loadingOlder = useAppStore(state => Boolean(state.loadingOlder[sessionId]))
  const loadOlder = useAppStore(state => state.loadOlder)
  const syncSessionId = useAppStore(state => state.syncSessionId)
  const syncStatus = useAppStore(state => state.syncStatus)
  const connected = useAppStore(state => state.connected)
  const selectedSyncStatus = syncSessionId === sessionId ? syncStatus : 'cached'
  const syncError = useAppStore(state => state.syncError)
  const retryConnection = useAppStore(state => state.retryConnection)
  const fontScale = useAppStore(state => state.fontScale)
  const canLoadOlder = Boolean(snapshot?.hasMore)
  const list = useRef<FlashListRef<TimelineRow>>(null)
  const viewportNode = useRef<View>(null)
  const cellNodes = useRef(new Map<number, View>())
  // Use the existing FlashList cell host and preserve its measurement ref.
  const renderCell = useCallback(({ index, ref, ...props }: ViewProps & { index: number; ref: RefObject<View | null> }) =>
    <View {...props} ref={node => {
      const cells = cellNodes.current
      if (node) cells.set(index, node)
      else if (cells.get(index) === ref.current) cells.delete(index)
      ref.current = node
    }} />, [])
  const screenTopOfCell = useCallback((index: number, width: number) => {
    const viewport = viewportNode.current?.getBoundingClientRect?.()
    const cell = cellNodes.current.get(index)?.getBoundingClientRect?.()
    if (!viewport || !cell || cell.height <= 0 || Math.abs(viewport.width - width) >= 2) return null
    return cell.top - viewport.top
  }, [])
  const timelineScope = activeHistoryWindow?.detached ? `${sessionId}:seek:${activeHistoryWindow.anchorRevision ?? 0}` : sessionId
  const activeProfileId = useAppStore(state => state.activeProfileId)
  const readingKey = JSON.stringify([activeProfileId, profileGeneration, sessionId])
  const [reopenPosition] = useState(() => timelineScope === sessionId ? recentReadingPositions.get(readingKey) : undefined)
  const [bookmarkPresented, setBookmarkPresented] = useState(!reopenPosition)
  const awaitingBookmark = useRef(Boolean(reopenPosition))
  const firstListLoad = useRef(false)
  const observedOffset = useRef(0)
  const presentBookmark = useCallback(() => {
    if (!awaitingBookmark.current) return
    awaitingBookmark.current = false
    setBookmarkPresented(true)
  }, [])
  const [nearBottom, setNearBottom] = useState(!reopenPosition)
  const [searchTargetAlignmentLocked, setSearchTargetAlignmentLocked] = useState(false)
  const nearBottomRef = useRef(!reopenPosition)
  const [viewportWidth, setViewportWidth] = useState(0)
  const measuredWidth = useRef(0)
  const lastScrollWidth = useRef(0)
  const reading = useRef<{ scope: string; position: TimelineReadingPosition } | null>(
    reopenPosition ? { scope: timelineScope, position: reopenPosition } : null)
  // A cached snapshot may arrive after FlashList's one-shot onLoad. Arm the
  // restore before mounting the list and retain the key across data commits.
  const pendingResize = useRef<{ scope: string; width: number; position: TimelineReadingPosition; workspaceSheet?: boolean } | null>(
    reopenPosition ? { scope: timelineScope, width: 0, position: reopenPosition } : null)
  const cancelReadingRestore = useCallback(() => {
    pendingResize.current = null
    presentBookmark()
  }, [presentBookmark])
  const lastPanelLayout = useRef(panelLayout)
  const covered = useRef(panelCovered)
  covered.current = panelCovered
  const readPosition = useCallback((): TimelineReadingPosition | null => {
    const pending = pendingResize.current?.scope === timelineScope ? pendingResize.current : null
    const saved = reading.current?.scope === timelineScope ? reading.current.position : null
    // A page sheet can temporarily reset UIKit to the top before it finishes
    // dismissing. Keep the position captured before presentation through that reset.
    if (pending?.workspaceSheet) return pending.position
    let position = pending?.position.kind === 'row' ? pending.position : saved
    const host = list.current
    if (!host || covered.current || holdPosition.current || !host.getLayout(0)) return position
    const size = host.getWindowSize()
    const { width } = size
    if (pending?.position.kind !== 'row') {
      if (timelineScope === sessionId && nearBottomRef.current) return { kind: 'latest' }
      // Rotation can deliver a scroll at the new width before the parent layout.
      if (width > 0 && (Math.abs(width - measuredWidth.current) < 2 || Math.abs(width - lastScrollWidth.current) < 2)) {
        const offset = Math.abs(width - lastScrollWidth.current) < 2 ? observedOffset.current : host.getAbsoluteLastScrollOffset()
        position = timelineReadingPosition(host.props.data ?? [], host.computeVisibleIndices(), host.getLayout,
          offset - host.getFirstItemOffset(), size) ?? position
      }
    }
    if (position?.kind === 'row' && position.nativePoint && !awaitingBookmark.current) {
      const point = position.nativePoint
      const index = host.props.data?.findIndex(row => row.key === point.key) ?? -1
      const top = screenTopOfCell(index, point.width)
      if (top !== null) position = { ...position, nativePoint: { ...point, offset: -top } }
    }
    return position
  }, [holdPosition, screenTopOfCell, sessionId, timelineScope])
  useLayoutEffect(() => () => {
    if (timelineScope !== sessionId) return
    const position = readPosition()
    if (!position || (position.kind === 'latest' && !nearBottomRef.current && !pendingResize.current?.workspaceSheet)) return
    recentReadingPositions.delete(readingKey)
    if (position.kind === 'row') {
      recentReadingPositions.set(readingKey, position)
      if (recentReadingPositions.size > 48) recentReadingPositions.delete(recentReadingPositions.keys().next().value!)
    }
  }, [readPosition, readingKey, sessionId, timelineScope])
  // FlashList can receive a native offset of zero when iOS changes the
  // presenting window underneath a page sheet. Keep the real first row and
  // its viewport Y independently of the live edge and width-resize anchors.
  const inspectionAnchor = useRef<{ scope: string; key: string; viewportY: number } | null>(null)
  const nativeScrollRange = useRef<number | null>(null)
  const nativeContentSize = useRef<{ width: number; height: number } | null>(null)
  const previousTimelineScope = useRef(timelineScope)
  useLayoutEffect(() => {
    if (previousTimelineScope.current !== timelineScope) {
      previousTimelineScope.current = timelineScope
      cancelReadingRestore()
    }
  }, [timelineScope, cancelReadingRestore])
  const stableRows = useRef<TimelineRow[]>([])
  const projectedRows = useMemo(
    () => activeHistoryWindow
      && projectedHistoryRows
      && snapshot?.events === activeHistoryWindow.snapshot.events
      && snapshot?.files === activeHistoryWindow.snapshot.files
      ? projectedHistoryRows
      : projectTimeline(snapshot?.events ?? [], snapshot?.files ?? []),
    [activeHistoryWindow, projectedHistoryRows, snapshot?.events, snapshot?.files],
  )
  const rows = useMemo(() => {
    const next = reuseStableTimelineRows(stableRows.current, projectedRows)
    stableRows.current = next
    return next
  }, [projectedRows])
  const latestLiveSeq = liveSnapshot?.latestSeq ?? liveSnapshot?.events.at(-1)?.seq ?? 0
  const visibleTail = rows.at(-1)
  const lastObservedTail = useRef(visibleTail)
  const consumedSendRequest = useRef(scrollRequest)
  const liveFollowFrame = useRef<number | null>(null)
  const lastSession = useRef(sessionId)
  const lastKeyboardVisible = useRef(keyboardVisible)
  const keyboardBottomAnchor = useRef(false)
  const keyboardAnchorToken = useRef(0)
  const dragStartedWithKeyboard = useRef(false)
  const userScrolling = useRef(false)
  const topLoadArmed = useRef(false)
  const pendingAutomaticOlder = useRef(false)
  const olderRequestInFlight = useRef(false)
  const olderRequestToken = useRef(0)
  const scrollInteractionToken = useRef(0)
  const momentumInteractionToken = useRef<number | null>(null)
  const scrollSettleFrame = useRef<number | null>(null)
  useImperativeHandle(ref, () => ({
    preserveForWorkspaceSheet() {
      const position = readPosition()
      if (!position) return
      pendingResize.current = { scope: timelineScope, width: measuredWidth.current, position, workspaceSheet: true }
      reading.current = { scope: timelineScope, position }
      // A header tap takes ownership from a finishing fling. A UIKit reset
      // during presentation is not a user drag requesting the previous page.
      userScrolling.current = false
      topLoadArmed.current = false
      pendingAutomaticOlder.current = false
      scrollInteractionToken.current++
      momentumInteractionToken.current = null
    },
  }), [readPosition, timelineScope])
  const lastObservedLiveSeq = useRef(latestLiveSeq)
  const consumedSeekRevision = useRef<number | null>(null)
  const seekAlignmentToken = useRef(0)
  const seekAlignmentTimers = useRef<Array<ReturnType<typeof setTimeout>>>([])

  const cancelSeekAlignment = useCallback(() => {
    seekAlignmentToken.current += 1
    for (const timer of seekAlignmentTimers.current) clearTimeout(timer)
    seekAlignmentTimers.current = []
  }, [])

  useLayoutEffect(() => {
    if (lastKeyboardVisible.current === keyboardVisible) return
    lastKeyboardVisible.current = keyboardVisible
    keyboardAnchorToken.current += 1
    keyboardBottomAnchor.current = !userScrolling.current && nearBottomRef.current && !holdPosition.current
  }, [keyboardVisible, holdPosition])

  useEffect(() => {
    if (lastSession.current !== sessionId) {
      lastSession.current = sessionId
      nearBottomRef.current = true
      setNearBottom(true)
      topLoadArmed.current = false
      pendingAutomaticOlder.current = false
      olderRequestToken.current += 1
      olderRequestInFlight.current = false
      scrollInteractionToken.current += 1
      momentumInteractionToken.current = null
      if (scrollSettleFrame.current != null) {
        cancelAnimationFrame(scrollSettleFrame.current)
        scrollSettleFrame.current = null
      }
      keyboardAnchorToken.current += 1
      keyboardBottomAnchor.current = false
      dragStartedWithKeyboard.current = false
      userScrolling.current = false
      lastObservedLiveSeq.current = latestLiveSeq
      consumedSeekRevision.current = null
      cancelSeekAlignment()
      setSearchTargetAlignmentLocked(false)
    }
  }, [cancelSeekAlignment, latestLiveSeq, sessionId])
  useEffect(() => cancelSeekAlignment, [cancelSeekAlignment])
  useEffect(() => () => {
    if (liveFollowFrame.current != null) cancelAnimationFrame(liveFollowFrame.current)
    liveFollowFrame.current = null
  }, [timelineScope, loadingOlder, scrollRequest])
  useEffect(() => {
    // FlashList preserves the viewport while rows above it resize, which is
    // essential for older-page loading. At the live edge we want the inverse:
    // follow new progress/final output, but only while the user is already at
    // the bottom and has not taken control of the scroll.
    const previousLiveSeq = lastObservedLiveSeq.current
    const previousTail = lastObservedTail.current
    lastObservedTail.current = visibleTail
    lastObservedLiveSeq.current = latestLiveSeq
    if (
      activeHistoryWindow?.detached
      || loadingOlder
      || olderRequestInFlight.current
      || holdPosition.current || covered.current || pendingResize.current?.position.kind === 'row'
      || !visibleTail || visibleTail === previousTail
      || consumedSendRequest.current !== scrollRequest
      || !liveTimelineAdvanced(previousLiveSeq, latestLiveSeq)
      || !nearBottomRef.current
      || userScrolling.current
    ) return
    // A status-only packet can arrive before the scheduled frame. Keep the
    // one visible update, cancelling it only for navigation, paging or a drag.
    if (liveFollowFrame.current != null) return
    const host = list.current
    const interaction = scrollInteractionToken.current
    liveFollowFrame.current = requestAnimationFrame(() => {
      liveFollowFrame.current = null
      if (
        host === list.current && interaction === scrollInteractionToken.current
        && !holdPosition.current && !covered.current && pendingResize.current?.position.kind !== 'row'
        && !loadingOlder
        && !olderRequestInFlight.current
        && nearBottomRef.current
        && !userScrolling.current
      ) {
        host?.scrollToEnd({ animated: false })
      }
    })
  }, [activeHistoryWindow, holdPosition, latestLiveSeq, loadingOlder, scrollRequest, visibleTail])
  useEffect(() => {
    if (matchingHistoryWindow && !loadingOlder && !projectedHistoryRows) exitHistory()
  }, [exitHistory, loadingOlder, matchingHistoryWindow, projectedHistoryRows])
  // A send is a one-time navigation request. A later status packet, trace,
  // or history page may change the list length while the reader is elsewhere.
  const hasRows = rows.length > 0
  useEffect(() => {
    if (!hasRows || consumedSendRequest.current === scrollRequest) return
    consumedSendRequest.current = scrollRequest
    if (holdPosition.current || covered.current || userScrolling.current) return
    cancelReadingRestore()
    const interaction = scrollInteractionToken.current
    const host = list.current
    const frame = requestAnimationFrame(() => {
      if (host === list.current && !holdPosition.current && interaction === scrollInteractionToken.current) {
        host?.scrollToEnd({ animated: true })
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [cancelReadingRestore, hasRows, holdPosition, scrollRequest])
  useEffect(() => {
    if (activeHistoryWindow?.detached) {
      // The search sheet's keyboard can finish hiding after the detached
      // window mounts. Never let that stale composer-bottom anchor overwrite
      // the search-result scrollToIndex.
      keyboardAnchorToken.current += 1
      keyboardBottomAnchor.current = false
      return
    }
    if (!keyboardBottomAnchor.current || !rows.length) return
    const anchorToken = ++keyboardAnchorToken.current
    keyboardBottomAnchor.current = false
    let secondFrame: number | null = null
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        if (keyboardAnchorToken.current === anchorToken && !holdPosition.current && !covered.current && pendingResize.current?.position.kind !== 'row') list.current?.scrollToEnd({ animated: false })
      })
    })
    return () => {
      cancelAnimationFrame(firstFrame)
      if (secondFrame != null) cancelAnimationFrame(secondFrame)
    }
  }, [activeHistoryWindow?.detached, keyboardSettleRequest, holdPosition])

  const seekTargetIndex = activeHistoryWindow?.detached && activeHistoryWindow.anchorSeq != null
    ? timelineTargetRowIndex(rows, {
        eventId: activeHistoryWindow.anchorEventId ?? '',
        seq: activeHistoryWindow.anchorSeq,
      })
    : -1
  const alignSeekTarget = useCallback((revision: number, index: number) => {
    cancelSeekAlignment()
    cancelReadingRestore()
    setSearchTargetAlignmentLocked(true)
    const token = seekAlignmentToken.current
    // FlashList lays out in two phases, and native Markdown/UITextView rows can
    // report their final height a little later. Reassert the immutable search
    // target a bounded number of times, stopping immediately when the person
    // starts scrolling or this seek is replaced.
    for (const delay of [0, 140, 420]) {
      const timer = setTimeout(() => {
        if (
          token !== seekAlignmentToken.current
          || holdPosition.current
          || userScrolling.current
          || activeHistoryWindow?.anchorRevision !== revision
        ) return
        requestAnimationFrame(() => {
          if (
            token === seekAlignmentToken.current
            && !holdPosition.current
            && !userScrolling.current
            && activeHistoryWindow?.anchorRevision === revision
          ) list.current?.scrollToIndex({ index, animated: false, viewPosition: 0.5 })
        })
      }, delay)
      seekAlignmentTimers.current.push(timer)
    }
    const releaseTimer = setTimeout(() => {
      if (token === seekAlignmentToken.current) setSearchTargetAlignmentLocked(false)
    }, 900)
    seekAlignmentTimers.current.push(releaseTimer)
  }, [activeHistoryWindow?.anchorRevision, cancelReadingRestore, cancelSeekAlignment, holdPosition])
  useEffect(() => {
    const revision = activeHistoryWindow?.detached ? activeHistoryWindow.anchorRevision : null
    if (revision == null || revision === consumedSeekRevision.current || seekTargetIndex < 0) return
    consumedSeekRevision.current = revision
    holdPosition.current = false
    alignSeekTarget(revision, seekTargetIndex)
  }, [activeHistoryWindow?.anchorRevision, activeHistoryWindow?.detached, alignSeekTarget, holdPosition, seekTargetIndex])

  const requestOlder = useCallback(async (force = false) => {
    if (!canLoadOlder || loadingOlder || olderRequestInFlight.current || (!force && !topLoadArmed.current)) return
    topLoadArmed.current = false
    olderRequestInFlight.current = true
    const requestToken = ++olderRequestToken.current
    try {
      await loadOlder(sessionId)
    } catch {
      // A new drag or the explicit header button can retry. Keeping this gate
      // closed prevents a failed request from immediately looping in place.
    } finally {
      if (requestToken === olderRequestToken.current) olderRequestInFlight.current = false
    }
  }, [canLoadOlder, loadOlder, loadingOlder, sessionId])

  const scrollToLatest = useCallback(() => {
    holdPosition.current = false
    cancelReadingRestore()
    reading.current = { scope: sessionId, position: { kind: 'latest' } }
    scrollInteractionToken.current += 1
    momentumInteractionToken.current = null
    userScrolling.current = false
    if (scrollSettleFrame.current != null) {
      cancelAnimationFrame(scrollSettleFrame.current)
      scrollSettleFrame.current = null
    }
    topLoadArmed.current = false
    pendingAutomaticOlder.current = false
    nearBottomRef.current = true
    setNearBottom(true)
    if (activeHistoryWindow) {
      exitHistory()
      requestAnimationFrame(() => requestAnimationFrame(() => {
        list.current?.scrollToEnd({ animated: false })
      }))
      return
    }
    list.current?.scrollToEnd({ animated: true })
  }, [activeHistoryWindow, cancelReadingRestore, exitHistory, holdPosition, sessionId])
  const finishScrollInteraction = useCallback((interactionToken: number) => {
    if (interactionToken !== scrollInteractionToken.current) return
    momentumInteractionToken.current = null
    userScrolling.current = false
    if (pendingAutomaticOlder.current) {
      pendingAutomaticOlder.current = false
      void requestOlder()
      // A short transcript can be both at the top and "near bottom". Let the
      // native prepend anchor own this interaction instead of scheduling a
      // competing scroll-to-end that can win after the page is published.
      return
    }
    if (!nearBottomRef.current) return
    scrollSettleFrame.current = requestAnimationFrame(() => {
      scrollSettleFrame.current = null
      if (
        interactionToken === scrollInteractionToken.current
        && !holdPosition.current
        && nearBottomRef.current
        && !userScrolling.current
      ) {
        list.current?.scrollToEnd({ animated: false })
      }
    })
  }, [holdPosition, requestOlder])
  const handleScrollBeginDrag = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    holdPosition.current = false
    cancelReadingRestore()
    // Timeline movement must not blur the composer. It also cancels a
    // pending post-keyboard anchor so the user's chosen position wins.
    const offset = Math.max(0, event.nativeEvent.contentOffset.y)
    keyboardAnchorToken.current += 1
    keyboardBottomAnchor.current = false
    cancelSeekAlignment()
    setSearchTargetAlignmentLocked(false)
    dragStartedWithKeyboard.current = keyboardVisible
    if (scrollSettleFrame.current != null) {
      cancelAnimationFrame(scrollSettleFrame.current)
      scrollSettleFrame.current = null
    }
    scrollInteractionToken.current += 1
    momentumInteractionToken.current = null
    userScrolling.current = true
    // Only a real drag opens one paging gate. Native anchor correction and
    // content remeasurement cannot cascade into a second request.
    topLoadArmed.current = !loadingOlder && !olderRequestInFlight.current
    pendingAutomaticOlder.current = false
    if (offset <= TOP_LOAD_TRIGGER && topLoadArmed.current && canLoadOlder && !loadingOlder) {
      pendingAutomaticOlder.current = true
    }
  }, [canLoadOlder, cancelReadingRestore, cancelSeekAlignment, holdPosition, keyboardVisible, loadingOlder])
  const handleScrollEndDrag = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const finishKeyboardDismissal = Platform.OS === 'ios'
      && shouldFinishTimelineKeyboardDismissal(dragStartedWithKeyboard.current, event.nativeEvent.velocity?.y)
    dragStartedWithKeyboard.current = false
    if (finishKeyboardDismissal) Keyboard.dismiss()
    const interactionToken = scrollInteractionToken.current
    if (scrollSettleFrame.current != null) cancelAnimationFrame(scrollSettleFrame.current)
    // Momentum begins after drag-end on iOS. Keep the user lock for one
    // frame so a pending live-edge catch-up cannot snap a released fling.
    scrollSettleFrame.current = requestAnimationFrame(() => {
      scrollSettleFrame.current = null
      if (momentumInteractionToken.current != null) return
      finishScrollInteraction(interactionToken)
    })
  }, [finishScrollInteraction])
  const handleMomentumScrollBegin = useCallback(() => {
    if (scrollSettleFrame.current != null) {
      cancelAnimationFrame(scrollSettleFrame.current)
      scrollSettleFrame.current = null
    }
    momentumInteractionToken.current = scrollInteractionToken.current
    userScrolling.current = true
  }, [])
  const handleMomentumScrollEnd = useCallback(() => {
    const interactionToken = momentumInteractionToken.current
    if (interactionToken != null) finishScrollInteraction(interactionToken)
  }, [finishScrollInteraction])
  const keepInspectedPosition = useCallback((offset?: number) => {
    const host = list.current
    if (!host || !host.getLayout(0)) return
    const rows = host.props.data ?? []
    const current = offset ?? host.getAbsoluteLastScrollOffset()
    if (!holdPosition.current) {
      const index = host.computeVisibleIndices().startIndex
      const row = rows[index]
      const layout = row && host.getLayout(index)
      if (layout) inspectionAnchor.current = { scope: timelineScope, key: row.key,
        viewportY: host.getFirstItemOffset() + layout.y - current }
      return
    }
    const anchor = inspectionAnchor.current
    if (anchor?.scope !== timelineScope || userScrolling.current) return
    const index = rows.findIndex(row => row.key === anchor.key)
    const layout = index >= 0 && host.getLayout(index)
    if (!layout) return
    const target = Math.max(0, Math.min(nativeScrollRange.current ?? Infinity,
      host.getFirstItemOffset() + layout.y - anchor.viewportY))
    if (Math.abs(current - target) > 2) host.scrollToOffset({ offset: target, animated: false })
  }, [holdPosition, timelineScope])
  const restoreReadingPosition = useCallback((observed?: { offset: number; width: number; maxOffset: number }) => {
    const pending = pendingResize.current
    const host = list.current
    if (!host || !pending || pending.scope !== timelineScope || userScrolling.current || !host.getLayout(0)) return
    const size = host.getWindowSize()
    if (Math.abs(size.width - pending.width) >= 2 || (observed && Math.abs(observed.width - pending.width) >= 2)) return
    const current = observed?.offset ?? host.getAbsoluteLastScrollOffset()
    const content = nativeContentSize.current
    const maxOffset = observed?.maxOffset ?? (content && Math.abs(content.width - size.width) < 2
      ? Math.max(0, content.height - size.height) : undefined)
    if (pending.position.kind === 'latest') {
      // UIKit knows the actual live edge even while the virtualized last row
      // still has an estimate. Reassert it if a later native layout displaces it.
      const actual = pending.workspaceSheet ? host.getNativeScrollRef()?.getNativeScrollRef?.()?.scrollTop : undefined
      if (maxOffset === undefined || Math.abs((actual ?? current) - maxOffset) > 2) {
        host.getNativeScrollRef()?.scrollToEnd({ animated: false })
      } else if (firstListLoad.current && Math.abs(observedOffset.current - maxOffset) <= 2) {
        presentBookmark()
      }
      return
    }
    const data = host.props.data ?? []
    const bookmark = timelineBookmarkTarget(pending.position, data, size.width)
    const offset = timelineRestoredRowOffset(pending.position, data, host.getLayout, host.getFirstItemOffset(), bookmark)
    if (offset !== null) {
      const top = bookmark.pixelOffset === null ? null : screenTopOfCell(bookmark.index, size.width)
      const nativeScroll = top === null ? undefined : host.getNativeScrollRef()?.getNativeScrollRef?.()?.scrollTop
      const nativeOffset = typeof nativeScroll === 'number' && Number.isFinite(nativeScroll) ? nativeScroll : current
      const actual = top !== null && bookmark.pixelOffset !== null
        ? { offset: nativeOffset, target: nativeOffset + top + bookmark.pixelOffset }
        : null
      const target = Math.max(0, Math.min(actual?.target ?? offset, maxOffset ?? Infinity))
      if (Math.abs((actual?.offset ?? current) - target) > 2) host.scrollToOffset({ offset: target, animated: false })
      if (awaitingBookmark.current && firstListLoad.current && maxOffset !== undefined
        && Math.abs((actual?.offset ?? observedOffset.current) - target) <= 2) {
        if (host.getLayout(bookmark.index)?.isHeightMeasured) presentBookmark()
      }
    }
  }, [presentBookmark, screenTopOfCell, timelineScope])
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offset = Math.max(0, event.nativeEvent.contentOffset.y)
    observedOffset.current = offset
    if (userScrolling.current && offset <= TOP_LOAD_TRIGGER && topLoadArmed.current && canLoadOlder && !loadingOlder) {
      pendingAutomaticOlder.current = true
    }
    nativeScrollRange.current = Math.max(0, event.nativeEvent.contentSize.height - event.nativeEvent.layoutMeasurement.height)
    keepInspectedPosition(offset)
    const next = pendingResize.current?.workspaceSheet ? pendingResize.current.position.kind === 'latest' : distanceFromBottom(event) <= 2
    const viewport = event.nativeEvent.layoutMeasurement
    lastScrollWidth.current = viewport.width
    const host = list.current
    if (pendingResize.current && !holdPosition.current) {
      restoreReadingPosition({ offset, width: viewport.width, maxOffset: nativeScrollRange.current })
    }
    if (host && !holdPosition.current && !covered.current && !pendingResize.current && !searchTargetAlignmentLocked && Math.abs(viewport.width - measuredWidth.current) < 2) {
      const position = next && !activeHistoryWindow?.detached ? { kind: 'latest' as const }
        : timelineReadingPosition(host.props.data ?? [], host.computeVisibleIndices(), host.getLayout,
            offset - host.getFirstItemOffset())
      if (position) reading.current = { scope: timelineScope, position }
    }
    // At a 32 ms throttle a five-second fling can deliver roughly 156 events.
    // Schedule React work only when this boolean boundary actually changes.
    if (nearBottomRef.current !== next) {
      nearBottomRef.current = next
      setNearBottom(next)
    }
  }, [activeHistoryWindow?.detached, canLoadOlder, holdPosition, keepInspectedPosition, loadingOlder, restoreReadingPosition, searchTargetAlignmentLocked, timelineScope])
  const rememberBeforeLayout = useCallback((width: number) => {
    if (searchTargetAlignmentLocked || !width) return
    const saved = reading.current?.scope === timelineScope ? reading.current.position : null
    const position = pendingResize.current?.scope === timelineScope ? pendingResize.current.position
      : nearBottomRef.current && !activeHistoryWindow?.detached ? { kind: 'latest' as const } : saved
    if (position) {
      // Release on the next deliberate interaction. Cold lists can continue
      // remeasuring well after an animation or a fixed settle timeout ends.
      pendingResize.current = { scope: timelineScope, width, position, workspaceSheet: pendingResize.current?.workspaceSheet }
      reading.current = { scope: timelineScope, position }
    }
  }, [activeHistoryWindow?.detached, searchTargetAlignmentLocked, timelineScope])
  useLayoutEffect(() => {
    if (lastPanelLayout.current === panelLayout) return
    lastPanelLayout.current = panelLayout
    rememberBeforeLayout(measuredWidth.current)
    // Modal presentations may change the scroll offset without resizing the
    // list. Restore after native layout and again if its content remeasures.
    const frame = requestAnimationFrame(() => restoreReadingPosition())
    return () => cancelAnimationFrame(frame)
  }, [panelLayout, rememberBeforeLayout, restoreReadingPosition])
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const width = Math.round(event.nativeEvent.layout.width)
    const previous = measuredWidth.current
    if (!width || Math.abs(width - previous) < 2) return
    if (previous > 0) rememberBeforeLayout(width)
    else if (pendingResize.current?.width === 0) pendingResize.current.width = width
    measuredWidth.current = width
    setViewportWidth(width)
  }, [rememberBeforeLayout])
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => restoreReadingPosition())
    return () => cancelAnimationFrame(frame)
  }, [restoreReadingPosition, viewportWidth, rows])
  // A bounded cache can initially omit the saved row, or the server may have
  // removed it entirely. Wait for the active sync, but always leave cached
  // messages usable if native measurement or the network stalls.
  const waitingForBookmark = !bookmarkPresented && !activeHistoryWindow?.detached && hasRows
  const bookmarkMissing = waitingForBookmark && viewportWidth > 0 && reopenPosition && timelineBookmarkTarget(reopenPosition, rows, viewportWidth).index < 0
  const useLatestIfMissing = useCallback(() => {
    const pending = pendingResize.current
    const host = list.current
    if (!host || !pending || pending.position.kind !== 'row') return
    if (timelineBookmarkTarget(pending.position, host.props.data ?? [], pending.width).index >= 0) return
    pendingResize.current = { ...pending, position: { kind: 'latest' } }
    nearBottomRef.current = true
    setNearBottom(true)
    host.getNativeScrollRef()?.scrollToEnd({ animated: false })
  }, [])
  useEffect(() => {
    if (bookmarkMissing && (selectedSyncStatus === 'live' || selectedSyncStatus === 'offline'
      || selectedSyncStatus === 'error' || connected === false)) useLatestIfMissing()
  }, [bookmarkMissing, connected, selectedSyncStatus, useLatestIfMissing])
  useEffect(() => {
    if (!waitingForBookmark) return
    const timer = setTimeout(() => {
      useLatestIfMissing()
      presentBookmark()
    }, BOOKMARK_REVEAL_LIMIT_MS)
    return () => clearTimeout(timer)
  }, [presentBookmark, useLatestIfMissing, waitingForBookmark])
  const renderRow = useCallback(
    ({ item }: { item: TimelineRow }) => <TimelineRowView row={item} sessionId={sessionId} onReview={onReview} fontScale={fontScale} layoutWidth={viewportWidth} />,
    [fontScale, onReview, sessionId, viewportWidth],
  )
  const contentContainerStyle = useMemo(
    () => ({ paddingTop: 12, paddingBottom: bottomInset + TIMELINE_BOTTOM_PADDING }),
    [bottomInset],
  )

  const hasKnownHistory = Math.max(
    snapshot?.total ?? 0,
    snapshot?.latestSeq ?? 0,
    snapshot?.session.latest_event_seq ?? 0,
    selectedSession?.latest_event_seq ?? 0,
  ) > 0
  if (shouldShowInitialTimelineLoading({ rowCount: rows.length, loading, hasKnownHistory, syncStatus: selectedSyncStatus })) {
    return <Loading label={selectedSyncStatus === 'reconnecting' ? 'Reconnecting to this chat' : 'Loading latest messages'} />
  }
  return (
    <View ref={viewportNode} collapsable={false} testID="chat-timeline" style={styles.root} onLayout={handleLayout} onTouchStart={waitingForBookmark ? cancelReadingRestore : undefined}>
      <FlashList
        key={timelineScope}
        ref={list}
        renderScrollComponent={TranscriptVerticalScroll}
        style={waitingForBookmark ? styles.positioning : undefined}
        accessibilityElementsHidden={waitingForBookmark}
        importantForAccessibility={waitingForBookmark ? 'no-hide-descendants' : 'auto'}
        data={rows}
        keyExtractor={timelineRowKey}
        getItemType={timelineRowType}
        renderItem={renderRow}
        CellRendererComponent={renderCell}
        extraData={`${fontScale}:${viewportWidth}`}
        onContentSizeChange={(width, height) => {
          nativeContentSize.current = { width, height }
          restoreReadingPosition()
        }}
        onCommitLayoutEffect={() => {
          restoreReadingPosition()
          if (holdPosition.current || inspectionAnchor.current?.scope !== timelineScope) keepInspectedPosition()
        }}
        ItemSeparatorComponent={Separator}
        contentContainerStyle={contentContainerStyle}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="always"
        // iOS can treat taps on the workspace header as status-bar taps.
        // Keep the transcript at the reader's position when opening the menu.
        scrollsToTop={false}
        onTouchStart={cancelReadingRestore}
        onScrollBeginDrag={handleScrollBeginDrag}
        onScrollEndDrag={handleScrollEndDrag}
        onMomentumScrollBegin={handleMomentumScrollBegin}
        onMomentumScrollEnd={handleMomentumScrollEnd}
        // FlashList re-estimates only the prefix on a middle initial index.
        // The saved row owns opening offsets until the user touches the list.
        initialScrollIndex={activeHistoryWindow?.detached && seekTargetIndex >= 0 ? seekTargetIndex : undefined}
        maintainVisibleContentPosition={timelineMaintainVisiblePosition(Boolean(activeHistoryWindow?.detached && searchTargetAlignmentLocked), Boolean(reopenPosition && !activeHistoryWindow?.detached))}
        onLoad={() => {
          firstListLoad.current = true
          restoreReadingPosition()
          const revision = activeHistoryWindow?.detached ? activeHistoryWindow.anchorRevision : null
          if (revision != null && seekTargetIndex >= 0 && !userScrolling.current) {
            alignSeekTarget(revision, seekTargetIndex)
          }
        }}
        drawDistance={TIMELINE_DRAW_DISTANCE}
        maxItemsInRecyclePool={MAX_RECYCLED_TIMELINE_ITEMS}
        onScroll={handleScroll}
        scrollEventThrottle={32}
        ListHeaderComponent={activeHistoryWindow || canLoadOlder
          ? <Pressable accessibilityRole={canLoadOlder ? 'button' : undefined} accessibilityLabel={canLoadOlder ? 'Load older messages' : 'Beginning of chat'} disabled={!canLoadOlder || loadingOlder || olderRequestInFlight.current} onPress={() => void requestOlder(true)} style={[styles.older, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            {canLoadOlder
              ? loadingOlder
                ? <Text style={{ color: colors.muted }} localize>Loading…</Text>
                : <><ArrowUp size={14} color={colors.muted} /><Text style={{ color: colors.muted, fontSize: 12 }} localize>{activeHistoryWindow?.detached ? 'Viewing search result · Load earlier messages' : 'Load older messages'}</Text></>
              : <Text style={{ color: colors.muted, fontSize: 12 }} localize>{activeHistoryWindow?.detached ? 'Viewing search result · Beginning of chat' : 'Beginning of chat'}</Text>}
          </Pressable>
          : null}
        ListEmptyComponent={selectedSyncStatus === 'error' || selectedSyncStatus === 'offline'
          ? <View style={styles.empty}>
            <Text style={[styles.emptyTitle, { color: colors.text }]} localize>Messages unavailable</Text>
            <Text style={[styles.emptyDetail, { color: colors.muted }]} numberOfLines={3}>{syncError || 'The server could not sync this chat.'}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Retry chat sync" onPress={() => void retryConnection()} style={[styles.retry, { backgroundColor: colors.raised, borderColor: colors.border }]}>
              <RefreshCw size={14} color={colors.text} />
              <Text style={{ color: colors.text, fontWeight: '700', fontSize: 12 }} localize>Retry</Text>
            </Pressable>
          </View>
          : <View style={styles.empty}><Text style={{ color: colors.muted }} localize>No messages yet.</Text></View>}
      />
      {bookmarkMissing ? <View pointerEvents="none" style={StyleSheet.absoluteFill}><Loading label="Loading latest messages" /></View> : null}
      {!waitingForBookmark && shouldShowTimelineLatest(rows.length, nearBottom, Boolean(activeHistoryWindow?.detached)) ? <Pressable accessibilityRole="button" accessibilityLabel={activeHistoryWindow ? 'Return to latest message' : 'Scroll to latest message'} onPress={scrollToLatest} style={[styles.bottom, activeHistoryWindow ? styles.bottomLatest : styles.bottomIcon, { bottom: bottomInset + 12, backgroundColor: colors.raised, borderColor: colors.border }]}><ArrowDown size={17} color={colors.text} />{activeHistoryWindow ? <Text style={[styles.bottomLabel, { color: colors.text }]} localize>Latest</Text> : null}</Pressable> : null}
    </View>
  )
}

function distanceFromBottom(event: NativeSyntheticEvent<NativeScrollEvent>): number {
  const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
  return Math.max(0, contentSize.height - layoutMeasurement.height - contentOffset.y)
}
function timelineRowKey(row: TimelineRow): string { return row.key }
function timelineRowType(row: TimelineRow): string {
  // Role and system semantics are durable for a row key. Avoid types based on
  // attachment resolution or active state because those can change in place
  // and would force FlashList to replace an anchored cell.
  if (row.kind === 'message') return `message:${row.role}`
  if (row.kind === 'system') {
    if (codexLifecycleSemanticKey(row.event)) return 'system:lifecycle'
    if (isHandoffDigestEvent(row.event)) return 'system:digest'
    if (isTimelineError(row.event)) return 'system:error'
  }
  return row.kind
}
function Separator() { return <View style={{ height: 10 }} /> }
const styles = StyleSheet.create({
  root: { flex: 1 },
  positioning: { opacity: 0 },
  older: { minHeight: 44, marginHorizontal: spacing.lg, marginBottom: 10, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  empty: { minHeight: 220, paddingHorizontal: 28, alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { fontSize: 15, fontWeight: '800', marginBottom: 7 },
  emptyDetail: { fontSize: 12, lineHeight: 17, textAlign: 'center', maxWidth: 360 },
  retry: { marginTop: 14, minHeight: 44, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 7 },
  bottom: { position: 'absolute', right: 17, minWidth: 44, height: 44, borderRadius: radius.round, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  bottomIcon: { width: 44 },
  bottomLatest: { paddingHorizontal: 13, flexDirection: 'row', gap: 6 },
  bottomLabel: { fontSize: 12, fontWeight: '800' },
})
