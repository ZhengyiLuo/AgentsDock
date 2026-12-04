import assert from 'node:assert/strict'
import { act, create } from 'react-test-renderer'
import { ChatHeader } from '../src/components/ChatHeader'
import { ChatWorkspaceHeader } from '../src/components/ChatWorkspaceHeader'
import { resetComponentStore, useAppStore } from './component-mocks/app-store'
import { openedProviders } from './component-mocks/chat-header'
import { ActionSheetIOS, Platform } from './component-mocks/react-native'
import type { Session } from '../src/types'

const chats = [{ id: 'two', title: 'Implementation', model: 'Model A', backend: 'codex' } as Session]
const calls: string[] = []
resetComponentStore({ sessions: chats, selectedSessionId: 'two', syncSessionId: 'two', syncStatus: 'live',
  retryConnection: async () => { calls.push('sync') } })
const noop = () => {}
const tabs = ['Design', 'Research', 'Implementation', 'Unavailable chat'].map((title, index) => ({ id: String(index), title, available: index < 3 }))
const selected: string[] = []
const steps: number[] = []
let groupOpens = 0, manageOpens = 0, ordinaryOpens = 0
const workspace = { name: 'Mobile release', index: 2, count: 4, tabs, onOpen: () => groupOpens++, onManage: () => manageOpens++, onStep: (direction: number) => steps.push(direction), onSelect: (id: string) => selected.push(id) }
const base = { sessionId: 'two', onBack: () => calls.push('back'),
  onOptions: () => calls.push('details'), onSearch: () => calls.push('search'), onFiles: () => calls.push('files'),
  onToggleInspector: () => calls.push('inspector'), onSetupServer: noop,
  onOpenChatWorkspaces: () => ordinaryOpens++ }
const render = (width: number, grouped: boolean, inlineInspectorAvailable = width >= 1080) =>
  <ChatHeader {...base} inlineInspectorAvailable={inlineInspectorAvailable} compact={width < 600} workspace={grouped ? workspace : undefined} />
const offsets: number[] = []
let view!: ReturnType<typeof create>
Platform.OS = 'android'
await act(async () => { view = create(render(375, true), {
  createNodeMock: element => element.type === 'ScrollView' ? { scrollTo: ({ x }: { x: number }) => offsets.push(x) } : {},
}) })
const node = (id: string) => view.root.find(n => typeof n.type === 'string' && n.props.testID === id)
const measurePane = (width: number) => act(async () =>
  node('workspace-tab-strip').props.onLayout({ nativeEvent: { layout: { width } } }))
