import { useCallback, useLayoutEffect, useMemo, useRef, type ReactElement, type ReactNode } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { runOnJS, useSharedValue } from 'react-native-reanimated'
import { workspaceSwipeIntent, workspaceSwipeStep } from '../lib/workspace-swipe'
import { TranscriptScrollGuard } from './TranscriptHorizontalScroll'

type Pan = ReturnType<typeof Gesture.Pan>

function ScrollGuard({ pan, axis, children }: { pan: Pan; axis: 'vertical' | 'horizontal'; children: ReactElement }) {
  const native = useMemo(() => axis === 'vertical'
    ? Gesture.Native().simultaneousWithExternalGesture(pan)
    : Gesture.Native().blocksExternalGesture(pan), [pan, axis])
  return <GestureDetector gesture={native}>{children}</GestureDetector>
}

export function WorkspaceTranscriptSwipe({ index, count, onStep, style, children }: {
  index: number
  count: number
  onStep?: (direction: number) => void
  style?: StyleProp<ViewStyle>
  children: ReactNode
}) {
  const enabled = Boolean(onStep) && index >= 0 && count > 1
  const latest = useRef(onStep)
  useLayoutEffect(() => {
    latest.current = onStep
    return () => { latest.current = undefined }
  }, [onStep])
  const switchChat = useCallback((direction: number) => latest.current?.(direction), [])
  const start = useSharedValue({ x: 0, y: 0, time: 0 })
  const pan = useMemo(() => Gesture.Pan().enabled(enabled)
    // The compact pane's Back gesture starts within 28pt of its left edge.
    .hitSlop({ left: -28, right: -12 }).maxPointers(1).manualActivation(true)
    .onTouchesDown((event, manager) => {
      const touch = event.allTouches[0]
      if (!touch || event.numberOfTouches !== 1) { manager.fail(); return }
      start.value = { x: touch.absoluteX, y: touch.absoluteY, time: Date.now() }
    })
    .onTouchesMove((event, manager) => {
      const touch = event.allTouches[0]
      if (!touch || event.numberOfTouches !== 1) { manager.fail(); return }
      const origin = start.value
      if (origin.time === 0) return // The axis is locked for this drag.
      const intent = workspaceSwipeIntent(touch.absoluteX - origin.x, touch.absoluteY - origin.y,
        Date.now() - origin.time, index, count)
      if (intent === 'fail') manager.fail()
      else if (intent === 'activate') {
        start.value = { ...origin, time: 0 }
        manager.activate()
      }
    })
    .onEnd((event, success) => {
      if (!success) return
      const direction = workspaceSwipeStep(event.translationX, event.translationY, event.velocityX)
      if (direction && index + direction >= 0 && index + direction < count) runOnJS(switchChat)(direction)
    }), [count, enabled, index, start, switchChat])
  const guardScroll = useCallback((scroll: ReactElement, axis: 'vertical' | 'horizontal') =>
    <ScrollGuard pan={pan} axis={axis}>{scroll}</ScrollGuard>, [pan])
  return <TranscriptScrollGuard.Provider value={guardScroll}>
    <GestureDetector gesture={pan}>
      <View collapsable={false} testID="workspace-transcript-swipe" style={style}>{children}</View>
    </GestureDetector>
  </TranscriptScrollGuard.Provider>
}
