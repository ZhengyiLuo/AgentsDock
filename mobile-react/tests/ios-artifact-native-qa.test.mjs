import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { appPayloadHashes, assertSeedBoundary, captureDeviceHubProcessDiagnostics, captureDeviceHubReadiness, captureHostDiagnostics, captureSimulatorDisplays, cleanupOwnedDevice, commandOutput, createArtifactBoundaryVerifier, hostedContext, installVerifiedApp, launchInstalledApp, nativeCommandRecovery, NATIVE_QA_TARGETS, ownedDeviceHubEvidence, runArtifactNativeQA, selectNativeQATarget, simulatorDisplays, stopOwnedAppForSeed, validateInstalledMetadata, validateVerification } from '../scripts/ios-artifact-native-qa.mjs'
import { BUNDLE_ID, DUO_DEVICE_TYPE, selectDuoRuntime } from '../scripts/ios-duo-smoke.mjs'

const env = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', GITHUB_REPOSITORY: 'ZhengyiLuo/AgentsDock',
  GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ID: '123456', GITHUB_RUN_ATTEMPT: '2', ARTIFACT_SOURCE_SHA: 'a'.repeat(40),
  SOURCE_SHA: 'd'.repeat(40), GITHUB_SHA: 'd'.repeat(40), ARTIFACT_DEVICE_TARGET: 'duo', ARTIFACT_SUITE: 'layout' }
const context = hostedContext(env, 'darwin')
const udid = '12345678-1234-1234-1234-123456789ABC'
const runtime = { identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4', version: '27.2', buildversion: '24B91016s', isAvailable: true,
  supportedDeviceTypes: [{ identifier: DUO_DEVICE_TYPE }] }
const app = '/runner/verified/unpacked/AgentsDock.app'
const hashes = { executableSHA256: 'b'.repeat(64), javascriptSHA256: 'c'.repeat(64) }
const verification = { schemaVersion: 1, verified: true, source: context.source,
  infrastructureSource: context.infrastructureSource,
  verificationRunID: context.runID, verificationRunAttempt: context.runAttempt, app,
  repository: 'ZhengyiLuo/AgentsDock', workflow: '.github/workflows/ios-mobile-qa.yml',
  runId: '111111', artifactId: '222222', manifest: { sourceCommit: context.source, ...hashes } }
const owned = { schemaVersion: 1, ...context, udid, runtime: runtime.identifier, deviceType: DUO_DEVICE_TYPE }
const actual = { udid, name: context.name, deviceTypeIdentifier: DUO_DEVICE_TYPE, state: 'Booted' }
const axSnapshot = (windows = [], status = 'captured') => ({ bundleId: 'com.apple.dt.Devices', status,
  processes: [{ windowCount: windows.length, menuBarCount: 1, windows }] })

test('all simulator targets recover read-only queries without retrying device or app mutations', () => {
  for (const target of ['phone', 'ipad', 'duo', 'duo-27-1']) {
    for (const args of [['list', 'devices', '--json'], ['get_app_container', target, BUNDLE_ID, 'app'],
      ['spawn', target, 'launchctl', 'list'], ['spawn', target, 'log', 'show', '--last', '10m'], ['io', target, 'enumerate']]) {
      assert.deepEqual(nativeCommandRecovery('xcrun', ['simctl', ...args], 20_000), { timeout: 180_000, retryTimeout: true })
    }
    for (const args of [['boot', target], ['shutdown', target], ['install', target, 'app'], ['launch', target, BUNDLE_ID],
      ['spawn', target, 'launchctl', 'stop', BUNDLE_ID], ['io', target, 'screenshot', 'screen.png']]) {
      assert.deepEqual(nativeCommandRecovery('xcrun', ['simctl', ...args], 20_000), { timeout: 20_000, retryTimeout: false })
    }
  }
})

test('cold launch reconciles a timeout against the exact simulator and running app without a second launch', () => {
  const timeOut = new Error('simctl client timed out', { cause: Object.assign(new Error(), { code: 'ETIMEDOUT' }) })
  const scenarios = [
    { processes: '', error: /no live process/ },
    { processes: '123 0 UIKitApplication:com.example.other[ab][1]', error: /no live process/ },
    { processes: `123 0 UIKitApplication:${BUNDLE_ID}[ab][1]\n234 0 UIKitApplication:${BUNDLE_ID}[ab][2]`, error: /at most one/ },
    { processes: `123 0 UIKitApplication:${BUNDLE_ID}[ab][1]` },
  ]
  for (const { processes, error } of scenarios) {
    const calls = []
    const run = (_command, args, timeout) => {
      calls.push(args[1])
      if (args[1] === 'launch') {
        assert.deepEqual(args, ['simctl', 'launch', udid, BUNDLE_ID]); assert.equal(timeout, 180_000)
        throw timeOut
      }
      if (args[1] === 'list') return JSON.stringify({ devices: { [runtime.identifier]: [actual] } })
      assert.deepEqual(args, ['simctl', 'spawn', udid, 'launchctl', 'list']); return processes
    }
    const launch = () => launchInstalledApp({ run, owned, context })
    if (error) assert.throws(launch, error)
    else assert.deepEqual(launch(), { pid: 123, status: 'reconciled_running' })
    assert.deepEqual(calls, ['launch', 'list', 'spawn'])
  }
})

test('DeviceHub diagnostics retain only bounded process identities and scoped component logs', () => {
  const discovery = { ...context, suite: 'devicehub-discovery' }
  const calls = [], evidence = {}
  const result = captureDeviceHubProcessDiagnostics({ owned: { ...owned, ...discovery }, context: discovery,
    stage: 'before', write: (name, value) => { evidence[name] = value },
    run(command, args, timeout) {
      calls.push([command, args, timeout])
      if (command === '/usr/bin/pgrep') return '123\n456\n123\n'
      if (command === '/bin/ps') return '123 1 00:01 /Applications/DeviceHub.app/DeviceHub\n456 1 00:02 DevicesSystemUpdater\n'
      return ''
    } })
  assert.deepEqual(calls, [
    ['/usr/bin/pgrep', ['-x', 'DevicesTrampoline|DeviceHub|DevicesSystemUpdater'], 10_000],
    ['/bin/ps', ['-p', '123,456', '-o', 'pid=,ppid=,etime=,comm='], 10_000],
    ['/usr/bin/log', ['show', '--style', 'compact', '--last', '10m', '--predicate',
      'process == "DevicesTrampoline" OR process == "DeviceHub" OR process == "DevicesSystemUpdater"'], 20_000],
  ])
  assert.equal(result.processStatus, 'observed')
  assert.equal(result.processes.length, 2)
  assert.equal(result.logStatus, 'captured_in_command_log')
  assert.equal(evidence['before-devicehub-processes.json'], result)
})

