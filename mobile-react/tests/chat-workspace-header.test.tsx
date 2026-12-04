import assert from 'node:assert/strict'
import { act, create } from 'react-test-renderer'
import { ChatHeader } from '../src/components/ChatHeader'
import { ChatWorkspaceTabs } from '../src/components/ChatWorkspaceHeader'
import { resetComponentStore } from './component-mocks/app-store'
import { setHeaderRail } from './component-mocks/chat-header'
import type { Session } from '../src/types'

resetComponentStore({ sessions: [{ id: 'two', title: 'Research', backend: 'codex' } as Session] })
const noop = () => {}
const tabs = ['Design', 'Research', 'Implementation', 'Unavailable chat'].map((title, index) => ({ id: String(index), title, available: index < 3 }))
const selected: string[] = []
const steps: number[] = []
let groupOpens = 0, manageOpens = 0, ordinaryOpens = 0
const workspace = { name: 'Mobile release', index: 2, count: 4, tabs, onOpen: () => groupOpens++, onManage: () => manageOpens++, onStep: (direction: number) => steps.push(direction), onSelect: (id: string) => selected.push(id) }
const base = { sessionId: 'two', compact: true, inlineInspectorAvailable: false, onBack: noop,
  onOptions: noop, onSearch: noop, onFiles: noop, onToggleInspector: noop, onSetupServer: noop, onInspectCodexControls: noop,
  onOpenChatWorkspaces: () => ordinaryOpens++ }
const render = (width: number, grouped: boolean) => <>
  <ChatHeader {...base} contentWidth={width} workspace={grouped ? workspace : undefined} />
  {grouped ? <ChatWorkspaceTabs workspace={workspace} /> : null}
</>
const offsets: number[] = []
let view!: ReturnType<typeof create>
await act(async () => { view = create(render(375, true), {
  createNodeMock: element => element.type === 'ScrollView' ? { scrollTo: ({ x }: { x: number }) => offsets.push(x) } : {},
}) })
const node = (id: string) => view.root.find(n => typeof n.type === 'string' && n.props.testID === id)
try {
  assert.ok(node('chat-workspace-files'))
  assert.ok(node('chat-search'))
  assert.throws(() => node('chat-workspaces-open'))
  assert.equal(node('workspace-header').props.accessibilityLabel, 'Mobile release')
  assert.deepEqual(node('workspace-tab-2').props.accessibilityValue, { text: '3 of 4' })
  assert.equal(node('workspace-tab-1').props.accessibilityValue, undefined)
  await act(async () => node('workspace-header').props.onPress())
  assert.equal(groupOpens, 1)
  assert.equal(node('workspace-header').props.accessibilityHint, 'Switch workspace')
  assert.equal(manageOpens, 0)
  await act(async () => node('chat-workspace-manage').props.onPress())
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
  assert.equal(node('workspace-next-chat').props.disabled, true, 'unavailable trailing member cannot be opened')
  assert.equal(node('workspace-previous-chat').props.accessibilityHint, 'Research')
  await act(async () => node('workspace-previous-chat').props.onPress())
  const first = { ...workspace, index: 0, tabs: tabs.map((tab, index) => ({ ...tab, available: index === 0 || index === 2 })) }
  await act(async () => view.update(<ChatWorkspaceTabs workspace={first} />))
  assert.equal(node('workspace-previous-chat').props.disabled, true)
  assert.equal(node('workspace-next-chat').props.accessibilityHint, 'Implementation', 'points to next available member')
  await act(async () => node('workspace-next-chat').props.onPress())
  assert.deepEqual(steps, [-1, 1])
  await act(async () => view.update(<ChatWorkspaceTabs workspace={{ ...first, tabs: tabs.map((tab, index) => ({ ...tab, available: index === 0 })) }} />))
  assert.throws(() => node('workspace-previous-chat'))
  assert.throws(() => node('workspace-next-chat'))
  assert.ok(node('workspace-header'), 'a workspace with one available member can still open the switcher')
  setHeaderRail(true)
  await act(async () => view.update(render(800, false)))
  assert.throws(() => node('chat-workspace-manage'))
  assert.throws(() => node('workspace-header'))
  assert.throws(() => node('workspace-tab-1'))
  assert.match(node('chat-workspaces-open').props.accessibilityLabel, /Research/)
  await act(async () => node('chat-workspaces-open').props.onPress())
  assert.equal(ordinaryOpens, 1)
} finally { setHeaderRail(false); await act(async () => view.unmount()) }
console.log('Chat-local workspace controls, named tabs, selected tab visibility and ordinary-chat entry passed.')
