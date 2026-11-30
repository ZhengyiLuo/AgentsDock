// Test-only synthetic cache data. Never imports a production app container.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUNDLE_ID } from './ios-duo-smoke.mjs'

const script = fileURLToPath(import.meta.url)
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
export const OFFLINE_CONTRACT_PATHS = ['mobile-react/src/storage/cache.ts', 'mobile-react/src/lib/history.ts', 'mobile-react/src/lib/server-profiles.ts']
const sha256 = value => createHash('sha256').update(value).digest('hex')

export function offlineCacheContract(source, sources, packageJSON, expectedSources) {
  assert.match(source, /^[0-9a-f]{40}$/)
  assert.equal(source.length, 40)
  assert.equal(packageJSON.dependencies?.['@react-native-async-storage/async-storage'], '2.2.0')
  const files = {}
  for (const name of OFFLINE_CONTRACT_PATHS) {
    assert.equal(sha256(sources[name]), sha256(expectedSources[name]), `Unreviewed offline-cache schema: ${name}`)
    files[name] = sha256(sources[name])
  }
  assert.match(sources[OFFLINE_CONTRACT_PATHS[1]].toString(), /export const SNAPSHOT_CACHE_VERSION = 5\b/)
  assert.match(sources[OFFLINE_CONTRACT_PATHS[2]].toString(), /PROFILE_SETTINGS_SCHEMA_VERSION = 2 as const/)
  return { source, storage: 'AsyncStorage-2.2.0-iOS', snapshotVersion: 5, profileVersion: 2, files }
}

export function fixtureRows(owned, endpoint) {
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/)
  assert.ok(Number(new URL(endpoint).port) <= 65535)
  const id = `duo-offline-${owned.runID}-${owned.runAttempt}`
  const namespace = encodeURIComponent(`profile:${id}`)
  const timestamp = '2026-01-01T12:00:00.000Z'
  const sessions = ['codex', 'claude'].map((backend, index) => ({
    id: `duo-offline-${backend}`, title: `OFFLINE QA — ${backend === 'codex' ? 'Codex' : 'Claude'} layout`,
    backend, folder: 'OFFLINE QA', created_at: timestamp, updated_at: timestamp, sort_order: index,
  }))
  const rows = {
    'agentsdock.react.settings.v2': JSON.stringify({ schemaVersion: 2, activeProfileId: id, fontScale: 1,
      profiles: [{ id, name: 'OFFLINE QA — synthetic cache', serverURL: endpoint, serverConfigured: true,
        serverIdentity: null, credentialVersion: 1, createdAt: timestamp, updatedAt: timestamp }] }),
    'agentsdock.react.snapshot-cache-generation': '5',
    [`agentsdock.react.sessions.${namespace}`]: JSON.stringify(sessions),
    [`agentsdock.react.workspace.${namespace}`]: JSON.stringify({ selectedSessionId: sessions[0].id,
      folderOrder: ['OFFLINE QA'], collapsedFolders: [], drafts: {} }),
    [`agentsdock.react.recent.${namespace}`]: JSON.stringify(sessions.map(session => session.id)),
  }
  for (const session of sessions) {
    const events = []
    const addTurn = (prompt, result) => {
      const seq = events.length + 1
      const base = { session_id: session.id, ts: timestamp, run_id: `${session.id}-run-${seq}` }
      events.push(
        { ...base, id: `${session.id}-${seq}`, seq, type: 'turn_started', prompt },
        { ...base, id: `${session.id}-${seq + 1}`, seq: seq + 1, type: 'turn_finished', result_text: result },
      )
    }
    // Short rows allow the installed-app test to recycle both types of cell
    // before returning to the long paragraphs in the same cached conversation.
    if (session.backend === 'codex') {
      for (let turn = 1; turn <= 38; turn++) addTurn(`Cached request ${turn}.`, `Cached answer ${turn}.`)
    }
    addTurn(
      'Synthetic offline layout fixture. Keep the complete final word visible after rotation. Use the full paragraph width while the chat changes size. Even when the sidebar opens, the final words stay visible here: orchard zebra.',
      `This cached reply contains no provider output. Selected chat: ${session.backend}. This synthetic reply spans several lines in the chat pane, including after the sidebar changes width. The reply ends with maple garden.`,
    )
    rows[`agentsdock.react.snapshot.${namespace}.${session.id}`] = JSON.stringify({
      cacheVersion: 5, session, events, queuedTurns: [], files: [], filesTotal: 0,
      hasMore: false, total: events.length, latestSeq: events.length, cachedAt: Date.parse(timestamp),
    })
  }
  return rows
}

