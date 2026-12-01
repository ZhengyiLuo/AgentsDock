import { useState, type ReactNode } from 'react'
import { Platform, StyleSheet, View, useWindowDimensions, type ViewProps } from 'react-native'
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { LayoutGeometryObserver, type LayoutGeometrySnapshot } from '../../modules/agentsdock-layout-geometry/src'
import { layoutGeometryForViewport } from '../lib/layout-geometry'

type Props = Pick<ViewProps, 'style' | 'accessibilityViewIsModal' | 'onAccessibilityEscape'> & {
  testID: string
  children: ReactNode
  top?: boolean
}

export function PageSheetSafeArea({ children, testID, style, top, ...accessibility }: Props) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [geometry, setGeometry] = useState<LayoutGeometrySnapshot | null>(null)
  const { width: windowWidth } = useWindowDimensions()
  const windowInsets = useSafeAreaInsets()
  if (Platform.OS !== 'ios') {
    return <SafeAreaView style={[styles.fill, style]} edges={top ? ['top', 'bottom'] : ['bottom']} {...accessibility}>{children}</SafeAreaView>
  }
  // A centered page sheet can sit entirely inside the window's safe edges.
  // Until its viewport is measured, use the presenting window's full insets.
  const local = layoutGeometryForViewport(geometry, size.width, size.height)
  const margin = size.width ? Math.max(0, (windowWidth - size.width) / 2) : 0
  let paddingLeft = Math.max(0, windowInsets.left - margin)
  let paddingRight = Math.max(0, windowInsets.right - margin)
  for (const region of local?.occlusions ?? []) {
    const left = region.x <= 1
    const right = region.x + region.width >= size.width - 1
    if (left && !right) paddingLeft = Math.max(paddingLeft, region.x + region.width)
    if (right && !left) paddingRight = Math.max(paddingRight, size.width - region.x)
  }
  return <View testID={`${testID}-viewport`} style={[styles.fill, style]} {...accessibility} onLayout={event => {
    const { width, height } = event.nativeEvent.layout
    setSize(current => current.width === width && current.height === height ? current : { width, height })
  }}>
    <SafeAreaProvider>
      <SafeAreaView testID={`${testID}-safe-content`} style={[styles.fill, { paddingLeft, paddingRight }]}
        edges={{ left: 'maximum', right: 'maximum', top: top ? 'additive' : 'off', bottom: 'additive' }}>
        {children}
      </SafeAreaView>
    </SafeAreaProvider>
    <LayoutGeometryObserver testID={`${testID}-geometry`} onGeometryChange={setGeometry} />
  </View>
}

const styles = StyleSheet.create({ fill: { flex: 1 } })
