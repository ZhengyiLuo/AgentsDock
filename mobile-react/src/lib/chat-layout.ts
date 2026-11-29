export const CHAT_COMPACT_WIDTH = 660
export const INLINE_INSPECTOR_MIN_WIDTH = 1080
export const CHAT_MIN_CONTENT_WIDTH = 440

export type ChatWorkspaceLayout = {
  compact: boolean
  inlineInspectorAvailable: boolean
  sidebarWidth: number
  inspectorWidth: number
}

/** Width is the usable safe-area width, not the device's full screen width.
 * A landscape phone or resized tablet window can use a sidebar even when short.
 * Height (including Android IME resizing) must not replace the active chat tree.
 */
export function chatWorkspaceLayout(width: number, _height?: number): ChatWorkspaceLayout {
  const availableWidth = Number.isFinite(width) ? Math.max(0, width) : 0
  const compact = availableWidth < CHAT_COMPACT_WIDTH
  const sidebarWidth = compact ? 0 : Math.min(285, Math.max(220, Math.round(availableWidth * 0.26)))
  const inspectorWidth = Math.min(350, Math.round(availableWidth * 0.29))
  const inlineInspectorAvailable = !compact && availableWidth >= INLINE_INSPECTOR_MIN_WIDTH
    && availableWidth - sidebarWidth - inspectorWidth >= CHAT_MIN_CONTENT_WIDTH
  return {
    compact,
    inlineInspectorAvailable,
    sidebarWidth,
    inspectorWidth: inlineInspectorAvailable ? inspectorWidth : 0,
  }
}