const menu = () => view.root.find(n => n.type === 'MenuView')
const choose = (id: string) => act(async () => {
  assert.ok(menu().props.actions.some((action: { id: string }) => action.id === id))
  menu().props.onPressAction({ nativeEvent: { event: id } })
})
const titles = () => view.root.findAll(n => n.type === 'Text').flatMap(n => n.children)
try {
  await measurePane(375)
  assert.equal(titles().filter(title => title === 'Implementation').length, 1)
  for (const id of ['chat-back', 'workspace-header', 'workspace-tabs', 'workspace-header-actions']) {
    assert.equal(node('workspace-tab-strip').findAll(n => typeof n.type === 'string' && n.props.testID === id).length, 1)
  }
  assert.throws(() => node('chat-workspace-files'))
  assert.throws(() => node('chat-search'))
  assert.match(menu().props.title, /Model A/)
  await act(async () => node('chat-back').props.onPress())
  for (const id of ['search', 'files', 'provider', 'sync', 'details']) await choose(id)
  assert.deepEqual(calls, ['back', 'search', 'files', 'sync', 'details'])
  assert.deepEqual(openedProviders, ['codex'])
  assert.throws(() => node('chat-workspaces-open'))
  assert.equal(node('workspace-header').props.accessibilityLabel, 'Mobile release')
  assert.deepEqual(node('workspace-tab-2').props.accessibilityValue, { text: '3 of 4' })
  assert.equal(node('workspace-tab-1').props.accessibilityValue, undefined)
  await act(async () => node('workspace-header').props.onPress())
  assert.equal(groupOpens, 1)
  assert.equal(node('workspace-header').props.accessibilityHint, 'Switch workspace')
  assert.equal(manageOpens, 0)
  await choose('manage')
  assert.equal(manageOpens, 1)
  assert.equal(groupOpens, 1)
  assert.equal(node('workspace-tab-2').props.accessibilityState.selected, true)
  assert.equal(node('workspace-tab-3').props.disabled, true)
  await act(async () => node('workspace-tab-1').props.onPress())
  assert.deepEqual(selected, ['1'])
  await act(async () => node('workspace-tabs').props.onLayout({ nativeEvent: { layout: { width: 175 } } }))
  await act(async () => node('workspace-tab-2').props.onLayout({ nativeEvent: { layout: { x: 240, width: 108 } } }))
  assert.deepEqual(offsets, [173], 'a narrow pane reveals its selected tab')
  const selectedTabText = node('workspace-tab-2').findAll(child => child.type === 'Text').flatMap(child => child.children)
  assert.deepEqual(selectedTabText, ['Implementation'], 'the active tab displays only its chat title')
  assert.throws(() => node('workspace-next-chat'), 'an unusable boundary arrow yields space on a narrow phone')
  assert.equal(node('workspace-previous-chat').props.accessibilityHint, 'Research')
  await act(async () => node('workspace-previous-chat').props.onPress())
  const first = { ...workspace, index: 0, tabs: tabs.map((tab, index) => ({ ...tab, available: index === 0 || index === 2 })) }
  await act(async () => view.update(<ChatWorkspaceHeader workspace={first} />))
  await measurePane(450)
  assert.equal(node('workspace-previous-chat').props.disabled, true)
  assert.equal(node('workspace-next-chat').props.accessibilityHint, 'Implementation', 'points to next available member')
  await act(async () => node('workspace-next-chat').props.onPress())
  assert.deepEqual(steps, [-1, 1])
  await act(async () => view.update(<ChatWorkspaceHeader workspace={{ ...first, tabs: tabs.map((tab, index) => ({ ...tab, available: index === 0 })) }} />))
  assert.throws(() => node('workspace-previous-chat'))
  assert.throws(() => node('workspace-next-chat'))
  assert.ok(node('workspace-header'), 'a workspace with one available member can still open the switcher')
  await act(async () => view.update(render(260, true)))
  await measurePane(260)
  assert.throws(() => node('workspace-previous-chat'))
  assert.throws(() => node('workspace-next-chat'))
  assert.ok(node('workspace-tab-2'))
  assert.equal(node('workspace-header').props.accessibilityLabel, 'Mobile release')
  assert.equal(titles().includes('Mobile release'), false, 'tiny panes retain an accessible icon-only workspace selector')
  await act(async () => useAppStore.setState({ syncStatus: 'error', syncError: 'Request timed out' }))
  assert.match(node('workspace-header-actions').props.accessibilityHint, /Sync paused.*Request timed out/)
  assert.ok(menu().props.actions.some((action: { title: string }) => action.title === 'Request timed out'))
  assert.ok(menu().props.actions.some((action: { title: string }) => action.title.startsWith('Retry chat sync')))
  await choose('sync')
  assert.equal(calls.at(-1), 'sync')
  const stalePress = menu().props.onPressAction
  await act(async () => useAppStore.setState({ profileGeneration: 2 }))
  stalePress({ nativeEvent: { event: 'manage' } })
  assert.equal(manageOpens, 1, 'a menu dismissed by a server switch cannot act on the next server')

  await act(async () => useAppStore.setState({ sessions: [{ ...chats[0], backend: 'claude' }] }))
  assert.ok(menu().props.actions.some((action: { title: string }) => action.title.includes('Claude context · 25%')))
  await choose('provider')
  assert.deepEqual(openedProviders, ['codex', 'claude'])
  await act(async () => useAppStore.setState({ sessions: [{ ...chats[0], backend: 'gemini' }] }))
  assert.equal(menu().props.actions.some((action: { id: string }) => action.id === 'provider'), false)
  await act(async () => view.update(render(800, true)))
  await measurePane(545)
  assert.equal(titles().filter(title => title === 'Implementation').length, 1)
  assert.equal(node('workspace-next-chat').props.disabled, true)
  assert.ok(menu().props.actions.some((action: { id: string }) => action.id === 'files'))
  await act(async () => view.update(render(800, false)))
  assert.throws(() => node('workspace-header-actions'))
  assert.ok(node('chat-workspace-files'))
  assert.ok(node('chat-search'))
  assert.ok(node('chat-details'))
  assert.throws(() => node('workspace-header'))
  assert.throws(() => node('workspace-tab-1'))
  assert.match(node('chat-workspaces-open').props.accessibilityLabel, /Implementation/)
  await act(async () => node('chat-workspaces-open').props.onPress())
  assert.equal(ordinaryOpens, 1)

  const inspectorButton = () => view.root.findAll(n => n.type === 'Pressable' && n.props.accessibilityLabel === 'Toggle details')
  for (const grouped of [true, false]) {
    await act(async () => view.update(render(1120, grouped, true)))
    if (grouped) {
      assert.equal(inspectorButton().length, 0)
      await choose('inspector')
    } else {
      assert.throws(menu)
      assert.equal(inspectorButton().length, 1)
      await act(async () => inspectorButton()[0].props.onPress())
    }
    assert.equal(calls.at(-1), 'inspector', 'the enabled inspector action reaches its callback')
    calls.pop()
    await act(async () => view.update(render(1120, grouped, false)))
    assert.equal(inspectorButton().length, 0)
    if (grouped) assert.equal(menu().props.actions.some((action: { id: string }) => action.id === 'inspector'), false)
  }

  Platform.OS = 'ios'
  await act(async () => useAppStore.setState({ sessions: chats }))
  for (const width of [800, 375]) {
    await act(async () => view.update(render(width, true)))
    await measurePane(width)
    assert.throws(menu, 'resizing a grouped iPhone never mounts an idle SwiftUI menu host')
    assert.equal(node('workspace-header-actions').type, 'Pressable')
  }
  assert.equal(ActionSheetIOS.last, undefined, 'folding alone never presents a native action sheet')
  const sheet = async () => {
    await act(async () => node('workspace-header-actions').props.onPress())
    return ActionSheetIOS.last!
  }
  const native = await sheet()
  assert.equal(native.options.title, 'Chat actions')
  assert.match(native.options.message!, /Model A/)
  assert.equal(native.options.anchor, 73, 'the iPad popover is anchored to an actual mounted button')
  assert.equal(native.options.userInterfaceStyle, 'dark')
  assert.equal(native.options.options[native.options.cancelButtonIndex!], 'Cancel')
  const error = native.options.options.indexOf('Request timed out')
  assert.notEqual(error, -1)
  assert.deepEqual(native.options.disabledButtonIndices, [error])
  const beforeNative = calls.length
  await act(async () => { native.select(native.options.cancelButtonIndex!); native.select(error) })
  assert.equal(calls.length, beforeNative, 'cancel and disabled error text do not dispatch')
  assert.equal(manageOpens, 1)
  for (const [label, action] of [['Find in chat', 'search'], ['Browse workspace files', 'files'],
    ['Retry chat sync · Sync paused', 'sync'], ['Chat details', 'details'], ['Codex controls and context · Idle', 'provider']]) {
    const presented = await sheet()
    const index = presented.options.options.indexOf(label)
    assert.notEqual(index, -1, label)
    await act(async () => presented.select(index))
    if (action === 'provider') assert.deepEqual(openedProviders, ['codex', 'claude', 'codex'])
    else assert.equal(calls.at(-1), action)
  }
  const managed = await sheet()
  const manage = managed.options.options.indexOf('Manage workspace chats')
  await act(async () => managed.select(manage))
  assert.equal(manageOpens, 2)
  const staleSheet = await sheet()
  await act(async () => useAppStore.setState({ selectedSessionId: 'another' }))
  await act(async () => staleSheet.select(manage))
  assert.equal(manageOpens, 2, 'an iOS choice cannot act on a different chat')
} finally { Platform.OS = 'ios'; await act(async () => view.unmount()) }
console.log('Chat-local workspace controls, named tabs, selected tab visibility and ordinary-chat entry passed.')
