import assert from 'node:assert/strict'
import { mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { build } from 'esbuild'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.layoutGeometryHost = { os: 'ios', available: true, resolutions: 0 }
const outfile = path.resolve('build/tmp', `layout-geometry-observer-${process.pid}.mjs`)
await mkdir(path.dirname(outfile), { recursive: true })
await build({
  entryPoints: ['modules/agentsdock-layout-geometry/src/index.tsx'], outfile,
  bundle: true, format: 'esm', platform: 'node', packages: 'external', jsx: 'automatic', logLevel: 'silent',
  plugins: [{ name: 'native-geometry-host', setup(context) {
    const mocks = {
      'react-native': `export const Platform={get OS(){return globalThis.layoutGeometryHost.os}}; export const StyleSheet={absoluteFill:{position:'absolute',left:0,top:0,right:0,bottom:0}};`,
      'expo-modules-core': `export const requireOptionalNativeModule=()=>globalThis.layoutGeometryHost.available?{}:null; export const requireNativeViewManager=()=>{globalThis.layoutGeometryHost.resolutions++; return 'NativeGeometry'};`,
    }
    context.onResolve({ filter: /.*/ }, args => mocks[args.path] ? { path: args.path, namespace: 'geometry-mock' } : undefined)
    context.onLoad({ filter: /.*/, namespace: 'geometry-mock' }, args => ({ contents: mocks[args.path], loader: 'js' }))
  } }],
})
after(async () => { await unlink(outfile); delete globalThis.layoutGeometryHost })

test('native geometry observer stays mounted and forwards current geometry without intercepting controls', async () => {
  globalThis.layoutGeometryHost = { os: 'ios', available: true, resolutions: 0 }
  const { LayoutGeometryObserver } = await import(`${pathToFileURL(outfile).href}?present`)
  let tree
  const received = []
  await act(async () => { tree = TestRenderer.create(React.createElement(LayoutGeometryObserver, { onGeometryChange: value => received.push(value) })) })
  try {
    const native = tree.root.findByType('NativeGeometry')
    assert.equal(native.props.pointerEvents, 'none')
    assert.equal(native.props.accessible, false)
    assert.equal(native.props.accessibilityElementsHidden, true)
    assert.equal(native.props.style.position, 'absolute')
    const folded = { available: true, bounds: { x: 0, y: 0, width: 951, height: 669 }, divisions: [{ x: 410, y: 0, width: 40, height: 669 }], occlusions: [] }
    native.props.onGeometryChange({ nativeEvent: folded })
    const reset = { available: false, bounds: { x: 0, y: 0, width: 0, height: 0 }, divisions: [], occlusions: [] }
    await act(async () => tree.update(React.createElement(LayoutGeometryObserver, { onGeometryChange: value => received.push(value) })))
    assert.equal(tree.root.findByType('NativeGeometry'), native)
    native.props.onGeometryChange({ nativeEvent: reset })
    assert.deepEqual(received, [folded, reset])
    assert.equal(globalThis.layoutGeometryHost.resolutions, 1)
  } finally { await act(async () => tree.unmount()) }
})

test('older binaries and non-iOS clients use the ordinary layout without resolving a missing native view', async () => {
  for (const [os, available] of [['ios', false], ['android', true], ['web', true]]) {
    globalThis.layoutGeometryHost = { os, available, resolutions: 0 }
    const { LayoutGeometryObserver } = await import(`${pathToFileURL(outfile).href}?${os}-${available}`)
    let tree
    await act(async () => { tree = TestRenderer.create(React.createElement(LayoutGeometryObserver, { onGeometryChange() { assert.fail('no native event in fallback') } })) })
    try {
      assert.equal(tree.toJSON(), null)
      assert.equal(globalThis.layoutGeometryHost.resolutions, 0)
    } finally { await act(async () => tree.unmount()) }
  }
})