test('DeviceHub diagnostics reject wrong ownership or suite before running commands', () => {
  const discovery = { ...context, suite: 'devicehub-discovery' }
  const options = { owned: { ...owned, ...discovery }, context: discovery, stage: 'after',
    write: () => assert.fail('No evidence write expected'), run: () => assert.fail('No process query expected') }
  for (const changes of [{ context }, { owned: { ...options.owned, source: 'f'.repeat(40) } }, { stage: 'auth' }]) {
    assert.throws(() => captureDeviceHubProcessDiagnostics({ ...options, ...changes }))
  }
})

test('failed or malformed DeviceHub process queries still preserve diagnostic status', () => {
  const discovery = { ...context, suite: 'devicehub-discovery' }
  for (const output of [null, '0', '123;456', Array.from({ length: 17 }, (_, index) => String(index + 1)).join('\n')]) {
    const calls = [], evidence = {}
    const result = captureDeviceHubProcessDiagnostics({ owned: { ...owned, ...discovery }, context: discovery,
      stage: 'after', write: (name, value) => { evidence[name] = value },
      run(command) {
        calls.push(command)
        if (command === '/usr/bin/pgrep' && output !== null) return output
        throw new Error('query unavailable')
      } })
    assert.deepEqual(calls, ['/usr/bin/pgrep', '/usr/bin/log'])
    assert.equal(result.processStatus, 'no_matching_process_or_query_failed')
    assert.equal(result.logStatus, 'query_failed')
    assert.deepEqual(result.processes, [])
    assert.equal(evidence['after-devicehub-processes.json'], result)
  }
})

test('DeviceHub discovery requires exact owned evidence and does not infer selection from similar names or menus', () => {
  const snapshot = axSnapshot([{ role: 'AXWindow', children: [
    { role: 'AXRow', selected: true, children: [{ role: 'AXStaticText', value: owned.name }] },
    { role: 'AXRow', name: `${owned.name}-unrelated`, selected: true },
    { role: 'AXButton', identifier: udid.toLowerCase() },
    { role: 'AXRow', identifier: `TableRow.Device.${udid.toLowerCase()}`, selected: true },
  ] }])
  assert.deepEqual(ownedDeviceHubEvidence(snapshot, owned).matches.map(item => [item.matchedBy, item.selected]),
    [['name', true], ['uuid', false], ['uuid', true]])
  const evidence = ownedDeviceHubEvidence(snapshot, owned)
  assert.equal(evidence.selectionStatus, 'observed_selected')
  assert.equal(evidence.selectionPerformed, false)
  assert.equal(evidence.postureActionsPerformed, false)
  assert.equal(ownedDeviceHubEvidence(axSnapshot([{ name: `${owned.name}-other` }]), owned).matches.length, 0)
  for (const identifier of [`prefix.TableRow.Device.${udid}`, `TableRow.Device.${udid}-other`, `TableRow.Other.${udid}`]) {
    assert.equal(ownedDeviceHubEvidence(axSnapshot([{ role: 'AXRow', identifier, selected: true }]), owned).matches.length, 0)
  }
  assert.equal(ownedDeviceHubEvidence({ ...axSnapshot(), menuDetails: [{ name: owned.name }] }, owned).matches.length, 0)
  assert.equal(ownedDeviceHubEvidence(axSnapshot([{ title: owned.name }]), owned).selectionStatus, 'observed_not_confirmed')
  assert.throws(() => ownedDeviceHubEvidence({ ...snapshot, bundleId: 'other.app' }, owned))
  assert.equal(ownedDeviceHubEvidence(axSnapshot(Array.from({ length: 1000 }, () => ({ name: owned.name }))), owned).matches.length, 16)
})

for (const scenario of ['delayed-ready', 'permission-denied', 'no-windows', 'wrong-target', 'hung-probes', 'launch-failed']) {
  test(`DeviceHub foreground discovery preserves bounded ${scenario} evidence without UI mutations`, async () => {
    const evidence = {}, calls = [], waits = []
    let clock = 0, probes = 0
    const result = await captureDeviceHubReadiness({ owned, stage: 'before-tests',
      deviceHub: '/Xcode/DeviceHub.app', script: '/repo/ios-devicehub-ax.js', now: () => clock,
      write: (name, value) => { evidence[name] = structuredClone(value) },
      wait: async ms => { waits.push(ms); clock += ms },
      run(command, args, timeout) {
        assert.ok(timeout > 0 && Number.isInteger(timeout) && timeout <= 45_000 - clock)
        calls.push([command, args, timeout])
        if (command === '/usr/bin/open') {
          assert.deepEqual(args, ['-a', '/Xcode/DeviceHub.app'])
          if (scenario === 'launch-failed') throw new Error('Launch Services unavailable')
          clock += 1000
          return ''
        }
        assert.equal(command, '/usr/bin/osascript')
        assert.deepEqual(args, ['-l', 'JavaScript', '/repo/ios-devicehub-ax.js', owned.name,
          '--hosted-full-window-trees', '--readiness-probe'])
        probes += 1
        if (scenario === 'hung-probes') { clock += timeout; throw new Error('probe timed out') }
        clock += 100
        if (scenario === 'permission-denied') return JSON.stringify(axSnapshot([], 'permission_denied'))
        if (scenario === 'no-windows') return JSON.stringify(axSnapshot([], 'no_ui'))
        if (scenario === 'wrong-target') return JSON.stringify(axSnapshot([{ role: 'AXWindow', name: `${owned.name}-other` }]))
        return JSON.stringify(probes < 3 ? axSnapshot([], 'no_ui') : axSnapshot([{ role: 'AXWindow', name: owned.name }]))
      },
    })
    assert.ok(clock <= 45_000, `Discovery exceeded its total deadline: ${clock}`)
    const report = evidence['before-tests-devicehub-readiness.json']
    assert.equal(report.selectionPerformed, false)
    assert.equal(report.postureActionsPerformed, false)
    const expected = { 'delayed-ready': 'owned_target_observed', 'permission-denied': 'permission_denied',
      'no-windows': 'window_readiness_timeout', 'wrong-target': 'windows_ready_owned_target_missing',
      'hung-probes': 'window_readiness_timeout', 'launch-failed': 'launch_failed' }[scenario]
    assert.equal(result.status, expected)
    if (scenario === 'delayed-ready') {
      assert.equal(probes, 3)
      assert.equal(report.attempts[0].status, 'no_ui')
      assert.equal(report.attempts[2].exactTargetMatches, 1)
      assert.ok(evidence['before-tests-devicehub-ax-03.json'])
      assert.equal(result.ownedTarget.selectionStatus, 'observed_not_confirmed')
    }
    if (scenario === 'permission-denied') { assert.equal(probes, 1); assert.equal(waits.length, 0) }
    if (scenario === 'hung-probes') assert.equal(report.attempts[0].status, 'probe_failed')
    if (scenario === 'launch-failed') assert.equal(probes, 0)
  })
}