export function assertFreshCache(manifest, readValue) {
  const allowed = new Set(['agentsdock.react.settings.v2', 'agentsdock.react.snapshot-cache-generation',
    'agentsdock.react.workspace.profile%3Adefault-profile'])
  assert.ok(manifest && typeof manifest === 'object' && !Array.isArray(manifest))
  assert.ok(Object.keys(manifest).every(key => allowed.has(key)), 'Refusing to overwrite an existing user cache or credential row')
  if (manifest['agentsdock.react.snapshot-cache-generation'] !== undefined) {
    assert.equal(readValue('agentsdock.react.snapshot-cache-generation'), '5')
  }
  if (manifest['agentsdock.react.settings.v2'] !== undefined) {
    const settings = JSON.parse(readValue('agentsdock.react.settings.v2'))
    assert.equal(settings.schemaVersion, 2)
    assert.equal(settings.activeProfileId, 'default-profile')
    assert.equal(settings.profiles?.length, 1)
    const profile = settings.profiles[0]
    assert.equal(profile.id, 'default-profile')
    assert.equal(profile.name, '127.0.0.1:7850')
    assert.equal(profile.serverURL, 'http://127.0.0.1:7850')
    assert.equal(profile.serverConfigured, false)
    assert.equal(profile.serverIdentity, null)
    assert.equal(profile.credentialVersion, 1)
    assert.ok(Object.keys(profile).every(key => ['id', 'name', 'serverURL', 'serverConfigured', 'serverIdentity',
      'credentialVersion', 'createdAt', 'updatedAt'].includes(key)))
  }
  if (manifest['agentsdock.react.workspace.profile%3Adefault-profile'] !== undefined) {
    const workspace = JSON.parse(readValue('agentsdock.react.workspace.profile%3Adefault-profile'))
    assert.ok(workspace.selectedSessionId == null || workspace.selectedSessionId === '__agentsdock_welcome__')
    assert.deepEqual(workspace.folderOrder ?? [], [])
    assert.deepEqual(workspace.collapsedFolders ?? [], [])
    for (const name of ['drafts', 'chatReferencesBySession', 'teamReferencesBySession']) {
      assert.equal(Object.keys(workspace[name] ?? {}).length, 0, 'Refusing a previously edited workspace')
    }
  }
}

export function assertOwnedContainer(container, owned) {
  assert.match(owned.udid, UUID)
  const normalized = path.resolve(container)
  const components = normalized.split(path.sep)
  const index = components.indexOf('Devices')
  assert.ok(index >= 0)
  assert.equal(components[index + 1].toLowerCase(), owned.udid.toLowerCase())
  assert.deepEqual(components.slice(index + 2, -1), ['data', 'Containers', 'Data', 'Application'])
  assert.match(components.at(-1), UUID)
  return normalized
}

