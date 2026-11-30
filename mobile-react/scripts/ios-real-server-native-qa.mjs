import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { hostedContext, validateOwnership } from './ios-artifact-native-qa.mjs'

const METHOD = 'testRealServerAddAuthenticationRetryAndPersistence'
const TEST_ID = `DuoInstalledAppTests/${METHOD}()`
const LABELS = new Set(['fixture-start', 'configure', 'native-test', 'native-summary', 'native-attachments', 'server-audit', 'fixture-stop'])
const STAGES = new Set(['starting', 'real-server-launch', 'real-server-valid-test', 'real-server-rejected-token',
  'real-server-stored-token-retry', 'real-server-reopened-persistence', 'real-server-completed'])
const SAFE_SCREENSHOTS = ['real-server-stored-token-retry', 'real-server-reopened-persistence', 'final-real-server-completed']
const UUID = '[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}'
const LIMIT = 2 * 1024 * 1024
const AUTH_BUDGET = 11 * 60_000

function secureDirectory(directory) {
  assert.equal(realpathSync(directory), directory)
  const info = lstatSync(directory)
  assert.ok(info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid())
  assert.equal(info.mode & 0o077, 0)
}

function boundedFile(file, root, maximum = LIMIT) {
  assert.equal(path.dirname(file), root)
  assert.equal(realpathSync(file), file)
  const info = lstatSync(file)
  assert.ok(info.isFile() && !info.isSymbolicLink() && info.size <= maximum)
  return readFileSync(file)
}

function noToken(bytes, token) {
  assert.ok(token.length >= 32 && !bytes.includes(Buffer.from(token)), 'Credential detected; private output withheld')
  return bytes
}

function privateEnvironment(env) {
  const keys = ['HOME', 'USER', 'LOGNAME', 'PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'DEVELOPER_DIR',
    'GITHUB_ACTIONS', 'RUNNER_ENVIRONMENT', 'GITHUB_REPOSITORY', 'GITHUB_EVENT_NAME',
    'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT', 'SOURCE_SHA', 'GITHUB_SHA', 'ARTIFACT_SOURCE_SHA',
    'ARTIFACT_DEVICE_TARGET', 'ARTIFACT_SUITE', 'RUNNER_TEMP', 'GITHUB_WORKSPACE']
  return Object.fromEntries(keys.filter(key => typeof env[key] === 'string').map(key => [key, env[key]]))
}

// This sink deliberately never uses the public command logger or error mapper.
// stdout/stderr go straight to private0600 files; only start's bounded output
// stays in memory until the fixture creates its fresh private directory.
export function createPrivateCommandSink({ privateDirectory, env, spawn = spawnSync, now = () => performance.now(), budget = AUTH_BUDGET }) {
  const started = now(), diagnostics = []
  let sequence = 0
  const run = (label, executable, args, timeout, cleanup = false) => {
    assert.ok(LABELS.has(label))
    const index = ++sequence
    const entry = { index, phase: label, outcome: 'failed' }
    diagnostics.push(entry)
    const remaining = cleanup ? timeout : Math.min(timeout, Math.floor(budget - (now() - started)))
    if (remaining <= 0) { entry.reason = 'phase_deadline'; return { ok: false, entry } }
    const stdout = path.join(privateDirectory, `command-${index}-stdout.log`)
    const stderr = path.join(privateDirectory, `command-${index}-stderr.log`)
    let out, err, result
    try {
      if (existsSync(privateDirectory)) {
        secureDirectory(privateDirectory)
        out = openSync(stdout, 'wx', 0o600)
        err = openSync(stderr, 'wx', 0o600)
      } else assert.equal(label, 'fixture-start')
      result = spawn(executable, args, { env: privateEnvironment(env), timeout: remaining,
        killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
        stdio: out == null ? ['ignore', 'pipe', 'pipe'] : ['ignore', out, err] })
      // Never interpolate result.error, stderr, arguments or environment.
      entry.exitCode = Number.isInteger(result.status) ? result.status : null
      entry.reason = result.error?.code === 'ETIMEDOUT' ? 'timeout'
        : result.error ? 'spawn_failed' : result.status === 0 ? 'none' : 'nonzero_exit'
      entry.outcome = result.status === 0 && !result.error ? 'passed' : 'failed'
      if (out == null && existsSync(privateDirectory)) {
        secureDirectory(privateDirectory)
        writeFileSync(stdout, result.stdout ?? Buffer.alloc(0), { flag: 'wx', mode: 0o600 })
        writeFileSync(stderr, result.stderr ?? Buffer.alloc(0), { flag: 'wx', mode: 0o600 })
      }
    } catch {
      entry.reason = 'private_command_failed'
    } finally {
      if (out != null) closeSync(out)
      if (err != null) closeSync(err)
    }
    return { ok: entry.outcome === 'passed', entry, stdout }
  }
  return { run, diagnostics }
}