test('hosted AX discovery bounds selected/value/actions and never invokes an action', () => {
  const source = readFileSync(new URL('../scripts/ios-devicehub-ax.js', import.meta.url), 'utf8')
  let actionQueries = 0
  const element = { properties: () => ({ role: 'AXRow', name: owned.name }),
    attributes: { byName: key => ({ value: () => ({ AXIdentifier: udid, AXSelected: true, AXValue: 'v'.repeat(500) })[key] }) },
    actions: () => { actionQueries += 1; return Array.from({ length: 20 }, () => ({ name: () => 'a'.repeat(100) })) },
    uiElements: () => [] }
  const process = { windows: () => [{ ...element, name: () => owned.name }], menuBars: () => [],
    name: () => 'DeviceHub', unixId: () => 123 }
  const Application = name => {
    assert.equal(name, 'System Events')
    return { applicationProcesses: { whose: query => {
      assert.equal(query.bundleIdentifier, 'com.apple.dt.Devices')
      return () => [process]
    } } }
  }
  const inspect = runInNewContext(`${source}\nrun`, { Application })
  const hosted = JSON.parse(inspect([owned.name, '--hosted-full-window-trees', '--readiness-probe']))
  const row = hosted.processes[0].windows[0]
  assert.equal(row.selected, true)
  assert.equal(row.value.length, 256)
  assert.equal(row.actions.length, 8)
  assert.equal(row.actions[0].length, 80)
  assert.equal(hosted.readOnly, true)
  const local = JSON.parse(inspect([owned.name]))
  assert.equal(local.processes[0].windows[0].selected, undefined)
  assert.equal(local.processes[0].windows[0].value, undefined)
  assert.equal(local.processes[0].windows[0].actions, undefined)
  assert.equal(actionQueries, 1)
})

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

test('hosted gate rejects local/self-hosted/other repository and non-dispatch execution', () => {
  for (const [key, value] of [['GITHUB_ACTIONS', 'false'], ['RUNNER_ENVIRONMENT', 'self-hosted'],
    ['GITHUB_REPOSITORY', 'someone/AgentsDock'], ['GITHUB_EVENT_NAME', 'push'], ['GITHUB_RUN_ID', ''],
    ['GITHUB_RUN_ATTEMPT', ''], ['ARTIFACT_SOURCE_SHA', 'main'], ['SOURCE_SHA', 'a'.repeat(40)], ['GITHUB_SHA', ''],
    ['SOURCE_SHA', `${'d'.repeat(40)}\n`], ['ARTIFACT_DEVICE_TARGET', 'unknown'], ['ARTIFACT_DEVICE_TARGET', ''],
    ['ARTIFACT_SUITE', 'unknown'], ['ARTIFACT_SUITE', ''], ['ARTIFACT_SUITE', 'server-setup']]) {
    assert.throws(() => hostedContext({ ...env, [key]: value }, 'darwin'))
  }
  assert.throws(() => hostedContext(env, 'linux'))
  assert.equal(hostedContext({ ...env, ARTIFACT_SUITE: 'devicehub-discovery' }, 'darwin').suite, 'devicehub-discovery')
  assert.throws(() => hostedContext({ ...env, ARTIFACT_SUITE: 'devicehub-discovery', ARTIFACT_DEVICE_TARGET: 'phone' }, 'darwin'))
})