export function seedOfflineCache({ container, owned, contract, endpoint }) {
  assert.equal(contract.source, owned.source)
  assert.equal(contract.storage, 'AsyncStorage-2.2.0-iOS')
  assert.equal(contract.snapshotVersion, 5)
  assert.equal(contract.profileVersion, 2)
  const root = assertOwnedContainer(container, owned)
  assert.equal(realpathSync(root), root, 'Data container must not be a symlink')
  const directory = path.join(root, 'Library/Application Support', BUNDLE_ID, 'RCTAsyncLocalStorage_V1')
  for (const relative of ['Library', 'Library/Application Support', `Library/Application Support/${BUNDLE_ID}`, `Library/Application Support/${BUNDLE_ID}/RCTAsyncLocalStorage_V1`]) {
    const current = path.join(root, relative)
    if (existsSync(current)) assert.ok(lstatSync(current).isDirectory() && !lstatSync(current).isSymbolicLink())
    else mkdirSync(current)
  }
  const readFile = file => {
    assert.ok(!lstatSync(file).isSymbolicLink() && lstatSync(file).isFile())
    assert.ok(lstatSync(file).size <= 64 * 1024)
    return readFileSync(file, 'utf8')
  }
  const manifestPath = path.join(directory, 'manifest.json')
  const manifest = existsSync(manifestPath) ? JSON.parse(readFile(manifestPath)) : {}
  const readValue = key => {
    const value = manifest[key]
    assert.ok(typeof value === 'string' || value === null)
    return value === null ? readFile(path.join(directory, createHash('md5').update(key).digest('hex'))) : value
  }
  assertFreshCache(manifest, readValue)
  const rows = fixtureRows(owned, endpoint)
  for (const [key, value] of Object.entries(rows)) {
    if (value.length <= 1024) manifest[key] = value
    else {
      const file = path.join(directory, createHash('md5').update(key).digest('hex'))
      writeFileSync(file, value, { flag: 'wx', mode: 0o600 })
      manifest[key] = null
    }
  }
  const pending = path.join(directory, 'manifest.offline-qa-pending.json')
  writeFileSync(pending, JSON.stringify(manifest), { flag: 'wx', mode: 0o600 })
  renameSync(pending, manifestPath)
  return { schemaVersion: 1, label: 'synthetic-offline-layout-only', source: owned.source,
    target: owned.target, runtime: owned.runtime, runtimeVersion: owned.runtimeVersion, runtimeBuild: owned.runtimeBuild,
    runID: owned.runID, runAttempt: owned.runAttempt, udid: owned.udid,
    fixtureSHA256: sha256(JSON.stringify(rows)), keysWritten: Object.keys(rows).length,
    sessions: ['duo-offline-codex', 'duo-offline-claude'], credentialsWritten: false,
    providerTurns: 0, realServerAuthentication: 'not-tested', contract }
}

export function offlineResponse(request, response) {
  request.resume()
  response.writeHead(503, { 'Content-Type': 'application/json', Connection: 'close', 'Cache-Control': 'no-store' })
  response.end('{"ok":false,"error":"Synthetic offline native-layout fixture"}')
}

export async function startOfflineResponder({ owned, directory, wait, write }) {
  for (const file of ['offline-server-lease.json', 'offline-server-process.json', 'offline-server-ready.json']) {
    assert.equal(existsSync(path.join(directory, file)), false, 'Never replace a previous owned responder lease')
  }
  const nonce = randomBytes(24).toString('hex')
  const lease = { schemaVersion: 1, ...owned, nonce, parentPID: process.pid, script,
    expiresAt: Date.now() + 15 * 60_000 }
  write('offline-server-lease.json', lease)
  const child = spawn(process.execPath, [script, '--serve', directory, nonce], { stdio: 'ignore' })
  child.on('error', () => {})
  write('offline-server-process.json', { ...lease, pid: child.pid ?? null })
  const ready = path.join(directory, 'offline-server-ready.json')
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (existsSync(ready)) {
      const receipt = JSON.parse(readFileSync(ready, 'utf8'))
      assert.equal(receipt.nonce, nonce)
      assert.equal(receipt.pid, child.pid)
      assert.match(receipt.endpoint, /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/)
      return receipt
    }
    if (child.exitCode !== null) throw new Error('Owned offline responder exited before readiness')
    await wait(100)
  }
  child.kill('SIGKILL')
  throw new Error('Owned offline responder did not become ready')
}

