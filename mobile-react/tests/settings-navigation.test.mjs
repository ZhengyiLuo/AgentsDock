import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { create } from 'zustand'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.requestAnimationFrame = callback => { callback(); return 1 }
const fixture = globalThis.__settingsFixture = { platform: 'ios', changes: [], links: [], rejectedLinks: new Set() }
const savedPreferences = new Map()
fixture.preferenceStorage = {
  getItem: async key => savedPreferences.get(key) ?? null,
  setItem: async (key, value) => { savedPreferences.set(key, value) },
}
fixture.app = create(set => ({
  fontScale: 1, health: null, runtime: null, profileGeneration: 1,
  profiles: [{ id: 'test', name: 'Test server' }], activeProfileId: 'test', serverURL: 'http://localhost:7850', connected: true,
  chatDefaults: { backend: 'claude', model: '', effort: '', folder: 'General', cwd: '' },
  setFontScale: fontScale => set({ fontScale }),
  setSidebarGrouping: (key, value, generation) => {
    assert.equal(generation, 1)
    set({ [key]: value })
  },
  setChatDefaults: patch => { fixture.changes.push(patch); set(state => ({ chatDefaults: { ...state.chatDefaults, ...patch } })) },
}))
fixture.appearance = create(set => ({ preference: 'system', error: null, setPreference: preference => set({ preference }) }))
fixture.language = create(set => ({ preference: 'system', locale: 'en', error: null, setPreference: preference => set({ preference, locale: preference === 'zh-CN' ? 'zh-CN' : 'en' }) }))
const icons = ['ArrowLeft', 'Calendar', 'Check', 'ChevronDown', 'ChevronLeft', 'Layers', 'ChevronRight', 'ChevronUp', 'Clock', 'Copy', 'Download', 'ExternalLink', 'KeyRound', 'Languages', 'MessageSquare', 'Minus', 'Monitor', 'Moon', 'Network', 'Plus', 'RefreshCw', 'Search', 'Server', 'Settings2', 'ShieldCheck', 'SquareTerminal', 'Sun', 'SunMoon']
icons.push('Phone')
const mocks = {
  '@react-native-async-storage/async-storage': `export default globalThis.__settingsFixture.preferenceStorage`,
  'react-native': `export const FlatList='List',ActivityIndicator='Spinner',Modal='Modal',Pressable='Button',ScrollView='Scroll',Switch='Switch',View='View'; export const Linking={openURL:async url=>{const f=globalThis.__settingsFixture;f.links.push(url);if(f.rejectedLinks.has(url))throw new Error('Unavailable')}}; export const Platform={get OS(){return globalThis.__settingsFixture.platform}}; export const StyleSheet={create:x=>x,hairlineWidth:1}; export const useWindowDimensions=()=>globalThis.__settingsFixture.screen??({width:402,height:874}); export const useColorScheme=()=> 'light';`,
  'react-native-safe-area-context': `export const SafeAreaView='SafeArea', SafeAreaProvider='SafeProvider'; export const useSafeAreaInsets=()=>globalThis.__settingsFixture.insets??{top:0,left:0,right:0,bottom:34};`,
  '../../modules/agentsdock-layout-geometry/src': `export const LayoutGeometryObserver='Geometry';`,
  '@expo/ui/community/datetime-picker': `export const DateTimePicker='DateTimePicker';`,
  'expo-clipboard': `export const setStringAsync=async()=>{};`,
  'lucide-react-native': icons.map(name => `export const ${name}='${name}';`).join(''),
  '../store/useAppStore': `export const useAppStore=globalThis.__settingsFixture.app; export const client={};`,
  '../store/useAppearanceStore': `export const useAppearanceStore=globalThis.__settingsFixture.appearance;`,
  '../store/useLanguageStore': `export const useLanguageStore=globalThis.__settingsFixture.language;`,
  '../i18n': `export const t=(value,params)=>params?value.replace(/\\{(\\w+)\\}/g,(_,key)=>String(params[key]??'{'+key+'}')):value;`,
  './store/useAppearanceStore': `export const useAppearanceStore=globalThis.__settingsFixture.appearance;`,
  '../lib/analytics': `export const trackEvent=()=>{};`,
  '../lib/app-keyboard': `export const dismissAppKeyboard=()=>{};`,
  './AppText': `export const Text='Text',TextInput='Input';`,
  './BackendMark': `export const BackendMark='BackendMark';`,
  './ui': `export const IconButton='IconButton',SheetCloseButton='SheetCloseButton';`,
  './MyAgentsSettings': `export const MyAgentsSettings='MyAgentsSettings';`,
  './AndroidUpdater': `export const AndroidUpdateSettings='AndroidUpdateSettings';`,
  './AnalyticsSettings': `export const AnalyticsSettings='AnalyticsSettings';`,
}
const outfile = path.resolve('build/tmp', `settings-navigation-${process.pid}.mjs`)
await fs.mkdir(path.dirname(outfile), { recursive: true })
await build({
  stdin: { contents: `export {SearchDialog,SettingsDialog} from './src/components/Dialogs'; export {AgentPicker} from './src/components/AgentPicker'; export {useNotificationPreviewStore} from './src/store/useNotificationPreviewStore'`, resolveDir: process.cwd() },
  outfile, bundle: true, format: 'esm', platform: 'node', jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'], logLevel: 'silent',
  plugins: [{ name: 'settings-native-hosts', setup(context) {
    context.onResolve({ filter: /.*/ }, args => mocks[args.path] ? { path: args.path, namespace: 'fixture' } : undefined)
    context.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: mocks[args.path], loader: 'js' }))
  } }],
})
after(() => fs.unlink(outfile))
const { SearchDialog, SettingsDialog, AgentPicker, useNotificationPreviewStore } = await import(pathToFileURL(outfile).href)
const byId = (tree, id) => tree.root.findByProps({ testID: id })
const press = (tree, id) => act(async () => tree.root.findAll(node => node.props.testID === id && typeof node.props.onPress === 'function')[0].props.onPress())

