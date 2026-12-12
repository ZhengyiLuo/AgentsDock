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

type KeyboardCoverageProps = ViewProps & {
  onCoverageChange: (event: NativeSyntheticEvent<{ covered: boolean }>) => void
}

let coverageView: ComponentType<KeyboardCoverageProps> | null | undefined

function keyboardCoverageView() {
  if (Platform.OS !== 'ios') return null
  if (coverageView === undefined) {
    const name = 'AgentsDockLayoutGeometry'
    const view = 'ChatKeyboardCoverageView'
    const module = requireOptionalNativeModule<{ ViewPrototypes?: Record<string, object> }>(name)
    coverageView = module?.ViewPrototypes?.[`${name}_${view}`]
      ? requireNativeViewManager<KeyboardCoverageProps>(name, view)
      : null
  }
  return coverageView
}

export function hasChatKeyboardCoverage(): boolean {
  return keyboardCoverageView() != null
}

export function ChatKeyboardCoverageObserver({ onChange }: { onChange: (covered: boolean) => void }) {
  const NativeCoverageView = keyboardCoverageView()
  const report = useCallback((event: NativeSyntheticEvent<{ covered: boolean }>) => {
    onChange(event.nativeEvent.covered)
  }, [onChange])
  return NativeCoverageView ? <NativeCoverageView
    testID="chat-keyboard-coverage"
    style={StyleSheet.absoluteFill}
    pointerEvents="none"
    accessible={false}
    accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants"
    onCoverageChange={report}
  /> : null
}