function finiteRect(value) {
  assert.deepEqual(Object.keys(value).sort(), ['height', 'width', 'x', 'y'])
  for (const item of Object.values(value)) assert.ok(Number.isFinite(item) && Math.abs(item) <= 20000)
  assert.ok(value.width >= 0 && value.height >= 0)
  return { x: value.x, y: value.y, width: value.width, height: value.height }
}

function normalizedStage(value) {
  assert.equal(typeof value, 'string')
  const stage = value.replace(/^final-/, '').replace(/-snapshot$/, '').replace(/-keyboard-action$/, '')
    .replace(/-notification-permission$/, '').replace(/-secure-input$/, '')
  assert.ok(STAGES.has(stage))
  return stage
}

export function sanitizeNativeObservations(facts, context) {
  assert.equal(facts.appBundleID, 'com.zhengyiluo.ZenithDock')
  assert.equal(facts.sourceCommitExpected, context.source)
  assert.equal(facts.deviceTargetFromOperator, context.target)
  assert.equal(facts.phase, 'real-server')
  assert.equal(facts.providerTurns, 0)
  assert.equal(facts.rawNativeResultContainsEphemeralAuth, true)
  assert.ok(Number.isInteger(facts.serverConnectionActionsInvokedByTest) && facts.serverConnectionActionsInvokedByTest >= 0 && facts.serverConnectionActionsInvokedByTest <= 4)
  assert.ok(Number.isInteger(facts.profileSavesInvoked) && facts.profileSavesInvoked >= 0 && facts.profileSavesInvoked <= 2)
  assert.equal(typeof facts.realServerSetupUICompleted, 'boolean')
  assert.ok(Array.isArray(facts.observations) && facts.observations.length <= 200)
  const safe = [], screenshots = new Set()
  for (const row of facts.observations) {
    const stage = normalizedStage(row.stage)
    const value = { stage }
    for (const field of ['authenticationErrorVisible', 'saveDisabled', 'expectedServerIdentityVisible']) {
      if (Object.hasOwn(row, field)) { assert.equal(typeof row[field], 'boolean'); value[field] = row[field] }
    }
    if (row.responseCheck) {
      for (const key of ['resultExists', 'feedbackExists', 'expectedIdentityMatched', 'authenticationErrorMatched',
        'networkErrorMatched', 'upgradeRequiredMatched', 'serverTestHittable']) {
        assert.equal(typeof row.responseCheck[key], 'boolean')
        value[key] = row.responseCheck[key]
      }
    }
    if (row.testResultFrame) value.testResultFrame = finiteRect(row.testResultFrame)
    if (row.appFrame) value.appFrame = finiteRect(row.appFrame)
    if (row.keyboardFrames) {
      assert.ok(Array.isArray(row.keyboardFrames) && row.keyboardFrames.length <= 8)
      value.keyboardFrames = row.keyboardFrames.map(finiteRect)
    }
    if (row.requestedAction != null) {
      assert.ok(['Next', 'Done'].includes(row.requestedAction))
      assert.equal(typeof row.observedLabel, 'string')
      assert.equal(row.observedLabel.toLowerCase(), row.requestedAction.toLowerCase())
      value.keyboardAction = row.requestedAction
    }
    if (row.choice != null) { assert.equal(row.choice, 'dont-allow'); value.notificationPermission = 'denied' }
    if (row.stage.endsWith('-secure-input')) {
      assert.equal(row.valueRedacted, true)
      for (const field of ['expectedCharacterCount', 'observedCharacterCount']) {
        assert.ok(Number.isInteger(row[field]) && row[field] > 0 && row[field] <= 512)
        value[field] = row[field]
      }
      value.valueRedacted = true
    }
    if (row.screenshotSuppressedForTypedCredential != null) {
      assert.equal(typeof row.screenshotSuppressedForTypedCredential, 'boolean')
      value.screenshotSuppressedForTypedCredential = row.screenshotSuppressedForTypedCredential
      const label = row.stage.replace(/-snapshot$/, '')
      if (!row.screenshotSuppressedForTypedCredential && SAFE_SCREENSHOTS.includes(label)) screenshots.add(label)
    }
    safe.push(value)
  }
  return { observations: safe, screenshots: [...screenshots],
    completed: facts.realServerSetupUICompleted, testActions: facts.serverConnectionActionsInvokedByTest,
    profileSaves: facts.profileSavesInvoked, lastStage: safe.at(-1)?.stage ?? 'starting' }
}