for (const platform of ['ios', 'android']) test(`${platform} agent picker keeps logos, concise labels and selection through repeated opens`, async () => {
  fixture.platform = platform
  const choices = ['claude', 'claude-custom', 'codex', 'codex-custom', 'cursor', 'cursor-custom', 'opencode', 'opencode-custom', 'gemini-custom']
  const changes = []
  let tree, reloads = 0
  const props = { value: 'claude', choices, label: 'Choose agent', testID: 'agent-picker', onChange: value => changes.push(value), onReload: () => { reloads++ }, children: 'Agent' }
  await act(async () => { tree = TestRenderer.create(React.createElement(AgentPicker, props)) })
  try {
    for (let round = 0; round < 10; round++) {
      for (const choice of choices) {
        await press(tree, 'agent-picker')
        assert.equal(tree.root.findByType('Modal').props.visible, true)
        const row = tree.root.findAll(node => node.type === 'Button' && node.props.testID === `agent-choice-${choice}`)[0]
        assert.equal(row.findByType('BackendMark').props.backend, choice.replace('-custom', ''))
        assert.doesNotMatch(row.props.accessibilityLabel, /Native/)
        assert.equal(row.props.accessibilityLabel.includes('Custom API'), choice.endsWith('-custom'))
        await act(async () => row.props.onPress())
        assert.equal(tree.root.findByType('Modal').props.visible, false)
        if (platform === 'ios') await act(async () => tree.root.findByType('Modal').props.onDismiss())
        assert.equal(changes.at(-1), choice)
        await act(async () => tree.update(React.createElement(AgentPicker, { ...props, value: choice })))
        assert.equal(tree.root.findAll(node => node.type === 'Button' && node.props.testID === `agent-choice-${choice}`)[0].props.accessibilityState.selected, true)
      }
    }
    assert.equal(changes.length, choices.length * 10)
    await press(tree, 'agent-picker')
    await act(async () => tree.root.findByType('Modal').props.onRequestClose())
    await act(async () => tree.root.findByType('Modal').props.onDismiss())
    assert.equal(changes.length, choices.length * 10, 'dismissal must not choose an agent')
    await press(tree, 'agent-picker')
    await press(tree, 'agent-reload')
    if (platform === 'ios') {
      assert.equal(reloads, 0, 'reload waits until the modal can no longer obstruct alerts')
      await act(async () => tree.root.findByType('Modal').props.onDismiss())
    }
    assert.equal(reloads, 1)
    await act(async () => tree.root.findByType('Modal').props.onDismiss())
    assert.equal(reloads, 1, 'a repeated dismissal cannot dispatch twice')
  } finally { await act(async () => tree.unmount()); fixture.platform = 'ios' }
})

