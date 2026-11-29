import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'

/** Keep the chat at one React position through rotation, split-window resizing,
 * and sidebar toggles. Moving it between stacked/split branches discards local
 * composer state and replays timeline initialization on every breakpoint. */
export function AdaptiveChatWorkspace({ compact, chatOpen, sidebarVisible, sidebarWidth, inspectorWidth, sidebar, chat, inspector }: {
  compact: boolean
  chatOpen: boolean
  sidebarVisible: boolean
  sidebarWidth: number
  inspectorWidth: number
  sidebar: ReactNode
  chat: ReactNode
  inspector?: ReactNode
}) {
  const hideSidebar = !compact && !sidebarVisible
  const hideChat = compact && !chatOpen
  return <View testID="adaptive-chat-workspace" style={styles.workspace}>
    <View testID="workspace-sidebar" style={[compact ? styles.fill : { width: sidebarWidth }, hideSidebar && styles.hidden]}
      pointerEvents={hideSidebar || (compact && chatOpen) ? 'none' : 'auto'}
      accessibilityElementsHidden={hideSidebar || (compact && chatOpen)} importantForAccessibility={hideSidebar || (compact && chatOpen) ? 'no-hide-descendants' : 'auto'}>{sidebar}</View>
    <View testID="workspace-chat" style={[styles.chat, compact && styles.overlay, hideChat && styles.hidden]}
      pointerEvents={hideChat ? 'none' : 'auto'} accessibilityElementsHidden={hideChat} importantForAccessibility={hideChat ? 'no-hide-descendants' : 'auto'}>{hideChat ? null : chat}</View>
    <View testID="workspace-inspector" style={[{ width: inspectorWidth }, (!inspector || compact) && styles.hidden]}>{inspector}</View>
  </View>
}

const styles = StyleSheet.create({
  workspace: { flex: 1, flexDirection: 'row' },
  fill: { flex: 1 },
  chat: { flex: 1, minWidth: 0 },
  overlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 2 },
  hidden: { display: 'none' },
})
