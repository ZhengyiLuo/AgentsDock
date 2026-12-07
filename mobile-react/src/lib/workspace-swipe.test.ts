import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workspaceSwipeIntent, workspaceSwipeStep } from './workspace-swipe'

test('workspace navigation yields taps, vertical and diagonal drags, and native text selection', () => {
  assert.equal(workspaceSwipeIntent(3, 4, 40, 1, 4), 'wait')
  assert.equal(workspaceSwipeIntent(3, -12, 40, 1, 4), 'fail')
  assert.equal(workspaceSwipeIntent(-16, 12, 40, 1, 4), 'fail')
  assert.equal(workspaceSwipeIntent(-40, 1, 400, 1, 4), 'fail')
  assert.equal(workspaceSwipeStep(-30, 35, -1500), 0)
})

test('a reading drag starting sideways remains available to the transcript', () => {
  for (const dx of [-16, 16, -26, 26]) {
    assert.equal(workspaceSwipeIntent(dx, 0, 45, 1, 4), 'wait')
    assert.equal(workspaceSwipeIntent(dx, 20, 80, 1, 4), 'fail')
    assert.equal(workspaceSwipeStep(dx, 185, 0), 0)
  }
})

test('a single outward swipe can only move to an existing adjacent chat', () => {
  assert.equal(workspaceSwipeIntent(15, 2, 50, 0, 4), 'fail')
  assert.equal(workspaceSwipeIntent(-15, 2, 50, 3, 4), 'fail')
  assert.equal(workspaceSwipeIntent(-15, 0, 50, 0, 1), 'fail')
  assert.equal(workspaceSwipeIntent(-15, 0, 50, -1, 4), 'fail')
  assert.equal(workspaceSwipeIntent(-30, -2, 50, 0, 4), 'activate')
  assert.equal(workspaceSwipeIntent(30, 2, 50, 3, 4), 'activate')
  assert.equal(workspaceSwipeStep(-78, 20, -180), 1)
  assert.equal(workspaceSwipeStep(85, -10, 160), -1)
  assert.equal(workspaceSwipeStep(37, 0, 900), -1)
  assert.equal(workspaceSwipeStep(-38, 2, -800), 1)
  assert.equal(workspaceSwipeStep(10, 0, 2500), 0)
  assert.equal(workspaceSwipeStep(35, 4, -800), 0)
  assert.equal(workspaceSwipeStep(35, 4, 190), 0)
})