test('explicit targets revalidate exact observed runtime/build/model support without fallback', () => {
  for (const [target, facts] of Object.entries(NATIVE_QA_TARGETS)) {
    const installed = { identifier: facts.runtime, version: facts.version, buildversion: facts.build, isAvailable: true,
      supportedDeviceTypes: [{ identifier: facts.deviceType }] }
    const types = [{ identifier: facts.deviceType }]
    assert.deepEqual(selectNativeQATarget([installed], types, target), facts)
    for (const patch of [{ isAvailable: false }, { supportedDeviceTypes: [] }, { buildversion: 'different' },
      { version: '26.5' }, { identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0' }]) {
      assert.throws(() => selectNativeQATarget([{ ...installed, ...patch }], types, target))
    }
    assert.throws(() => selectNativeQATarget([installed], [], target))
  }
  assert.throws(() => selectNativeQATarget([runtime], [{ identifier: DUO_DEVICE_TYPE }], 'duo-27-1'))
  assert.throws(() => selectNativeQATarget([runtime], [{ identifier: DUO_DEVICE_TYPE }], 'phone'))
  assert.equal(NATIVE_QA_TARGETS['duo-27-1'].deviceType, DUO_DEVICE_TYPE)
})

test('artifact receipt must bind exact source, current verification run and current app bytes', () => {
  assert.equal(validateVerification(verification, context, app, hashes), verification)
  for (const patch of [{ verified: false }, { source: 'd'.repeat(40) }, { verificationRunID: 'other' },
    { verificationRunAttempt: '1' }, { infrastructureSource: context.source }, { app: '/another/AgentsDock.app' }, { repository: 'other/repo' },
    { workflow: 'other.yml' }, { manifest: { ...verification.manifest, sourceCommit: 'd'.repeat(40) } }]) {
    assert.throws(() => validateVerification({ ...verification, ...patch }, context, app, hashes))
  }
  assert.throws(() => validateVerification(verification, context, app, { ...hashes, executableSHA256: 'd'.repeat(64) }))
  assert.throws(() => validateVerification(verification, context, app, { ...hashes, javascriptSHA256: 'd'.repeat(64) }))
})

test('install-boundary plist/platform/SDK/version/Mach-O changes are rejected despite matching artifact hashes', () => {
  const manifest = { ...verification.manifest, bundleId: BUNDLE_ID, version: '0.1.4', build: '199',
    platform: 'iPhoneSimulator', architecture: 'arm64', sdk: 'iphonesimulator27.2', xcode: '27B52' }
  const info = { CFBundleExecutable: 'AgentsDock', CFBundleIdentifier: BUNDLE_ID, CFBundleVersion: '199',
    CFBundleShortVersionString: '0.1.4', CFBundleSupportedPlatforms: ['iPhoneSimulator'], UIDeviceFamily: [1, 2],
    UIRequiresFullScreen: false, MinimumOSVersion: '16.4', DTSDKName: 'iphonesimulator27.2', DTXcodeBuild: '27B52', DTXcode: '2720' }
  const build = '    platform IOSSIMULATOR\n       minos 16.4\n         sdk 27.2\n'
  validateInstalledMetadata(info, manifest, 'arm64', build)
  for (const patch of [{ CFBundleExecutable: 'Other' }, { CFBundleIdentifier: 'other.app' },
    { CFBundleVersion: '198' }, { CFBundleShortVersionString: '0.1.3' }, { CFBundleSupportedPlatforms: ['iPhoneOS'] },
    { UIDeviceFamily: [1] }, { UIRequiresFullScreen: true }, { MinimumOSVersion: '18.0' },
    { DTSDKName: 'iphonesimulator26.5' }, { DTXcodeBuild: '17F113' }, { DTXcode: '2700' }]) {
    assert.throws(() => validateInstalledMetadata({ ...info, ...patch }, manifest, 'arm64', build))
  }
  assert.throws(() => validateInstalledMetadata(info, manifest, 'x86_64', build))
  for (const changed of [build.replace('IOSSIMULATOR', 'IOS'), build.replace('27.2', '26.5'), build.replace('16.4', '18.0')]) {
    assert.throws(() => validateInstalledMetadata(info, manifest, 'arm64', changed))
  }
})

test('metadata is reused only for freshly rehashed identical executable, JavaScript and Info.plist bytes', () => {
  const initial = { ...hashes, infoPlistSHA256: 'e'.repeat(64) }
  let current = { ...initial }, receipt = verification, metadataChecks = 0, reads = 0
  const verify = createArtifactBoundaryVerifier({ context, app,
    readReceipt: () => receipt, readHashes: () => { reads += 1; return { ...current } },
    verifyMetadata: () => { metadataChecks += 1 },
  })
  assert.equal(verify().infoPlistSHA256, initial.infoPlistSHA256)
  assert.equal(reads, 2, 'Initial metadata must be fenced against a concurrent byte change')
  verify()
  verify()
  assert.equal(metadataChecks, 1)
  assert.equal(reads, 4, 'Every later boundary must freshly hash all three files')
  for (const field of Object.keys(initial)) {
    current = { ...initial, [field]: 'f'.repeat(64) }
    assert.throws(verify)
  }
  current = { ...initial }
  receipt = { ...verification, manifest: { ...verification.manifest, sdk: 'different' } }
  assert.throws(verify, /receipt changed/)
  receipt = { ...verification, verificationRunID: 'another' }
  assert.throws(verify, 'The verifier receipt is revalidated at each boundary too')
  const changing = createArtifactBoundaryVerifier({ context, app, readReceipt: () => verification,
    readHashes: () => ({ ...current }), verifyMetadata: () => { current.infoPlistSHA256 = 'f'.repeat(64) } })
  assert.throws(changing, /changed during initial/)
})

test('boot diagnostics stay bounded, read-only and scoped without process arguments or private app data', () => {
  const calls = [], files = {}
  const result = captureHostDiagnostics({ owned, stage: 'before-install-failure', includeSimulatorLog: true,
    write: (name, value) => { files[name] = value },
    run: (command, args, timeout) => {
      calls.push([command, args, timeout])
      if (command === '/usr/bin/vm_stat') throw new Error('busy')
      return 'diagnostic'
    },
  })
  assert.equal(result.simulatorLogRequested, true)
  assert.equal(calls.length, 6)
  assert.ok(calls.every(([, , timeout]) => timeout === 10_000))
  assert.deepEqual(calls[2], ['/bin/ps', ['-axo', 'pid,ppid,%cpu,%mem,rss,comm'], 10_000])
  assert.ok(calls[3][1].includes('10m'))
  assert.ok(calls[3][1].at(-1).includes(owned.udid))
  assert.deepEqual(calls[4][1].slice(0, 4), ['simctl', 'spawn', owned.udid, 'log'])
  assert.match(calls[4][1].at(-1), /installd.*installcoordinationd/)
  assert.deepEqual(calls[5][1], ['simctl', 'get_app_container', owned.udid, BUNDLE_ID, 'app'])
  assert.equal(files[result.path].readings[0].error, 'busy')
  assert.equal(files[result.path].readings.length, 6)
  assert.throws(() => captureHostDiagnostics({ owned, stage: 'after-auth', run: () => assert.fail('must not run') }))
})

test('registered payload comparison includes framework resources and rejects missing files and links', () => {
  const directory = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'app-payload-')))
  try {
    for (const file of ['AgentsDock', 'main.jsbundle', 'Info.plist', 'Frameworks/React.framework/React']) {
      mkdirSync(path.dirname(path.join(directory, file)), { recursive: true })
      writeFileSync(path.join(directory, file), file)
    }
    const baseline = appPayloadHashes(directory)
    assert.equal(Object.keys(baseline).length, 4)
    writeFileSync(path.join(directory, 'Frameworks/React.framework/React'), 'changed framework')
    assert.notDeepEqual(appPayloadHashes(directory), baseline)
    symlinkSync(path.join(directory, 'Info.plist'), path.join(directory, 'linked'))
    assert.throws(() => appPayloadHashes(directory), /links/)
    rmSync(path.join(directory, 'linked'))
    rmSync(path.join(directory, 'Info.plist'))
    assert.throws(() => appPayloadHashes(directory))
  } finally { rmSync(directory, { recursive: true }) }
})

