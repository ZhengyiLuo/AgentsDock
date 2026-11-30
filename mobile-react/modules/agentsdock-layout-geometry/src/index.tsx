import { useCallback, type ComponentType } from 'react'
import { Platform, StyleSheet, type NativeSyntheticEvent, type ViewProps } from 'react-native'
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { LayoutGeometrySnapshot } from '../../../src/lib/layout-geometry'

export type { LayoutGeometrySnapshot } from '../../../src/lib/layout-geometry'

type NativeGeometryProps = ViewProps & {
  onGeometryChange: (event: NativeSyntheticEvent<LayoutGeometrySnapshot>) => void
}

let cachedView: ComponentType<NativeGeometryProps> | null | undefined

function geometryView(): ComponentType<NativeGeometryProps> | null {
  if (Platform.OS !== 'ios') return null
  if (cachedView !== undefined) return cachedView
  cachedView = null
  if (requireOptionalNativeModule('AgentsDockLayoutGeometry')) {
    cachedView = requireNativeViewManager<NativeGeometryProps>('AgentsDockLayoutGeometry')
  }
  return cachedView
}

/** Mount inside the same already-inset container whose local geometry is used. */
export function LayoutGeometryObserver({ onGeometryChange, testID = 'layout-geometry-observer' }: {
  testID?: string
  onGeometryChange: (geometry: LayoutGeometrySnapshot) => void
}) {
  const NativeGeometryView = geometryView()
  const onChange = useCallback((event: NativeSyntheticEvent<LayoutGeometrySnapshot>) => {
    onGeometryChange(event.nativeEvent)
  }, [onGeometryChange])
  return NativeGeometryView ? <NativeGeometryView
    testID={testID}
    style={StyleSheet.absoluteFill}
    pointerEvents="none"
    accessible={false}
    accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants"
    onGeometryChange={onChange}
  /> : null
}
