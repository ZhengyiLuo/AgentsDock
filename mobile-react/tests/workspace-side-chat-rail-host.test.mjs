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
  const calls = []
  const capability = { side_questions: { available: true, version: 2, native_context: true, sync: true, backends: ['codex'] } }
  const state = { initialized: true, activeProfileId: 'profile', profileGeneration: 1, selectedSessionId: 'a',
    switchingProfileId: null, serverConfigured: true, activeSessionIds: new Set(), folderOrder: [], collapsedFolders: [],
    searchResults: [], clearSearch() {}, setFolderOrder: (folders, generation) => calls.push([folders, generation]),
    selectSession(id) { state.selectedSessionId = id; return Promise.resolve() },
    connected: true, connecting: false, syncSessionId: 'a', syncStatus: 'live', syncRetryAttempt: 0,
    retryConnection: () => { calls.push('refresh') },
    sessions: [{ id: 'a', title: 'Current chat', backend: 'codex' }, { id: 'b', title: 'Another chat', backend: 'codex' }], health: { capabilities: capability } }
  const animationFrame = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = callback => callback()
  globalThis.railViewport = { width: 951, height: 669 }
  globalThis.railInsets = { top: 0, bottom: 34, left: 0, right: 84 }
  globalThis.railKeyboard = { dismissals: 0 }
  globalThis.workspaceRailFixture = state
  const outfile = path.resolve('build/tmp', `workspace-side-chat-rail-${process.pid}.mjs`)
  await mkdir(path.dirname(outfile), { recursive: true })
  const mocks = {
    'react-native': "export const AppState={addEventListener:()=>({remove(){}})},Keyboard={metrics:()=>undefined,addListener:(name,cb)=>{globalThis.railKeyboard[name]=cb;return {remove(){delete globalThis.railKeyboard[name]}}}},Platform={OS:'ios',isPad:false},ActionSheetIOS={},findNodeHandle=()=>73,Alert={},FlatList='SessionList',Image='Image',Pressable='Button',View='View',ScrollView='Scroll',ActivityIndicator='Activity',StyleSheet={create:x=>x,hairlineWidth:1},useWindowDimensions=()=>globalThis.railViewport;",
    'react-native-safe-area-context': 'export const useSafeAreaInsets=()=>globalThis.railInsets;',
    '../../modules/agentsdock-layout-geometry/src': "export const LayoutGeometryObserver='Geometry';",
    '../lib/app-keyboard': 'export const dismissAppKeyboard=()=>{globalThis.railKeyboard.dismissals++};',
    '../store/useAppStore': 'export const useAppStore=Object.assign(select=>select(globalThis.workspaceRailFixture),{getState:()=>globalThis.workspaceRailFixture});',
    '../store/useLanguageStore': "export const useLanguageStore=select=>select({locale:'en'});",
    'react-native-keyboard-controller': "export const KeyboardAvoidingView='KeyboardView', useKeyboardState=select=>select({isVisible:false});",
    '@expo/ui/community/menu': "export const MenuView='Menu';",
    'react-native-svg': "export default 'Svg'; export const Defs='Defs',LinearGradient='Gradient',Rect='Rect',Stop='Stop';",
    './ServerProfiles': "export const ServerProfileSelector='ServerSelector';",
    './BackendMark': "export const BackendMark='BackendMark';",
    './TextPromptDialog': "export const useTextPrompt=()=>({promptText:async opts=>opts.title==='New folder'?'QA folder':null,textPromptDialog:null});",
    '../theme': 'export const fontWeight={semibold:600,regular:400},spacing={xs:4,sm:8,md:12},typography={title:{},caption:{}},radius={md:8,sheet:16},useAppearanceScheme=()=>"dark",usePalette=()=>({});',
    './ui': "import React from 'react'; export const IconButton = ({label,...props}) => React.createElement('Button',{...props,accessibilityLabel:label})",
    './CodexControls': "export const CodexStatusButton=()=>null,CodexContextIndicator=()=>null",
    './ClaudeContextIndicator': "export const ClaudeContextIndicator=()=>null",
    'expo-image': "export const Image='Image';",
    '../i18n': 'export const t=x=>x;',
    './AppText': "export const Text='Text',TextInput='Input';",
    'lucide-react-native': "export const CircleAlert='Icon',Gauge='Icon',Info='Icon',ChevronDown='Icon',ChevronLeft='Icon',Layers='Icon',ChevronRight='Icon',FolderPlus='Icon',MoreHorizontal='Icon',Plus='Icon',Settings='Icon',X='Icon',MessageSquareText='Icon', ArrowLeft='Icon', Ellipsis='Icon', FolderOpen='Icon', PanelLeft='Icon', PanelRight='Icon', RefreshCw='Icon', Search='Icon', Server='Icon';",
  }
  await build({ stdin: { contents: "export * from './src/components/WorkspaceSideChatRailHost'; export * from './src/components/WorkspaceSideChatRail'; export * from './src/components/ChatHeader'; export * from './src/components/Sidebar'", resolveDir: process.cwd() },
    outfile, bundle: true, format: 'esm', platform: 'node', packages: 'external', jsx: 'automatic', loader: { '.png': 'dataurl' },
    plugins: [{ name: 'rail-device', setup(context) {
      context.onResolve({ filter: /.*/ }, args => Object.hasOwn(mocks, args.path) ? { path: args.path, namespace: 'device' } : undefined)
      context.onLoad({ filter: /.*/, namespace: 'device' }, args => ({ contents: mocks[args.path], resolveDir: process.cwd() }))
    } }],
  })
  const { ChatHeader, Sidebar, WorkspaceChatActionSlot, WorkspaceSideChatRailHost, useSideChatRail, useSetWorkspaceRailSurface, useWorkspacePaneLayout } = await import(pathToFileURL(outfile).href)
  function Status() { return React.createElement('Status', { ...useSideChatRail(), workspace: useWorkspacePaneLayout(), surface: useSetWorkspaceRailSurface() }) }
  function Workspace() {
    const [details, setDetails] = React.useState(false)
    const setSurface = useSetWorkspaceRailSurface()
    if (state.listVisible) return React.createElement('List', null, React.createElement(Status),
      React.createElement(Sidebar, { compact: true, profiles: [], activeProfileId: state.activeProfileId,
        onOpenChat: () => { state.listVisible = false; setSurface('chat') } }))
    return React.createElement('Header', null, React.createElement(Status),
      React.createElement(ChatHeader, { workspace: state.workspace, sessionId: state.selectedSessionId, compact: globalThis.railViewport.width < 660, contentWidth: globalThis.railViewport.width < 660 ? 382 : 650,
        onSearch: () => calls.push('search'), onFiles: () => calls.push('files'), onOptions: () => calls.push('options') }),
      React.createElement(WorkspaceChatActionSlot, { slot: 'runtime' },
        React.createElement('Button', { testID: 'runtime-fixture', onPress: () => setDetails(true) })),
      details && React.createElement('Dialog'))
  }
  const render = () => React.createElement(WorkspaceSideChatRailHost, null, React.createElement(Workspace))
  const byId = (node, id) => node.findAll(entry => typeof entry.type === 'string' && entry.props.testID === id)
  const actions = ['chat-refresh', 'chat-search', 'chat-workspace-files', 'runtime-fixture', 'chat-details']
  const checkLocation = (root, parent) => {
    for (const id of actions) {
      assert.equal(byId(root, id).length, 1, id + ' is accessible exactly once')
      assert.equal(byId(parent, id).length, 1, id + ' belongs to the expected region')
    }
  }
  const press = (root, id) => act(async () => byId(root, id)[0].props.onPress())
  let tree
  try {
    await act(async () => { tree = create(render()) })
    const status = () => tree.root.findByType('Status').props
    const changeState = patch => act(async () => { Object.assign(state, patch); tree.update(render()) })
    const geometry = { available: true, bounds: { x: 0, y: 0, width: 951, height: 669 },
      occlusions: [{ x: 867, y: 0, width: 84, height: 124 }], divisions: [] }
    const report = value => act(async () => tree.root.findByType('Geometry').props.onGeometryChange(value))
    checkLocation(tree.root, tree.root.findByType('Header'))
    assert.equal(status().showComposerButton, true, 'the composer offers Side chat when there is no rail')
    await report(geometry)
    assert.equal(status().showComposerButton, false, 'the unobstructed rail owns the button')
    const rail = () => byId(tree.root, 'workspace-chat-actions-rail')[0]
    function checkRailFrame() {
      const outer = byId(tree.root, 'workspace-chat-actions-frame')[0]
      assert.equal(outer.type, 'View')
      assert.equal(outer.props.collapsable, false)
      assert.equal(outer.props.pointerEvents, 'box-none')
      const {left, top, width, height, overflow, position} = outer.props.style
      assert.equal(position, 'absolute')
      assert.equal(overflow, 'hidden')
      assert.ok(left >= 867 && left + width <= 951 && top >= 124 && width >= 44 && height >= 44)
      assert.equal(rail().parent, outer, 'the native scroll view lives inside the physical right strip')
      assert.deepEqual(rail().props.style, {flex:1})
      return {left, top, width, height}
    }
    const initialFrame = checkRailFrame()
    checkLocation(tree.root, rail())
    assert.equal(tree.root.findByType('Header').findAllByType('Text').some(text => text.props.children === 'Current chat'), true)
    await changeState({ workspace: { id: 'ship', name: 'Ship', onOpen: () => calls.push('workspace'), index: 0, count: 2,
      tabs: state.sessions.map(chat => ({ id: chat.id, title: chat.title, available: true })) } })
    checkLocation(tree.root, rail())
    const grouped = byId(tree.root, 'workspace-tab-strip')[0]
    assert.equal(byId(grouped, 'workspace-header-actions').length, 0)
    assert.equal(byId(grouped, 'workspace-header').length, 1)
    await press(grouped, 'workspace-header')
    assert.equal(calls.pop(), 'workspace')
    assert.equal(grouped.findAllByType('Text').filter(text => text.props.children === 'Current chat').length, 1)
    assert.equal(tree.root.findByType('Header').findAllByType('Text').filter(text => text.props.children === 'Current chat').length, 1)
    await changeState({ workspace: undefined })
    for (const id of actions) await press(rail(), id)
    assert.deepEqual(calls, ['refresh', 'search', 'files', 'options'])
    assert.equal(tree.root.findAllByType('Dialog').length, 1)
    await changeState({ syncStatus: 'error' })
    await press(rail(), 'chat-details')
    assert.equal(calls.at(-1), 'refresh', 'the moved sync button retries an offline or paused connection')
    assert.equal(status().inlinePaneAvailable, true)
    const firstChatToggle = status().toggle
    const keyboard = coords => act(async () => globalThis.railKeyboard.keyboardWillChangeFrame({ endCoordinates: coords }))
    await keyboard({ screenX: 0, screenY: 100, width: 951, height: 569 })
    assert.equal(byId(tree.root, 'workspace-side-chat-rail-button').length, 0)
    assert.equal(status().showComposerButton, true, 'the composer takes over when the keyboard covers the whole rail')
    await act(async () => status().surface('covered'))
    assert.equal(status().showComposerButton, false, 'a frontmost sheet owns interaction')
    await act(async () => firstChatToggle())
    assert.equal(status().open, false, 'a stale trigger behind the frontmost sheet does nothing')
    await act(async () => status().surface('chat'))
    assert.equal(status().showComposerButton, true)
    await act(async () => { firstChatToggle(); status().setPreferredWidth(284) })
    assert.equal(status().open, true)
    assert.equal(status().showComposerButton, false, 'an open Side chat supplies its own Close button')
    await keyboard({ screenX: 0, screenY: 400, width: 951, height: 269 })
    checkLocation(tree.root, rail())
    assert.equal(rail().props.keyboardShouldPersistTaps, 'always')
    assert.ok(checkRailFrame().height < 6 * 48)
    await keyboard({ screenX: 0, screenY: 100, width: 951, height: 569 })
    assert.equal(byId(tree.root, 'workspace-side-chat-rail-button').length, 0)
    checkLocation(tree.root, tree.root.findByType('Header'))
    assert.equal(tree.root.findAllByType('Dialog').length, 1, 'moving triggers cannot dismiss their presenter')
    assert.equal(status().open && status().inlinePaneAvailable, true)
    await act(async () => globalThis.railKeyboard.keyboardWillHide())
    assert.equal(byId(tree.root, 'workspace-side-chat-rail-button').length, 1)
    await changeState({ health: null })
    assert.equal(status().open, true)
    assert.equal(status().inlinePaneAvailable, true)
    await act(async () => status().surface('covered'))
    assert.equal(byId(tree.root, 'workspace-side-chat-rail-button').length, 0)
    assert.equal(status().inlinePaneAvailable, true, 'covering the workspace keeps the same underlying presenter')
    await act(async () => status().surface('chat'))
    assert.equal(byId(tree.root, 'workspace-side-chat-rail-button').length, 1)
    await report({ ...geometry, divisions: [{ x: 455.5, y: 0, width: 40, height: 669 }] })
    assert.equal(status().open, true)
    assert.equal(status().inlinePaneAvailable, false)
    assert.equal(status().showComposerButton, false)
    checkLocation(tree.root, tree.root.findByType('Header'))
    await report(geometry)
    await act(async () => status().toggle())
    assert.equal(status().open, false)
    await act(async () => firstChatToggle())
    assert.equal(status().open, false, 'a stale trigger cannot open after capability loss')
    await changeState({ selectedSessionId: 'b', health: { capabilities: capability } })
    await act(async () => firstChatToggle())
    assert.equal(status().open, false, 'a previous chat callback cannot open another session')
    assert.equal(status().preferredWidth, 284)
    await report({ ...geometry, verticalSizeClass: 'compact', occlusions: [{ x: 907, y: 290, width: 44, height: 83 }] })
    assert.equal(status().showComposerButton, true, 'a landscape phone with only a mid-edge sensor uses the composer')
    await changeState({ health: null })
    assert.equal(status().showComposerButton, false, 'the composer respects the active server capability')
    await report(geometry)
    assert.equal(status().inlinePaneAvailable, false)
    checkLocation(tree.root, rail()) // Runtime-independent tools remain available without Side chat.
    await act(async () => status().surface('covered'))
    assert.equal(byId(tree.root, 'workspace-chat-actions-rail').length, 0)
    await act(async () => status().surface('chat'))
    assert.deepEqual(checkRailFrame(), initialFrame)
    checkLocation(tree.root, rail())

    await changeState({ health: { capabilities: capability } })
    globalThis.railViewport = { width: 669, height: 951 }
    globalThis.railInsets = { top: 82, bottom: 34, left: 0, right: 0 }
    const upright = { ...geometry, bounds: { x: 0, y: 0, ...globalThis.railViewport },
      horizontalSizeClass: 'regular', verticalSizeClass: 'regular', occlusions: [{ x: 525, y: 0, width: 144, height: 82 }] }
    await report(upright)
    assert.equal(byId(tree.root, 'workspace-side-chat-rail-button').length, 0)
    assert.equal(status().showComposerButton, true, 'the upright composer offers Side chat without a lateral rail')
    assert.equal(status().workspace.resizable, true, 'the chat list divider is available before opening a side chat')
    const uprightDismissals = globalThis.railKeyboard.dismissals
    await act(async () => status().toggle())
    assert.equal(status().open && status().inlinePaneAvailable, true, 'upright opens the resizable pane')
    assert.equal(status().workspace.sideChatOpen, true, 'the workspace can make room for the inline panel')
    assert.equal(globalThis.railKeyboard.dismissals, uprightDismissals, 'the main composer keeps its keyboard on inline open')
    await act(async () => status().setPreferredWidth(320))
    await report({ ...upright, divisions: [{ x: 0, y: 455.5, width: 669, height: 40 }] })
    assert.equal(status().inlinePaneAvailable, false, 'a real tabletop division still uses the sheet')
    assert.equal(status().open, true)
    await report(upright)
    assert.equal(status().inlinePaneAvailable, true)
    assert.equal(status().preferredWidth, 320, 'flattening restores the last chosen pane width')
    await act(async () => status().workspace.closeSideChat())
    assert.equal(status().workspace.sideChatOpen, false)
    assert.equal(status().open, false, 'returning to the list also closes the pane presenter')
    globalThis.railViewport = { width: 466, height: 678 }
    globalThis.railInsets = { top: 0, bottom: 34, left: 0, right: 84 }
    await report({ ...geometry, bounds: { x: 0, y: 0, ...globalThis.railViewport }, occlusions: [{ x: 382, y: 0, width: 84, height: 174 }] })
    checkLocation(tree.root, rail())
    assert.equal(status().inlinePaneAvailable, false, 'the cover uses a sheet, even with a visible rail')
    assert.equal(status().showComposerButton, false)
    const before = globalThis.railKeyboard.dismissals
    await press(tree.root, 'workspace-side-chat-rail-button')
    assert.equal(status().open, true)
    assert.equal(globalThis.railKeyboard.dismissals, before + 1, 'opening the cover sheet releases the main composer keyboard')
    await act(async () => status().close())
    await act(async () => status().surface('covered'))
    assert.equal(byId(tree.root, 'workspace-chat-actions-rail').length, 0)
    assert.equal(byId(tree.root, 'workspace-side-chat-rail-button').length, 0)
    await act(async () => status().toggle())
    assert.equal(status().open, false)
    await act(async () => status().surface('chat'))
    checkLocation(tree.root, rail())

    const listRail = () => byId(tree.root, 'workspace-list-actions-rail')[0]
    const listButtons = ['sidebar-search-open', 'sidebar-new-folder']
    const checkListLocation = parent => {
      for (const id of listButtons) {
        assert.equal(byId(tree.root, id).length, 1, id + ' appears once')
        assert.equal(byId(parent, id).length, 1, id + ' belongs to the visible list controls')
      }
      assert.equal(byId(tree.root, 'workspace-side-chat-rail-button').length, 0)
      assert.equal(byId(tree.root, 'workspace-chat-actions-rail').length, 0)
    }
    await act(async () => status().surface('list'))
    await changeState({ listVisible: true, selectedSessionId: null })
    checkListLocation(listRail())
    await press(listRail(), 'sidebar-search-open')
    assert.equal(byId(tree.root, 'sidebar-search-input').length, 1)
    await keyboard({ screenX: 0, screenY: 100, width: 466, height: 578 })
    assert.equal(listRail(), undefined)
    checkListLocation(tree.root.findByType('List'))
    assert.equal(byId(tree.root, 'sidebar-search-input').length, 1, 'moving the triggers preserves search')
    await act(async () => globalThis.railKeyboard.keyboardWillHide())
    checkListLocation(listRail())
    await press(listRail(), 'sidebar-new-folder')
    assert.deepEqual(calls.at(-1), [['QA folder'], 1], 'the rail creates the requested folder on the current profile')
    await act(async () => status().surface('covered'))
    assert.equal(listRail(), undefined)
    assert.equal(byId(tree.root, 'workspace-chat-actions-rail').length, 0)
    await act(async () => status().surface('list'))
    checkListLocation(listRail())
    const rows = tree.root.findByType('SessionList').props
    const selectedRow = rows.data.find(row => row.kind === 'session' && row.session.id === 'b')
    await act(async () => rows.renderItem({ item: selectedRow }).props.onPress())
    assert.equal(state.selectedSessionId, 'b')
    assert.equal(state.listVisible, false, 'selecting a chat opens the compact chat surface')
    await act(async () => tree.update(render()))
    assert.equal(listRail(), undefined)
    for (const id of listButtons) assert.equal(byId(tree.root, id).length, 0)
    checkLocation(tree.root, rail())

    globalThis.railViewport = { width: 678, height: 466 }
    for (const edge of ['left', 'right']) {
      const left = edge === 'left'
      globalThis.railInsets = { top: 0, bottom: 34, left: left ? 84 : 0, right: left ? 0 : 84 }
      await report({ ...geometry, bounds: { x: 0, y: 0, ...globalThis.railViewport }, verticalSizeClass: 'compact',
        occlusions: [{ x: left ? 0 : 594, y: left ? 0 : 384, width: 84, height: 82 }] })
      checkLocation(tree.root, rail())
      const frame = byId(tree.root, 'workspace-chat-actions-frame')[0].props.style
      assert.ok(left ? frame.left + frame.width <= 84 : frame.left >= 594)
      assert.equal(status().inlinePaneAvailable, false, 'a rotated cover still presents Side chat as a sheet')
    }
  } finally {
    if (tree) await act(async () => tree.unmount())
    if (animationFrame) globalThis.requestAnimationFrame = animationFrame
    else delete globalThis.requestAnimationFrame
    delete globalThis.railInsets
    delete globalThis.railViewport
    delete globalThis.railKeyboard
    delete globalThis.workspaceRailFixture
    await unlink(outfile)
  }
})
