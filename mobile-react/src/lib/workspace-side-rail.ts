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
export function workspaceSideRailLayout(width: number, height: number, insets: EdgeInsets, rawGeometry: unknown, keyboard?: LayoutRect) {
  const margin = 6, bottomGap = 10, buttonHeight = 52
  const stripStart = width - insets.right
  if (insets.right < 44 + 2 * margin) return null
  // The outer portrait display has its own status strip beside a single chat.
  // In landscape, reserve the rail for the wide workspace on the inner display.
  if (width >= height && stripStart - insets.left < MIN_CHAT_LIST_WIDTH + MIN_INLINE_SIDE_CHAT_WORKSPACE) return null
  const geometry = layoutGeometryForViewport(rawGeometry, width, height)
  if (!geometry?.available || geometry.divisions.length || geometry.verticalSizeClass === 'compact') return null
  // Landscape phones with rounded corner insets or a central sensor cutout
  // have no edge-aligned status corner of this shape.
  const corner = geometry.occlusions.some(rect =>
    rect.x >= stripStart - 1 && rect.x + rect.width >= width - 1
    && (rect.y <= 1 || rect.y + rect.height >= height - 1))
  if (!corner) return null
  const strip = { x: stripStart, y: insets.top, width: insets.right, height: height - insets.top - insets.bottom }
  const obstructions = keyboard ? [...geometry.occlusions, keyboard] : geometry.occlusions
  const spaces = partitionLayoutBounds(strip, obstructions).filter(rect => rect.width >= 44 + 2 * margin)
  const lowest = spaces.filter(rect => rect.height >= buttonHeight + margin + bottomGap)
    .sort((a, b) => (b.y + b.height) - (a.y + a.height) || b.width - a.width)[0]
  if (!lowest) return null
  const inside = (space: LayoutRect, y: number, h: number): LayoutRect => {
    const width = Math.min(72, space.width - 2 * margin)
    return { x: space.x + (space.width - width) / 2, y, width, height: h }
  }
  const button = inside(lowest, lowest.y + lowest.height - bottomGap - buttonHeight, buttonHeight)
  // Keep Side chat pinned in the lowest reachable area. The action list can
  // occupy a different free rectangle above a floating keyboard or sensor.
  const actions = spaces.map(space => {
    const end = space === lowest ? button.y - margin : space.y + space.height - margin
    return inside(space, space.y + margin, end - space.y - margin)
  }).filter(rect => rect.height >= 44).sort((a, b) => b.height - a.height || a.y - b.y)[0] ?? null
  return { button, actions }
}

export function workspaceSideRailFrame(width: number, height: number, insets: EdgeInsets, rawGeometry: unknown, keyboard?: LayoutRect): LayoutRect | null {
  return workspaceSideRailLayout(width, height, insets, rawGeometry, keyboard)?.button ?? null
}
