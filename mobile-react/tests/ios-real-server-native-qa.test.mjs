import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { hostedContext, NATIVE_QA_TARGETS } from '../scripts/ios-artifact-native-qa.mjs'
import { cleanupRealServerFixture, createPrivateCommandSink, runRealServerNativeQA,
  sanitizeNativeObservations, selectAuthAttachments } from '../scripts/ios-real-server-native-qa.mjs'

const SOURCE = '80893ce23716b9a196f1905742c3d5afa096d8ae'
const TOKEN = 'EPHEMERAL_QA_TOKEN_NEVER_PUBLISH_0123456789'
const UUID = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'
const FACTS_ID = '11111111-2222-3333-4444-555555555555'
const PNG_ID = '66666666-7777-8888-9999-AAAAAAAAAAAA'
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
const TEST_ID = 'DuoInstalledAppTests/testRealServerAddAuthenticationRetryAndPersistence()'
const stage = 'real-server-reopened-persistence'

function fixture(t) {
  const temp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'real-server-native-unit-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const env = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', GITHUB_REPOSITORY: 'ZhengyiLuo/AgentsDock',
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ID: '12345', GITHUB_RUN_ATTEMPT: '1',
    SOURCE_SHA: 'a'.repeat(40), GITHUB_SHA: 'a'.repeat(40), ARTIFACT_SOURCE_SHA: SOURCE,
    ARTIFACT_DEVICE_TARGET: 'phone', ARTIFACT_SUITE: 'server-setup', RUNNER_TEMP: temp, GITHUB_WORKSPACE: path.join(temp, 'repo'),
    HOME: os.homedir(), PATH: process.env.PATH, GH_TOKEN: 'unrelated-secret', OPENAI_API_KEY: 'unrelated-secret' }
  const context = hostedContext(env)
  const target = NATIVE_QA_TARGETS.phone
  const owned = { schemaVersion: 1, ...context, udid: UUID, deviceType: target.deviceType, runtime: target.runtime }
  const directory = path.join(temp, 'agentsdock-ios-artifact-native-qa')
  const privateDirectory = path.join(temp, 'agentsdock-real-setup/phone/private')
  const products = path.join(temp, 'agentsdock-ios-ui-runner/DerivedData/Build/Products')
  const configureScript = path.join(env.GITHUB_WORKSPACE, 'mobile-react/tests/installed-app-qa/configure_run.py')
  const fixtureScript = path.join(env.GITHUB_WORKSPACE, 'mobile-react/scripts/ios-real-server-fixture.py')
  for (const file of [configureScript, fixtureScript]) { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, '') }
  mkdirSync(directory); mkdirSync(products, { recursive: true })
  writeFileSync(path.join(directory, 'owned-device.json'), JSON.stringify(owned))
  const xctestrun = path.join(products, 'runner.xctestrun')
  writeFileSync(xctestrun, 'uncredentialed original')
  const facts = { appBundleID: 'com.zhengyiluo.ZenithDock', sourceCommitExpected: SOURCE,
    deviceTargetFromOperator: 'phone', phase: 'real-server', providerTurns: 0,
    rawNativeResultContainsEphemeralAuth: true, serverConnectionActionsInvokedByTest: 4,
    profileSavesInvoked: 2, realServerSetupUICompleted: true,
    observations: [{ stage: `${stage}-snapshot`, screenshotSuppressedForTypedCredential: false,
      appFrame: { x: 0, y: 0, width: 402, height: 874 }, keyboardFrames: [] }] }
  const manifest = [{ testIdentifier: TEST_ID, attachments: [
    { deviceId: UUID, deviceName: owned.name, isAssociatedWithFailure: false,
      exportedFileName: `${FACTS_ID}.json`, suggestedHumanReadableName: `duo-ui-observations_0_${FACTS_ID}.json` },
    { deviceId: UUID, deviceName: owned.name, isAssociatedWithFailure: false,
      exportedFileName: `${PNG_ID}.png`, suggestedHumanReadableName: `${stage}_0_${PNG_ID}.png` },
    { deviceId: UUID, deviceName: owned.name, isAssociatedWithFailure: true,
      exportedFileName: 'automatic.png', suggestedHumanReadableName: 'Automatic failure screenshot.png' },
    { deviceId: UUID, deviceName: owned.name, isAssociatedWithFailure: false,
      exportedFileName: 'recording.mp4', suggestedHumanReadableName: 'Screen Recording.mp4' },
  ] }]
  const calls = []
  const options = { nativeFails: false, secretObservation: false, fakeScreenshot: false }
  const spawn = (executable, args, settings) => {
    calls.push({ executable, args, settings })
    assert.equal(settings.env.GH_TOKEN, undefined)
    assert.equal(settings.env.OPENAI_API_KEY, undefined)
    let stdout = '', stderr = '', status = 0
    if (args[0] === fixtureScript && args[1] === 'start') {
      mkdirSync(privateDirectory, { recursive: true, mode: 0o700 })
      writeFileSync(path.join(privateDirectory, 'fixture-token'), TOKEN, { mode: 0o600 })
      writeFileSync(path.join(privateDirectory, 'http-audit.jsonl'), JSON.stringify({ kind: 'http', path: '/api/health',
        preflight: false, blocked: false, status: 200, responseIdentityMatches: true,
        zenithDockTokenPresent: true, unknownContent: TOKEN }))
      writeFileSync(path.join(privateDirectory, 'fixture-receipt.json'), JSON.stringify({ ...owned, ready: true }), { mode: 0o600 })
      stdout = JSON.stringify({ ready: true })
    } else if (args[0] === configureScript) {
      assert.equal(path.dirname(args[2]), privateDirectory)
      writeFileSync(args[2], TOKEN, { mode: 0o600 })
      stdout = args[2]
    } else if (executable === 'xcodebuild') {
      assert.ok(args.includes('-only-testing:DuoInstalledAppTests/DuoInstalledAppTests/testRealServerAddAuthenticationRetryAndPersistence'))
      assert.equal(path.dirname(args[args.indexOf('-resultBundlePath') + 1]), privateDirectory)
      assert.equal(args[args.indexOf('-destination') + 1], `platform=iOS Simulator,id=${UUID}`)
      assert.ok(settings.timeout <= 480_000)
      stdout = `Recorded typeText ${TOKEN}`
      stderr = `Native assertion value ${TOKEN}`
      status = options.nativeFails ? 65 : 0
    } else if (args[0] === 'xcresulttool' && args.includes('summary')) {
      stdout = JSON.stringify({ totalTestCount: 1, passedTests: options.nativeFails ? 0 : 1,
        failedTests: options.nativeFails ? 1 : 0, skippedTests: 0, failureMessages: [TOKEN],
        testFailures: [{failureText: 'Real server test did not return the expected identity ' + TOKEN}] })
    } else if (args[0] === 'xcresulttool' && args.includes('attachments')) {
      const output = args[args.indexOf('--output-path') + 1]
      assert.equal(path.dirname(output), privateDirectory)
      mkdirSync(output)
      writeFileSync(path.join(output, 'manifest.json'), JSON.stringify(manifest))
      writeFileSync(path.join(output, `${FACTS_ID}.json`), JSON.stringify({ ...facts, ...(options.secretObservation ? { leaked: TOKEN } : {}) }))
      writeFileSync(path.join(output, `${PNG_ID}.png`), options.fakeScreenshot ? Buffer.concat([PNG, Buffer.from(TOKEN)]) : PNG)
      writeFileSync(path.join(output, 'automatic.png'), TOKEN)
      writeFileSync(path.join(output, 'recording.mp4'), TOKEN)
    } else if (args[0] === fixtureScript && args[1] === 'verify-audit') {
      stdout = JSON.stringify({ verified: true, ...context, udid: UUID, serverVersion: '1.0.12-beta.3',
        serverSourceTree: '536d2f91c0e2c21dd384ec07ec31bfe5c2b3d5d1', emptySessions: true, emptyJobs: true,
        credentialsIncluded: false, providerExecutionEnabled: false, nativeHealthTokenHeaderPresent: true,
        nativeHTTPCounts: { 'GET /api/health 200': 5, 'GET /api/health 401': 1 } })
    } else if (args[0] === fixtureScript && args[1] === 'stop') {
      const receipt = path.join(privateDirectory, 'fixture-receipt.json')
      writeFileSync(receipt, JSON.stringify({ ...JSON.parse(readFileSync(receipt)), stopped: true }))
      stdout = '{"status":"stopped"}'
    } else assert.fail('Unexpected command in private phase')
    if (typeof settings.stdio[1] === 'number') {
      writeSync(settings.stdio[1], stdout); writeSync(settings.stdio[2], stderr)
      return { status, stdout: null, stderr: null }
    }
    return { status, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr) }
  }
  return { env, context, owned, directory, privateDirectory, xctestrun, configureScript, fixtureScript,
    facts, manifest, calls, options, spawn }
}

