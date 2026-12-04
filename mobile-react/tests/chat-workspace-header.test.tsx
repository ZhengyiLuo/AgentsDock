import assert from 'node:assert/strict'
import { act, create } from 'react-test-renderer'
import { ChatHeader } from '../src/components/ChatHeader'
import { resetComponentStore } from './component-mocks/app-store'
import type { Session } from '../src/types'

resetComponentStore({ sessions: [{ id: 'one', title: 'Release check', backend: 'codex' } as Session] })
const noop = () => {}
const group = { name: 'Mobile release', index: 2, count: 4, onOpen: noop, onStep: noop }
const base = { sessionId: 'one', compact: true, inlineInspectorAvailable: false, onBack: noop,
  onOptions: noop, onSearch: noop, onFiles: noop, onToggleInspector: noop, onSetupServer: noop,  }

let view!: ReturnType<typeof create>
const render = (grouped: boolean) => <ChatHeader {...base} workspace={grouped ? group : undefined} />
await act(async () => { view = create(render(true)) })
const rows = () => view.root.findAll(node => node.type === 'View' && node.props.testID === 'workspace-navigation-row')
try {
  const [navigation] = rows()
  const actions = view.root.find(node => node.type === 'View' && node.props.testID === 'workspace-actions-row')
  assert.ok(navigation.findByProps({ testID: 'workspace-header' }))
  assert.equal(navigation.findAllByProps({ label: 'Find in chat' }).length, 0)
  assert.ok(actions.findByProps({ label: 'Find in chat' }))
  assert.ok(actions.findByProps({ testID: 'chat-workspace-files' }))
  assert.equal(actions.findAllByProps({ testID: 'workspace-header' }).length, 0)
  await act(async () => view.root.find(node => node.type === 'View' && typeof node.props.onLayout === 'function').props.onLayout({ nativeEvent: { layout: { width: 800 } } }))
  assert.equal(rows().length, 0, 'a spacious grouped header stays in one row')
  await act(async () => view.update(render(false)))
  assert.equal(rows().length, 0, 'ordinary chats keep their original header')
} finally { await act(async () => view.unmount()) }
console.log('Narrow workspace title, position and swipe area have a dedicated row with directly accessible chat tools.')
