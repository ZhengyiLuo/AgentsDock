import { useSyncExternalStore } from 'react'

export const GestureHandlerRootView = 'GestureHandlerRootView'
export const StatusBar = 'StatusBar'
export const SafeAreaProvider = 'SafeAreaProvider'
export const SafeAreaView = 'SafeAreaView'
export const LayoutGeometryObserver = 'LayoutGeometryObserver'
export const ChatKeyboardShortcuts = 'ChatKeyboardShortcuts'
export const ChatNavigationKeys = 'ChatNavigationKeys'
export const ChatSwitcherKeys = 'ChatSwitcherKeys'
export const useSafeAreaInsets = () => ({ top: 0, right: 0, bottom: 0, left: 0 })
export const Svg = 'Svg'
export default Svg
export const Circle = 'Circle'
export const Path = 'Path'
export const Rect = 'Rect'
export const Line = 'Line'
export const Polyline = 'Polyline'
export const Polygon = 'Polygon'
export const G = 'G'
export const KeyboardController = { async dismiss(_options?: unknown) {} }
export const KeyboardAvoidingView = 'KeyboardAvoidingView'

let keyboardVisible = false
const keyboardListeners = new Set<() => void>()
const subscribeKeyboard = (listener: () => void) => {
  keyboardListeners.add(listener)
  return () => keyboardListeners.delete(listener)
}
export function setTestKeyboardVisible(visible: boolean) {
  keyboardVisible = visible
  for (const listener of keyboardListeners) listener()
}
export function useKeyboardState<T>(select: (state: { isVisible: boolean }) => T): T {
  return select({ isVisible: useSyncExternalStore(subscribeKeyboard, () => keyboardVisible) })
}
