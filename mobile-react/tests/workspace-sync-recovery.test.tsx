import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { WorkspaceSyncRecovery, workspaceSyncError } from '../src/components/WorkspaceSyncRecovery'
import type { PublicServerProfile } from '../src/types'
import { resetComponentStore, useAppStore } from './component-mocks/app-store'

const profile: PublicServerProfile = {
  id: 'studio', name: 'Studio', serverURL: 'https://studio.example.test', serverIdentity: 'studio-id',
  serverConfigured: true, credentialVersion: 1, createdAt: '', updatedAt: '', hasAccessToken: true,
  cachedUnreadCount: 0, connectionState: 'online', lastConnectionError: null,
}
const failedList: PublicServerProfile = { ...profile, connectionState: 'degraded', lastConnectionError: 'List request failed' }
let tree: ReactTestRenderer | null
type State = ReturnType<typeof useAppStore.getState>

async function update(patch: Partial<State>) {
  await act(async () => { useAppStore.setState(patch) })
}

async function mount(key = 'studio:a', onSettings?: () => void) {
  await act(async () => {
    const component = <WorkspaceSyncRecovery key={key} onSettings={onSettings} />
    if (tree) tree.update(component)
    else tree = create(component)
  })
}

function buttons() {
  return tree!.root.findAll(node => node.type === 'Pressable' && node.props.testID === 'workspace-resync')
}
function button() {
  assert.equal(buttons().length, 1, 'a sync failure exposes one retry button')
  return buttons()[0]!
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  resetComponentStore({
    initialized: true, serverConfigured: true, serverURL: profile.serverURL, activeProfileId: profile.id, profiles: [profile],
    selectedSessionId: 'a', syncSessionId: 'a', syncStatus: 'live', syncRetryAttempt: 0,
    syncError: null, liveConnected: true, retryConnection: async () => {},
  })
})
afterEach(async () => {
  await act(async () => { tree?.unmount() })
  tree = null
})

test('the strip describes a scheduled reconnect and offers a manual resync', async () => {
  await update({ syncStatus: 'reconnecting', syncRetryAt: Date.now() + 5000, syncRetryAttempt: 1 })
  await mount()
  assert.match(JSON.stringify(tree!.toJSON()), /Reconnecting to chat…/)
  assert.equal(button().props.disabled, false)
  await update({ syncStatus: 'error', syncRetryAt: null })
  assert.match(JSON.stringify(tree!.toJSON()), /Chat sync paused/)
})

test('recovery is available for active list, offline and selected chat failures only', async () => {
  await mount()
  assert.equal(buttons().length, 0)
  await update({ syncStatus: 'error', syncSessionId: 'other', syncError: 'Other chat failed' })
  assert.equal(buttons().length, 0)
  await update({ syncSessionId: 'a' })
  button()
  await update({ syncStatus: 'reconnecting', syncError: null, syncRetryAttempt: 1 })
  button()
  await update({ selectedSessionId: null, syncSessionId: null, syncStatus: 'idle', syncRetryAttempt: 0, profiles: [profile, { ...failedList, id: 'other' }] })
  assert.equal(buttons().length, 0)
  await update({ profiles: [failedList] })
  button()
  await update({ connected: false, profiles: [{ ...failedList, connectionState: 'offline' }] })
  button()
  await update({ switchingProfileId: 'other' })
  assert.equal(buttons().length, 0)
  await update({ switchingProfileId: null, serverConfigured: false, serverURL: '' })
  assert.equal(buttons().length, 0)
})

test('tapping retry gives immediate feedback, merges repeated taps, and can be tried again', async () => {
  const first = deferred()
  let retries = 0
  await update({
    syncStatus: 'error', syncError: 'Request timed out',
    retryConnection: async () => { if (++retries === 1) await first.promise },
  })
  await mount()
  const press = button().props.onPress
  assert.match(JSON.stringify(tree!.toJSON()), /"children":\["Resync"\]/)
  await act(async () => { void press(); void press() })
  assert.equal(retries, 1)
  assert.equal(button().props.disabled, true)
  assert.equal(button().props.accessibilityState.busy, true)
  assert.match(JSON.stringify(tree!.toJSON()), /"children":\["Resyncing…"\]/)
  await act(async () => first.resolve())
  assert.equal(button().props.disabled, false)
  await act(async () => { await button().props.onPress() })
  assert.equal(retries, 2)
  await update({ syncStatus: 'live', syncError: null })
  assert.equal(buttons().length, 0)
})

test('a late completion from the previous chat leaves the current retry running', async () => {
  const first = deferred()
  const second = deferred()
  const selected: Array<string | null> = []
  await update({ syncStatus: 'error', syncError: 'Chat failed', retryConnection: () => {
    selected.push(useAppStore.getState().selectedSessionId)
    return selected.length === 1 ? first.promise : second.promise
  } })
  await mount()
  const oldPress = button().props.onPress
  await act(async () => { void oldPress() })
  await update({ selectedSessionId: 'b', syncSessionId: 'b' })
  await mount('studio:b')
  assert.equal(button().props.disabled, false)
  await act(async () => { void button().props.onPress() })
  assert.deepEqual(selected, ['a', 'b'])
  await act(async () => first.resolve())
  assert.equal(button().props.disabled, true)
  await act(async () => second.resolve())
  assert.equal(button().props.disabled, false)
  await act(async () => { void oldPress() })
  assert.deepEqual(selected, ['a', 'b'], 'a previous chat button cannot retry its successor')
})

test('a matching diagnostic appears with working Settings and Resync actions', async () => {
  let openedSettings = 0
  await update({ profiles: [failedList], error: failedList.lastConnectionError })
  await mount('studio:a', () => { openedSettings++ })
  assert.equal(workspaceSyncError(useAppStore.getState()), failedList.lastConnectionError)
  assert.ok(tree!.root.findAllByType('Text').some(node => node.children.includes('List request failed')))
  const settings = tree!.root.findAll(node => node.type === 'Pressable' && node.props.accessibilityLabel === 'Settings')[0]!
  await act(async () => settings.props.onPress())
  assert.equal(openedSettings, 1)
  button()
  await update({ error: 'Attachment failed' })
  assert.equal(workspaceSyncError(useAppStore.getState()), null, 'independent errors retain their global banner')
})

test('Resync stays busy until the replacement socket connects or reports another failure', async () => {
  await update({ connected: true, liveConnected: false, syncStatus: 'reconnecting', syncError: 'Socket closed',
    retryConnection: async () => { useAppStore.setState({ syncStatus: 'syncing', syncError: null }) } })
  await mount()
  await act(async () => button().props.onPress())
  assert.equal(button().props.accessibilityState.busy, true)
  await update({ syncStatus: 'reconnecting', syncError: 'Socket still offline' })
  assert.equal(button().props.disabled, false)
  await act(async () => button().props.onPress())
  assert.equal(button().props.disabled, true)
  await update({ syncStatus: 'live', syncError: null, liveConnected: true })
  assert.equal(buttons().length, 0)
})
