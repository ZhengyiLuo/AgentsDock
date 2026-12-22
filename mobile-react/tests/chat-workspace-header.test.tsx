import assert from 'node:assert/strict'
import { act, create } from 'react-test-renderer'
import { ChatHeader } from '../src/components/ChatHeader'
import { ChatWorkspaceHeader } from '../src/components/ChatWorkspaceHeader'
import { createWorkspaceDropdown, WorkspaceDropdownContext } from '../src/components/ChatWorkspaceMenu'
import { resetComponentStore, useAppStore } from './component-mocks/app-store'
import { getClaudeContextOpens, setHeaderRail } from './component-mocks/chat-header'
import { Platform, StyleSheet } from './component-mocks/react-native'
import type { Session } from '../src/types'

const chats = [{ id: 'two', title: 'Implementation', model: 'Model A', backend: 'codex' } as Session]
const calls: string[] = []
resetComponentStore({ sessions: chats, selectedSessionId: 'two', syncSessionId: 'two', syncStatus: 'live',
  retryConnection: async () => { calls.push('sync') } })
const noop = () => {}
const tabs = ['Design', 'Research', 'Implementation', 'Unavailable chat'].map((title, index) => ({ id: String(index), title, available: index < 3 }))
const selected: string[] = []
const steps: number[] = []
let groupOpens = 0, ordinaryOpens = 0
const workspace = { id: 'mobile-release', name: 'Mobile release', index: 2, count: 4, tabs, onOpen: () => groupOpens++, onStep: (direction: number) => steps.push(direction), onSelect: (id: string) => selected.push(id) }
const base = { sessionId: 'two', onBack: () => calls.push('back'), onToggleSidebar: () => calls.push('sidebar'),
  onOptions: () => calls.push('details'), onSearch: () => calls.push('search'), onFiles: () => calls.push('files'),
  onToggleInspector: () => calls.push('inspector'), onSetupServer: noop, onInspectCodexControls: () => calls.push('provider'),
  onOpenChatWorkspaces: () => ordinaryOpens++ }
const registry = createWorkspaceDropdown()
const render = (width: number, grouped: boolean, inlineInspectorAvailable = width >= 1080, group = workspace) =>
  <WorkspaceDropdownContext.Provider value={registry}>
    <ChatHeader {...base} inlineInspectorAvailable={inlineInspectorAvailable} compact={width < 600} contentWidth={width} workspace={grouped ? group : undefined} />
  </WorkspaceDropdownContext.Provider>
