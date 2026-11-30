import { useMemo, useRef } from 'react'
import { PanResponder, StyleSheet, View } from 'react-native'
import { t } from '../i18n'
import { clampPaneWidth } from '../lib/workspace-side-rail'
import { radius, usePalette } from '../theme'

type Props = {
  testID: string
  label: string
  edge: 'left' | 'right'
  width: number
  minWidth: number
  maxWidth: number
  onWidthChange: (width: number) => void
}

export function WorkspaceDivider(props: Props) {
  const colors = usePalette()
  const latest = useRef(props)
  latest.current = props
  const start = useRef(0)
  const responder = useMemo(() => {
    const resize = (delta: number) => {
      const { edge, minWidth, maxWidth, onWidthChange } = latest.current
      onWidthChange(clampPaneWidth(start.current + (edge === 'right' ? delta : -delta), minWidth, maxWidth))
    }
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => { start.current = latest.current.width },
      onPanResponderMove: (_, gesture) => resize(gesture.dx),
      onPanResponderRelease: (_, gesture) => resize(gesture.dx),
    })
  }, [])
  const { testID, label, width, minWidth, maxWidth, edge, onWidthChange } = props
  if (minWidth >= maxWidth) return null
  return <View pointerEvents="box-none" style={[styles.edge, edge === 'right' ? styles.right : styles.left]}>
    <View {...responder.panHandlers}
      testID={testID}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={t(label)}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      accessibilityValue={{ min: minWidth, max: maxWidth, now: Math.round(width) }}
      onAccessibilityAction={event => {
        const action = event.nativeEvent.actionName
        if (action === 'increment' || action === 'decrement') {
          onWidthChange(clampPaneWidth(width + (action === 'increment' ? 24 : -24), minWidth, maxWidth))
        }
      }}
      style={[styles.target, edge === 'right' ? styles.rightGrip : styles.leftGrip]}>
      <View pointerEvents="none" style={[styles.grip, { backgroundColor: colors.muted }]} />
    </View>
  </View>
}

const styles = StyleSheet.create({
  edge: { position: 'absolute', top: 0, bottom: 0, width: 44, justifyContent: 'center' },
  right: { right: 0, alignItems: 'flex-end' },
  left: { left: 0, alignItems: 'flex-start' },
  target: { width: 44, height: 64, justifyContent: 'center', alignItems: 'center' },
  rightGrip: { alignItems: 'flex-end', paddingRight: 4 },
  leftGrip: { alignItems: 'flex-start', paddingLeft: 4 },
  grip: { width: 4, height: 28, borderRadius: radius.grip },
})