test('settings starts with categories, preserves every section and omits duplicate connection fields', async () => {
  let tree
  await act(async () => { tree = TestRenderer.create(React.createElement(SettingsDialog, { visible: true, onClose() {} })) })
  try {
    assert.ok(byId(tree, 'settings-categories'))
    assert.ok(byId(tree, 'settings-build'))
    assert.equal(tree.root.findAllByType('Input').length, 0)
    assert.equal(tree.root.findAllByType('RuntimeHealthPanel').length, 0)
    await press(tree, 'settings-open-updates')
    assert.ok(byId(tree, 'ios-update-settings'))
    await press(tree, 'ios-update-app-store')
    assert.equal(fixture.links.at(-1), 'https://apps.apple.com/app/id6769275751')
    await press(tree, 'ios-update-testflight')
    assert.equal(fixture.links.at(-1), 'itms-beta://')
    await press(tree, 'settings-back')
    await press(tree, 'settings-open-appearance')
    await press(tree, 'settings-theme-dark')
    assert.equal(fixture.appearance.getState().preference, 'dark')
    assert.equal(byId(tree, 'settings-theme-dark').props.accessibilityState.selected, true)
    await act(async () => tree.root.findByProps({ label: 'Increase app text size' }).props.onPress())
    assert.equal(fixture.app.getState().fontScale, 1.1)
    await press(tree, 'settings-back')
    await press(tree, 'settings-open-language')
    await press(tree, 'settings-language-zh-CN')
    assert.equal(fixture.language.getState().preference, 'zh-CN')
    assert.equal(byId(tree, 'settings-language-zh-CN').props.accessibilityState.checked, true)
    await press(tree, 'settings-language-en')
    assert.equal(fixture.language.getState().preference, 'en')
    await press(tree, 'settings-back')
    await press(tree, 'settings-open-chats')
    assert.ok(byId(tree, 'settings-default-model'))
    await act(async () => byId(tree, 'settings-default-folder').props.onChangeText(' Drafts '))
    await press(tree, 'settings-back')
    assert.equal(fixture.app.getState().chatDefaults.folder, 'Drafts')
    await press(tree, 'settings-open-agents')
    assert.ok(tree.root.findByType('MyAgentsSettings'))
    assert.equal(tree.root.findAllByType('CodexServerSettings').length, 0)
    await press(tree, 'settings-back')
    const privacy = tree.root.findAll(node => node.type === 'Button' && node.props.testID === 'settings-open-privacy')[0]
    assert.equal(privacy.props.accessibilityRole, 'link')
    assert.equal(privacy.findAllByType('ExternalLink').length, 1)
    assert.equal(privacy.findAllByType('ChevronRight').length, 0)
    await press(tree, 'settings-open-privacy')
    assert.equal(fixture.links.at(-1), 'https://agentsdock.net/privacy.html')
    assert.ok(byId(tree, 'settings-categories'))
    assert.equal(tree.root.findAllByType('AnalyticsSettings').length, 0)
    assert.equal(tree.root.findAllByProps({ testID: 'settings-open-analytics' }).length, 0)
    assert.doesNotMatch(JSON.stringify(tree.toJSON()), /settings-server-url|settings-access-token|settings-apply/)
  } finally { await act(async () => tree.unmount()) }
})

