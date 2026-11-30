import assert from 'node:assert/strict'
import { test } from 'node:test'
import React, { useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { WorkspaceDivider } from '../src/components/WorkspaceDivider'

for (const edge of ['right', 'left'] as const) {
  test(`dragging the ${edge} divider and accessibility adjustments respect the current pane bounds`, async () => {
    function Pane() {
      const [width, setWidth] = useState(260)
      return <WorkspaceDivider edge={edge} label="Resize chat list" testID="divider" width={width}
        minWidth={220} maxWidth={307} onWidthChange={setWidth} />
    }
    let tree!: ReactTestRenderer
    await act(async () => { tree = create(<Pane />) })
    const handle = () => tree.root.find(node => node.type === 'View' && node.props.testID === 'divider').props
    const current = () => handle().accessibilityValue.now
    try {
      assert.equal(handle().accessibilityRole, 'adjustable')
      const sign = edge === 'right' ? 1 : -1
      await act(async () => handle().onResponderGrant())
      await act(async () => handle().onResponderMove({}, { dx: sign * 30 }))
      assert.equal(current(), 290)
      await act(async () => handle().onResponderRelease({}, { dx: sign * 100 }))
      assert.equal(current(), 307)
      for (const action of ['decrement', 'decrement', 'decrement', 'decrement', 'decrement']) {
        await act(async () => handle().onAccessibilityAction({ nativeEvent: { actionName: action } }))
      }
      assert.equal(current(), 220)
      await act(async () => handle().onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }))
      assert.equal(current(), 244)
      await act(async () => handle().onResponderGrant())
      await act(async () => handle().onResponderRelease({}, { dx: -sign * 8 }))
      assert.equal(current(), 236)
    } finally {
      await act(async () => tree.unmount())
    }
  })
}