const offsets: number[] = []
let view!: ReturnType<typeof create>
Platform.OS = 'android'
await act(async () => { view = create(render(375, true), {
  createNodeMock: element => element.type === 'ScrollView' ? { scrollTo: ({ x }: { x: number }) => offsets.push(x) } : {},
}) })
const node = (id: string) => view.root.find(n => typeof n.type === 'string' && n.props.testID === id)
const action = (id: string) => registry.snapshot().find(item => item.id === id)
const choose = (id: string) => act(async () => {
  assert.ok(action(id), 'dropdown exposes ' + id)
  registry.run(id)
})
const renderedStyle = (id: string) => {
  const style = node(id).props.style
  return StyleSheet.flatten(typeof style === 'function' ? style({ pressed: false }) : style)!
}
const titles = () => view.root.findAll(n => n.type === 'Text').flatMap(n => n.children)
try {
  assert.equal(node('workspace-tabs').props.accessibilityRole, 'tablist')
  assert.equal(node('workspace-tab-2').props.accessibilityRole, 'tab')
  assert.equal(titles().filter(title => title === 'Implementation').length, 1)
  for (const id of ['chat-back', 'workspace-header', 'workspace-tabs']) {
    assert.equal(node('workspace-tab-strip').findAll(n => typeof n.type === 'string' && n.props.testID === id).length, 1)
  }
  assert.throws(() => node('chat-workspace-files'))
  assert.throws(() => node('chat-search'))
  assert.throws(() => node('workspace-header-actions'))
  assert.equal(node('workspace-tab-strip').findAll(child => child.type === 'Ellipsis').length, 0)
  await act(async () => node('chat-back').props.onPress())
  for (const id of ['search', 'files', 'provider', 'sync', 'details']) await choose(id)
  assert.deepEqual(calls, ['back', 'search', 'files', 'provider', 'sync', 'details'])
  assert.throws(() => node('chat-workspaces-open'))
  assert.equal(node('workspace-header').props.accessibilityLabel, 'Mobile release')
  assert.deepEqual(node('workspace-tab-2').props.accessibilityValue, { text: '3 of 4' })
  assert.equal(node('workspace-tab-1').props.accessibilityValue, undefined)
  await act(async () => node('workspace-header').props.onPress())
  assert.equal(groupOpens, 1)
  assert.equal(node('workspace-header').props.accessibilityHint, 'Switch workspace')
  assert.equal(action('manage'), undefined, 'workspace management belongs to the sheet')
  assert.equal(node('workspace-tab-2').props.accessibilityState.selected, true)
  assert.equal(node('workspace-tab-3').props.disabled, true)
  await act(async () => node('workspace-tab-1').props.onPress())
  assert.deepEqual(selected, ['1'])
  await act(async () => node('workspace-tabs').props.onLayout({ nativeEvent: { layout: { width: 175 } } }))
  await act(async () => node('workspace-tab-2').props.onLayout({ nativeEvent: { layout: { x: 240, width: 108 } } }))
  assert.deepEqual(offsets, [173], 'a narrow pane reveals its selected tab')
  const selectedTabText = node('workspace-tab-2').findAll(child => child.type === 'Text').flatMap(child => child.children)
  assert.deepEqual(selectedTabText, ['Implementation'], 'the active tab displays only its chat title')
  assert.throws(() => node('workspace-next-chat'))
  assert.throws(() => node('workspace-previous-chat'))
  assert.equal(action('next-chat')?.disabled, true)
  await choose('next-chat')
  assert.deepEqual(steps, [], 'cannot open an unavailable neighbor')
  await choose('previous-chat')
  assert.deepEqual(steps, [-1])
  for (const width of [382, 402, 519]) {
    await act(async () => view.update(render(width, true)))
    assert.equal(renderedStyle('workspace-tab-strip').minHeight, 56)
    assert.equal(renderedStyle('workspace-tab-strip').alignItems, 'center')
    for (const id of ['chat-back', 'workspace-header', 'workspace-tab-2']) {
      const style = renderedStyle(id)
      assert.ok((style.height ?? style.minHeight) >= 44, id + ' keeps a full-height target')
      assert.ok((style.width ?? style.minWidth) >= 44, id + ' keeps a full-width target')
    }
    assert.ok(titles().includes('Mobile release'))
    assert.equal(node('workspace-header').findAll(child => child.type === 'Layers').length, 0)
    assert.throws(() => node('workspace-previous-chat'))
    assert.ok(action('previous-chat'))
  }
  const first = { ...workspace, index: 0, tabs: tabs.map((tab, index) => ({ ...tab, available: index === 0 || index === 2 })) }
  await act(async () => view.update(<ChatWorkspaceHeader workspace={first} />))
  assert.equal(node('workspace-previous-chat').props.disabled, true)
  assert.equal(node('workspace-next-chat').props.accessibilityHint, 'Implementation', 'points to next available member')
  await act(async () => node('workspace-next-chat').props.onPress())
  assert.deepEqual(steps, [-1, 1])
  const longTitle = 'Release engineering and the production rollout for the mobile application'
  const longTabs = [{ ...tabs[0], title: longTitle }, { ...tabs[1], title: longTitle + ' follow-up' }]
  const layout = (width: number, index: number) => <ChatWorkspaceHeader workspace={{ ...workspace, tabs: longTabs, count: 2, index }} width={width} />
  for (const [paneWidth, tabWidth] of [[382, 215], [642, 320]]) {
    await act(async () => view.update(layout(paneWidth, 0)))
    await act(async () => node('workspace-tabs').props.onLayout({ nativeEvent: { layout: { width: tabWidth } } }))
    assert.equal(renderedStyle('workspace-tab-0').maxWidth, tabWidth - 8, 'long active tab can use the complete viewport minus side padding')
    assert.equal(node('workspace-tab-0').props.accessibilityLabel, longTitle)
    await act(async () => {
      node('workspace-tab-0').props.onLayout({ nativeEvent: { layout: { x: 4, width: 140 } } })
      node('workspace-tab-1').props.onLayout({ nativeEvent: { layout: { x: 144, width: tabWidth - 8 } } })
      node('workspace-tabs').props.onScroll({ nativeEvent: { contentOffset: { x: 0 } } })
    })
    await act(async () => view.update(layout(paneWidth, 1)))
    assert.equal(node('workspace-tab-1').props.accessibilityState.selected, true)
    assert.equal(offsets.at(-1), 136, 'reveal a long final tab completely')
    assert.equal(node('workspace-tab-1').props.accessibilityLabel, longTitle + ' follow-up')
  }
  await act(async () => view.update(<ChatWorkspaceHeader workspace={{ ...first, tabs: tabs.map((tab, index) => ({ ...tab, available: index === 0 })) }} />))
  assert.throws(() => node('workspace-previous-chat'))
  assert.throws(() => node('workspace-next-chat'))
  assert.ok(node('workspace-header'), 'a workspace with one available member can still open the switcher')
  await act(async () => view.update(render(260, true)))
  assert.throws(() => node('workspace-previous-chat'))
  assert.throws(() => node('workspace-next-chat'))
  assert.ok(node('workspace-tab-2'))
  assert.equal(node('workspace-header').props.accessibilityLabel, 'Mobile release')
  assert.equal(titles().includes('Mobile release'), false, 'tiny panes retain an accessible icon-only workspace selector')
  await act(async () => useAppStore.setState({ syncStatus: 'error', syncError: 'Request timed out' }))
  assert.equal(action('sync-error')?.title, 'Request timed out')
  assert.equal(action('sync-error')?.disabled, true)
  assert.match(action('sync')?.title ?? '', /Retry chat sync.*Sync paused/)
  const beforeError = calls.length
  await choose('sync-error')
  assert.equal(calls.length, beforeError)
  await choose('sync')
  assert.equal(calls.at(-1), 'sync')
  const oldServer = registry.owner()!
  const beforeSwitch = calls.length
  await act(async () => useAppStore.setState({ profileGeneration: 2 }))
  await act(async () => registry.run('details', oldServer))
  assert.equal(calls.length, beforeSwitch, 'a stale dropdown cannot act on the next server')

  await act(async () => useAppStore.setState({ sessions: [{ ...chats[0], backend: 'claude' }] }))
  assert.equal(action('provider')?.title, 'Claude context · 25%')
  const opened = getClaudeContextOpens()
  await choose('provider')
  assert.equal(getClaudeContextOpens(), opened + 1)
  await act(async () => useAppStore.setState({ sessions: [{ ...chats[0], backend: 'gemini' }] }))
  assert.equal(action('provider'), undefined)
  setHeaderRail(true)
  await act(async () => view.update(render(800, true)))
  assert.equal(action('previous-chat'), undefined)
  assert.equal(renderedStyle('workspace-previous-chat').width, 44)
  assert.ok(renderedStyle('workspace-next-chat').minHeight >= 44)
  assert.equal(titles().filter(title => title === 'Implementation').length, 1)
  assert.ok(node('chat-toggle-sidebar'))
  await act(async () => node('chat-toggle-sidebar').props.onPress())
  assert.equal(calls.at(-1), 'sidebar')
  assert.ok(node('chat-workspace-files'))
  assert.ok(node('chat-search'))
  assert.ok(node('chat-details'))
  assert.equal(action('files'), undefined, 'rail tools stay on the rail')
  await act(async () => view.update(render(800, false)))
  assert.deepEqual(registry.snapshot(), [], 'ungrouping clears registered actions')
  assert.throws(() => node('chat-workspace-manage'))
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
      assert.deepEqual(registry.snapshot(), [])
      assert.equal(inspectorButton().length, 1)
      await act(async () => inspectorButton()[0].props.onPress())
    }
    assert.equal(calls.at(-1), 'inspector', 'the enabled inspector action reaches its callback')
    calls.pop()
    await act(async () => view.update(render(1120, grouped, false)))
    assert.equal(inspectorButton().length, 0)
    if (grouped) assert.equal(action('inspector'), undefined)
  }

  Platform.OS = 'ios'
  await act(async () => useAppStore.setState({ sessions: chats }))
  setHeaderRail(false)
  await act(async () => view.update(render(375, false)))
  assert.ok(node('chat-status-row').findAllByProps({ testID: 'chat-details' }).length)
  assert.equal(node('chat-status-row').findAllByProps({ testID: 'chat-search' }).length, 0)
  assert.ok(renderedStyle('chat-details').minWidth >= 78)
  assert.ok(renderedStyle('chat-details').minHeight >= 44)
  const previousSync = useAppStore.getState().syncStatus
  await act(async () => useAppStore.setState({ connected: true, syncStatus: 'live' }))
  await act(async () => node('chat-details').props.onPress())
  assert.equal(calls.pop(), 'details')
  await act(async () => useAppStore.setState({ syncStatus: 'error' }))
  await act(async () => node('chat-details').props.onPress())
  assert.equal(calls.pop(), 'sync')
  await act(async () => useAppStore.setState({ syncStatus: previousSync }))
  await act(async () => view.update(render(480, false)))
  assert.throws(() => node('chat-status-row'))
  for (const rail of [true, false]) {
    setHeaderRail(rail)
    await act(async () => view.update(render(rail ? 800 : 375, true)))
    assert.throws(() => node('workspace-header-actions'))
    assert.ok(action('details'))
    const beforeOpen = groupOpens
    await act(async () => node('workspace-header').props.onPress())
    assert.equal(groupOpens, beforeOpen + 1)
  }
  for (const index of [0, 1, 0]) {
    await act(async () => view.update(<ChatWorkspaceHeader workspace={{ ...workspace, index }} width={642} />))
    assert.equal(node('workspace-tabs').props.accessibilityRole, 'tabbar')
    for (let member = 0; member < tabs.length; member++) {
      const button = node('workspace-tab-' + member)
      assert.equal(button.props.accessibilityRole, 'button')
      assert.equal(button.props.accessibilityState.selected, member === index)
      assert.equal(button.props.accessibilityState.disabled, !tabs[member].available)
      assert.equal(button.props.disabled, !tabs[member].available)
      assert.equal(button.props.accessibilityValue?.text, member === index || !tabs[member].available ? (member + 1) + ' of 4' : undefined)
    }
  }
  await act(async () => view.update(render(375, true)))
  assert.equal(action('next-chat')?.disabled, true)
  const beforePaging = steps.length
  await choose('next-chat')
  await choose('previous-chat')
  assert.deepEqual(steps.slice(beforePaging), [-1])
  for (const [id, title] of [['search', 'Find in chat'], ['files', 'Browse workspace files'],
    ['sync', 'Retry chat sync · Sync paused'], ['details', 'Chat details'], ['provider', 'Codex controls and context · Idle']]) {
    assert.equal(action(id)?.title, title)
    await choose(id)
    assert.equal(calls.at(-1), id)
  }
  const originalGroup = registry.owner()!
  await act(async () => view.update(render(375, true, false, { ...workspace, id: 'another-group' })))
  const beforeStale = calls.length
  await act(async () => registry.run('details', originalGroup))
  assert.equal(calls.length, beforeStale, 'a chat shared between two workspaces keeps separate action ownership')
  const originalChat = registry.owner()!
  await act(async () => useAppStore.setState({ selectedSessionId: 'another' }))
  await act(async () => registry.run('details', originalChat))
  assert.equal(calls.length, beforeStale, 'an old choice cannot act on a different chat')
} finally { Platform.OS = 'ios'; setHeaderRail(false); await act(async () => view.unmount()) }
console.log('Unified workspace dropdown, guarded chat actions, tab navigation and ordinary-chat controls passed.')
