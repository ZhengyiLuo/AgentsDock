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
      'react-native': `export const Platform={get OS(){return globalThis.layoutGeometryHost.os}}; export const View='View'; export const StyleSheet={create:styles=>styles,absoluteFill:{position:'absolute',left:0,top:0,right:0,bottom:0}};`,
      'expo-modules-core': `export const requireOptionalNativeModule=()=>globalThis.layoutGeometryHost.available?{measuredChatKeyboardInset:globalThis.layoutGeometryHost.measured,ViewPrototypes:{AgentsDockLayoutGeometry_ChatKeyboardCoverageView:{},...globalThis.layoutGeometryHost.views}}:null; export const requireNativeViewManager=()=>{globalThis.layoutGeometryHost.resolutions++; return 'NativeGeometry'};`,
    }
    context.onResolve({ filter: /.*/ }, args => mocks[args.path] ? { path: args.path, namespace: 'geometry-mock' } : undefined)
    context.onLoad({ filter: /.*/, namespace: 'geometry-mock' }, args => ({ contents: mocks[args.path], loader: 'js' }))
  } }],
})
after(async () => { await unlink(outfile); delete globalThis.layoutGeometryHost })

test('chat switching keys, picker arrows and hardware submit are separate and support older installations', async () => {
  const views = { AgentsDockLayoutGeometry_ChatNavigationKeysView: {}, AgentsDockLayoutGeometry_ChatSwitcherKeysView: {}, AgentsDockLayoutGeometry_ChatKeyboardShortcutsView: {} }
  for (const [os, availableViews] of [['android', views], ['ios', {}], ['ios', views]]) {
    globalThis.layoutGeometryHost = { os, available: true, resolutions: 0, views: availableViews }
    const { ChatNavigationKeys, ChatSwitcherKeys, ChatKeyboardShortcuts } = await import(`${pathToFileURL(outfile).href}?${os}-${Object.keys(availableViews).length}`)
    const received = []
    const onCommand = command => received.push(command)
    let tree
    await act(async () => {
      tree = TestRenderer.create(React.createElement(React.Fragment, null,
        React.createElement(ChatNavigationKeys, { labels: { switchChat: 'Switch chat' }, onCommand }),
        React.createElement(ChatSwitcherKeys, { onCommand }, React.createElement('SearchField')),
        React.createElement(ChatKeyboardShortcuts, { onSubmit: () => onCommand('submit') }, React.createElement('Composer'))))
    })
    try {
      assert.ok(tree.root.findByType('SearchField'))
      assert.ok(tree.root.findByType('Composer'))
      const hosts = tree.root.findAllByType('NativeGeometry')
      if (os !== 'ios' || availableViews !== views) {
        assert.equal(hosts.length, 0)
        assert.equal(globalThis.layoutGeometryHost.resolutions, 0)
      } else {
        assert.equal(hosts.length, 3)
        assert.equal(hosts[0].props.pointerEvents, 'none')
        hosts[0].props.onNavigationCommand({ nativeEvent: { command: 'switchChat' } })
        hosts[1].props.onSwitcherCommand({ nativeEvent: { command: 'down' } })
        assert.deepEqual(received, ['switchChat', 'down'])
        hosts[2].props.onHardwareSubmit()
        assert.deepEqual(received, ['switchChat', 'down', 'submit'])
      }
    } finally { await act(async () => tree.unmount()) }
  }
})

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

test('the measured chat frame uses only current native overlap, resets on background, and keeps its children mounted', async () => {
  globalThis.layoutGeometryHost = { os: 'ios', available: true, measured: true, resolutions: 0 }
  const { MeasuredChatKeyboardLayout, hasMeasuredChatKeyboardInset } = await import(`${pathToFileURL(outfile).href}?measured`)
  assert.equal(hasMeasuredChatKeyboardInset(), true)
  const transitions = []
  let renders = 0
  const child = React.createElement(() => { renders++; return React.createElement('Timeline') })
  const onCoveredChange = value => transitions.push(value)
  const frame = active => React.createElement(MeasuredChatKeyboardLayout, { active, onCoveredChange }, child)
  let tree
  await act(async () => { tree = TestRenderer.create(frame(true)) })
  const padding = () => tree.root.find(node => node.type === 'View' && node.props.testID === 'chat-keyboard-layout').props.style.at(-1).paddingBottom
  const nativeEvent = async (covered, inset) => {
    await act(async () => tree.root.findByType('NativeGeometry').props.onCoverageChange({ nativeEvent: { covered, inset } }))
  }
  try {
    assert.equal(padding(), 0)
    await nativeEvent(true, 264)
    assert.equal(padding(), 264)
    await nativeEvent(true, 101.5)
    assert.equal(padding(), 101.5)
    assert.deepEqual(transitions, [true])
    await nativeEvent(false, 264)
    assert.equal(padding(), 0)
    await nativeEvent(true, 264)
    await act(async () => tree.update(frame(false)))
    assert.equal(tree.root.findByType('NativeGeometry').props.appActive, false)
    assert.equal(padding(), 0)
    await nativeEvent(true, 264)
    await act(async () => tree.update(frame(true)))
    assert.equal(tree.root.findByType('NativeGeometry').props.appActive, true, 'ask UIKit to reread the live responder and guides after JS activation')
    assert.equal(padding(), 0)
    await nativeEvent(true, NaN)
    assert.equal(padding(), 0)
    await nativeEvent(true, 315)
    assert.equal(padding(), 315)
    await nativeEvent(false, 0)
    assert.equal(padding(), 0)
    assert.equal(renders, 1)
    assert.deepEqual(transitions, [true, false, true, false, true, false])
  } finally { await act(async () => tree.unmount()) }
})

test('a boolean-only iOS native view uses the compatible layout path', async () => {
  globalThis.layoutGeometryHost = { os: 'ios', available: true, measured: false, resolutions: 0 }
  const { hasChatKeyboardCoverage, hasMeasuredChatKeyboardInset } = await import(`${pathToFileURL(outfile).href}?boolean-only`)
  assert.equal(hasChatKeyboardCoverage(), true)
  assert.equal(hasMeasuredChatKeyboardInset(), false)
})
