import assert from 'node:assert/strict'
import { act, create } from 'react-test-renderer'
import { ChatHeader } from '../src/components/ChatHeader'
import { resetComponentStore } from './component-mocks/app-store'
import { setHeaderRail } from './component-mocks/chat-header'
import type { Session } from '../src/types'

resetComponentStore({ sessions: [{ id: 'one', title: 'Release check', backend: 'codex' } as Session] })
const noop = () => {}
const group = { name: 'Mobile release', index: 2, count: 4, onOpen: noop, onStep: noop }
const base = { sessionId: 'one', compact: true, inlineInspectorAvailable: false, onBack: noop,
  onOptions: noop, onSearch: noop, onFiles: noop, onToggleInspector: noop, onSetupServer: noop, onInspectCodexControls: noop }

let view!: ReturnType<typeof create>
const render = (width: number, grouped: boolean) => <ChatHeader {...base} contentWidth={width} workspace={grouped ? group : undefined} />
await act(async () => { view = create(render(393, true)) })
const rows = () => view.root.findAll(node => node.type === 'View' && node.props.testID === 'workspace-navigation-row')
try {
  const [navigation] = rows()
  const actions = view.root.find(node => node.type === 'View' && node.props.testID === 'workspace-actions-row')
  assert.ok(navigation.findByProps({ testID: 'workspace-header' }))
  assert.equal(navigation.findAllByProps({ testID: 'chat-search' }).length, 0)
  assert.ok(actions.findByProps({ testID: 'chat-search' }))
  assert.ok(actions.findByProps({ testID: 'chat-workspace-files' }))
  assert.equal(actions.findAllByProps({ testID: 'workspace-header' }).length, 0)
  await act(async () => view.update(render(800, true)))
  assert.equal(rows().length, 0, 'a spacious grouped header stays in one row')
  await act(async () => view.update(render(393, false)))
  assert.equal(rows().length, 0, 'ordinary chats keep their original header')
  setHeaderRail(true)
  await act(async () => view.update(render(393, true)))
  assert.equal(rows().length, 0, 'wide reach remains available when tools move to the Duo rail')
} finally { setHeaderRail(false); await act(async () => view.unmount()) }
console.log('Narrow workspace title, position and swipe area have a dedicated row with directly accessible chat tools.')
