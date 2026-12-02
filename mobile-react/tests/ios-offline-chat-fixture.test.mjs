import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertFreshCache, assertOwnedContainer, cleanupOfflineResponder, fixtureRows,
  OFFLINE_CONTRACT_PATHS, offlineCacheContract, offlineResponse, seedOfflineCache } from '../scripts/ios-offline-chat-fixture.mjs'
import { sourceBlob } from '../scripts/ios-qa-artifact.mjs'

const source = 'a'.repeat(40)
const owned = { runID: '123', runAttempt: '1', source, infrastructureSource: 'b'.repeat(40),
  name: 'AgentsDock-Duo-Artifact-QA-123-1', udid: '12345678-1234-1234-1234-123456789ABC' }
const repository = fileURLToPath(new URL('../../', import.meta.url))
const sources = Object.fromEntries(OFFLINE_CONTRACT_PATHS.map(name => [name, readFileSync(path.join(repository, name))]))
const packageJSON = { dependencies: { '@react-native-async-storage/async-storage': '2.2.0' } }
const contract = offlineCacheContract(source, sources, packageJSON, sources)
const endpoint = 'http://127.0.0.1:32199'

test('offline cache schema is bound to verified source blobs and reviewed storage implementation', () => {
  assert.equal(contract.snapshotVersion, 5)
  assert.equal(contract.profileVersion, 2)
  assert.throws(() => offlineCacheContract(source, { ...sources, [OFFLINE_CONTRACT_PATHS[0]]: Buffer.from('new format') }, packageJSON, sources))
  assert.throws(() => offlineCacheContract(source, sources, { dependencies: { '@react-native-async-storage/async-storage': '3.0.0' } }, sources))
  const bytes = Buffer.from('reviewed source')
  const blob = { type: 'file', path: 'mobile-react/app.json', encoding: 'base64', content: bytes.toString('base64'),
    sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') }
  assert.deepEqual(sourceBlob(blob, blob.path), bytes)
  assert.throws(() => sourceBlob({ ...blob, content: Buffer.from('different bytes').toString('base64') }, blob.path))
  assert.throws(() => sourceBlob(blob, 'other-file'))
})

test('synthetic fixture is small, offline-labelled, credential-free and contains both production provider layouts', () => {
  const rows = fixtureRows(owned, endpoint)
  assert.ok(JSON.stringify(rows).length < 25_000)
  assert.equal(rows['agentsdock.react.snapshot-cache-generation'], '5')
  assert.ok(Object.keys(rows).every(key => !key.includes('token')))
  const settings = JSON.parse(rows['agentsdock.react.settings.v2'])
  assert.equal(settings.profiles[0].serverURL, endpoint)
  assert.equal(settings.profiles[0].serverConfigured, true)
  assert.equal(settings.profiles[0].serverIdentity, null)
  const snapshots = Object.entries(rows).filter(([key]) => key.startsWith('agentsdock.react.snapshot.')).map(([, value]) => JSON.parse(value))
  assert.deepEqual(snapshots.map(value => value.session.backend), ['codex', 'claude'])
  for (const snapshot of snapshots) {
    assert.match(snapshot.session.title, /^OFFLINE QA/)
    assert.equal(snapshot.cacheVersion, 5)
    assert.equal(snapshot.events.length, snapshot.session.backend === 'codex' ? 78 : 2)
    assert.equal(snapshot.total, snapshot.events.length)
    assert.deepEqual(snapshot.events.map(event => event.seq), Array.from({ length: snapshot.latestSeq }, (_, i) => i + 1))
    assert.ok(snapshot.events.every(event => event.session_id === snapshot.session.id))
    assert.deepEqual(snapshot.queuedTurns, [])
    assert.deepEqual(snapshot.files, [])
    assert.equal(snapshot.session.codex_thread_id, undefined)
    assert.equal(snapshot.session.claude_session_id, undefined)
  }
  for (const bad of ['https://example.com', 'http://localhost:32199', 'http://127.0.0.1:70000', `${endpoint}/health`]) {
    assert.throws(() => fixtureRows(owned, bad))
  }
})

test('the production timeline projects short recycling history followed by both wrapped messages', async () => {
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'offline-chat-projector-'))
  try {
    // Execute the actual pure production projector without installing mobile
    // dependencies or replacing its event-format behavior with a test mock.
    for (const name of ['timeline', 'format', 'math', 'imported-cross-chat-delivery', 'queue-admission']) {
      const source = readFileSync(path.join(repository, 'mobile-react/src/lib', `${name}.ts`), 'utf8')
      const javascript = stripTypeScriptTypes(source).replace(/from '(\.\/[^']+)'/g, "from '$1.mjs'")
      writeFileSync(path.join(temporary, `${name}.mjs`), javascript)
    }
    const { projectTimeline, rowText } = await import(pathToFileURL(path.join(temporary, 'timeline.mjs')).href)
    for (const [key, value] of Object.entries(fixtureRows(owned, endpoint))) {
      if (!key.startsWith('agentsdock.react.snapshot.')) continue
      const snapshot = JSON.parse(value)
      const projected = projectTimeline(snapshot.events, [])
      const messages = projected.filter(row => row.kind === 'message')
      assert.equal(messages.length, snapshot.events.length)
      assert.ok(messages.every((row, i) => row.role === (i % 2 ? 'assistant' : 'user')))
      if (snapshot.session.backend === 'codex') {
        assert.equal(rowText(messages[0]), 'Cached request 1.')
        assert.equal(rowText(messages.at(-3)), 'Cached answer 38.')
      }
      assert.equal(rowText(messages.at(-2)), 'Synthetic offline layout fixture. Keep the complete final word visible after rotation. Use the full paragraph width while the chat changes size. Even when the sidebar opens, the final words stay visible here: orchard zebra.')
      assert.equal(rowText(messages.at(-1)), `This cached reply contains no provider output. Selected chat: ${snapshot.session.backend}. This synthetic reply spans several lines in the chat pane, including after the sidebar changes width. The reply ends with maple garden.`)
      assert.ok(!projected.some(row => row.kind === 'trace' && row.active))
    }
  } finally { rmSync(temporary, { recursive: true }) }
})