function publicFiles(directory) {
  const names = []
  const visit = root => { for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name)
    if (entry.isDirectory()) visit(full)
    else names.push(full)
  } }
  visit(directory)
  return names
}

test('private command failures never return exception text, raw output, argv or secret environment', t => {
  const value = fixture(t)
  mkdirSync(value.privateDirectory, { recursive: true, mode: 0o700 })
  const sink = createPrivateCommandSink({ privateDirectory: value.privateDirectory, env: value.env,
    spawn: (_command, _args, settings) => {
      writeSync(settings.stdio[1], TOKEN); writeSync(settings.stdio[2], TOKEN)
      return { status: null, error: Object.assign(new Error(TOKEN), { code: 'ETIMEDOUT' }) }
    } })
  const result = sink.run('native-test', 'xcodebuild', [TOKEN], 1000)
  assert.equal(result.ok, false)
  assert.equal(result.entry.reason, 'timeout')
  assert.ok(!JSON.stringify(sink.diagnostics).includes(TOKEN))
  assert.equal(statSync(result.stdout).mode & 0o777, 0o600)
  assert.equal(readFileSync(result.stdout, 'utf8'), TOKEN)
})

test('private phase runs only exact native method and exports allowlisted token-blank images plus sanitized facts', t => {
  const value = fixture(t)
  const report = runRealServerNativeQA(value)
  assert.equal(report.status, 'passed')
  assert.equal(report.nativeUIAcceptance, 'real-server-setup-passed')
  assert.equal(report.fixtureCleanup, 'stopped')
  assert.deepEqual(report.screenshots, [`${stage}.png`])
  for (const file of publicFiles(value.directory)) assert.ok(!readFileSync(file).includes(Buffer.from(TOKEN)), path.basename(file))
  assert.ok(!JSON.stringify(report).includes(TOKEN))
  assert.ok(readFileSync(path.join(value.privateDirectory, 'real-server.xctestrun'), 'utf8').includes(TOKEN))
  assert.ok(existsSync(path.join(value.privateDirectory, 'attachments/recording.mp4')))
  assert.equal(existsSync(path.join(value.directory, 'real-server/recording.mp4')), false)
  assert.equal(cleanupRealServerFixture(value).status, 'already_stopped')
})

