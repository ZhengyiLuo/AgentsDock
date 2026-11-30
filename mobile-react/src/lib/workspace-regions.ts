import { chatWorkspaceLayout } from './chat-layout'
import { layoutGeometryForViewport, layoutGeometryInFrame, partitionLayoutBounds, type LayoutRect } from './layout-geometry'

export type WorkspaceRegionFrames = {
  compact: boolean
  sidebar: LayoutRect
  chat: LayoutRect
}

// 68pt header, conservative 124pt composer and an optional 44pt interaction
// shelf. Round up for control spacing; this is not a device/posture threshold.
export const MIN_WORKSPACE_PANEL_HEIGHT = 240

function largestFrame(bounds: LayoutRect, obstacles: LayoutRect[], minimumHeight = 0): LayoutRect | null {
  const frames = partitionLayoutBounds(bounds, obstacles).sort((a, b) => b.width * b.height - a.width * a.height || a.y - b.y || a.x - b.x)
  return frames.find(frame => frame.height >= minimumHeight) ?? frames[0] ?? null
}

function singleFrameLayout(frame: LayoutRect, sidebarVisible: boolean): WorkspaceRegionFrames {
  const layout = chatWorkspaceLayout(frame.width, frame.height)
  const sidebarWidth = layout.compact ? frame.width : layout.sidebarWidth
  const offset = layout.compact || !sidebarVisible ? 0 : sidebarWidth
  return {
    compact: layout.compact,
    sidebar: { ...frame, width: sidebarWidth },
    chat: { ...frame, x: frame.x + offset, width: frame.width - offset },
  }
}

/** System-region layout is separate from the ordinary width-only workspace. */
export function workspaceRegionFrames(width: number, height: number, rawGeometry: unknown, sidebarVisible: boolean): WorkspaceRegionFrames | null {
  const snapshot = layoutGeometryForViewport(rawGeometry, width, height)
  if (!snapshot?.available || (!snapshot.divisions.length && !snapshot.occlusions.length)) return null
  const geometry = layoutGeometryInFrame(snapshot, snapshot.bounds)!
  const bounds = geometry.bounds
  const { divisions, occlusions } = geometry
  if (divisions.length === 1) {
    const division = divisions[0]!
    // A spanning division creates real panels, independent of the device's
    // orientation label. Never infer a fold from a wide or short viewport.
    if (division.y <= 0 && division.height >= height && division.x > 0 && division.x + division.width < width) {
      const left = largestFrame({ x: 0, y: 0, width: division.x, height }, occlusions)
      const right = largestFrame({ x: division.x + division.width, y: 0, width: width - division.x - division.width, height }, occlusions)
      if (left && right && left.width >= 220 && right.width >= 320
        && left.height >= MIN_WORKSPACE_PANEL_HEIGHT && right.height >= MIN_WORKSPACE_PANEL_HEIGHT) {
        // Hiding the sidebar must not move the chat back across the fold.
        return { compact: false, sidebar: left, chat: right }
      }
    }
    if (division.x <= 0 && division.width >= width && division.y > 0) {
      const upper = largestFrame({ x: 0, y: 0, width, height: division.y }, occlusions)
      if (upper && upper.height >= MIN_WORKSPACE_PANEL_HEIGHT) return singleFrameLayout(upper, sidebarVisible)
    }
  }
  // Small split windows and intersecting regions use one contiguous area.
  // Empty geometry produces a zero-size slot rather than painting over a
  // known hardware region until the next valid geometry update arrives.
  const contiguous = largestFrame(bounds, [...divisions, ...occlusions], MIN_WORKSPACE_PANEL_HEIGHT)
    ?? { x: 0, y: 0, width: 0, height: 0 }
  return singleFrameLayout(contiguous, sidebarVisible)
}
