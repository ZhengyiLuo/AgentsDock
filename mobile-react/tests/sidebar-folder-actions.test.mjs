import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const mocks = {
  'react-native-keyboard-controller': "export const KeyboardAvoidingView='KeyboardAvoidingView', useKeyboardState=()=>false",
  'react-native-safe-area-context': 'export const useSafeAreaInsets=()=>({top:0,bottom:0,left:0,right:0})',
  'react-native-svg': "export default 'Svg'; export const Defs='Defs',LinearGradient='LinearGradient',Rect='Rect',Stop='Stop'",
  'lucide-react-native': "export const ChevronDown='Down',ChevronRight='Right',FolderPlus='Folder',Layers='Layers',MoreHorizontal='More',Plus='Plus',Search='Search',Server='Server',Settings='Settings',X='X'",
  '@expo/ui/community/menu': `import { useImperativeHandle } from 'react'
    export let shown
    export function MenuView({ref, children, ...props}) {
      useImperativeHandle(ref, () => ({show() { shown = props }}))
      return children
    }`,
  '../theme': 'export const usePalette=()=>({}),spacing={},fontWeight={},radius={},typography={}',
  '../lib/app-keyboard': 'export function dismissAppKeyboard(){}',
  '../i18n': 'export const t=s=>s',
  '../store/useLanguageStore': "export const useLanguageStore=()=> 'en'",
  './AppText': "export const Text='Text',TextInput='TextInput'",
  './BackendMark': "export const BackendMark='Mark'",
  './ui': "export const IconButton='IconButton'",
  './RailTool': "export const RailTool='RailTool'",
  './ServerProfiles': "export const ServerProfileSelector='Selector'",
  './WorkspaceSideChatRail': "export const WorkspaceChatActionSlot='Slot',useWorkspaceListActions=()=>false",
}
const bundle = await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { Sidebar } from './src/components/Sidebar'
    export { resetComponentStore, useAppStore } from './tests/component-mocks/app-store'
    export { ActionSheetIOS, Platform } from 'react-native'
    export { shown } from '@expo/ui/community/menu'
  ` },
  bundle: true, platform: 'node', packages: 'external', format: 'cjs', write: false,
  loader: { '.png': 'dataurl' }, jsx: 'automatic',
  plugins: [{ name: 'sidebar-hosts', setup(context) {
    context.onResolve({ filter: /.*/ }, ({ path: name }) => {
      if (name === 'react-native') return { path: path.resolve('tests/component-mocks/react-native.ts') }
      if (name === '../store/useAppStore') return { path: path.resolve('tests/component-mocks/app-store.ts') }
      if (Object.hasOwn(mocks, name)) return { path: name, namespace: 'sidebar' }
    })
    context.onLoad({ filter: /.*/, namespace: 'sidebar' }, ({ path }) => ({ contents: mocks[path], resolveDir: process.cwd() }))
  } }],
})
const host = { exports: {} }
new Function('module', 'require', bundle.outputFiles[0].text)(host, createRequire(import.meta.url))
const { Sidebar, Platform, ActionSheetIOS, resetComponentStore, useAppStore } = host.exports

for (const os of ['ios', 'android']) {
  test(`${os} folder press toggles, long press creates in-place, and chat menus can create a destination`, async t => {
    Platform.OS = os
    const calls = []
    const chat = (id, fields) => ({ id, title: id, backend: 'codex', ...fields })
    resetComponentStore({
      serverConfigured: true, switchingProfileId: null, clearSearch() {}, folderOrder: ['Empty', 'Team'], collapsedFolders: [],
      sessions: [chat('first'), chat('work', { folder: 'Team' }), chat('pin', { pinned: true }),
        chat('old', { archived: true }), chat('busy'), chat('new', { manual_unread: true })],
      activeSessionIds: new Set(['busy']),
      setCollapsedFolders: folders => calls.push(['toggle', ...folders]),
      setFolderOrder: folders => calls.push(['order', ...folders]),
      updateSession: async (...args) => { calls.push(['move', ...args]); return true },
    })
    let tree
    await act(async () => {
      tree = TestRenderer.create(React.createElement(Sidebar, {
        compact: true, activeProfileId: 'profile-a', profiles: [],
        onNewChat: folder => calls.push(['create', folder]),
      }))
    })
    t.after(() => act(async () => tree.unmount()))
    const row = testID => tree.root.findByProps({ testID }).props
    const select = async (title, id, waitForSheet = false) => act(async () => {
      if (os === 'android') {
        const menu = host.exports.shown
        assert.ok(menu.actions.flatMap(action => [action, ...action.subactions ?? []]).some(action => action.id === id), id)
        menu.onPressAction({ nativeEvent: { event: id } })
      } else {
        const sheet = ActionSheetIOS.last
        const index = sheet.options.options.indexOf(title)
        assert.ok(index >= 0, title)
        sheet.select(index)
        if (waitForSheet) await new Promise(resolve => setTimeout(resolve, 220))
      }
    })
    for (const key of ['folder-Pinned', 'folder-Archived', 'status-running', 'status-unread']) {
      assert.equal(row('sidebar-' + key).onLongPress, undefined)
    }
    row('sidebar-folder-Empty').onPress()
    for (const name of ['General', 'Empty', 'Team']) {
      row('sidebar-folder-' + name).onLongPress()
      await select('New chat in this folder', 'new-chat')
    }
    row('sidebar-folder-Team').onLongPress()
    await select('Move Folder Up', 'move-up')
    assert.deepEqual(calls.splice(0), [
      ['toggle', 'Empty'], ['create', 'General'], ['create', 'Empty'], ['create', 'Team'], ['order', 'Team', 'Empty'],
    ])
    row('chat-row-pin').onLongPress()
    if (os === 'ios') await select('Move to Folder…', 'move-folder', true)
    await select('New folder…', 'new-folder', true)
    await act(async () => row('text-prompt-input').onChangeText('  Project  '))
    await act(async () => row('text-prompt-confirm').onPress())
    assert.deepEqual(calls.splice(0), [
      ['move', 'pin', { folder: 'Project', pinned: false }, 1], ['order', 'Empty', 'Team', 'Project'],
    ])
    row('sidebar-folder-General').onLongPress()
    await act(async () => useAppStore.setState({ switchingProfileId: 'new-server' }))
    await select('New chat in this folder', 'new-chat')
    assert.deepEqual(calls, [], 'a delayed menu action cannot cross a server switch')
  })
}
