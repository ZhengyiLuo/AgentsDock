import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { BUNDLE_ID, DUO_DEVICE_TYPE, DUO_MINIMUM_FREE_BYTES, captureSimulatorDisplays, commandOutput, simulatorDisplays, launchedPID, processIsAlive, runDuoSmoke, selectDuoRuntime } from '../scripts/ios-duo-smoke.mjs'

const runtime = { identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4', version: '27.2', isAvailable: true, supportedDeviceTypes: [{ identifier: DUO_DEVICE_TYPE }] }
const types = [{ identifier: DUO_DEVICE_TYPE }]
const udid = '12345678-1234-1234-1234-123456789ABC'

// Minimal public display metadata from the SDK27.2 enumerate format. Host port,
// renderer, audio inventory and UUIDs are intentionally excluded.
const displayEnumeration = `Port:
    Class: DisplayAdapter
    Connected Screens:
    (1) LCD:
        Screen ID: 1
        Name: LCD
        Device Name: primary
        Screen Type: Integrated
        Pixel Size: {1398, 2034}
        UI Orientation: Portrait
    (2) TVOut:
        Screen ID: 2
        Name: TVOut
        Device Name: external-0
        Screen Type: TVOut
        Pixel Size: {720, 480}
        UI Orientation: Ambiguous
    (3) LCD-1:
        Screen ID: 3
        Name: LCD-1
        Device Name: primary-1
        Screen Type: Integrated
        Pixel Size: {2007, 2853}
        UI Orientation: Portrait
Port:
    Class: Audio
`

test('Duo captures each enumerated integrated display explicitly without guessing IDs or posture', () => {
  const enumeration = displayEnumeration.replace('Screen ID: 1', 'Screen ID: 11').replace('Screen ID: 3', 'Screen ID: 29')
  const displays = simulatorDisplays(enumeration)
  assert.deepEqual(displays.map(display => display.id), ['11', '2', '29'])
  const calls = []
  const capture = captureSimulatorDisplays({ udid, directory: '/evidence', stage: 'pose', run(command, args) {
    calls.push([command, ...args])
    if (args.at(-1) === 'enumerate') return enumeration
    if (args.includes('--display=11')) throw new Error('display is not powered')
    return ''
  } })
  assert.deepEqual(calls, [
    ['xcrun', 'simctl', 'io', udid, 'enumerate'],
    ['xcrun', 'simctl', 'io', udid, 'screenshot', '--display=11', '/evidence/pose-display-11.png'],
    ['xcrun', 'simctl', 'io', udid, 'screenshot', '--display=29', '/evidence/pose-display-29.png'],
  ])
  assert.deepEqual(capture.screenshots, ['pose-display-29.png'])
  assert.equal(capture.errors[0].displayId, '11')
  assert.equal(capture.postureInference, 'none')
  assert.throws(() => simulatorDisplays('Port:\n Class: Audio\n'))
  assert.throws(() => simulatorDisplays(displayEnumeration.replace('Screen ID: 3', 'Screen ID: 1')))
})

test('Duo smoke requires the exact installed27.2 runtime and never substitutes a phone or downloads', () => {
  assert.equal(selectDuoRuntime([runtime], types), runtime.identifier)
  const plainUnsupported = { ...runtime, identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2', supportedDeviceTypes: [{ identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro' }] }
  assert.equal(selectDuoRuntime([plainUnsupported, runtime], types), runtime.identifier)
  assert.equal(selectDuoRuntime([{ ...runtime, identifier: plainUnsupported.identifier }], types), plainUnsupported.identifier)
  assert.equal(DUO_MINIMUM_FREE_BYTES, 12 * 1024 ** 3)
  for (const runtimes of [[], [plainUnsupported], [{ ...runtime, supportedDeviceTypes: undefined }], [{ ...runtime, supportedDeviceTypes: [] }], [{ ...runtime, isAvailable: false }], [{ ...runtime, version: '27.0' }], [{ ...runtime, identifier: 'unrelated' }], [runtime, runtime]]) {
    assert.throws(() => selectDuoRuntime(runtimes, types))
  }
  assert.throws(() => selectDuoRuntime([runtime], []))
  assert.equal(launchedPID(`${BUNDLE_ID}: 123\n`), 123)
  assert.throws(() => launchedPID('other.app: 123'))
  assert.equal(processIsAlive(`PID Status Label\n123 0 UIKitApplication:${BUNDLE_ID}[123]`, 123), true)
  assert.equal(processIsAlive(`123 0 another.app\n124 0 ${BUNDLE_ID}`, 123), false)
})

