import assert from 'node:assert/strict'
import { clampPaneWidth, sidebarWidthLimits, workspaceSideRailFrame, workspaceSideRailLayout } from './workspace-side-rail'
import type { LayoutRect } from './layout-geometry'

const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })
const geometry = (width: number, height: number, occlusions: LayoutRect[], divisions: LayoutRect[] = []) => ({
  bounds: rect(0, 0, width, height), available: true, occlusions, divisions,
  horizontalSizeClass: 'regular', verticalSizeClass: 'regular',
})
const safe = { top: 0, left: 0, right: 84, bottom: 34 }
const corner = rect(867, 0, 84, 124)
const flat = geometry(951, 669, [corner])
const button = workspaceSideRailFrame(951, 669, safe, flat)!
assert.ok(button.width >= 44 && button.height >= 44)
assert.ok(button.x >= 867 && button.y > 124)
assert.equal(button.y + button.height, 669 - safe.bottom - 10)
const docked = rect(0, 404, 951, 265)
const raised = workspaceSideRailFrame(951, 669, safe, flat, docked)!
assert.equal(raised.y + raised.height, docked.y - 10)
assert.equal(raised.x, button.x)
assert.deepEqual(workspaceSideRailFrame(951, 669, safe, flat, rect(30, 150, 600, 350)), button)
assert.equal(workspaceSideRailFrame(951, 669, safe, flat, rect(0, 120, 951, 549)), null)
const middle = rect(867, 300, 84, 80)
assert.deepEqual(workspaceSideRailFrame(951, 669, safe, geometry(951, 669, [corner, middle])), button)
assert.equal(workspaceSideRailFrame(951, 669, safe, { ...flat, divisions: [rect(455.5, 0, 40, 669)] }), null)
assert.equal(workspaceSideRailFrame(669, 951, { ...safe, right: 0, top: 82 }, geometry(669, 951, [rect(525, 0, 144, 82)], [rect(0, 455.5, 669, 40)])), null)
assert.equal(workspaceSideRailFrame(678, 466, safe, geometry(678, 466, [rect(594, 384, 84, 82)])), null)
assert.equal(workspaceSideRailFrame(951, 669, safe, geometry(951, 669, [])), null)
assert.equal(workspaceSideRailFrame(951, 669, safe, geometry(951, 669, [rect(877, 290, 60, 24)])), null)
assert.equal(workspaceSideRailFrame(951, 669, safe, geometry(951, 669, [rect(867, 0, 84, 594)])), null)
assert.equal(workspaceSideRailFrame(951, 669, safe, { ...flat, available: false }), null)
assert.equal(workspaceSideRailFrame(920, 669, safe, flat), null)
assert.equal(workspaceSideRailFrame(1024, 768, { ...safe, right: 0 }, geometry(1024, 768, [])), null)
const movedCorner = rect(894, 545, 66, 124)
const moved = workspaceSideRailFrame(960, 669, { ...safe, right: 66 }, geometry(960, 669, [movedCorner]))!
assert.ok(moved.x >= 894 && moved.y + moved.height === 545 - 10)
assert.deepEqual(sidebarWidthLimits(867, 0, true), { min: 220, max: 307 })
assert.deepEqual(sidebarWidthLimits(1024, 0, false), { min: 220, max: 584 })
assert.deepEqual(sidebarWidthLimits(1366, 350, false), { min: 220, max: 576 })
assert.equal(sidebarWidthLimits(720, 0, true), null)
assert.equal(clampPaneWidth(380, 220, 307), 307)
assert.equal(clampPaneWidth(140, 220, 307), 220)
console.log('Workspace rail exclusions and sidebar limits passed')

const openRail = workspaceSideRailLayout(951, 669, safe, flat)!
assert.deepEqual(openRail.button, button)
assert.ok(openRail.actions && openRail.actions.width >= 44 && openRail.actions.height >= 6 * 48)
assert.ok(openRail.actions.y > 124 && openRail.actions.y + openRail.actions.height < button.y)
const keyboardRail = workspaceSideRailLayout(951, 669, safe, flat, docked)!
assert.ok(keyboardRail.actions && keyboardRail.actions.height >= 44 && keyboardRail.actions.height < 6 * 48)
assert.ok(keyboardRail.actions.y + keyboardRail.actions.height < keyboardRail.button.y)
const floating = workspaceSideRailLayout(951, 669, safe, flat, rect(867, 439, 84, 93))!
assert.ok(floating.actions && floating.actions.y + floating.actions.height < 439)
assert.ok(floating.button.y > 532)
const cramped = workspaceSideRailLayout(951, 669, safe, flat, rect(0, 207, 951, 462))!
assert.ok(cramped.button && !cramped.actions, 'keep Side chat reachable and restore chat actions to the header')

// The folded Duo's chat occupies the first 382pt. Its right inset is usable
// below the system status corner, even though Side chat opens as a sheet.
const front = { ...geometry(466, 678, [rect(382, 0, 84, 174)]), horizontalSizeClass: 'compact' }
const frontRail = workspaceSideRailLayout(466, 678, safe, front)
assert.deepEqual(frontRail?.button, rect(388, 582, 72, 52))
assert.deepEqual(frontRail?.actions, rect(388, 180, 72, 396))
const frontTyping = workspaceSideRailLayout(466, 678, safe, front, rect(0, 374, 466, 304))
assert.deepEqual(frontTyping?.button, rect(388, 312, 72, 52))
assert.deepEqual(frontTyping?.actions, rect(388, 180, 72, 126))
assert.equal(workspaceSideRailLayout(466, 678, safe, front, rect(0, 185, 466, 493)), null)
assert.equal(workspaceSideRailLayout(466, 678, safe, { ...front, occlusions: [] }), null)
assert.equal(workspaceSideRailLayout(466, 678, { ...safe, right: 0 }, front), null)
assert.equal(workspaceSideRailLayout(466, 678, safe, { ...front, divisions: [rect(0, 320, 466, 38)] }), null)
assert.equal(workspaceSideRailLayout(466, 678, safe, flat), null)