test('iOS update links fall back when TestFlight is absent and remain retryable on failure', async () => {
  let tree
  fixture.platform = 'ios'
  fixture.rejectedLinks.add('itms-beta://')
  await act(async () => { tree = TestRenderer.create(React.createElement(SettingsDialog, { visible: true, onClose() {} })) })
  try {
    await press(tree, 'settings-open-updates')
    await press(tree, 'ios-update-testflight')
    assert.equal(fixture.links.at(-1), 'https://apps.apple.com/app/id899247664')
    fixture.rejectedLinks.add('https://apps.apple.com/app/id6769275751')
    await press(tree, 'ios-update-app-store')
    assert.match(JSON.stringify(tree.toJSON()), /Could not open the store. Try again./)
    fixture.rejectedLinks.clear()
    await press(tree, 'ios-update-app-store')
    assert.doesNotMatch(JSON.stringify(tree.toJSON()), /Could not open the store. Try again./)
  } finally { fixture.rejectedLinks.clear(); await act(async () => tree.unmount()) }
})

test('back stays in the sheet, close dismisses it, and reopening returns to categories', async () => {
  let tree, closed = 0
  const props = { visible: true, onClose: () => { closed++ } }
  await act(async () => { tree = TestRenderer.create(React.createElement(SettingsDialog, props)) })
  try {
    await press(tree, 'settings-open-appearance')
    await press(tree, 'settings-back')
    assert.equal(closed, 0)
    await press(tree, 'settings-open-appearance')
    await press(tree, 'sheet-close-appearance')
    assert.equal(closed, 1)
    await act(async () => tree.update(React.createElement(SettingsDialog, { ...props, visible: false })))
    await act(async () => tree.update(React.createElement(SettingsDialog, props)))
    assert.ok(byId(tree, 'settings-categories'))
  } finally { await act(async () => tree.unmount()) }
})

test('folded Settings keeps header and switches inside the physical viewport and an unfolded centered sheet uses its full width', async () => {
  fixture.platform = 'ios'
  fixture.insets = { top: 0, left: 0, right: 84, bottom: 34 }
  fixture.screen = { width: 466, height: 678 }
  let tree
  try {
    const render = () => React.createElement(SettingsDialog, { visible: true, onClose() {} })
    await act(async () => { tree = TestRenderer.create(render()) })
    await press(tree, 'settings-open-preferences')
    const layout = (width, height) => act(async () => byId(tree,'settings-sheet-viewport').props.onLayout({nativeEvent:{layout:{width,height}}}))
    const safe = () => byId(tree,'settings-sheet-safe-content')
    await layout(450,670)
    assert.deepEqual(safe().props.style.at(-1), { paddingLeft:0, paddingRight:76 })
    for (const id of ['settings-back','sheet-close-preferences','settings-group-unread-chats','settings-group-running-chats']) {
      assert.ok(safe().findAllByProps({testID:id}).length)
    }
    await act(async () => byId(tree,'settings-sheet-geometry').props.onGeometryChange({
      available:true,bounds:{x:0,y:0,width:450,height:670},divisions:[],occlusions:[{x:366,y:0,width:84,height:174}]
    }))
    assert.equal(safe().props.style.at(-1).paddingRight,84)
    fixture.screen = { width:951, height:669 }
    await act(async () => tree.update(render()))
    await layout(653,502)
    assert.deepEqual(safe().props.style.at(-1), { paddingLeft:0, paddingRight:0 })
    assert.equal(safe().props.edges.right,'maximum')
  } finally { delete fixture.screen; delete fixture.insets; if(tree) await act(async()=>tree.unmount()) }
})

