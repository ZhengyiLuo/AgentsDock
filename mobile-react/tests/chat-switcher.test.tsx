import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { ChatSwitcher } from '../src/components/ChatSwitcher'
import { WELCOME_SESSION_ID } from '../src/lib/welcome-session'
import type { Session } from '../src/types'
import { resetComponentStore, useAppStore } from './component-mocks/app-store'

const sessions: Session[] = [
  { id: 'folder', title: 'Weekly notes', backend: 'claude', folder: 'Research', cwd: '/dev/aurora', model: 'opus' },
  { id: 'phrase', title: 'New Research', backend: 'codex' },
  { id: 'prefix', title: 'Research plans', backend: 'codex' },
  { id: 'exact', title: 'Research', backend: 'codex' },
  { id: 'archived', title: 'Research archive', backend: 'codex', archived: true },
  { id: WELCOME_SESSION_ID, title: 'Welcome', backend: 'codex' },
]
let tree: ReactTestRenderer
let chosen: string[]
let closes: number
let focuses: number
let offsets: number[]

beforeEach(async () => {
  resetComponentStore({ sessions })
  chosen = []
  closes = 0
  focuses = 0
  offsets = []
  await act(async () => {
    tree = create(<ChatSwitcher onChoose={id => chosen.push(id)} onClose={() => { closes++ }} />, {
      createNodeMock(element) {
        if (element.type === 'TextInput') return { focus: () => { focuses++ } }
        if (element.type === 'ScrollView') return { scrollTo: ({ y }: { y: number }) => offsets.push(y) }
        return null
      },
    })
  })
})
afterEach(async () => { await act(async () => tree.unmount()) })

function control(id: string) {
  return tree.root.find(node => typeof node.type === 'string' && node.props.testID === 'chat-switcher-' + id)
}
function rows() {
  return tree.root.findAll(node => typeof node.type === 'string' && node.props.testID?.startsWith('chat-switcher-row-'))
}
async function search(text: string) {
  await act(async () => control('input').props.onChangeText(text))
}
async function command(value: string) {
  await act(async () => tree.root.findByType('ChatSwitcherKeys').props.onCommand(value))
}
async function submit(text: string) {
  await act(async () => control('input').props.onSubmitEditing({ nativeEvent: { text } }))
}

test('search prioritizes title, then project and path, and resets selection for each query', async () => {
  assert.equal(rows().length, 4)
  assert.equal(control('row-folder').props.accessibilityState.selected, true)
  await search('  RESEARCH ')
  assert.deepEqual(rows().map(row => row.props.testID), ['exact', 'prefix', 'archived', 'phrase', 'folder'].map(id => 'chat-switcher-row-' + id))
  assert.equal(control('row-exact').props.accessibilityState.selected, true)
  await command('down')
  await submit('  RESEARCH ')
  assert.deepEqual(chosen, ['prefix'])
  await search('/DEV/AURORA')
  assert.equal(rows().length, 1)
  assert.doesNotMatch(rows()[0].props.accessibilityLabel, /\/dev\//)
  assert.match(rows()[0].props.accessibilityLabel, /aurora/)
  assert.equal(control('row-folder').props.accessibilityState.selected, true)
  await act(async () => control('row-folder').props.onPress())
  assert.deepEqual(chosen, ['prefix', 'folder'])
})

test('metadata finds active chats while archived chats only appear on title matches', async () => {
  for (const query of ['Claude', 'opus', 'folder']) {
    await search(query)
    assert.deepEqual(rows().map(row => row.props.testID), ['chat-switcher-row-folder'])
  }
  await search('archive')
  assert.match(control('row-archived').props.accessibilityLabel, /Archived/)
  await submit('archive')
  assert.deepEqual(chosen, ['archived'])
})

test('arrows wrap, reveal the highlight, and Return uses the most recent input', async () => {
  assert.equal(control('input').props.submitBehavior, 'submit')
  await act(async () => control('results').props.onLayout({ nativeEvent: { layout: { height: 90 } } }))
  await command('up')
  assert.equal(control('row-exact').props.accessibilityState.selected, true)
  assert.ok(offsets.at(-1)! > 0)
  await command('down')
  assert.equal(control('row-folder').props.accessibilityState.selected, true)
  assert.equal(offsets.at(-1), 0)
  await submit('research plans')
  assert.deepEqual(chosen, ['prefix'])
})

test('an empty result or a stale chat cannot be opened', async () => {
  const staleTap = control('row-folder').props.onPress
  await act(async () => useAppStore.setState({ sessions: sessions.slice(1) }))
  await act(async () => staleTap())
  await search('missing folder')
  assert.equal(rows().length, 0)
  assert.ok(control('empty'))
  await command('up')
  await submit('missing folder')
  assert.deepEqual(chosen, [])
})

test('the search field refocuses, and Escape, backdrop and Close cancel', async () => {
  await act(async () => tree.root.findByType('Modal').props.onShow())
  await command('focus')
  assert.equal(focuses, 2)
  await command('escape')
  await act(async () => control('backdrop').props.onPress())
  await act(async () => control('close').props.onPress())
  assert.equal(closes, 3)
  assert.deepEqual(chosen, [])
})