export function cleanupOfflineResponder({ directory, owned, run, kill = process.kill }) {
  const file = path.join(directory, 'offline-server-process.json')
  if (!existsSync(file)) return { status: 'not_started' }
  const receipt = JSON.parse(readFileSync(file, 'utf8'))
  for (const key of ['runID', 'runAttempt', 'source', 'infrastructureSource', 'udid', 'name']) assert.equal(receipt[key], owned[key])
  assert.equal(receipt.script, script)
  assert.match(receipt.nonce, /^[0-9a-f]{48}$/)
  assert.ok(Number.isSafeInteger(receipt.pid) && receipt.pid > 1)
  const absent = () => { try { kill(receipt.pid, 0); return false } catch (error) { if (error.code === 'ESRCH') return true; throw error } }
  if (absent()) return { status: 'already_stopped' }
  let command
  try { command = run('/bin/ps', ['-p', String(receipt.pid), '-o', 'command='], 5_000).trim() }
  catch (error) { if (absent()) return { status: 'already_stopped' }; throw error }
  if (!command) return { status: 'already_stopped' }
  assert.ok(command.includes(`${script} --serve ${directory} ${receipt.nonce}`), 'Refusing to stop a reused/unowned PID')
  try { kill(receipt.pid, 'SIGKILL') }
  catch (error) { if (error.code === 'ESRCH') return { status: 'already_stopped' }; throw error }
  return { status: 'stopped', pid: receipt.pid }
}

async function serve(directory, nonce) {
  assert.equal(process.platform, 'darwin')
  assert.equal(process.env.GITHUB_ACTIONS, 'true')
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(process.env.GITHUB_REPOSITORY, 'ZhengyiLuo/AgentsDock')
  assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch')
  assert.equal(realpathSync(directory), path.join(realpathSync(process.env.RUNNER_TEMP), 'agentsdock-ios-artifact-native-qa'))
  const lease = JSON.parse(readFileSync(path.join(directory, 'offline-server-lease.json'), 'utf8'))
  assert.equal(lease.nonce, nonce)
  assert.equal(lease.runID, process.env.GITHUB_RUN_ID)
  assert.equal(lease.runAttempt, process.env.GITHUB_RUN_ATTEMPT)
  assert.equal(lease.source, process.env.ARTIFACT_SOURCE_SHA)
  assert.equal(lease.infrastructureSource, process.env.SOURCE_SHA)
  assert.equal(process.env.SOURCE_SHA, process.env.GITHUB_SHA)
  assert.equal(lease.parentPID, process.ppid)
  assert.ok(lease.expiresAt > Date.now() && lease.expiresAt <= Date.now() + 15 * 60_000)
  const server = createServer((request, response) => {
    appendFileSync(path.join(directory, 'offline-http-audit.jsonl'), JSON.stringify({
      method: String(request.method).slice(0, 16), path: String(request.url).split('?')[0].slice(0, 128),
      status: 503, at: new Date().toISOString(),
    }) + '\n', { mode: 0o600 })
    offlineResponse(request, response)
  })
  server.requestTimeout = 5000
  server.headersTimeout = 5000
  server.maxHeadersCount = 16
  server.maxRequestsPerSocket = 1
  server.listen(0, '127.0.0.1', () => {
    const pending = path.join(directory, 'offline-server-ready-pending.json')
    writeFileSync(pending, JSON.stringify({ nonce, pid: process.pid,
      endpoint: `http://127.0.0.1:${server.address().port}` }), { flag: 'wx', mode: 0o600 })
    renameSync(pending, path.join(directory, 'offline-server-ready.json'))
  })
  setInterval(() => {
    try { process.kill(lease.parentPID, 0) } catch { process.exit(0) }
    if (Date.now() >= lease.expiresAt) process.exit(0)
  }, 1000)
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  assert.equal(process.argv.length, 5)
  assert.equal(process.argv[2], '--serve')
  serve(process.argv[3], process.argv[4]).catch(() => { process.exitCode = 1 })
}
