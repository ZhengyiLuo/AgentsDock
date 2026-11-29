import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const configure = path.join(projectRoot, 'tests/installed-app-qa/configure_run.py')
const source = 'a'.repeat(40)
const methods = {
  form: 'testUnsavedServerFormKeyboardRotationsAndDismissal',
  'offline-chat': 'testOfflineChatSidebarDraftAndResizing',
  'real-server': 'testRealServerAddAuthenticationRetryAndPersistence',
}

function fixture(t, targets = 1) {
  const parent = path.join(projectRoot, 'build')
  fs.mkdirSync(parent, { recursive: true })
  const root = fs.mkdtempSync(path.join(parent, 'installed-app-phase-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const input = path.join(root, 'generated.xctestrun')
  const output = path.join(root, 'phase.xctestrun')
  const contents = {
    TestConfigurations: [{ TestTargets: Array.from({ length: targets }, () => ({
      TestBundlePath: '__TESTROOT__/DuoInstalledAppTests-Runner.app/PlugIns/DuoInstalledAppTests.xctest',
      EnvironmentVariables: { PRESERVED_SETTING: 'yes' },
      OnlyTestIdentifiers: ['OldClass/oldMethod'],
      SkipTestIdentifiers: ['DuoInstalledAppTests'],
      ParallelizationEnabled: true,
    })) }],
  }
  const write = spawnSync('python3', ['-c',
    'import sys,json,plistlib; open(sys.argv[1],"wb").write(plistlib.dumps(json.load(sys.stdin)))', input],
  { input: JSON.stringify(contents), encoding: 'utf8' })
  assert.equal(write.status, 0, write.stderr)
  const invoke = (extra = [], destination = output) => spawnSync('python3', [configure, input, destination,
    '--pose', 'default-unverified', '--source', source, ...extra], { encoding: 'utf8' })
  const read = file => {
    const result = spawnSync('python3', ['-c',
      'import sys,json,plistlib; print(json.dumps(plistlib.load(open(sys.argv[1],"rb"))))', file],
    { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  return { root, input, output, contents, invoke, read }
}

for (const phase of ['form', 'offline-chat']) {
  test(`configured ${phase} selects exactly its native test without rebuilding the app`, t => {
    for (const device of ['duo', 'duo-27-1', 'phone', 'ipad']) {
      const f = fixture(t)
      const pose = device.startsWith('duo') ? 'default-unverified' : 'not-applicable-standard-device'
      const args = phase === 'form' ? [] : ['--phase', phase]
      if (device !== 'duo') args.push('--target', device, '--pose', pose)
      const result = f.invoke(args)
      assert.equal(result.status, 0, result.stderr)
      const target = f.read(f.output).TestConfigurations[0].TestTargets[0]
      assert.deepEqual(target.OnlyTestIdentifiers, [`DuoInstalledAppTests/${methods[phase]}`])
      assert.equal(target.SkipTestIdentifiers, undefined)
      assert.equal(target.ParallelizationEnabled, false)
      assert.deepEqual(target.EnvironmentVariables, {
        PRESERVED_SETTING: 'yes', DUO_QA_DISPOSABLE: '1', DUO_QA_POSE: pose,
        DUO_QA_SOURCE: source, DUO_QA_PHASE: phase, DUO_QA_DEVICE_TARGET: device,
      })
      assert.equal(target.TestBundlePath, f.contents.TestConfigurations[0].TestTargets[0].TestBundlePath)
      assert.deepEqual(f.read(f.input), f.contents)
    }
  })
}

test('host posture phases select independent prepare and verify methods for a Duo', t => {
  for (const [phase, pose, method] of [
    ['pose-prepare', 'default-unverified', 'testPrepareRetainedDraftForPosture'],
    ['pose-verify', 'partially-open-tabletop', 'testVerifyRetainedDraftAfterPosture'],
  ]) {
    const f = fixture(t)
    const result = f.invoke(['--target', 'duo-27-1', '--phase', phase, '--pose', pose])
    assert.equal(result.status, 0, result.stderr)
    const target = f.read(f.output).TestConfigurations[0].TestTargets[0]
    assert.deepEqual(target.OnlyTestIdentifiers, [`DuoInstalledAppTests/${method}`])
    assert.equal(target.EnvironmentVariables.DUO_QA_POSE, pose)
    assert.equal(target.EnvironmentVariables.DUO_QA_PHASE, phase)
  }
})

test('unknown phase/target and mismatched pose cannot mislabel native acceptance', t => {
  for (const args of [
    ['--phase', 'pose-verify', '--pose', 'default-unverified'],
    ['--phase', 'pose-prepare', '--target', 'phone', '--pose', 'not-applicable-standard-device'],
    ['--phase', 'live-chat'], ['--target', 'desktop'], ['--target', 'phone'], ['--target', 'ipad'],
    ['--target', 'duo', '--pose', 'not-applicable-standard-device'],
    ['--target', 'duo-27-1', '--pose', 'not-applicable-standard-device'],
  ]) {
    const f = fixture(t)
    const result = f.invoke(args)
    assert.notEqual(result.status, 0)
    assert.equal(fs.existsSync(f.output), false)
  }
})

test('ambiguous test targets fail before writing a run configuration', t => {
  const f = fixture(t, 2)
  const result = f.invoke(['--phase', 'offline-chat'])
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /expected exactly one owned test target, found 2/)
  assert.equal(fs.existsSync(f.output), false)
})

test('phase configuration preserves earlier evidence and relative test-product paths', t => {
  const f = fixture(t)
  assert.equal(f.invoke().status, 0)
  const original = fs.readFileSync(f.output)
  const overwritten = f.invoke(['--phase', 'offline-chat'])
  assert.notEqual(overwritten.status, 0)
  assert.match(overwritten.stderr, /refusing to overwrite/)
  assert.deepEqual(fs.readFileSync(f.output), original)
  const misplaced = f.invoke(['--phase', 'offline-chat'], path.join(f.root, 'elsewhere', 'phase.xctestrun'))
  assert.notEqual(misplaced.status, 0)
  assert.match(misplaced.stderr, /stay beside the input/)
})

function privateFixture(t) {
  const f = fixture(t)
  const runnerTemp = fs.realpathSync(f.root)
  const privateDirectory = path.join(runnerTemp, 'agentsdock-real-setup/phone/private')
  fs.mkdirSync(privateDirectory, { recursive: true, mode: 0o700 })
  const tokenFile = path.join(privateDirectory, 'fixture-token')
  const token = 'UNIT-TEST-__TESTROOT__-TOKEN-NOT-A-CREDENTIAL'
  fs.writeFileSync(tokenFile, token, { mode: 0o600 })
  const receiptFile = path.join(privateDirectory, 'fixture-receipt.json')
  const output = path.join(privateDirectory, 'real-server.xctestrun')
  const receipt = {
    schemaVersion: 1, ready: true, source, infrastructureSource: 'b'.repeat(40), target: 'phone',
    udid: '00000000-0000-0000-0000-000000000001', runID: '1001', runAttempt: '1',
    url: 'http://127.0.0.1:41234', serverIdentity: 'owned-unit-test-server', tokenFile, privateDirectory,
  }
  const environment = { ...process.env, RUNNER_TEMP: runnerTemp, GITHUB_RUN_ID: receipt.runID,
    GITHUB_RUN_ATTEMPT: receipt.runAttempt, SOURCE_SHA: receipt.infrastructureSource,
    GITHUB_SHA: receipt.infrastructureSource }
  const writeReceipt = () => fs.writeFileSync(receiptFile, JSON.stringify(receipt), { mode: 0o600 })
  writeReceipt()
  const invoke = (destination = output, extra = []) => spawnSync('python3', [configure, f.input, destination,
    '--pose', 'not-applicable-standard-device', '--source', source, '--target', 'phone', '--phase', 'real-server',
    '--fixture-receipt', receiptFile, '--fixture-token-file', tokenFile, ...extra],
  { encoding: 'utf8', env: environment })
  return { ...f, output, receipt, receiptFile, privateDirectory, tokenFile, token, environment, writeReceipt, invoke }
}

test('real-server config keeps auth private and preserves runner products from its new location', t => {
  const f = privateFixture(t)
  const result = f.invoke()
  assert.equal(result.status, 0, result.stderr)
  assert.ok(!(result.stdout + result.stderr).includes(f.token))
  assert.equal(fs.statSync(f.output).mode & 0o777, 0o600)
  const target = f.read(f.output).TestConfigurations[0].TestTargets[0]
  assert.deepEqual(target.OnlyTestIdentifiers, [`DuoInstalledAppTests/${methods['real-server']}`])
  assert.equal(target.EnvironmentVariables.DUO_QA_ACCESS_TOKEN, f.token)
  assert.equal(target.EnvironmentVariables.DUO_QA_SERVER_URL, f.receipt.url)
  assert.equal(target.EnvironmentVariables.DUO_QA_SERVER_IDENTITY, f.receipt.serverIdentity)
  assert.equal(target.EnvironmentVariables.DUO_QA_PHASE, 'real-server')
  assert.equal(target.TestBundlePath, path.join(path.dirname(f.input),
    'DuoInstalledAppTests-Runner.app/PlugIns/DuoInstalledAppTests.xctest'))
  assert.deepEqual(f.read(f.input), f.contents)
  assert.ok(!fs.readFileSync(f.input, 'utf8').includes(f.token))
})

test('auth phase rejects stale ownership, non-loopback URLs and unsafe token permissions without disclosure', t => {
  const mutations = [
    f => { f.receipt.source = 'c'.repeat(40) },
    f => { f.receipt.infrastructureSource = 'c'.repeat(40) },
    f => { f.receipt.target = 'ipad' },
    f => { f.receipt.runID = '1002' },
    f => { f.receipt.url = 'https://example.com' },
    f => { f.receipt.url = 'http://127.0.0.1:41234/api' },
    f => { f.receipt.ready = false },
    f => { fs.chmodSync(f.tokenFile, 0o644) },
    f => { fs.chmodSync(f.receiptFile, 0o644) },
    f => { fs.chmodSync(f.privateDirectory, 0o755) },
  ]
  for (const mutate of mutations) {
    const f = privateFixture(t)
    mutate(f); f.writeReceipt()
    const result = f.invoke()
    assert.notEqual(result.status, 0)
    assert.ok(!(result.stdout + result.stderr).includes(f.token))
    assert.match(result.stderr, /invalid private real-server fixture/)
    assert.equal(fs.existsSync(f.output), false)
  }
})

test('auth config cannot be placed in uploaded evidence and ordinary phases cannot receive credentials', t => {
  const f = privateFixture(t)
  const outside = path.join(f.root, 'public.xctestrun')
  const result = f.invoke(outside)
  assert.notEqual(result.status, 0)
  assert.equal(fs.existsSync(outside), false)
  const ordinary = f.invoke(f.output, ['--phase', 'offline-chat'])
  assert.notEqual(ordinary.status, 0)
  assert.match(ordinary.stderr, /credentials are allowed only/)
  assert.equal(fs.existsSync(f.output), false)
})
