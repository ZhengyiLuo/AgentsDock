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

test('unknown phase/target and mismatched pose cannot mislabel native acceptance', t => {
  for (const args of [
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
