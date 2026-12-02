import assert from 'node:assert/strict'
import { clampPaneWidth, sidebarWidthLimits, workspaceSideRailFrame, workspaceSideRailLayout } from './workspace-side-rail'
import { CHAT_MIN_CONTENT_WIDTH } from './chat-layout'
import { MIN_INLINE_SIDE_CHAT_WORKSPACE, MIN_MAIN_CHAT_PANE_WIDTH, sideChatPaneSize } from './side-chat-layout'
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
assert.equal(workspaceSideRailFrame(951, 669, safe, geometry(951, 669, [])), null)
assert.equal(workspaceSideRailFrame(951, 669, safe, geometry(951, 669, [rect(877, 290, 60, 24)])), null)
assert.equal(workspaceSideRailFrame(951, 669, safe, geometry(951, 669, [rect(867, 0, 84, 594)])), null)
assert.equal(workspaceSideRailFrame(951, 669, safe, { ...flat, available: false }), null)
assert.equal(workspaceSideRailFrame(920, 669, safe, flat), null)
assert.equal(workspaceSideRailFrame(1024, 768, { ...safe, right: 0 }, geometry(1024, 768, [])), null)
const movedCorner = rect(894, 545, 66, 124)
const moved = workspaceSideRailFrame(960, 669, { ...safe, right: 66 }, geometry(960, 669, [movedCorner]))!
assert.ok(moved.x >= 894 && moved.y + moved.height === 545 - 10)
assert.deepEqual(sidebarWidthLimits(867, 0, MIN_INLINE_SIDE_CHAT_WORKSPACE), { min: 220, max: 307 })
assert.deepEqual(sidebarWidthLimits(1024, 0, CHAT_MIN_CONTENT_WIDTH), { min: 220, max: 584 })
assert.deepEqual(sidebarWidthLimits(1366, 350, CHAT_MIN_CONTENT_WIDTH), { min: 220, max: 576 })
assert.equal(sidebarWidthLimits(720, 0, MIN_INLINE_SIDE_CHAT_WORKSPACE), null)
assert.deepEqual(sidebarWidthLimits(669, 0, MIN_MAIN_CHAT_PANE_WIDTH), { min: 220, max: 361 },
  'the upright Duo chat list has a usable drag range when Side chat is closed')
assert.equal(sidebarWidthLimits(669, 0, MIN_INLINE_SIDE_CHAT_WORKSPACE), null,
  'the upright Duo must make room for the two chats before showing Side chat inline')
assert.deepEqual(sideChatPaneSize(669, 220), { width: 252, minWidth: 252, maxWidth: 361 })
assert.deepEqual(sideChatPaneSize(669, 400), { width: 361, minWidth: 252, maxWidth: 361 })
assert.equal(sideChatPaneSize(382, 284), null, 'the cover cannot fit both composers')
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

// UIKit reports an asymmetric strip on the front display in both landscape
// rotations. Its larger status region includes the smaller sensor occlusion.
const landscape = (occlusions: LayoutRect[]) => ({
  ...geometry(678, 466, occlusions), verticalSizeClass: 'compact',
})
const right = landscape([rect(611.67, 399.67, 37, 37), rect(594, 384, 84, 82)])
const left = landscape([rect(29.33, 29.33, 37, 37), rect(0, 0, 84, 82)])
const safeLeft = { ...safe, left: 84, right: 0 }
assert.deepEqual(workspaceSideRailLayout(678, 466, safe, right), {
  actions: rect(600, 6, 72, 310), button: rect(600, 322, 72, 52),
})
assert.deepEqual(workspaceSideRailLayout(678, 466, safeLeft, left), {
  actions: rect(6, 88, 72, 276), button: rect(6, 370, 72, 52),
})
assert.deepEqual(workspaceSideRailLayout(678, 466, safeLeft, left, rect(0, 240, 678, 226))?.button, rect(6, 178, 72, 52))
assert.equal(workspaceSideRailLayout(678, 466, safeLeft, left, rect(0, 98, 678, 368)), null)
assert.equal(workspaceSideRailLayout(678, 466, safeLeft, right), null, 'do not use a strip opposite the corner')
assert.equal(workspaceSideRailLayout(678, 466, { ...safe, left: 84 }, right), null, 'symmetric landscape phone insets')
assert.equal(workspaceSideRailLayout(678, 466, safe, landscape([rect(594, 184, 84, 90)])), null, 'middle-edge sensor')
assert.equal(workspaceSideRailLayout(678, 466, safe, landscape([rect(669, 0, 9, 60)])), null, 'small rounded corner')
assert.equal(workspaceSideRailLayout(678, 466, safe, landscape([rect(594, 0, 84, 5)])), null, 'thin top margin')
assert.equal(workspaceSideRailLayout(678, 466, safe, { ...right, divisions: [rect(319, 0, 40, 466)] }), null)
