import assert from 'node:assert/strict'
import { workspaceRegionFrames } from './workspace-regions'
import type { LayoutGeometrySnapshot, LayoutRect } from './layout-geometry'

function geometry(width: number, height: number, divisions: LayoutRect[] = [], occlusions: LayoutRect[] = []): LayoutGeometrySnapshot {
  return { available: true, bounds: { x: 0, y: 0, width, height }, divisions, occlusions, horizontalSizeClass: 'regular', verticalSizeClass: 'regular' }
}
assert.equal(workspaceRegionFrames(951, 669, null, true), null)
assert.equal(workspaceRegionFrames(951, 669, geometry(951, 669), true), null, 'a short/wide viewport alone is not a fold')
const book = geometry(951, 669, [{ x: 410, y: 0, width: 40, height: 669 }])
const shown = workspaceRegionFrames(951, 669, book, true)!
assert.equal(shown.compact, false)
assert.deepEqual(shown.sidebar, { x: 0, y: 0, width: 410, height: 669 })
assert.deepEqual(shown.chat, { x: 450, y: 0, width: 501, height: 669 })
assert.deepEqual(workspaceRegionFrames(951, 669, book, false)!.chat, shown.chat, 'hiding the sidebar cannot move chat across the fold')

const reversed = workspaceRegionFrames(951, 669, geometry(951, 669, [{ x: 501, y: 0, width: 40, height: 669 }]), true)!
assert.deepEqual(reversed.chat, { x: 541, y: 0, width: 410, height: 669 }, 'opposite landscape follows the actual asymmetric reserved region')
const tabletop = geometry(669, 951, [{ x: 0, y: 430, width: 669, height: 36 }])
const upper = workspaceRegionFrames(669, 951, tabletop, true)!
assert.equal(upper.chat.y, 0)
assert.equal(upper.chat.height, 430)
assert.equal(upper.sidebar.height, 430)
assert.equal(upper.sidebar.width + upper.chat.width, 669)
assert.deepEqual(workspaceRegionFrames(669, 951, tabletop, false)!.chat, { x: 0, y: 0, width: 669, height: 430 })
const upsideDown = workspaceRegionFrames(669, 951, geometry(669, 951, [{ x: 0, y: 485, width: 669, height: 36 }]), true)!
assert.equal(upsideDown.chat.height, 485, 'the top panel comes from local geometry after upside-down rotation')
const nearTop = workspaceRegionFrames(669, 600, geometry(669, 600, [{ x: 0, y: 60, width: 669, height: 32 }]), true)!
assert.equal(nearTop.chat.y, 92)
assert.equal(nearTop.chat.height, 508, 'a cropped upper panel must not hide controls in 60pt of space')
const belowControlFloor = workspaceRegionFrames(669, 600, geometry(669, 600, [{ x: 0, y: 239, width: 669, height: 32 }]), true)!
assert.equal(belowControlFloor.chat.y, 271)
assert.equal(belowControlFloor.chat.height, 329, 'header, composer and optional interaction shelf need at least 240pt')
const atControlFloor = workspaceRegionFrames(669, 600, geometry(669, 600, [{ x: 0, y: 240, width: 669, height: 32 }]), true)!
assert.equal(atControlFloor.chat.y, 0)
assert.equal(atControlFloor.chat.height, 240)
const verticalLine = workspaceRegionFrames(951, 669, geometry(951, 669, [{ x: 410, y: 0, width: 0, height: 669 }]), true)!
assert.equal(verticalLine.chat.x, 410)
assert.equal(verticalLine.chat.width, 541)
const horizontalLine = workspaceRegionFrames(669, 951, geometry(669, 951, [{ x: 0, y: 430, width: 669, height: 0 }]), true)!
assert.equal(horizontalLine.chat.height, 430, 'active zero-thickness dividers still define separate panels')

const camera = workspaceRegionFrames(951, 669, geometry(951, 669, book.divisions, [{ x: 900, y: 0, width: 51, height: 32 }]), true)!
assert.equal(camera.chat.y, 32)
assert.equal(camera.chat.height, 637, 'camera margins already in the region are applied once')
assert.equal(camera.sidebar.y, 0)
const shortRight = workspaceRegionFrames(951, 669, geometry(951, 669, book.divisions, [{ x: 450, y: 0, width: 501, height: 600 }]), true)!
assert.equal(shortRight.compact, true)
assert.deepEqual(shortRight.chat, { x: 0, y: 0, width: 410, height: 669 }, 'a 69pt right panel cannot contain chat controls; use the viable left panel')
assert.deepEqual(shortRight.sidebar, shortRight.chat)
const wideShortRight = workspaceRegionFrames(951, 669, geometry(951, 669, [{ x: 220, y: 0, width: 0, height: 669 }], [{ x: 220, y: 0, width: 731, height: 430 }]), true)!
assert.deepEqual(wideShortRight.chat, { x: 0, y: 0, width: 220, height: 669 }, 'prefer a control-height viable panel even when a short alternative has more area')
const narrow = workspaceRegionFrames(600, 400, geometry(600, 400, [{ x: 285, y: 0, width: 30, height: 400 }]), true)!
assert.equal(narrow.compact, true)
assert.equal(narrow.chat.width, 285)
assert.deepEqual(narrow.sidebar, narrow.chat, 'small panels retain ordinary stacked navigation')
assert.equal(workspaceRegionFrames(330, 669, book, true), null, 'old full-display geometry cannot enter a split window')
assert.equal(workspaceRegionFrames(951, 300, book, true), null, 'old height cannot leak into a resized viewport')

const crowded = geometry(800, 600, [{ x: 300, y: 0, width: 40, height: 600 }, { x: 0, y: 250, width: 800, height: 30 }], [{ x: 700, y: 450, width: 100, height: 150 }])
const result = workspaceRegionFrames(800, 600, crowded, true)!
for (const panel of [result.sidebar, result.chat]) {
  for (const blocked of [...crowded.divisions, ...crowded.occlusions]) {
    const overlap = Math.max(0, Math.min(panel.x + panel.width, blocked.x + blocked.width) - Math.max(panel.x, blocked.x))
      * Math.max(0, Math.min(panel.y + panel.height, blocked.y + blocked.height) - Math.max(panel.y, blocked.y))
    assert.equal(overlap, 0, 'complex regions choose a contiguous unoccluded frame')
  }
}
console.log('workspace reserved-region regressions passed')