export function selectAuthAttachments(manifest, owned) {
  assert.ok(Array.isArray(manifest) && manifest.length === 1)
  assert.equal(manifest[0].testIdentifier, TEST_ID)
  const attachments = manifest[0].attachments
  assert.ok(Array.isArray(attachments) && attachments.length <= 1000)
  const selected = []
  for (const item of attachments) {
    const name = item.suggestedHumanReadableName
    assert.equal(typeof name, 'string')
    const observation = new RegExp(`^duo-ui-observations_[0-9]+_${UUID}\\.json$`).test(name)
    const stage = SAFE_SCREENSHOTS.find(label => new RegExp(`^${label}_[0-9]+_${UUID}\\.png$`).test(name))
    if (!observation && !stage) continue // Never automatic screenshots, videos, events, logs.
    assert.equal(item.deviceId.toUpperCase(), owned.udid.toUpperCase())
    assert.equal(item.deviceName, owned.name)
    assert.equal(item.isAssociatedWithFailure, false)
    const extension = observation ? 'json' : 'png'
    assert.match(item.exportedFileName, new RegExp(`^${UUID}\\.${extension}$`))
    selected.push({ file: item.exportedFileName, kind: observation ? 'observations' : 'screenshot', stage })
  }
  assert.equal(selected.filter(item => item.kind === 'observations').length, 1)
  for (const label of SAFE_SCREENSHOTS) assert.ok(selected.filter(item => item.stage === label).length <= 1)
  return selected
}

function safeSummary(value) {
  const result = {}
  for (const key of ['totalTestCount', 'passedTests', 'failedTests', 'skippedTests']) {
    assert.ok(Number.isInteger(value[key]) && value[key] >= 0 && value[key] <= 1)
    result[key] = value[key]
  }
  return result
}

const NATIVE_FAILURES = new Map([
  ['Control is absent or cannot be tapped', 'control-unreachable'],
  ['Real server test did not return the expected identity', 'identity-not-visible'],
  ['Test result is clipped instead of revealed', 'result-clipped'],
  ['Connection result retained an error', 'success-retained-error'],
  ['Successful connection test did not enable Add', 'add-disabled'],
  ['Add did not finish and dismiss the editor', 'add-did-not-finish'],
  ['Rejected token did not show an authentication error', 'rejection-not-visible'],
  ['Failed authentication retained success or left Save enabled', 'rejection-left-save-enabled'],
  ['Server selector did not open management', 'selector-did-not-open'],
  ['Owned profile Edit did not open', 'edit-did-not-open'],
  ['Save did not return to server list', 'save-did-not-return'],
  ['Native control did not settle', 'unstable-control'],
])

function nativeFailureCode(summary) {
  const messages = Array.isArray(summary.testFailures) ? summary.testFailures : []
  for (const failure of messages) {
    if (typeof failure.failureText !== 'string') continue
    for (const [phrase, code] of NATIVE_FAILURES) if (failure.failureText.includes(phrase)) return code
  }
  return 'unclassified'
}

