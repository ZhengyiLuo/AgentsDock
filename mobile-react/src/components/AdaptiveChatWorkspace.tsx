import type { ReactNode } from 'react'
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native'
import type { LayoutRect } from '../lib/layout-geometry'
import type { WorkspaceRegionFrames } from '../lib/workspace-regions'

/** Keep the chat at one React position through rotation, split-window resizing,
 * and sidebar toggles. Moving it between stacked/split branches discards local
 * composer state and replays timeline initialization on every breakpoint. */
export function AdaptiveChatWorkspace({ compact, chatOpen, sidebarVisible, sidebarWidth, inspectorWidth, sidebar, chat, inspector, regionFrames, geometryObserver, onLayout }: {
  compact: boolean
  chatOpen: boolean
  sidebarVisible: boolean
  sidebarWidth: number
  inspectorWidth: number
  sidebar: ReactNode
  chat: ReactNode
  inspector?: ReactNode
  regionFrames?: WorkspaceRegionFrames | null
  geometryObserver?: ReactNode
  onLayout?: (event: LayoutChangeEvent) => void
}) {
  const hideSidebar = !compact && !sidebarVisible
  const hideChat = compact && !chatOpen
  // Keep each pane in a fixed native slot. Fabric removes a focused subtree
  // from its window while reordering it, which makes UIKit dismiss the keyboard.
  return <View testID="adaptive-chat-workspace" collapsable={false} collapsableChildren={false} style={styles.workspace} onLayout={onLayout}>
    <View testID="workspace-sidebar" style={[regionFrames ? positionedFrame(regionFrames.sidebar) : compact ? styles.fill : { width: sidebarWidth }, hideSidebar && styles.hidden]}
      pointerEvents={hideSidebar || (compact && chatOpen) ? 'none' : 'auto'}
      accessibilityElementsHidden={hideSidebar || (compact && chatOpen)} importantForAccessibility={hideSidebar || (compact && chatOpen) ? 'no-hide-descendants' : 'auto'}>{sidebar}</View>
    <View testID="workspace-chat" style={[styles.chat, regionFrames ? positionedFrame(regionFrames.chat) : compact && styles.overlay, hideChat && styles.hidden]}
      pointerEvents={hideChat ? 'none' : 'auto'} accessibilityElementsHidden={hideChat} importantForAccessibility={hideChat ? 'no-hide-descendants' : 'auto'}>{hideChat ? null : chat}</View>
    <View testID="workspace-inspector" style={[{ width: inspectorWidth }, (!inspector || compact || regionFrames) && styles.hidden]}>{regionFrames ? null : inspector}</View>
    {geometryObserver}
  </View>
}

function positionedFrame(frame: LayoutRect) {
  return { position: 'absolute' as const, left: frame.x, top: frame.y, width: frame.width, height: frame.height, overflow: 'hidden' as const }
}

const styles = StyleSheet.create({
  workspace: { flex: 1, flexDirection: 'row' },
  fill: { flex: 1 },
  chat: { flex: 1, minWidth: 0 },
  overlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  hidden: { display: 'none' },
})
