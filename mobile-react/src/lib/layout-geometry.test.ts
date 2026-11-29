import assert from 'node:assert/strict'
import { layoutGeometryForViewport, layoutGeometryInFrame, partitionLayoutBounds, type LayoutGeometrySnapshot, type LayoutRect } from './layout-geometry'

const book: LayoutGeometrySnapshot = {
  available: true,
  bounds: { x: 0, y: 0, width: 951, height: 669 },
  // Deliberately off-center: layout must follow the reported region, not halve the screen.
  divisions: [{ x: 410, y: -10, width: 40, height: 700 }],
  occlusions: [{ x: 900, y: 0, width: 36, height: 28 }],
  horizontalSizeClass: 'regular', verticalSizeClass: 'regular',
}
const normalized = layoutGeometryForViewport(book, 951, 669)!
assert.deepEqual(normalized.divisions, [{ x: 410, y: 0, width: 40, height: 669 }])
assert.deepEqual(partitionLayoutBounds(normalized.bounds, normalized.divisions), [
  { x: 0, y: 0, width: 410, height: 669 },
  { x: 450, y: 0, width: 501, height: 669 },
])
assert.equal(layoutGeometryForViewport(book, 669, 951), null, 'rotation rejects old local coordinates')
assert.equal(layoutGeometryForViewport(book, 951, 320), null, 'a resized window rejects its old geometry')
assert.equal(layoutGeometryForViewport(book, 0, 669), null)
assert.equal(layoutGeometryForViewport(book, Number.NaN, 669), null)
assert.equal(layoutGeometryForViewport({ ...book, bounds: { ...book.bounds, width: Number.POSITIVE_INFINITY } }, 951, 669), null)

const flat = layoutGeometryForViewport({ ...book, divisions: [], occlusions: [] }, 951, 669)!
assert.deepEqual(partitionLayoutBounds(flat.bounds, flat.divisions), [flat.bounds], 'flat/no active division uses all available space')
const unavailable = layoutGeometryForViewport({ ...book, available: false }, 951, 669)!
assert.deepEqual(unavailable.divisions, [], 'ordinary devices cannot inherit stale fold geometry')
assert.deepEqual(unavailable.occlusions, [])

const tabletop = layoutGeometryForViewport({
  ...book, bounds: { x: 0, y: 0, width: 669, height: 951 },
  divisions: [{ x: -12, y: 430, width: 700, height: 36 }], occlusions: [],
}, 669, 951)!
assert.deepEqual(partitionLayoutBounds(tabletop.bounds, tabletop.divisions), [
  { x: 0, y: 0, width: 669, height: 430 },
  { x: 0, y: 466, width: 669, height: 485 },
])

const child = layoutGeometryInFrame(normalized, { x: 235, y: 64, width: 716, height: 605 })!
assert.deepEqual(child.bounds, { x: 0, y: 0, width: 716, height: 605 })
assert.deepEqual(child.divisions, [{ x: 175, y: 0, width: 40, height: 605 }], 'subtract the actual child origin once')
assert.deepEqual(child.occlusions, [], 'camera outside the child does not shrink its controls')
assert.equal(layoutGeometryInFrame(normalized, { x: 0, y: 0, width: 0, height: 10 }), null)

const invalid = layoutGeometryForViewport({
  ...book, horizontalSizeClass: 'unknown',
  divisions: [...book.divisions, ...book.divisions,
    { x: Number.NaN, y: 0, width: 40, height: 669 },
    { x: 951, y: 0, width: 40, height: 669 },
    { x: 0, y: 0, width: 0, height: 0 },
    { x: 0, y: 0, width: -40, height: 669 }],
}, 951, 669)!
assert.deepEqual(invalid.divisions, normalized.divisions, 'duplicates, non-finite, empty, negative and outside frames are ignored')
assert.equal(invalid.horizontalSizeClass, 'unspecified')
assert.deepEqual(partitionLayoutBounds({ x: 0, y: 0, width: 0, height: 10 }, []), [])
const activeLine = layoutGeometryForViewport({ ...book, divisions: [{ x: 410, y: 0, width: 0, height: 669 }], occlusions: [{ x: 200, y: 0, width: 0, height: 669 }] }, 951, 669)!
assert.deepEqual(activeLine.divisions, [{ x: 410, y: 0, width: 0, height: 669 }], 'active divisions may have zero thickness')
assert.deepEqual(activeLine.occlusions, [], 'empty occlusions do not reserve space')
assert.deepEqual(partitionLayoutBounds(activeLine.bounds, activeLine.divisions), [
  { x: 0, y: 0, width: 410, height: 669 }, { x: 410, y: 0, width: 541, height: 669 },
])

function overlapArea(a: LayoutRect, b: LayoutRect): number {
  return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
}
const bounds = { x: 0, y: 0, width: 100, height: 80 }
const regions = [{ x: 30, y: 0, width: 10, height: 80 }, { x: 0, y: 20, width: 100, height: 8 }]
const pieces = partitionLayoutBounds(bounds, regions)
assert.equal(pieces.reduce((area, rect) => area + rect.width * rect.height, 0), 100 * 80 - 10 * 80 - 100 * 8 + 10 * 8)
for (const [index, piece] of pieces.entries()) {
  assert.equal(overlapArea(piece, bounds), piece.width * piece.height)
  for (const region of regions) assert.equal(overlapArea(piece, region), 0)
  for (const other of pieces.slice(index + 1)) assert.equal(overlapArea(piece, other), 0)
}
assert.deepEqual(partitionLayoutBounds(bounds, [{ x: -100, y: -100, width: 1000, height: 1000 }]), [])

console.log('view-local reserved layout geometry regressions passed')