for (const failure of [null, 'bootstatus', 'migration', 'install', 'launch', 'process-exit', 'io', 'create']) {
  test(`Duo smoke owns exact device, preserves diagnostics and cleans up after ${failure ?? 'success'}`, async () => {
    const calls = [], evidence = {}
    const report = await runDuoSmoke({
      app: '/owned/AgentsDock.app', directory: '/owned/evidence', name: 'AgentsDock-Duo-QA-123-1',
      write: (name, value) => { evidence[name] = structuredClone(value) }, wait: async () => {},
      captureAX: async () => ({ status: 'permission_denied' }),
      run(command, args) {
        assert.equal(command, 'xcrun')
        calls.push([...args])
        const operation = args[1]
        if (operation === failure) throw new Error(`fixture ${failure} failure`)
        if (operation === 'list') return JSON.stringify(args[2] === 'runtimes' ? { runtimes: [runtime] } : { devicetypes: types })
        if (operation === 'create') return `${udid}\n`
        if (operation === 'bootstatus') return failure === 'migration' ? 'Data Migration Failed' : 'Finished booting'
        if (operation === 'io' && args[3] === 'enumerate') return displayEnumeration
        if (operation === 'launch') return `${BUNDLE_ID}: 123\n`
        if (operation === 'spawn') return failure === 'process-exit' ? 'PID Status Label\n' : `123 0 UIKitApplication:${BUNDLE_ID}[123]\n`
        return ''
      },
    })
    assert.equal(report.status, failure ? 'failed' : 'passed')
    assert.equal(report.nativeAcceptance, 'pending')
    assert.equal(report.foldAcceptance, 'not exercised')
    assert.equal(report.deviceHubAX.status, 'permission_denied')
    if (failure === 'bootstatus' || failure === 'migration') {
      assert.deepEqual(report.failedOperation, { command: 'xcrun', args: ['simctl', 'bootstatus', udid, '-b'], timeout: 300_000 })
    }
    if (!failure) assert.deepEqual(report.screenshots, ['startup-5s-display-1.png', 'startup-5s-display-3.png', 'startup-15s-display-1.png', 'startup-15s-display-3.png'])
    assert.ok(evidence['receipt.json'])
    if (failure !== 'create') {
      assert.equal(evidence['owned-device.json'].udid, udid)
      assert.deepEqual(calls.slice(-2), [['simctl', 'shutdown', udid], ['simctl', 'delete', udid]])
      for (const args of calls.filter(args => !['list', 'create', 'launch'].includes(args[1]))) assert.equal(args[2], udid)
    } else assert.ok(!calls.some(args => ['shutdown', 'delete'].includes(args[1])))
    assert.ok(!calls.some(args => args.includes('all') || args.includes('booted') || args.includes('erase')))
  })
}

test('smoke preserves timeout command identity, bootstatus stderr and first-launch readiness', () => {
  assert.match(commandOutput({ status: 0, stdout: '', stderr: 'Data Migration Failed' }, 'xcrun', ['simctl', 'bootstatus', udid, '-b']), /migration failed/i)
  assert.throws(() => commandOutput({ error: new Error('ETIMEDOUT') }, 'xcrun', ['simctl', 'bootstatus', udid, '-b']), /simctl.*bootstatus.*ETIMEDOUT/)
  const source = readFileSync(new URL('../scripts/ios-duo-smoke.mjs', import.meta.url), 'utf8')
  assert.match(source, /spawnSync\(command, args, \{ encoding: 'utf8', timeout, killSignal: 'SIGKILL'/)
  assert.ok(source.indexOf('`${sequence}-started.json`') < source.indexOf('const result = spawnSync'))
  assert.ok(source.indexOf("run('xcodebuild', ['-checkFirstLaunchStatus']") < source.indexOf('const report = await runDuoSmoke'))
  assert.match(source, /raw host inventory omitted/)
})

test('DeviceHub AX capture is bounded, read-only and excludes other application processes', () => {
  const source = readFileSync(new URL('../scripts/ios-devicehub-ax.js', import.meta.url), 'utf8')
  assert.match(source, /bundleId = 'com\.apple\.dt\.Devices'/)
  assert.match(source, /applicationProcesses\.whose\(\{ bundleIdentifier: bundleId \}\)/)
  assert.match(source, /maxNodes = 500/)
  assert.match(source, /maxDepth = 14/)
  assert.match(source, /deadlineMs = args\[2\] === '--readiness-probe' \? 6000 : 20000/)
  assert.match(source, /title\.includes\(windowNameScope\)/)
  assert.match(source, /hostedFullWindows = args\[1\] === '--hosted-full-window-trees'/)
  assert.match(source, /item\.ownedWindowMatches = matchingWindows/)
  assert.doesNotMatch(source, /\.click\(|\.activate\(|\.set\(|keystroke|keyCode|performAction|whose\(\{ frontmost/)
  const caller = readFileSync(new URL('../scripts/ios-duo-smoke.mjs', import.meta.url), 'utf8')
  assert.ok(caller.indexOf('assertHosted(process.env)') < caller.indexOf("name, '--hosted-full-window-trees'"))
  assert.match(caller, /assert\.equal\(env\.RUNNER_ENVIRONMENT, 'github-hosted'\)/)
})
