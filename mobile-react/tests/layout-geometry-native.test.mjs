import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const native = await readFile('modules/agentsdock-layout-geometry/ios/AgentsDockLayoutGeometryView.swift', 'utf8')
const module = await readFile('modules/agentsdock-layout-geometry/ios/AgentsDockLayoutGeometryModule.swift', 'utf8')
const component = await readFile('modules/agentsdock-layout-geometry/src/index.tsx', 'utf8')
const config = JSON.parse(await readFile('modules/agentsdock-layout-geometry/expo-module.config.json', 'utf8'))

test('reserved regions use the public tracked UIKit constraint pass and availability boundary', () => {
  assert.deepEqual(config.platforms, ['apple'])
  assert.deepEqual(config.apple.modules, ['AgentsDockLayoutGeometryModule'])
  assert.match(module, /Name\("AgentsDockLayoutGeometry"\)/)
  assert.match(module, /Events\("onGeometryChange"\)/)
  const query = native.slice(native.indexOf('public override func updateConstraints()'), native.indexOf('private func validRegions'))
  assert.match(query, /if #available\(iOS 27\.1, \*\)/)
  assert.match(query, /reservedRegions\(kind: \.division\)/)
  assert.match(query, /reservedRegions\(kind: \.occlusion\)/)
  assert.match(query, /super\.updateConstraints\(\)/)
  assert.doesNotMatch(native, /includeInactive|UIHinge|UIScreen|NotificationCenter|Timer|CADisplayLink/, 'do not infer posture, poll, or reuse screen/keyboard coordinates')
})

test('observer is passive and clears/coalesces geometry across hierarchy and bounds changes', () => {
  assert.match(native, /isUserInteractionEnabled = false/)
  assert.match(native, /accessibilityElementsHidden = true/)
  assert.match(native, /hierarchyGeneration \+= 1/)
  assert.match(native, /onGeometryChange\(LayoutGeometrySnapshot\.detached\.payload\)/)
  assert.match(native, /self\.hierarchyGeneration == generation, self\.window != nil/)
  assert.match(native, /guard self\.bounds == snapshot\.bounds,/)
  assert.match(native, /self\.convert\(self\.bounds, to: self\.window\) == snapshot\.windowFrame else/)
  assert.match(native, /bounds != observedBounds \|\| windowFrame != observedWindowFrame/)
  assert.match(native, /public override func didMoveToSuperview\(\)/)
  assert.match(native, /guard !emissionScheduled else/)
  assert.match(native, /guard snapshot != self\.emittedSnapshot else/)
  assert.match(component, /Platform\.OS !== 'ios'/)
  assert.match(component, /requireOptionalNativeModule\('AgentsDockLayoutGeometry'\)/)
  assert.match(component, /style=\{StyleSheet\.absoluteFill\}/)
  assert.match(component, /pointerEvents="none"/)
  assert.match(component, /onGeometryChange\(event\.nativeEvent\)/)
})
