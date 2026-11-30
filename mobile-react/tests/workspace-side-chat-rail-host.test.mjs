import assert from 'node:assert/strict'
import { mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { build } from 'esbuild'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
test('the rail follows folds, health and frontmost surfaces while preserving the current side chat', async () => {
  const capability = { side_questions: { available: true, version: 2, native_context: true, sync: true, backends: ['codex'] } }
  const state = { initialized: true, activeProfileId: 'profile', profileGeneration: 1, selectedSessionId: 'a',
    sessions: [{ id: 'a', backend: 'codex' }, { id: 'b', backend: 'codex' }], health: { capabilities: capability } }
  globalThis.railKeyboard = {}
  globalThis.workspaceRailFixture = state
  const outfile = path.resolve('build/tmp', `workspace-side-chat-rail-${process.pid}.mjs`)
  await mkdir(path.dirname(outfile), { recursive: true })
  const mocks = {
    'react-native': "export const AppState={addEventListener:()=>({remove(){}})},Keyboard={metrics:()=>undefined,addListener:(name,cb)=>{globalThis.railKeyboard[name]=cb;return {remove(){delete globalThis.railKeyboard[name]}}}},Platform={OS:'ios',isPad:false},Pressable='Button',View='View',StyleSheet={create:x=>x,hairlineWidth:1},useWindowDimensions=()=>({width:951,height:669});",
    'react-native-safe-area-context': 'export const useSafeAreaInsets=()=>({top:0,bottom:34,left:0,right:84});',
    '../../modules/agentsdock-layout-geometry/src': "export const LayoutGeometryObserver='Geometry';",
    '../store/useAppStore': 'export const useAppStore=select=>select(globalThis.workspaceRailFixture);',
    '../theme': 'export const radius={md:8},usePalette=()=>({});',
    '../i18n': 'export const t=x=>x;',
    './AppText': "export const Text='Text';",
    'lucide-react-native': "export const MessageSquareText='Icon';",
  }
  await build({ stdin: { contents: "export * from './src/components/WorkspaceSideChatRailHost'; export * from './src/components/WorkspaceSideChatRail'", resolveDir: process.cwd() },
    outfile, bundle: true, format: 'esm', platform: 'node', packages: 'external', jsx: 'automatic',
    plugins: [{ name: 'rail-device', setup(context) {
      context.onResolve({ filter: /.*/ }, args => Object.hasOwn(mocks, args.path) ? { path: args.path, namespace: 'device' } : undefined)
      context.onLoad({ filter: /.*/, namespace: 'device' }, args => ({ contents: mocks[args.path] }))
    } }],
  })
  const { WorkspaceSideChatRailHost, useSideChatRail, useSetWorkspaceRailCovered } = await import(pathToFileURL(outfile).href)
  function Status() { return React.createElement('Status', { ...useSideChatRail(), cover: useSetWorkspaceRailCovered() }) }
  const render = () => React.createElement(WorkspaceSideChatRailHost, null, React.createElement(Status))
  let tree
  try {
    await act(async () => { tree = create(render()) })
    const status = () => tree.root.findByType('Status').props
    const changeState = patch => act(async () => { Object.assign(state, patch); tree.update(render()) })
    const geometry = { available: true, bounds: { x: 0, y: 0, width: 951, height: 669 },
      occlusions: [{ x: 867, y: 0, width: 84, height: 124 }], divisions: [] }
    const report = value => act(async () => tree.root.findByType('Geometry').props.onGeometryChange(value))
    await report(geometry)
    assert.equal(status().available, true)
    const firstChatToggle = status().toggle
    await act(async () => { firstChatToggle(); status().setPreferredWidth(284) })
    const keyboard = coords => act(async () => globalThis.railKeyboard.keyboardWillChangeFrame({ endCoordinates: coords }))
    await keyboard({ screenX: 0, screenY: 100, width: 951, height: 569 })
    assert.equal(tree.root.findAllByType('Button').length, 0)
    assert.equal(status().open && status().available, true)
    await act(async () => globalThis.railKeyboard.keyboardWillHide())
    assert.equal(tree.root.findAllByType('Button').length, 1)
    await changeState({ health: null })
    assert.equal(status().open, true)
    assert.equal(status().available, true)
    await act(async () => status().cover(true))
    assert.equal(tree.root.findAllByType('Button').length, 0)
    assert.equal(status().available, true, 'covering the workspace keeps the same underlying presenter')
    await act(async () => status().cover(false))
    assert.equal(tree.root.findAllByType('Button').length, 1)
    await report({ ...geometry, divisions: [{ x: 455.5, y: 0, width: 40, height: 669 }] })
    assert.equal(status().open, true)
    assert.equal(status().available, false)
    await report(geometry)
    await act(async () => status().toggle())
    assert.equal(status().open, false)
    await act(async () => firstChatToggle())
    assert.equal(status().open, false, 'a stale trigger cannot open after capability loss')
    await changeState({ selectedSessionId: 'b', health: { capabilities: capability } })
    await act(async () => firstChatToggle())
    assert.equal(status().open, false, 'a previous chat callback cannot open another session')
    assert.equal(status().preferredWidth, 284)
  } finally {
    if (tree) await act(async () => tree.unmount())
    delete globalThis.railKeyboard
    delete globalThis.workspaceRailFixture
    await unlink(outfile)
  }
})