test('native failure keeps raw error details private and still cleans fixture', t => {
  const value = fixture(t); value.options.nativeFails = true
  const report = runRealServerNativeQA(value)
  assert.equal(report.status, 'failed')
  assert.equal(report.fixtureCleanup, 'stopped')
  assert.equal(report.commands.find(row => row.phase === 'native-test').exitCode, 65)
  assert.equal(report.nativeFailureCode, 'identity-not-visible')
  assert.deepEqual(report.partialHTTPAudit, { blockedRequests: 0,
    health: [{status: 200, tokenHeaderPresent: true, responseIdentityMatched: true}] })
  for (const file of publicFiles(value.directory)) assert.ok(!readFileSync(file).includes(Buffer.from(TOKEN)))
})

test('token in authored JSON or image data prevents exporting the offending attachment', t => {
  for (const key of ['secretObservation', 'fakeScreenshot']) {
    const value = fixture(t); value.options[key] = true
    const report = runRealServerNativeQA(value)
    assert.equal(report.status, 'failed')
    assert.equal(report.fixtureCleanup, 'stopped')
    for (const file of publicFiles(value.directory)) assert.ok(!readFileSync(file).includes(Buffer.from(TOKEN)))
  }
})

test('automatic, wrongly owned, traversal and failure-associated images cannot qualify as manual safe captures', t => {
  const value = fixture(t)
  assert.equal(selectAuthAttachments(value.manifest, value.owned).length, 2)
  for (const patch of [{ deviceId: '00000000-0000-0000-0000-000000000000' }, { deviceName: 'another device' },
    { exportedFileName: '../private-token.png' }, { isAssociatedWithFailure: true }]) {
    const changed = structuredClone(value.manifest); Object.assign(changed[0].attachments[1], patch)
    assert.throws(() => selectAuthAttachments(changed, value.owned))
  }
  const facts = { ...value.facts, observations: [{ stage: `${stage}-snapshot`, screenshotSuppressedForTypedCredential: true }] }
  assert.deepEqual(sanitizeNativeObservations(facts, value.context).screenshots, [])
  assert.throws(() => sanitizeNativeObservations({ ...value.facts, sourceCommitExpected: 'b'.repeat(40) }, value.context))
  assert.throws(() => sanitizeNativeObservations({ ...value.facts, observations: [{ stage: TOKEN }] }, value.context))
})