test('Find in chat keeps its close control inside the safe area on both sides of the front screen', async () => {
  fixture.platform = 'ios'
  fixture.screen = { width:466, height:678 }
  fixture.insets = { top:0, bottom:34, left:0, right:84 }
  let tree, closed = 0
  const render = () => React.createElement(SearchDialog, { visible:true, sessionId:'front', onClose:() => closed++ })
  const layout = (width, height) => act(async () => byId(tree,'search-sheet-viewport').props.onLayout({nativeEvent:{layout:{width,height}}}))
  const safe = () => byId(tree,'search-sheet-safe-content')
  try {
    await act(async () => { tree = TestRenderer.create(render()) })
    await layout(450,670)
    assert.deepEqual(safe().props.style.at(-1), { paddingLeft:0, paddingRight:76 })
    assert.ok(safe().findAllByProps({testID:'sheet-close-find-in-chat'}).length)
    fixture.screen = { width:678, height:466 }
    fixture.insets = { top:0, bottom:34, left:84, right:0 }
    await act(async () => tree.update(render()))
    await layout(678,466)
    assert.deepEqual(safe().props.style.at(-1), { paddingLeft:84, paddingRight:0 })
    await press(tree, 'sheet-close-find-in-chat')
    assert.equal(closed, 1)
  } finally { delete fixture.screen; delete fixture.insets; if (tree) await act(async () => tree.unmount()) }
})

test('Preferences exposes independent switches and reflects saved values when reopened', async () => {
  const unread = 'settings-group-unread-chats'
  const running = 'settings-group-running-chats'
  let tree
  fixture.app.setState({ groupUnreadChats: undefined, groupRunningChats: undefined })
  await act(async () => { tree = TestRenderer.create(React.createElement(SettingsDialog, { visible: true, onClose() {} })) })
  const switches = () => [unread, running].map(id => tree.root.findAll(node => node.type === 'Switch' && node.props.testID === id)[0])
  const checked = () => switches().map(control => control.props.value)
  try {
    await press(tree, 'settings-open-preferences')
    assert.deepEqual(switches().map(row => row.props.accessibilityLabel), ['Unread chats at the top', 'Show Running section'])
    assert.deepEqual(checked(), [true, true])
    // The label and native thumb have separate responders. A tap on the thumb
    // must never bubble to a parent button that reverses the new value.
    for (const control of switches()) {
      for (let owner = control.parent; owner; owner = owner.parent) assert.notEqual(owner.type, 'Button')
    }
    await press(tree, `${unread}-label`)
    assert.deepEqual(checked(), [false, true])
    await act(async () => switches()[1].props.onValueChange(false))
    assert.deepEqual(checked(), [false, false])
    await press(tree, 'settings-back')
    await press(tree, 'settings-open-preferences')
    assert.deepEqual(checked(), [false, false])
    await act(async () => switches()[0].props.onValueChange(true))
    assert.deepEqual(checked(), [true, false])
    await press(tree, `${running}-label`)
    assert.deepEqual(checked(), [true, true])
  } finally { await act(async () => tree.unmount()) }
})

test('notification previews can be disabled without a server and restored after relaunch', async () => {
  const store = useNotificationPreviewStore
  const profileId = fixture.app.getState().activeProfileId
  fixture.app.setState({ activeProfileId: null })
  await store.getState().hydrate()
  let tree
  await act(async () => { tree = TestRenderer.create(React.createElement(SettingsDialog, { visible: true, onClose() {} })) })
  const preview = () => tree.root.findAll(node => node.type === 'Switch' && node.props.testID === 'settings-notification-previews')[0]
  try {
    await press(tree, 'settings-open-preferences')
    assert.equal(preview().props.accessibilityLabel, 'Show message previews')
    assert.deepEqual(preview().props.accessibilityState, { checked: true, disabled: false })
    await act(async () => {
      const saving = preview().props.onValueChange(false)
      assert.equal(store.getState().enabled, false, 'delivery sees the opt-out before the storage write completes')
      await saving
    })
    assert.equal(savedPreferences.get('agentsdock.react.notificationPreviews'), 'false')
    await act(async () => {
      store.setState(store.getInitialState())
      await store.getState().hydrate()
    })
    assert.equal(preview().props.value, false)
    await press(tree, 'settings-notification-previews-label')
    assert.equal(preview().props.value, true)
    assert.equal(savedPreferences.get('agentsdock.react.notificationPreviews'), 'true')
  } finally {
    await act(async () => tree.unmount())
    fixture.app.setState({ activeProfileId: profileId })
  }
})