// Acceptance still requires the independent Python audit. For failed attempts
// retain only validated HTTP status codes and booleans, never paths or headers.
function partialHealthAudit(privateDirectory) {
  const file = path.join(privateDirectory, 'http-audit.jsonl')
  const rows = boundedFile(file, privateDirectory).toString('utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  assert.ok(rows.length <= 10000)
  const native = rows.filter(row => row.preflight === false)
  return { blockedRequests: native.filter(row => row.blocked === true).length,
    health: native.filter(row => row.kind === 'http' && row.path === '/api/health').slice(0, 32).map(row => {
      assert.ok(Number.isInteger(row.status) && row.status >= 100 && row.status <= 599)
      return { status: row.status, tokenHeaderPresent: row.zenithDockTokenPresent === true,
        responseIdentityMatched: typeof row.responseIdentityMatches === 'boolean' ? row.responseIdentityMatches : null }
    }) }
}

function safeServerAudit(value, context, owned) {
  assert.equal(value.verified, true)
  for (const key of ['source', 'infrastructureSource', 'target', 'runID', 'runAttempt']) assert.equal(value[key], context[key])
  assert.equal(value.udid, owned.udid)
  assert.equal(value.serverVersion, '1.0.12-beta.3')
  assert.equal(value.serverSourceTree, '536d2f91c0e2c21dd384ec07ec31bfe5c2b3d5d1')
  assert.equal(value.emptySessions, true)
  assert.equal(value.emptyJobs, true)
  assert.equal(value.credentialsIncluded, false)
  assert.equal(value.providerExecutionEnabled, false)
  assert.equal(value.nativeHealthTokenHeaderPresent, true)
  const counts = {}
  assert.ok(value.nativeHTTPCounts && Object.keys(value.nativeHTTPCounts).length <= 24)
  for (const [key, count] of Object.entries(value.nativeHTTPCounts)) {
    assert.match(key, /^GET \/api\/(?:health|sessions|jobs|runtime\/catalog|admin\/update|admin\/codex\/goals) [1-5][0-9]{2}$/)
    assert.ok(Number.isInteger(count) && count > 0 && count <= 10000)
    counts[key] = count
  }
  return { verified: true, serverVersion: value.serverVersion, nativeHTTPCounts: counts,
    emptySessions: true, emptyJobs: true, providerExecutionEnabled: false }
}

function pathsFor(env, context) {
  const temp = realpathSync(env.RUNNER_TEMP)
  const privateDirectory = path.join(temp, 'agentsdock-real-setup', context.target, 'private')
  if (existsSync(privateDirectory)) secureDirectory(privateDirectory)
  return { privateDirectory, receipt: path.join(privateDirectory, 'fixture-receipt.json'),
    token: path.join(privateDirectory, 'fixture-token') }
}

export function cleanupRealServerFixture({ owned, context, env = process.env, fixtureScript, spawn }) {
  try {
    assert.deepEqual(context, hostedContext(env))
    assert.equal(context.suite, 'server-setup')
    validateOwnership(owned, context)
    assert.equal(fixtureScript, path.join(realpathSync(env.GITHUB_WORKSPACE), 'mobile-react/scripts/ios-real-server-fixture.py'))
    assert.equal(realpathSync(fixtureScript), fixtureScript)
    const paths = pathsFor(env, context)
    if (!existsSync(paths.receipt)) return { status: 'not_started' }
    const receipt = JSON.parse(boundedFile(paths.receipt, paths.privateDirectory))
    for (const key of ['source', 'infrastructureSource', 'target', 'runID', 'runAttempt']) assert.equal(receipt[key], context[key])
    assert.equal(receipt.udid, owned.udid)
    if (receipt.stopped === true) return { status: 'already_stopped' }
    // A separate prefix avoids replacing the first invocation's private logs.
    const cleanupDirectory = mkdtempSync(path.join(paths.privateDirectory, 'cleanup-'))
    const cleanup = createPrivateCommandSink({ privateDirectory: cleanupDirectory, env, spawn })
    const result = cleanup.run('fixture-stop', 'python3', [fixtureScript, 'stop', '--owned-device',
      path.join(realpathSync(env.RUNNER_TEMP), 'agentsdock-ios-artifact-native-qa/owned-device.json')], 15_000, true)
    return { status: result.ok ? 'stopped' : 'failed', commands: cleanup.diagnostics }
  } catch { return { status: 'failed', reason: 'cleanup_contract_or_command_failed' } }
}

export function runRealServerNativeQA({ owned, context, directory, xctestrun, configureScript, fixtureScript,
  env = process.env, spawn = spawnSync, now }) {
  let report = { schemaVersion: 1, status: 'failed', credentialsIncluded: false }, stage = 'validation'
  let paths, sink, token, publicDirectory
  try {
    assert.deepEqual(context, hostedContext(env))
    assert.equal(context.suite, 'server-setup')
    validateOwnership(owned, context)
    const temp = realpathSync(env.RUNNER_TEMP), repo = realpathSync(env.GITHUB_WORKSPACE)
    assert.equal(directory, path.join(temp, 'agentsdock-ios-artifact-native-qa'))
    assert.equal(realpathSync(directory), directory)
    assert.equal(configureScript, path.join(repo, 'mobile-react/tests/installed-app-qa/configure_run.py'))
    assert.equal(fixtureScript, path.join(repo, 'mobile-react/scripts/ios-real-server-fixture.py'))
    assert.equal(realpathSync(configureScript), configureScript)
    assert.equal(realpathSync(fixtureScript), fixtureScript)
    assert.equal(path.dirname(xctestrun), path.join(temp, 'agentsdock-ios-ui-runner/DerivedData/Build/Products'))
    assert.equal(realpathSync(xctestrun), xctestrun)
    paths = pathsFor(env, context)
    assert.equal(existsSync(paths.privateDirectory), false, 'Only a fresh real-server fixture is allowed')
    publicDirectory = path.join(directory, 'real-server')
    mkdirSync(publicDirectory)
    report = { ...report, ...context, udid: owned.udid, nativeUIAcceptance: 'pending', foldAcceptance: 'not-tested' }
    sink = createPrivateCommandSink({ privateDirectory: paths.privateDirectory, env, spawn, now })
    const invoke = (label, executable, args, timeout) => {
      stage = label
      const result = sink.run(label, executable, args, timeout)
      assert.ok(result.ok)
      return result.stdout
    }
    const ownedFile = path.join(directory, 'owned-device.json')
    invoke('fixture-start', 'python3', [fixtureScript, 'start', '--owned-device', ownedFile], 70_000)
    secureDirectory(paths.privateDirectory)
    const tokenInfo = lstatSync(paths.token)
    assert.ok(tokenInfo.isFile() && !tokenInfo.isSymbolicLink() && (tokenInfo.mode & 0o777) === 0o600)
    token = boundedFile(paths.token, paths.privateDirectory, 512).toString('utf8')
    assert.match(token, /^[A-Za-z0-9_-]{32,128}$/)
    const pose = context.target.startsWith('duo') ? 'default-unverified' : 'not-applicable-standard-device'
    const configured = path.join(paths.privateDirectory, 'real-server.xctestrun')
    invoke('configure', 'python3', [configureScript, xctestrun, configured, '--pose', pose,
      '--source', context.source, '--target', context.target, '--phase', 'real-server',
      '--fixture-receipt', paths.receipt, '--fixture-token-file', paths.token], 30_000)
    const resultBundle = path.join(paths.privateDirectory, 'real-server.xcresult')
    stage = 'native-test'
    const native = sink.run('native-test', 'xcodebuild', ['test-without-building', '-xctestrun', configured,
      '-destination', `platform=iOS Simulator,id=${owned.udid}`, '-parallel-testing-enabled', 'NO',
      '-maximum-concurrent-test-simulator-destinations', '1', `-only-testing:DuoInstalledAppTests/DuoInstalledAppTests/${METHOD}`,
      '-resultBundlePath', resultBundle], 480_000)
    const summaryFile = invoke('native-summary', 'xcrun', ['xcresulttool', 'get', 'test-results', 'summary', '--path', resultBundle], 30_000)
    const summary = JSON.parse(boundedFile(summaryFile, paths.privateDirectory))
    report.testCounts = safeSummary(summary)
    if (report.testCounts.failedTests > 0) report.nativeFailureCode = nativeFailureCode(summary)
    const attachments = path.join(paths.privateDirectory, 'attachments')
    invoke('native-attachments', 'xcrun', ['xcresulttool', 'export', 'attachments', '--test-id', TEST_ID,
      '--path', resultBundle, '--output-path', attachments], 30_000)
    assert.equal(realpathSync(attachments), attachments)
    const selected = selectAuthAttachments(JSON.parse(boundedFile(path.join(attachments, 'manifest.json'), attachments)), owned)
    const observation = selected.find(item => item.kind === 'observations')
    const facts = JSON.parse(noToken(boundedFile(path.join(attachments, observation.file), attachments), token))
    report.native = sanitizeNativeObservations(facts, context)
    // Copy only authored, named PNGs whose corresponding observation attests
    // blank/absent secure input. Automatic XCTest attachments never qualify.
    report.screenshots = []
    for (const item of selected.filter(item => item.kind === 'screenshot' && report.native.screenshots.includes(item.stage))) {
      const bytes = noToken(boundedFile(path.join(attachments, item.file), attachments, 20 * 1024 * 1024), token)
      assert.ok(bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
      const name = `${item.stage}.png`
      writeFileSync(path.join(publicDirectory, name), bytes, { flag: 'wx' })
      report.screenshots.push(name)
    }
    const auditFile = invoke('server-audit', 'python3', [fixtureScript, 'verify-audit', '--owned-device', ownedFile], 15_000)
    report.server = safeServerAudit(JSON.parse(noToken(boundedFile(auditFile, paths.privateDirectory), token)), context, owned)
    stage = 'acceptance'
    assert.ok(native.ok && report.testCounts.totalTestCount === 1 && report.testCounts.passedTests === 1
      && report.testCounts.failedTests === 0 && report.testCounts.skippedTests === 0)
    assert.ok(report.native.completed && report.native.testActions === 4 && report.native.profileSaves === 2)
    report.status = 'passed'
    report.visualAcceptance = 'pending-review'
    report.nativeUIAcceptance = 'real-server-setup-passed'
  } catch {
    report.failure = { phase: stage, reason: 'private_phase_or_contract_failed' }
    if (paths) {
      try { report.partialHTTPAudit = partialHealthAudit(paths.privateDirectory) } catch { /* unavailable on early launch failure */ }
    }
    if (stage === 'fixture-start' && paths) {
      try {
        secureDirectory(paths.privateDirectory)
        const diagnostic = JSON.parse(boundedFile(path.join(paths.privateDirectory, 'startup-status.json'), paths.privateDirectory, 128))
        if (['launcher-exit-71', 'server-exited', 'health-deadline'].includes(diagnostic.reason)) {
          report.failure.reason = diagnostic.reason
        }
      } catch { /* The fixture may have failed before its child was started. */ }
    }
  } finally {
    if (sink && paths && existsSync(paths.receipt)) {
      const stopped = sink.run('fixture-stop', 'python3', [fixtureScript, 'stop', '--owned-device', path.join(directory, 'owned-device.json')], 15_000, true)
      report.fixtureCleanup = stopped.ok ? 'stopped' : 'failed'
      if (!stopped.ok) report.status = 'failed'
    }
    if (sink) report.commands = sink.diagnostics
    // Every string in this object comes from a fixed enum or validated schema.
    // Never append error.message, raw process output or XCTest failure text.
    if (publicDirectory) {
      try {
        const bytes = Buffer.from(JSON.stringify(report, null, 2) + '\n')
        if (token) noToken(bytes, token)
        writeFileSync(path.join(publicDirectory, 'receipt.json'), bytes, { flag: 'wx' })
      } catch { return { schemaVersion: 1, status: 'failed', reason: 'safe_export_failed', credentialsIncluded: false } }
    }
  }
  return report
}