test('invalid provenance or a reused private directory fails before any auth process starts', t => {
  const value = fixture(t)
  assert.equal(runRealServerNativeQA({ ...value, env: { ...value.env, RUNNER_ENVIRONMENT: 'self-hosted' } }).status, 'failed')
  assert.equal(value.calls.length, 0)
  mkdirSync(value.privateDirectory, { recursive: true, mode: 0o700 })
  assert.equal(runRealServerNativeQA(value).status, 'failed')
  assert.equal(value.calls.length, 0)
})

test('real secure-input observations accept only redacted bounded counts', t => {
  const value = fixture(t)
  const row = { stage: 'real-server-launch-secure-input', expectedCharacterCount: 43,
    observedCharacterCount: 43, valueRedacted: true }
  const facts = { ...value.facts, observations: [row] }
  assert.equal(sanitizeNativeObservations(facts, value.context).observations[0].observedCharacterCount, 43)
  for (const change of [{ valueRedacted: false }, { observedCharacterCount: TOKEN },
    { expectedCharacterCount: 513 }, { expectedCharacterCount: -1 }]) {
    assert.throws(() => sanitizeNativeObservations({ ...facts, observations: [{ ...row, ...change }] }, value.context))
  }
})

test('phase budget expiration produces only a fixed diagnostic and cleanup retains its own bound', t => {
  const value = fixture(t)
  mkdirSync(value.privateDirectory, { recursive: true, mode: 0o700 })
  let elapsed = 0, calls = 0
  const sink = createPrivateCommandSink({ privateDirectory: value.privateDirectory, env: value.env,
    now: () => elapsed, budget: 10, spawn: () => { calls += 1; return { status: 0 } } })
  elapsed = 11
  assert.equal(sink.run('native-test', 'xcodebuild', [], 100).entry.reason, 'phase_deadline')
  assert.equal(calls, 0)
  assert.equal(sink.run('fixture-stop', 'python3', [], 15_000, true).ok, true)
  assert.equal(calls, 1)
})