test('a delayed preference read cannot override a newer opt-out, and failed reads keep previews private', async () => {
  const store = useNotificationPreviewStore
  const getItem = fixture.preferenceStorage.getItem
  try {
    let finish
    fixture.preferenceStorage.getItem = () => new Promise(resolve => { finish = resolve })
    store.setState(store.getInitialState())
    const loading = store.getState().hydrate()
    await store.getState().setEnabled(false)
    finish('true')
    await loading
    assert.equal(store.getState().enabled, false)

    store.setState(store.getInitialState())
    fixture.preferenceStorage.getItem = async () => { throw Error('Offline') }
    await store.getState().hydrate()
    assert.equal(store.getState().enabled, false)
    assert.match(store.getState().error, /load/)
  } finally {
    fixture.preferenceStorage.getItem = getItem
    store.setState(store.getInitialState())
    savedPreferences.clear()
  }
})

test('Android retains updates and hardware back returns to the category list', async () => {
  fixture.platform = 'android'
  let tree, closed = 0
  await act(async () => { tree = TestRenderer.create(React.createElement(SettingsDialog, { visible: true, onClose: () => { closed++ } })) })
  try {
    await press(tree, 'settings-open-updates')
    assert.ok(tree.root.findByType('AndroidUpdateSettings'))
    await act(async () => tree.root.findByType('Modal').props.onRequestClose())
    assert.ok(byId(tree, 'settings-categories'))
    assert.equal(closed, 0)
    await press(tree, 'settings-open-analytics')
    assert.equal(tree.root.findByType('AnalyticsSettings').props.visible, true)
    await press(tree, 'settings-back')
    await press(tree, 'settings-open-privacy')
    assert.ok(byId(tree, 'settings-categories'))
    await act(async () => tree.root.findByType('Modal').props.onRequestClose())
    assert.equal(closed, 1)
  } finally { await act(async () => tree.unmount()); fixture.platform = 'ios' }
})

test('Server requests the drawer handoff, and Tailscale is only a connected server hostname', async () => {
  let tree, opened = 0, dismissed = 0
  await act(async () => { tree = TestRenderer.create(React.createElement(SettingsDialog, {
    visible: true, onClose() {}, onOpenServers: () => { opened++ }, onDidDismiss: () => { dismissed++ },
  })) })
  try {
    await press(tree, 'settings-open-servers')
    assert.equal(opened, 1)
    assert.ok(byId(tree, 'settings-categories'))
    assert.equal(dismissed, 0)
    await act(async () => tree.root.findByType('Modal').props.onDismiss())
    assert.equal(dismissed, 1)
    assert.equal(tree.root.findAllByProps({ testID: 'settings-tailscale-server' }).length, 0)
    await act(async () => fixture.app.setState({ serverURL: 'http://test.example.ts.net:7850' }))
    assert.ok(byId(tree, 'settings-tailscale-server'))
    await act(async () => fixture.app.setState({ connected: false }))
    assert.equal(tree.root.findAllByProps({ testID: 'settings-tailscale-server' }).length, 0)
  } finally {
    await act(async () => tree.unmount())
    fixture.app.setState({ serverURL: 'http://localhost:7850', connected: true })
  }
})