const freshSettings = { schemaVersion: 2, activeProfileId: 'default-profile', profiles: [{ id: 'default-profile',
  name: '127.0.0.1:7850', serverURL: 'http://127.0.0.1:7850', serverConfigured: false,
  serverIdentity: null, credentialVersion: 1 }] }
test('seeding refuses populated profiles, credentials, chats and drafts rather than replacing user cache', () => {
  const original = { 'agentsdock.react.settings.v2': JSON.stringify(freshSettings),
    'agentsdock.react.snapshot-cache-generation': '5' }
  assertFreshCache(original, key => original[key])
  for (const key of ['agentsdock.react.sessions.old', 'agentsdock.react.snapshot.old.chat',
    'agentsdock.react.access-token.profile-fallback.default', 'unknown']) {
    const changed = { ...original, [key]: 'private' }
    assert.throws(() => assertFreshCache(changed, name => changed[name]))
  }
  for (const patch of [{ serverConfigured: true }, { name: 'Renamed' }, { serverIdentity: 'real-server' },
    { serverURL: 'https://server.example' }, { credentialVersion: 2 }, { accessToken: 'private' }]) {
    const changed = { ...original, 'agentsdock.react.settings.v2': JSON.stringify({ ...freshSettings,
      profiles: [{ ...freshSettings.profiles[0], ...patch }] }) }
    assert.throws(() => assertFreshCache(changed, key => changed[key]))
  }
  const drafts = { ...original, 'agentsdock.react.workspace.profile%3Adefault-profile': JSON.stringify({ drafts: { chat: 'unsent' } }) }
  assert.throws(() => assertFreshCache(drafts, key => drafts[key]))
})

