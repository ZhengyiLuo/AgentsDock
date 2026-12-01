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

/** Find an entire touch target inside an unused side safe-area strip. UIKit
 * supplies both the actual corner obstruction and any active fold division. */
export function workspaceSideRailLayout(width: number, height: number, insets: EdgeInsets, rawGeometry: unknown, keyboard?: LayoutRect) {
  const margin = 6, bottomGap = 10, buttonHeight = 52
  const minimumWidth = 44 + 2 * margin
  if (Math.max(insets.left, insets.right) < minimumWidth || Math.abs(insets.left - insets.right) <= 1) return null
  const geometry = layoutGeometryForViewport(rawGeometry, width, height)
  if (!geometry?.available || geometry.divisions.length) return null
  // The front screen's status corner can move to the left in landscape.
  // Require a substantial native corner on the same edge as the inset.
  const edges = [{ x: width - insets.right, width: insets.right }]
  if (width > height) edges.push({ x: 0, width: insets.left })
  const edge = edges.find(strip => strip.width >= minimumWidth && geometry.occlusions.some(rect => {
    if (rect.width < minimumWidth || rect.height < 44 || (rect.y > 1 && rect.y + rect.height < height - 1)) return false
    return strip.x === 0 ? rect.x <= 1 && rect.x + rect.width <= strip.width + 1
      : rect.x >= strip.x - 1 && rect.x + rect.width >= width - 1
  }))
  if (!edge) return null
  const strip = { ...edge, y: insets.top, height: height - insets.top - insets.bottom }
  const obstructions = keyboard ? [...geometry.occlusions, keyboard] : geometry.occlusions
  const spaces = partitionLayoutBounds(strip, obstructions).filter(rect => rect.width >= minimumWidth)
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
