export type LayoutRect = { x: number; y: number; width: number; height: number }
export type LayoutSizeClass = 'compact' | 'regular' | 'unspecified'
export type LayoutGeometrySnapshot = {
  available: boolean
  bounds: LayoutRect
  divisions: LayoutRect[]
  occlusions: LayoutRect[]
  horizontalSizeClass: LayoutSizeClass
  verticalSizeClass: LayoutSizeClass
}

function validRect(value: unknown, allowLine = false): value is LayoutRect {
  if (typeof value !== 'object' || value == null) return false
  const rect = value as LayoutRect
  return [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
    && (allowLine ? rect.width >= 0 && rect.height >= 0 && (rect.width > 0 || rect.height > 0) : rect.width > 0 && rect.height > 0)
    && Number.isFinite(rect.x + rect.width) && Number.isFinite(rect.y + rect.height)
}

function intersect(rect: LayoutRect, bounds: LayoutRect, allowLine = false): LayoutRect | null {
  const x = Math.max(rect.x, bounds.x), y = Math.max(rect.y, bounds.y)
  const width = Math.min(rect.x + rect.width, bounds.x + bounds.width) - x
  const height = Math.min(rect.y + rect.height, bounds.y + bounds.height) - y
  // Preserve a system-reported line, but ignore a positive-area region that
  // merely touches the outside edge of the queried view.
  const intersectsWidth = width > 0 || (allowLine && rect.width === 0 && width === 0)
  const intersectsHeight = height > 0 || (allowLine && rect.height === 0 && height === 0)
  return intersectsWidth && intersectsHeight && (width > 0 || height > 0) ? { x, y, width, height } : null
}

function normalizedRegions(value: unknown, bounds: LayoutRect, allowLine = false): LayoutRect[] {
  if (!Array.isArray(value)) return []
  const unique = new Map<string, LayoutRect>()
  for (const item of value) {
    if (!validRect(item, allowLine)) continue
    const rect = intersect(item, bounds, allowLine)
    if (rect) unique.set(JSON.stringify(rect), rect)
  }
  return [...unique.values()].sort((a, b) => a.y - b.y || a.x - b.x || a.width - b.width || a.height - b.height)
}

function sizeClass(value: unknown): LayoutSizeClass {
  return value === 'compact' || value === 'regular' ? value : 'unspecified'
}

/** Reject measurements from a previous window size before applying any region. */
export function layoutGeometryForViewport(value: unknown, width: number, height: number): LayoutGeometrySnapshot | null {
  if (typeof value !== 'object' || value == null || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  const snapshot = value as LayoutGeometrySnapshot
  if (!validRect(snapshot.bounds) || Math.abs(snapshot.bounds.width - width) > 1 || Math.abs(snapshot.bounds.height - height) > 1) return null
  const bounds = { ...snapshot.bounds }
  const available = snapshot.available === true
  return {
    available, bounds,
    divisions: available ? normalizedRegions(snapshot.divisions, bounds, true) : [],
    occlusions: available ? normalizedRegions(snapshot.occlusions, bounds) : [],
    horizontalSizeClass: sizeClass(snapshot.horizontalSizeClass),
    verticalSizeClass: sizeClass(snapshot.verticalSizeClass),
  }
}

/** Translate reported regions once into a child frame; frames already include margins. */
export function layoutGeometryInFrame(snapshot: LayoutGeometrySnapshot, frame: LayoutRect): LayoutGeometrySnapshot | null {
  if (!validRect(frame)) return null
  const translate = (regions: LayoutRect[], allowLine = false) => normalizedRegions(regions, frame, allowLine).map(rect => ({ ...rect, x: rect.x - frame.x, y: rect.y - frame.y }))
  return {
    ...snapshot,
    bounds: { x: 0, y: 0, width: frame.width, height: frame.height },
    divisions: snapshot.available ? translate(snapshot.divisions, true) : [],
    occlusions: snapshot.available ? translate(snapshot.occlusions) : [],
  }
}

/** Partition only around supplied system rectangles, never a guessed center/angle. */
export function partitionLayoutBounds(bounds: LayoutRect, divisions: readonly LayoutRect[]): LayoutRect[] {
  if (!validRect(bounds)) return []
  let remaining = [{ ...bounds }]
  for (const division of normalizedRegions(divisions, bounds, true)) {
    remaining = remaining.flatMap(rect => {
      const overlap = intersect(division, rect, true)
      if (!overlap) return [rect]
      const right = rect.x + rect.width, bottom = rect.y + rect.height
      return [
        { x: rect.x, y: rect.y, width: rect.width, height: overlap.y - rect.y },
        { x: rect.x, y: overlap.y + overlap.height, width: rect.width, height: bottom - overlap.y - overlap.height },
        { x: rect.x, y: overlap.y, width: overlap.x - rect.x, height: overlap.height },
        { x: overlap.x + overlap.width, y: overlap.y, width: right - overlap.x - overlap.width, height: overlap.height },
      ].filter(rect => validRect(rect))
    })
  }
  return remaining.sort((a, b) => a.y - b.y || a.x - b.x)
}