test('real AsyncStorage file layout round-trips only in the owned stopped-app container', () => {
  // macOS TMPDIR commonly starts with /var, an alias for /private/var.
  // Canonicalize the test root while retaining the real container symlink guard.
  const temporary = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'offline-chat-cache-')))
  try {
    const container = path.join(temporary, 'Devices', owned.udid, 'data/Containers/Data/Application', 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE')
    mkdirSync(container, { recursive: true })
    const receipt = seedOfflineCache({ container, owned, contract, endpoint })
    assert.equal(receipt.realServerAuthentication, 'not-tested')
    assert.equal(receipt.credentialsWritten, false)
    const directory = path.join(container, 'Library/Application Support/com.zhengyiluo.ZenithDock/RCTAsyncLocalStorage_V1')
    const manifest = JSON.parse(readFileSync(path.join(directory, 'manifest.json'), 'utf8'))
    for (const [key, value] of Object.entries(fixtureRows(owned, endpoint))) {
      const actual = manifest[key] === null ? readFileSync(path.join(directory, createHash('md5').update(key).digest('hex')), 'utf8') : manifest[key]
      assert.equal(actual, value)
    }
    const before = readFileSync(path.join(directory, 'manifest.json'))
    assert.throws(() => seedOfflineCache({ container, owned, contract, endpoint }), /existing user cache/)
    assert.deepEqual(readFileSync(path.join(directory, 'manifest.json')), before)
    assert.throws(() => seedOfflineCache({ container, owned, contract: { ...contract, source: 'c'.repeat(40) }, endpoint }))
    assert.throws(() => assertOwnedContainer(container, { ...owned, udid: 'FFFFFFFF-BBBB-CCCC-DDDD-EEEEEEEEEEEE' }))
    const linked = path.join(temporary, 'linked')
    symlinkSync(container, linked)
    assert.throws(() => seedOfflineCache({ container: linked, owned, contract, endpoint }))
  } finally { rmSync(temporary, { recursive: true }) }
})

test('offline responder returns503 even for send-like paths and never processes the request body', () => {
  let resumed = false, status, headers, body
  offlineResponse({ method: 'POST', url: '/sessions/fixture/message', resume: () => { resumed = true } }, {
    writeHead: (code, value) => { status = code; headers = value }, end: value => { body = value },
  })
  assert.equal(resumed, true)
  assert.equal(status, 503)
  assert.equal(headers.Connection, 'close')
  assert.equal(JSON.parse(body).ok, false)
})

test('offline responder cleanup rejects stale ownership and reused PIDs and is idempotent after exit', () => {
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'offline-responder-'))
  try {
    const script = fileURLToPath(new URL('../scripts/ios-offline-chat-fixture.mjs', import.meta.url))
    const receipt = { ...owned, script, pid: 12345, nonce: 'c'.repeat(48) }
    writeFileSync(path.join(temporary, 'offline-server-process.json'), JSON.stringify(receipt))
    const signals = []
    const cleanup = (changes = {}) => cleanupOfflineResponder({ directory: temporary, owned,
      run: () => `${process.execPath} ${script} --serve ${temporary} ${receipt.nonce}`,
      kill: (pid, signal) => { signals.push([pid, signal]) }, ...changes })
    assert.equal(cleanup().status, 'stopped')
    assert.deepEqual(signals, [[12345, 0], [12345, 'SIGKILL']])
    assert.throws(() => cleanup({ owned: { ...owned, source: 'd'.repeat(40) } }))
    assert.throws(() => cleanup({ run: () => 'unrelated-process' }))
    assert.equal(cleanup({ kill: () => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }) },
      run: () => { throw new Error('must not inspect another process') } }).status, 'already_stopped')
    assert.equal(cleanup({ kill: (_pid, signal) => {
      if (signal === 'SIGKILL') throw Object.assign(new Error('exited during inspection'), { code: 'ESRCH' })
    } }).status, 'already_stopped')
  } finally { rmSync(temporary, { recursive: true }) }
})
