import { CHAT_MIN_CONTENT_WIDTH } from './chat-layout'
import { MIN_INLINE_SIDE_CHAT_WORKSPACE } from './side-chat-layout'
import { layoutGeometryForViewport, partitionLayoutBounds, type LayoutRect } from './layout-geometry'

export const MIN_CHAT_LIST_WIDTH = 220

export function sidebarWidthLimits(workspaceWidth: number, inspectorWidth: number, hasSideRail: boolean) {
  const chatMinimum = hasSideRail ? MIN_INLINE_SIDE_CHAT_WORKSPACE : CHAT_MIN_CONTENT_WIDTH
  const max = Math.floor(workspaceWidth - inspectorWidth - chatMinimum)
  return max > MIN_CHAT_LIST_WIDTH ? { min: MIN_CHAT_LIST_WIDTH, max } : null
}

export function clampPaneWidth(width: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, Math.round(width)))
}

type EdgeInsets = { top: number; bottom: number; left: number; right: number }

/** Find an entire touch target inside the unused right safe-area strip. UIKit
 * supplies both the actual corner obstruction and any active fold division. */
export function workspaceSideRailFrame(width: number, height: number, insets: EdgeInsets, rawGeometry: unknown): LayoutRect | null {
  const margin = 6, buttonHeight = 56
  const stripStart = width - insets.right
  if (stripStart - insets.left < MIN_CHAT_LIST_WIDTH + MIN_INLINE_SIDE_CHAT_WORKSPACE
    || insets.right < 44 + 2 * margin) return null
  const geometry = layoutGeometryForViewport(rawGeometry, width, height)
  if (!geometry?.available || geometry.divisions.length || geometry.verticalSizeClass === 'compact') return null
  // Landscape phones with rounded corner insets or a central sensor cutout
  // have no edge-aligned status corner of this shape.
  const corner = geometry.occlusions.some(rect =>
    rect.x >= stripStart - 1 && rect.x + rect.width >= width - 1
    && (rect.y <= 1 || rect.y + rect.height >= height - 1))
  if (!corner) return null
  // Keep an entire strip-width away from either outer corner, including
  // orientations where the only reported obstruction moves to the bottom.
  const top = Math.max(insets.top, insets.right)
  const bottom = Math.max(insets.bottom, insets.right)
  const strip = { x: stripStart, y: top, width: insets.right, height: height - top - bottom }
  const free = partitionLayoutBounds(strip, geometry.occlusions)
  const space = free.find(rect => rect.width >= 44 + 2 * margin && rect.height >= buttonHeight + 2 * margin)
  if (!space) return null
  const buttonWidth = Math.min(76, space.width - 2 * margin)
  return { x: space.x + (space.width - buttonWidth) / 2, y: space.y + margin, width: buttonWidth, height: buttonHeight }
}
