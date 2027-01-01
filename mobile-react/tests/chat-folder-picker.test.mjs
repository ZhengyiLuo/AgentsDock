import assert from 'node:assert/strict'
import { mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { create } from 'zustand'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const store = create(() => ({}))
const host = globalThis.__chatFolderPicker = { store, dismissals: 0 }
const mocks = {
  'react-native': "export const View='View', Pressable='Pressable', ScrollView='ScrollView', StyleSheet={create:x=>x,hairlineWidth:1}",
  'lucide-react-native': "export const Check='Check', ChevronUp='Up', ChevronDown='Down', Plus='Plus', X='X'",
  '../store/useAppStore': 'export const useAppStore=globalThis.__chatFolderPicker.store',
  '../lib/app-keyboard': 'export function dismissAppKeyboard(){globalThis.__chatFolderPicker.dismissals++}',
  '../theme': 'export const radius={}, spacing={}, typography={}, usePalette=()=>({})',
  '../i18n': 'export const t=value=>value',
  './AppText': "export const Text='Text', TextInput='TextInput'",
  './ui': "export const IconButton='IconButton'",
}
const outfile = path.resolve('build/tmp', `chat-folder-picker-${process.pid}.mjs`)
await mkdir(path.dirname(outfile), { recursive: true })
await build({
  entryPoints: ['src/components/ChatFolderPicker.tsx'], outfile, format: 'esm', bundle: true,
  platform: 'node', jsx: 'automatic', external: ['react', 'react/jsx-runtime'], logLevel: 'silent',
  plugins: [{ name: 'picker-hosts', setup(context) {
    context.onResolve({ filter: /.*/ }, args => Object.hasOwn(mocks, args.path) ? { path: args.path, namespace: 'host' } : undefined)
    context.onLoad({ filter: /.*/, namespace: 'host' }, args => ({ contents: mocks[args.path], loader: 'js' }))
  } }],
})
after(async () => { delete globalThis.__chatFolderPicker; await unlink(outfile) })
const { ChatFolderPicker } = await import(pathToFileURL(outfile).href)

async function render(t, { folder = '', pinned = false, move = async () => true, enabled = true } = {}) {
  const moves = [], orders = []
  host.dismissals = 0
  store.setState({
    connected: true, switchingProfileId: null, selectedSessionId: 'chat', profileGeneration: 7,
    folderOrder: ['Design', 'Empty', 'Design', 'Archived'],
    sessions: [
      { id: 'chat', folder, pinned }, { id: 'other', folder: ' Research ' },
      { id: 'third', folder: 'Design' }, { id: 'blank', folder: ' ' }, { id: 'pin', folder: 'Pinned' },
    ],
    updateSession: (...args) => { moves.push(args); return move() },
    setFolderOrder: (...args) => { orders.push(args); store.setState({ folderOrder: args[0] }) },
  }, true)
  const isCurrent = () => store.getState().selectedSessionId === 'chat' && store.getState().profileGeneration === 7
  let tree
  await act(async () => {
    tree = TestRenderer.create(React.createElement(ChatFolderPicker, { sessionId: 'chat', value: folder, enabled, isCurrent }))
  })
  t.after(async () => act(async () => tree.unmount()))
  const props = id => tree.root.findByProps({ testID: 'chat-folder-' + id }).props
  const tap = id => act(async () => {
    assert.ok(!props(id).disabled, id + ' should be enabled')
    props(id).onPress()
  })
  const type = text => act(async () => props('name').onChangeText(text))
  const create = async text => { await tap('picker'); await tap('new'); await type(text) }
  const expanded = () => props('picker').accessibilityState.expanded
  return { tree, props, tap, type, create, moves, orders, expanded }
}

test('picker combines ordered empty folders and session folders once, then moves and unpins', async t => {
  const { tree, props, tap, moves, orders, expanded } = await render(t, { pinned: true })
  assert.equal(expanded(), false)
  await tap('picker')
  assert.equal(host.dismissals, 1)
  const options = tree.root.findAll(node => node.props.testID?.startsWith('chat-folder-option-'))
  assert.deepEqual(options.map(node => node.props.testID.slice('chat-folder-option-'.length)), ['General', 'Design', 'Empty', 'Research'])
  assert.equal(props('option-General').accessibilityState.selected, true)
  assert.equal(props('option-Research').accessibilityState.selected, false)
  await tap('option-Research')
  assert.deepEqual(moves, [['chat', { folder: 'Research', pinned: false }, 7]])
  assert.deepEqual(orders, [])
  assert.equal(expanded(), false)
})

for (const pinned of [true, false]) {
  test(`selecting the current folder ${pinned ? 'unpins a pinned chat' : 'closes without a write'}`, async t => {
    const { tap, expanded, moves } = await render(t, { folder: ' Design ', pinned })
    await tap('picker')
    await tap('option-Design')
    assert.deepEqual(moves, pinned ? [['chat', { folder: 'Design', pinned: false }, 7]] : [])
    assert.equal(expanded(), false)
  })
}

test('a create tap racing keyboard submit writes once and appends to the latest order only after success', async t => {
  const result = Promise.withResolvers()
  const { props, create, moves, orders, expanded } = await render(t, { move: () => result.promise })
  await create('  Plans  ')
  const submit = props('name').onSubmitEditing
  const press = props('create').onPress
  await act(async () => { submit(); press() })
  assert.deepEqual(moves, [['chat', { folder: 'Plans', pinned: false }, 7]])
  assert.deepEqual(orders, [])
  assert.equal(props('picker').accessibilityState.busy, true)
  assert.equal(props('name').editable, false)
  assert.equal(props('create').disabled, true)
  await act(async () => {
    store.setState({ folderOrder: ['Empty', 'Design', 'Latest'] })
    result.resolve(true)
  })
  assert.deepEqual(orders, [[['Empty', 'Design', 'Latest', 'Plans'], 7]])
  assert.equal(expanded(), false)
})

test('typing an existing name moves there without creating a duplicate', async t => {
  const { tree, create, tap, moves, orders } = await render(t)
  await create(' Empty ')
  assert.match(JSON.stringify(tree.toJSON()), /Move to Folder/)
  await tap('create')
  assert.deepEqual(moves, [['chat', { folder: 'Empty', pinned: false }, 7]])
  assert.deepEqual(orders, [])
})

test('failed moves leave a retryable draft and add no empty folder', async t => {
  let success = false
  const { tree, create, tap, props, moves, orders, expanded } = await render(t, { move: async () => success })
  await create('Plans')
  await tap('create')
  assert.equal(expanded(), true)
  assert.equal(props('name').value, 'Plans')
  assert.equal(props('name').editable, true)
  assert.equal(tree.root.findByProps({ accessibilityRole: 'alert' }).children[0], 'Could not move chat. Try again.')
  assert.deepEqual(orders, [])
  success = true
  await tap('create')
  assert.equal(moves.length, 2)
  assert.equal(orders.length, 1)
  assert.equal(expanded(), false)
})

test('reserved or blank names cannot be submitted and both cancel and dismissal clear the entry', async t => {
  const { tree, create, props, type, tap, moves, expanded } = await render(t)
  await create('')
  for (const name of ['  ', ' Pinned', 'Archived ']) {
    await type(name)
    assert.equal(props('create').disabled, true)
    await act(async () => props('name').onSubmitEditing())
    assert.equal(expanded(), true)
  }
  assert.deepEqual(moves, [])
  await tap('cancel')
  assert.equal(tree.root.findAllByType('TextInput').length, 0)
  await tap('new')
  assert.equal(props('name').value, '')
  await type('Unsaved')
  await tap('picker')
  assert.equal(expanded(), false)
  await tap('picker')
  await tap('new')
  assert.equal(props('name').value, '')
  assert.deepEqual(moves, [])
})

test('an old selection callback is inert after chat, server, connection or folder changes', async t => {
  const { props, tap, moves } = await render(t)
  await tap('picker')
  const choose = props('option-Empty').onPress
  const before = store.getState()
  for (const update of [
    { selectedSessionId: 'other' }, { profileGeneration: 8 }, { switchingProfileId: 'next' },
    { connected: false }, { sessions: [] }, { sessions: [{ id: 'chat', folder: 'Moved' }] },
  ]) {
    await act(async () => { store.setState({ ...before, ...update }, true); choose() })
  }
  assert.deepEqual(moves, [])
})

test('a late successful move cannot change the next server’s folder order', async t => {
  const result = Promise.withResolvers()
  const { create, tap, orders } = await render(t, { move: () => result.promise })
  await create('Pending')
  await tap('create')
  await act(async () => {
    store.setState({ profileGeneration: 8, folderOrder: ['Different'] })
    result.resolve(true)
  })
  assert.deepEqual(orders, [])
  assert.deepEqual(store.getState().folderOrder, ['Different'])
})

test('an empty folder from the saved order accepts a chat even without any member sessions', async t => {
  const { tap, moves, orders } = await render(t)
  await tap('picker')
  await tap('option-Empty')
  assert.deepEqual(moves, [['chat', { folder: 'Empty', pinned: false }, 7]])
  assert.deepEqual(orders, [])
})

test('the picker exposes its disabled state without an actionable folder list', async t => {
  const { tree, props, expanded } = await render(t, { enabled: false })
  assert.equal(props('picker').disabled, true)
  assert.equal(props('picker').accessibilityState.disabled, true)
  assert.equal(expanded(), false)
  assert.equal(tree.root.findAllByType('ScrollView').length, 0)
})