for (const scenario of ['success', 'timeout-complete', 'timeout-unregistered', 'timeout-mismatch', 'timeout-renamed', 'other-error']) {
  test(`installation ${scenario} never replays mutation and requires registered complete bytes after timeout`, () => {
    const calls = [], files = {}
    let verifies = 0, installedChecks = 0
    const invoke = () => installVerifiedApp({ owned, context, app,
      write: (name, value) => { files[name] = structuredClone(value) },
      verifyArtifact: () => { verifies += 1 },
      verifyInstalledPayload: () => { installedChecks += 1; if (scenario === 'timeout-mismatch') throw new Error('framework differs') },
      run(command, args, timeout) {
        calls.push(args)
        assert.equal(command, 'xcrun')
        if (args[1] === 'install') {
          assert.equal(timeout, 300_000)
          if (scenario === 'success') return ''
          throw new Error('install failed', { cause: { code: scenario === 'other-error' ? 'EACCES' : 'ETIMEDOUT' } })
        }
        if (args[1] === 'list') return JSON.stringify({ devices: { [owned.runtime]: [{ ...actual,
          name: scenario === 'timeout-renamed' ? 'unowned' : actual.name }] } })
        assert.deepEqual(args, ['simctl', 'get_app_container', owned.udid, BUNDLE_ID, 'app'])
        if (scenario === 'timeout-unregistered') throw new Error('not registered')
        return `/runner/Devices/${owned.udid}/data/Containers/Bundle/Application/owned/AgentsDock.app\n`
      },
    })
    if (['success', 'timeout-complete'].includes(scenario)) {
      const result = invoke()
      assert.equal(result.status, scenario === 'success' ? 'installed' : 'reconciled_completed')
    } else assert.throws(invoke)
    assert.equal(calls.filter(args => args[1] === 'install').length, 1)
    assert.equal(installedChecks, ['timeout-complete', 'timeout-mismatch'].includes(scenario) ? 1 : 0)
    assert.equal(verifies, ['timeout-complete', 'timeout-unregistered', 'timeout-mismatch'].includes(scenario) ? 1 : 0)
    assert.ok(files['installation-status.json'])
  })
}

