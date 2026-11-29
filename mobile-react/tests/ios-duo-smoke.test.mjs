import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { BUNDLE_ID, DUO_DEVICE_TYPE, DUO_MINIMUM_FREE_BYTES, launchedPID, processIsAlive, runDuoSmoke, selectDuoRuntime } from '../scripts/ios-duo-smoke.mjs'

const runtime = { identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4', version: '27.2', isAvailable: true, supportedDeviceTypes: [{ identifier: DUO_DEVICE_TYPE }] }
const types = [{ identifier: DUO_DEVICE_TYPE }]
const udid = '12345678-1234-1234-1234-123456789ABC'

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

for (const failure of [null, 'bootstatus', 'install', 'launch', 'process-exit', 'io', 'create']) {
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
        if (operation === 'launch') return `${BUNDLE_ID}: 123\n`
        if (operation === 'spawn') return failure === 'process-exit' ? 'PID Status Label\n' : `123 0 UIKitApplication:${BUNDLE_ID}[123]\n`
        return ''
      },
    })
    assert.equal(report.status, failure ? 'failed' : 'passed')
    assert.equal(report.nativeAcceptance, 'pending')
    assert.equal(report.foldAcceptance, 'not exercised')
    assert.equal(report.deviceHubAX.status, 'permission_denied')
    assert.ok(evidence['receipt.json'])
    if (failure !== 'create') {
      assert.equal(evidence['owned-device.json'].udid, udid)
      assert.deepEqual(calls.slice(-2), [['simctl', 'shutdown', udid], ['simctl', 'delete', udid]])
      for (const args of calls.filter(args => !['list', 'create', 'launch'].includes(args[1]))) assert.equal(args[2], udid)
    } else assert.ok(!calls.some(args => ['shutdown', 'delete'].includes(args[1])))
    assert.ok(!calls.some(args => args.includes('all') || args.includes('booted') || args.includes('erase')))
  })
}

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
