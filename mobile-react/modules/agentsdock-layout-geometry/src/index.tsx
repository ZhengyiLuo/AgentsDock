import { useCallback, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Platform, StyleSheet, View, type NativeSyntheticEvent, type ViewProps } from 'react-native'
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

export interface ChatKeyboardGeometry {
  covered: boolean
  inset: number
}

type KeyboardCoverageProps = ViewProps & {
  appActive?: boolean
  onCoverageChange: (event: NativeSyntheticEvent<{ covered: boolean; inset?: number }>) => void
}

function keyboardView<Props extends ViewProps>(view: string) {
  let cached: ComponentType<Props> | null | undefined
  return () => {
    if (Platform.OS !== 'ios') return null
    if (cached === undefined) {
      const name = 'AgentsDockLayoutGeometry'
      const module = requireOptionalNativeModule<{ ViewPrototypes?: Record<string, object> }>(name)
      cached = module?.ViewPrototypes?.[`${name}_${view}`]
        ? requireNativeViewManager<Props>(name, view)
        : null
    }
    return cached
  }
}

const keyboardCoverageView = keyboardView<KeyboardCoverageProps>('ChatKeyboardCoverageView')
const keyboardShortcutsView = keyboardView<ViewProps & { onHardwareSubmit: () => void }>('ChatKeyboardShortcutsView')

export type ChatNavigationCommand = 'switchChat' | 'previousChat' | 'nextChat' | 'previousWorkspace' | 'nextWorkspace'
type ChatSwitcherCommand = 'up' | 'down' | 'escape' | 'focus'
const navigationKeysView = keyboardView<ViewProps & {
  labels: Partial<Record<ChatNavigationCommand, string>>
  onNavigationCommand: (event: NativeSyntheticEvent<{ command: ChatNavigationCommand }>) => void
}>('ChatNavigationKeysView')
const switcherKeysView = keyboardView<ViewProps & {
  onSwitcherCommand: (event: NativeSyntheticEvent<{ command: ChatSwitcherCommand }>) => void
}>('ChatSwitcherKeysView')

export function ChatNavigationKeys({ labels, onCommand }: {
  labels: Partial<Record<ChatNavigationCommand, string>>
  onCommand: (command: ChatNavigationCommand) => void
}) {
  const NativeNavigation = navigationKeysView()
  return NativeNavigation ? <NativeNavigation pointerEvents="none" accessible={false} style={StyleSheet.absoluteFill}
    labels={labels} onNavigationCommand={event => onCommand(event.nativeEvent.command)} /> : null
}

export function ChatSwitcherKeys({ children, style, onCommand }: {
  children: ReactNode
  style?: ViewProps['style']
  onCommand: (command: ChatSwitcherCommand) => void
}) {
  const NativeSwitcher = switcherKeysView()
  return NativeSwitcher
    ? <NativeSwitcher style={style} onSwitcherCommand={event => onCommand(event.nativeEvent.command)}>{children}</NativeSwitcher>
    : <View style={style}>{children}</View>
}

export function ChatKeyboardShortcuts({ children, onSubmit }: { children: ReactNode; onSubmit: () => void }) {
  const NativeShortcuts = keyboardShortcutsView()
  return NativeShortcuts ? <NativeShortcuts onHardwareSubmit={onSubmit}>{children}</NativeShortcuts> : <>{children}</>
}

export function hasChatKeyboardCoverage(): boolean {
  return keyboardCoverageView() != null
}

export function hasMeasuredChatKeyboardInset(): boolean {
  return hasChatKeyboardCoverage() &&
    requireOptionalNativeModule<{ measuredChatKeyboardInset?: boolean }>('AgentsDockLayoutGeometry')?.measuredChatKeyboardInset === true
}

export function ChatKeyboardCoverageObserver({ active, onChange }: { active?: boolean; onChange: (geometry: ChatKeyboardGeometry) => void }) {
  const NativeCoverageView = keyboardCoverageView()
  const report = useCallback((event: NativeSyntheticEvent<{ covered: boolean; inset?: number }>) => {
    const { covered, inset } = event.nativeEvent
    onChange({ covered, inset: typeof inset === 'number' && Number.isFinite(inset) ? Math.max(0, inset) : 0 })
  }, [onChange])
  return NativeCoverageView ? <NativeCoverageView
    testID="chat-keyboard-coverage"
    {...(active === undefined ? {} : { appActive: active })}
    style={StyleSheet.absoluteFill}
    pointerEvents="none"
    accessible={false}
    accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants"
    onCoverageChange={report}
  /> : null
}

/** Own the changing numeric inset here so the transcript does not rerender for every animation frame. */
export function MeasuredChatKeyboardLayout({ active, children, onCoveredChange }: {
  active: boolean
  children: ReactNode
  onCoveredChange: (covered: boolean) => void
}) {
  const [inset, setInset] = useState(0)
  const covered = useRef(false)
  const apply = useCallback((height: number) => {
    setInset(height)
    const next = height > 0
    if (covered.current !== next) {
      covered.current = next
      onCoveredChange(next)
    }
  }, [onCoveredChange])
  useLayoutEffect(() => { if (!active) apply(0) }, [active, apply])
  const onGeometry = useCallback((geometry: ChatKeyboardGeometry) => {
    apply(active && geometry.covered ? geometry.inset : 0)
  }, [active, apply])
  return <>
    <View testID="chat-keyboard-layout" style={[keyboardStyles.body, { paddingBottom: active ? inset : 0 }]}>{children}</View>
    <ChatKeyboardCoverageObserver active={active} onChange={onGeometry} />
  </>
}

const keyboardStyles = StyleSheet.create({ body: { flex: 1, minHeight: 0 } })