test('27.2 runtime is insufficient unless it explicitly supports the Duo device type', () => {
  const types = [{ identifier: DUO_DEVICE_TYPE }]
  assert.throws(() => selectDuoRuntime([{ ...runtime, supportedDeviceTypes: undefined }], types))
  assert.throws(() => selectDuoRuntime([{ ...runtime, supportedDeviceTypes: [] }], types))
  assert.throws(() => selectDuoRuntime([{ ...runtime, supportedDeviceTypes: [{ identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro' }] }], types))
  assert.equal(selectDuoRuntime([runtime], types), runtime.identifier)
})

test('cleanup rejects stale run, renamed device, wrong runtime or wrong type without mutations', () => {
  for (const patch of [{ runID: 'other' }, { runAttempt: '1' }, { source: 'b'.repeat(40) }, { infrastructureSource: context.source }, { name: 'other' }, { udid: 'all' }]) {
    const calls = []
    assert.throws(() => cleanupOwnedDevice({ owned: { ...owned, ...patch }, context, run: (...args) => { calls.push(args) } }))
    assert.equal(calls.length, 0)
  }
  for (const variant of [{ name: 'renamed' }, { deviceTypeIdentifier: 'other' }, { runtime: 'wrong-runtime' }]) {
    const calls = []
    assert.throws(() => cleanupOwnedDevice({ owned, context, run: (command, args) => {
      calls.push(args)
      return JSON.stringify({ devices: { [variant.runtime ?? runtime.identifier]: [{ ...actual, ...variant }] } })
    } }))
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0], ['simctl', 'list', 'devices', '--json'])
  }
})

test('cleanup is idempotent after exact owned UUID was removed', () => {
  assert.equal(cleanupOwnedDevice({ owned, context, run: () => JSON.stringify({ devices: {} }) }).status, 'already_absent')
})

test('successful bootstatus stderr participates in migration rejection without corrupting JSON command stdout', () => {
  const result = { status: 0, stdout: 'Finished booting', stderr: 'Data Migration Failed' }
  assert.match(commandOutput(result, 'xcrun', ['simctl', 'bootstatus', udid, '-b']), /migration failed/i)
  assert.equal(commandOutput({ ...result, stdout: '{"devices":{}}' }, 'xcrun', ['simctl', 'list', 'devices', '--json']), '{"devices":{}}')
  assert.throws(() => commandOutput({ ...result, status: 1 }, 'xcrun', ['simctl', 'bootstatus', udid, '-b']))
  assert.throws(() => commandOutput({ ...result, error: new Error('timeout') }, 'xcrun', ['simctl', 'bootstatus', udid, '-b']), /simctl.*bootstatus.*timeout/)
  const module = readFileSync(new URL('../scripts/ios-artifact-native-qa.mjs', import.meta.url), 'utf8')
  assert.match(module, /spawnSync\(command, args, \{ encoding: 'utf8', timeout, killSignal: 'SIGKILL'/)
  assert.ok(module.indexOf('`${sequence}-started.json`') < module.indexOf('spawnSync(command, args,'), 'Record the exact operation before a command can hang')
})

test('offline seeding requires current exact ownership, a booted device, and a stopped app', () => {
  const devices = { [runtime.identifier]: [actual] }
  assertSeedBoundary({ owned, context, devices, launchctl: `- 0 UIKitApplication:${BUNDLE_ID}[0x123]\n` })
  for (const patch of [{ udid: 'FFFFFFFF-1234-1234-1234-123456789ABC' }, { name: 'other' }, { state: 'Shutdown' }, { deviceTypeIdentifier: 'other' }]) {
    assert.throws(() => assertSeedBoundary({ owned, context, devices: { [runtime.identifier]: [{ ...actual, ...patch }] }, launchctl: '' }))
  }
  assert.throws(() => assertSeedBoundary({ owned: { ...owned, source: 'e'.repeat(40) }, context, devices, launchctl: '' }))
  assert.throws(() => assertSeedBoundary({ owned, context, devices, launchctl: `12345 0 UIKitApplication:${BUNDLE_ID}[0x123]\n` }))
})

for (const scenario of ['running', 'already-stopped', 'exit-race', 'still-running', 'unrelated-error', 'false-success']) {
  test(`offline seed app stop handles ${scenario} without hiding termination failures`, () => {
    const calls = []
    let observations = 0
    const invoke = () => stopOwnedAppForSeed({ owned, context, run(command, args) {
      assert.equal(command, 'xcrun')
      calls.push(args)
      if (args[1] === 'list') return JSON.stringify({ devices: { [runtime.identifier]: [actual] } })
      assert.equal(args[2], owned.udid)
      if (args[1] === 'spawn') {
        observations += 1
        const running = scenario !== 'already-stopped' && (observations === 1 || ['still-running', 'false-success'].includes(scenario))
        return `999 0 UIKitApplication:unrelated.app[0]\n${running ? `123 0 UIKitApplication:${BUNDLE_ID}[0]` : `- 0 UIKitApplication:${BUNDLE_ID}[0]`}\n`
      }
      assert.deepEqual(args, ['simctl', 'terminate', owned.udid, BUNDLE_ID])
      if (['exit-race', 'still-running'].includes(scenario)) throw new Error('No such process: found nothing to terminate')
      if (scenario === 'unrelated-error') throw new Error('Connection to simulator service failed')
      return ''
    } })
    if (['still-running', 'unrelated-error', 'false-success'].includes(scenario)) assert.throws(invoke)
    else {
      const result = invoke()
      assert.equal(result.status, { running: 'terminated', 'already-stopped': 'already_stopped', 'exit-race': 'exited_during_termination' }[scenario])
      assert.equal(result.appStopped, true)
      assert.equal(result.previousPID, scenario === 'already-stopped' ? null : 123)
      assert.ok(observations >= 2, 'A final fresh stopped observation is required')
    }
    assert.equal(calls.filter(args => args[1] === 'terminate').length, scenario === 'already-stopped' ? 0 : 1)
  })
}

for (const { failure, target, suite = 'layout', discoveryTimeout = false } of [
  ...[null, 'verification', 'headroom', 'create', 'headroom-after-create', 'boot', 'migration', 'rehash', 'install', 'launch', 'dead-app', 'xctest', 'skipped-test', 'seed', 'chat-xctest', 'chat-skipped', 'offline-cleanup', 'shutdown', 'delete'].map(failure => ({ failure, target: 'duo' })),
  ...['phone', 'ipad', 'duo-27-1'].map(target => ({ failure: null, target })),
  ...[null, 'chat-xctest'].map(failure => ({ failure, target: 'ipad', suite: 'offline-chat' })),
  ...[null, 'private-reported', 'private-throw'].map(failure => ({ failure, target: 'phone', suite: 'server-setup' })),
  ...[null, 'pose-relaunch', 'pose-discovery', 'pose-draft', 'pose-seed'].map(failure => ({ failure, target: 'duo-27-1', suite: 'duo-postures' })),
  ...[null, 'pose-no-controls', 'pose-missing-display', 'pose-folded-keyboard'].map(failure =>
    ({ failure, target: 'duo-27-1', suite: 'duo-postures', discoveryTimeout: true })),
  ...[null, 'discovery'].map(failure => ({ failure, target: 'duo-27-1', suite: 'devicehub-discovery' })),
]) {
  test(`artifact native QA preserves ${target}/${suite} ownership and cleanup across ${failure ?? 'success'}${discoveryTimeout ? ' after discovery timeout' : ''}`, async () => {
    const targetFacts = NATIVE_QA_TARGETS[target]
    const targetContext = hostedContext({ ...env, ARTIFACT_DEVICE_TARGET: target, ARTIFACT_SUITE: suite }, 'darwin')
    const targetRuntime = { ...runtime, identifier: targetFacts.runtime, version: targetFacts.version, buildversion: targetFacts.build,
      supportedDeviceTypes: [{ identifier: targetFacts.deviceType }] }
    const targetActual = { ...actual, name: targetContext.name, deviceTypeIdentifier: targetFacts.deviceType }
    const isDuo = targetFacts.family === 'duo'
    const calls = [], evidence = {}, stages = []
    let verifies = 0, nativeRuns = 0, seeds = 0, privateRuns = 0
    let headroomChecks = 0
    const report = await runArtifactNativeQA({
      app, directory: '/runner/evidence', products: '/runner/products', xctestrun: '/runner/products/original.xctestrun',
      configureScript: '/repo/tests/installed-app-qa/configure_run.py', context: targetContext,
      write(name, data) { evidence[name] = structuredClone(data); stages.push(`write:${name}`) },
      wait: async () => {},
      verifyArtifact() {
        verifies += 1
        if (failure === 'verification' || (failure === 'rehash' && verifies === 2)) throw new Error('hash or run identity mismatch')
        return verification
      },
      checkHeadroom() {
        headroomChecks += 1
        if (failure === 'headroom' || (failure === 'headroom-after-create' && headroomChecks === 2)) throw new Error('low disk')
      },
      captureAX: async stage => ({ status: 'permission_denied', stage }),
      runPoseDraft: (_owned, phase, pose) => {
        stages.push(`${phase}:${pose}`)
        if (failure === 'pose-draft') throw new Error('Draft UI assertion failed')
        if (failure === 'pose-folded-keyboard' && phase === 'pose-verify') throw new Error('Software keyboard missing')
      },
      discoverDeviceHub: async (_owned, action = 'observe') => {
        stages.push(`host:${action}`)
        assert.ok(['devicehub-discovery', 'duo-postures'].includes(suite))
        if (discoveryTimeout && action === 'observe') {
          throw Object.assign(new Error('Timed out waiting for Device Hub'), { code: 'ETIMEDOUT' })
        }
        if (failure === 'pose-no-controls') throw new Error('No verified control')
        if (failure === 'pose-discovery') throw new Error('Owned DeviceHub unavailable')
        if (failure === 'discovery') throw new Error('Discovery unavailable')
        return { status: 'completed_pending_control_review', foldAcceptance: 'not-tested', sameCandidateProcess: failure !== 'pose-relaunch' }
      },
      runServerSetup: async () => {
        assert.equal(suite, 'server-setup')
        privateRuns += 1
        if (failure === 'private-throw') throw new Error('secret-fixture-token-must-not-leak')
        return { status: failure === 'private-reported' ? 'failed' : 'passed', visualAcceptance: 'pending-review' }
      },
      seedOfflineFixture: async (_owned, verified) => {
        assert.equal(verified.source, context.source)
        if (suite === 'layout') {
          assert.equal(nativeRuns, 1, 'Fresh form must finish before any fixture seed')
          assert.ok(evidence['test-summary.json'])
        } else if (suite === 'offline-chat') {
          assert.equal(nativeRuns, 0)
          assert.equal(evidence['test-summary.json'], undefined)
        } else assert.ok(!stages.includes('host:observe'), 'Prepare the fixture before starting Device Hub')
        seeds += 1
        if (failure === 'seed' || failure === 'pose-seed') throw new Error('Existing user cache refused')
        return { label: 'synthetic-offline-layout-only', credentialsWritten: false }
      },
      cleanupOfflineFixture: () => {
        assert.ok(['layout', 'offline-chat', 'duo-postures'].includes(suite), 'Server suite must never use the offline fixture cleanup path')
        if (failure === 'offline-cleanup') throw new Error('Responder cleanup failed')
        return { status: seeds ? 'stopped' : 'not_started' }
      },
      run(command, args) {
        calls.push([command, ...args]); stages.push(args[0] === 'simctl' ? args[1] : command)
        if (command === 'python3') {
          assert.ok(args.includes(isDuo ? 'default-unverified' : 'not-applicable-standard-device'))
          assert.ok(args.includes(context.source)); assert.ok(args.includes(target)); return ''
        }
        if (command === 'xcodebuild') {
          assert.equal(args[0], 'test-without-building')
          assert.ok(args.includes(`platform=iOS Simulator,id=${udid}`))
          nativeRuns += 1
          assert.ok(args.includes(nativeRuns === 1 && suite === 'layout'
            ? '-only-testing:DuoInstalledAppTests/DuoInstalledAppTests/testUnsavedServerFormKeyboardRotationsAndDismissal'
            : '-only-testing:DuoInstalledAppTests/DuoInstalledAppTests/testOfflineChatSidebarDraftAndResizing'))
          if (failure === 'xctest' || (failure === 'chat-xctest' && (suite === 'offline-chat' || nativeRuns === 2))) throw new Error('native assertion failed')
          return ''
        }
        assert.equal(command, 'xcrun')
        if (args[0] === 'xcresulttool') {
          const skipped = failure === 'skipped-test' || (failure === 'chat-skipped' && nativeRuns === 2)
          return JSON.stringify({ totalTestCount: 1, passedTests: skipped ? 0 : 1, failedTests: 0, skippedTests: skipped ? 1 : 0 })
        }
        const operation = args[1]
        if (operation === failure) throw new Error(`${failure} failed`)
        if (operation === 'list') {
          if (args[2] === 'runtimes') return JSON.stringify({ runtimes: [targetRuntime] })
          if (args[2] === 'devicetypes') return JSON.stringify({ devicetypes: [{ identifier: targetFacts.deviceType }] })
          return JSON.stringify({ devices: { [targetRuntime.identifier]: [targetActual, { ...targetActual, name: 'unrelated', udid: 'FFFFFFFF-1234-1234-1234-123456789ABC' }] } })
        }
        if (operation === 'create') return `${udid}\n`
        if (operation === 'io' && args[3] === 'enumerate') return displayEnumeration
        if (failure === 'pose-missing-display' && operation === 'io' && args.at(-1).endsWith('book-display-3.png')) {
          throw new Error('Display capture failed')
        }
        if (operation === 'bootstatus') return failure === 'migration' ? 'Data Migration Failed' : 'Finished booting'
        if (operation === 'launch') return `${BUNDLE_ID}: 42\n`
        if (operation === 'spawn') return failure === 'dead-app' ? 'PID Status Label\n' : `42 0 UIKitApplication:${BUNDLE_ID}[123]\n`
        return ''
      },
    })
    assert.equal(report.status, failure ? 'failed' : suite === 'devicehub-discovery' ? 'discovery_completed_pending_review'
      : suite === 'duo-postures' ? 'passed_pending_pose_visual_review' : isDuo ? 'passed_pending_visual_and_fold_review' : 'passed_pending_visual_review')
    assert.equal(report.nativeAcceptance, 'pending')
    assert.equal(report.foldAcceptance, isDuo ? 'pending' : 'not-applicable-standard-device')
    assert.equal(report.duoAcceptance, isDuo ? 'pending' : 'not-tested')
    assert.equal(report.pose, isDuo ? 'default-unverified' : 'not-applicable-standard-device')
    assert.ok(evidence['receipt.json'])
    const created = !['verification', 'headroom', 'create'].includes(failure)
    if (created) {
      assert.equal(evidence['owned-device.json'].udid, udid)
      assert.equal(evidence['owned-device.json'].runtimeVersion, targetFacts.version)
      assert.equal(evidence['owned-device.json'].runtimeBuild, targetFacts.build)
      assert.equal(evidence['owned-device.json'].deviceType, targetFacts.deviceType)
      if (stages.includes('boot')) assert.ok(stages.indexOf('write:owned-device.json') < stages.indexOf('boot'))
      if (failure === 'shutdown') assert.deepEqual(calls.at(-1), ['xcrun', 'simctl', 'shutdown', udid])
      else assert.deepEqual(calls.slice(-2), [['xcrun', 'simctl', 'shutdown', udid], ['xcrun', 'simctl', 'delete', udid]])
    } else assert.ok(!calls.some(call => ['shutdown', 'delete'].includes(call[2])))
    if (failure === 'rehash' || failure === 'migration') assert.ok(!calls.some(call => call[2] === 'install'))
    if (failure === 'headroom-after-create') assert.ok(!calls.some(call => call[2] === 'boot'))
    if (failure === 'shutdown' || failure === 'delete') assert.equal(report.cleanup.status, 'failed')
    if (suite === 'duo-postures') {
      assert.equal(seeds, 1)
      if (discoveryTimeout) {
        assert.deepEqual(evidence['receipt.json'].controlDiscovery, { status: 'timed_out', warning: 'Timed out waiting for Device Hub' })
        const expectedStages = {
          'pose-no-controls': ['flat', 'book', 'tabletop-right', 'book-return', 'tabletop-left', 'folded'],
          'pose-missing-display': ['book'], 'pose-folded-keyboard': ['folded-draft'],
        }
        assert.deepEqual(report.draftVerificationErrors.map(error => error.stage), expectedStages[failure] ?? [])
        if (failure) assert.equal(report.error, 'Duo verification failed at ' + expectedStages[failure].join(', '))
      }
      if (!failure) {
        assert.equal(report.draftAndProcessRetained, true)
        assert.ok(stages.indexOf('pose-prepare:default-unverified') < stages.indexOf('host:open'))
        assert.deepEqual(stages.filter(name => name.startsWith('host:')),
          ['host:observe', 'host:open', 'host:partial', 'host:rotate-right', 'host:rotate-left', 'host:rotate-left', 'host:closed'])
        assert.ok(stages.includes('pose-verify:closed'))
      } else if (failure === 'pose-draft' || failure === 'pose-seed') {
        assert.equal(report.draftVerificationErrors[0].stage, failure === 'pose-seed' ? 'seed' : 'prepare')
        assert.equal(stages.includes('host:closed'), true)
        assert.equal(stages.includes('pose-verify:closed'), false)
      } else {
        assert.equal(report.draftAndProcessRetained, undefined)
        assert.equal(stages.includes('host:partial'), true)
      }
    } else if (suite === 'devicehub-discovery') {
      assert.equal(verifies, 2)
      assert.equal(seeds, 0)
      assert.equal(nativeRuns, 0)
      assert.equal(privateRuns, 0)
      assert.deepEqual(report.stages.map(stage => stage.stage), ['before-tests', failure ? 'failure' : 'after-devicehub-discovery'])
      assert.ok(report.stages.every(stage => stage.deviceHubAX.status === 'native-runner-owns-discovery'))
      if (!failure) assert.equal(report.deviceHubDiscovery.foldAcceptance, 'not-tested')
    } else if (suite === 'server-setup') {
      assert.equal(privateRuns, 1)
      assert.equal(verifies, 2)
      assert.equal(seeds, 0)
      assert.equal(nativeRuns, 0, 'Authenticated XCTest cannot pass through the public command wrapper')
      assert.deepEqual(report.stages.map(stage => stage.stage), ['before-tests'])
      assert.doesNotMatch(JSON.stringify(evidence), /secret-fixture-token/)
      assert.equal(report.credentialScope, 'ephemeral-loopback-fixture')
    } else if (suite === 'offline-chat') {
      assert.equal(seeds, 1)
      assert.equal(nativeRuns, 1)
      assert.equal(privateRuns, 0)
      assert.equal(report.formTestResult, 'not_requested')
      assert.equal(report.offlineChatTestResult, failure ? undefined : 'passed')
      assert.equal(report.offlineServerCleanup.status, 'stopped')
    } else if (!failure) {
      assert.equal(verifies, 3)
      assert.equal(seeds, 1)
      assert.equal(nativeRuns, 2)
      assert.deepEqual(report.screenshots, ['before-tests-display-1.png', 'before-tests-display-3.png',
        'after-form-display-1.png', 'after-form-display-3.png', 'after-offline-chat-display-1.png', 'after-offline-chat-display-3.png'])
      assert.equal(report.uiTestResult, 'passed')
      assert.equal(report.formTestResult, 'passed')
      assert.equal(report.offlineChatTestResult, 'passed')
    }
    if (['xctest', 'skipped-test'].includes(failure)) assert.equal(seeds, 0)
    if (!isDuo) assert.ok(report.stages.every(stage => stage.deviceHubAX.status === 'not-requested-standard-device'))
    assert.ok(!calls.flat().some(value => ['all', 'booted', 'erase', 'build', 'build-for-testing', '-downloadPlatform'].includes(value)))
  })
}

test('public harness contains no private local paths or private hinge APIs and preserves real keyboard/discard guards', () => {
  const source = readFileSync(new URL('./installed-app-qa/DuoInstalledAppTests.swift', import.meta.url), 'utf8')
  const readme = readFileSync(new URL('./installed-app-qa/README.md', import.meta.url), 'utf8')
  assert.doesNotMatch(source + readme, /\/Users\/zen|\/Volumes\/Zen|UIHinge|CoreSimulator|setHinge|objc_msgSend/)
  assert.match(source, /key\.exists && key\.isHittable/)
  assert.match(source, /contains\(frame\)/)
  assert.match(source, /"appRotationDirectionVerified": false/)
  assert.match(source, /Close-discard precondition/)
  assert.doesNotMatch(source, /item\("server-profile-test"\)\.tap|item\("chat-send"\)\.tap|tap\(item\("chat-send"\)\)/)
})
