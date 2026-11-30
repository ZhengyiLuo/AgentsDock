import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statfsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUNDLE_ID, DUO_DEVICE_TYPE, DUO_MINIMUM_FREE_BYTES, launchedPID, processIsAlive } from './ios-duo-smoke.mjs'
import { cleanupOfflineResponder, seedOfflineCache, startOfflineResponder } from './ios-offline-chat-fixture.mjs'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const SHA = /^[0-9a-f]{40}$/
const SHA256 = /^[0-9a-f]{64}$/
const REPOSITORY = 'ZhengyiLuo/AgentsDock'

// These exact pairs were observed in the hosted image's available runtime and
// supportedDeviceTypes inventory. Every run revalidates that relationship.
export const NATIVE_QA_TARGETS = {
  duo: { label: 'Duo', family: 'duo', deviceType: DUO_DEVICE_TYPE,
    runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4', version: '27.2', build: '24B91016s' },
  'duo-27-1': { label: 'Duo-27-1', family: 'duo', deviceType: DUO_DEVICE_TYPE,
    runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-1', version: '27.1', build: '24A94425' },
  phone: { label: 'Phone', family: 'phone', deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro',
    runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2', version: '27.2', build: '24B8117' },
  ipad: { label: 'iPad', family: 'ipad', deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-11-inch-M5-12GB',
    runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2', version: '27.2', build: '24B8117' },
}

export function selectNativeQATarget(runtimes, types, target) {
  assert.ok(Object.hasOwn(NATIVE_QA_TARGETS, target), 'An explicit supported native target is required')
  const selected = NATIVE_QA_TARGETS[target]
  assert.ok(types.some(type => type.identifier === selected.deviceType), 'Exact requested device type is unavailable')
  const matches = runtimes.filter(runtime => runtime.identifier === selected.runtime)
  assert.equal(matches.length, 1, 'Exact requested runtime is unavailable or ambiguous')
  const runtime = matches[0]
  assert.equal(runtime.isAvailable, true)
  assert.equal(runtime.version, selected.version)
  assert.equal(runtime.buildversion, selected.build)
  assert.ok(runtime.supportedDeviceTypes?.some(type => type.identifier === selected.deviceType),
    'Runtime must explicitly support the requested device; never substitute a different model')
  return selected
}

export function simulatorDisplays(output) {
  const displays = new Map()
  // Parse documented enumerate metadata, not port UUIDs or display dimensions.
  // Integrated screens are capture targets; virtual TVOut/CarPlay/Scene entries
  // remain diagnostic metadata and are never mistaken for a physical pose.
  const blocks = output.matchAll(/(?:^|\n)[ \t]+\([0-9]+\) [^\n]*:\n([^]*?)(?=\n[ \t]+\([0-9]+\) [^\n]*:\n|\nPort:|$)/g)
  for (const [, body] of blocks) {
    const field = name => new RegExp(`^[ \\t]*${name}:[ \\t]*([^\\r\\n]+)$`, 'm').exec(body)?.[1].trim()
    const id = field('Screen ID')
    if (!id) continue
    assert.match(id, /^[1-9][0-9]*$/)
    assert.ok(Number.isSafeInteger(Number(id)))
    const pixels = /^\{([0-9]+),[ \t]*([0-9]+)\}$/.exec(field('Pixel Size') ?? '')
    const display = { id, name: field('Name') ?? '', deviceName: field('Device Name') ?? '', type: field('Screen Type') ?? '',
      pixels: pixels ? { width: Number(pixels[1]), height: Number(pixels[2]) } : null,
      orientation: field('UI Orientation') ?? 'unreported' }
    assert.equal(displays.has(id), false, 'Display IDs must be unique')
    displays.set(id, display)
  }
  assert.ok(displays.size > 0 && displays.size <= 32, 'No bounded display metadata was enumerated')
  return [...displays.values()]
}

export function captureSimulatorDisplays({ run, udid, directory, stage, knownDisplays }) {
  const displays = knownDisplays ?? simulatorDisplays(run('xcrun', ['simctl', 'io', udid, 'enumerate'], 30_000))
  const targets = displays.filter(display => display.type === 'Integrated')
  assert.ok(targets.length > 0, 'No integrated Simulator display was enumerated')
  const screenshots = [], errors = []
  for (const display of targets) {
    const file = `${stage}-display-${display.id}.png`
    try {
      run('xcrun', ['simctl', 'io', udid, 'screenshot', `--display=${display.id}`, path.join(directory, file)], 30_000)
      screenshots.push(file)
    } catch (error) { errors.push({ displayId: display.id, error: String(error.message).slice(0, 2000) }) }
  }
  return { displays, screenshots, errors, postureInference: 'none' }
}

export function ownedDeviceHubEvidence(snapshot, owned) {
  assert.equal(snapshot.bundleId, 'com.apple.dt.Devices')
  assert.match(owned.udid, UUID)
  assert.ok(typeof owned.name === 'string' && owned.name.length > 0)
  const matches = []
  let nodes = 0
  const visit = (node, ancestors, location, depth) => {
    if (!node || typeof node !== 'object' || ++nodes > 500 || depth > 14 || matches.length >= 16) return
    const fields = ['name', 'title', 'identifier', 'value']
    // TableRow.Device.<UUID> is an observed DeviceHub AX identifier, not a
    // guessed command or substring match against an unrelated device row.
    const exactRow = typeof node.identifier === 'string' &&
      node.identifier.toLowerCase() === `TableRow.Device.${owned.udid}`.toLowerCase()
    const matchedBy = exactRow || fields.some(key => typeof node[key] === 'string' && node[key].toLowerCase() === owned.udid.toLowerCase())
      ? 'uuid' : fields.some(key => node[key] === owned.name) ? 'name' : null
    if (matchedBy) matches.push({ matchedBy, location, role: node.role ?? 'unreported',
      selected: node.selected === true || ancestors.some(parent => parent.role === 'AXRow' && parent.selected === true) })
    if (Array.isArray(node.children)) node.children.slice(0, 500).forEach((child, index) =>
      visit(child, [...ancestors, node], `${location}.${index}`, depth + 1))
  }
  const processes = Array.isArray(snapshot.processes) ? snapshot.processes.slice(0, 8) : []
  processes.forEach((process, processIndex) => {
    if (Array.isArray(process.windows)) process.windows.slice(0, 32).forEach((window, windowIndex) =>
      visit(window, [], `${processIndex}.${windowIndex}`, 0))
  })
  return { windowsPresent: processes.some(process => process.windowCount > 0), matches,
    selectionStatus: matches.some(match => match.selected) ? 'observed_selected'
      : matches.length ? 'observed_not_confirmed' : 'not_observed',
    selectionPerformed: false, postureActionsPerformed: false }
}

export async function captureDeviceHubReadiness({ run, write, wait, owned, stage, deviceHub, script,
  now = () => performance.now() }) {
  const started = now()
  const remaining = () => Math.max(0, Math.floor(45_000 - (now() - started)))
  const report = { schemaVersion: 1, status: 'starting', deadlineMs: 45_000,
    ownedDevice: { name: owned.name, udid: owned.udid }, attempts: [],
    selectionPerformed: false, postureActionsPerformed: false }
  let snapshot
  try {
    // This function is called only after the hosted runner/ownership gates.
    // Foreground launch allows the disposable runner to create a real window.
    run('/usr/bin/open', ['-a', deviceHub], Math.min(15_000, remaining()))
    for (let attempt = 1; attempt <= 45 && remaining() > 0; attempt += 1) {
      const entry = { attempt, elapsedMs: Math.round(now() - started) }
      try {
        snapshot = JSON.parse(run('/usr/bin/osascript', ['-l', 'JavaScript', script,
          owned.name, '--hosted-full-window-trees', '--readiness-probe'], Math.min(8_000, remaining())))
        const file = `${stage}-devicehub-ax-${String(attempt).padStart(2, '0')}.json`
        write(file, snapshot)
        entry.path = file
        entry.status = snapshot.status
        if (snapshot.status === 'permission_denied') {
          report.status = 'permission_denied'
          report.attempts.push(entry)
          break
        }
        report.ownedTarget = ownedDeviceHubEvidence(snapshot, owned)
        entry.windowsPresent = report.ownedTarget.windowsPresent
        entry.exactTargetMatches = report.ownedTarget.matches.length
        if (['captured', 'partial'].includes(snapshot.status) && report.ownedTarget.windowsPresent && entry.exactTargetMatches > 0) {
          report.status = 'owned_target_observed'
          report.attempts.push(entry)
          break
        }
      } catch (error) {
        entry.status = 'probe_failed'
        entry.error = String(error.message).slice(0, 2000)
      }
      report.attempts.push(entry)
      if (remaining() > 0) await wait(Math.min(1_000, remaining()))
    }
    if (report.status === 'starting') report.status = report.ownedTarget?.windowsPresent
      ? 'windows_ready_owned_target_missing' : 'window_readiness_timeout'
  } catch (error) {
    report.status = 'launch_failed'
    report.error = String(error.message).slice(0, 2000)
  }
  report.elapsedMs = Math.round(now() - started)
  if (snapshot) write(`${stage}-devicehub-ax.json`, snapshot)
  write(`${stage}-devicehub-readiness.json`, report)
  return { status: report.status, path: `${stage}-devicehub-readiness.json`,
    ownedTarget: report.ownedTarget ?? null }
}

export function hostedContext(env, platform = process.platform) {
  assert.equal(platform, 'darwin', 'Native QA runs only on a macOS hosted runner')
  assert.equal(env.GITHUB_ACTIONS, 'true')
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(env.GITHUB_REPOSITORY, REPOSITORY)
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch')
  assert.match(env.GITHUB_RUN_ID ?? '', /^[0-9]+$/)
  assert.match(env.GITHUB_RUN_ATTEMPT ?? '', /^[0-9]+$/)
  assert.match(env.ARTIFACT_SOURCE_SHA ?? '', SHA)
  assert.equal(env.ARTIFACT_SOURCE_SHA.length, 40)
  assert.match(env.SOURCE_SHA ?? '', SHA)
  assert.equal(env.SOURCE_SHA.length, 40)
  assert.equal(env.SOURCE_SHA, env.GITHUB_SHA)
  assert.ok(Object.hasOwn(NATIVE_QA_TARGETS, env.ARTIFACT_DEVICE_TARGET), 'Explicit supported native target required')
  const target = env.ARTIFACT_DEVICE_TARGET
  assert.ok(['layout', 'offline-chat', 'server-setup', 'devicehub-discovery', 'duo-postures'].includes(env.ARTIFACT_SUITE), 'Explicit native suite required')
  const suite = env.ARTIFACT_SUITE
  assert.ok(suite !== 'server-setup' || ['phone', 'ipad'].includes(target), 'Authenticated suite is restricted to ordinary phone/iPad')
  assert.ok(!['devicehub-discovery', 'duo-postures'].includes(suite) || ['duo', 'duo-27-1'].includes(target), 'DeviceHub discovery requires an explicit Duo')
  return { runID: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT,
    target, suite,
    infrastructureSource: env.SOURCE_SHA,
    source: env.ARTIFACT_SOURCE_SHA,
    name: `AgentsDock-${NATIVE_QA_TARGETS[target].label}-Artifact-QA-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}` }
}

export function validateVerification(receipt, context, expectedApp, hashes) {
  assert.equal(receipt.schemaVersion, 1)
  assert.equal(receipt.verified, true, 'Artifact must have a successful verifier receipt')
  assert.equal(receipt.repository, REPOSITORY)
  assert.equal(receipt.workflow, '.github/workflows/ios-mobile-qa.yml')
  assert.equal(receipt.source, context.source)
  assert.equal(receipt.infrastructureSource, context.infrastructureSource)
  assert.equal(receipt.manifest?.sourceCommit, context.source)
  assert.equal(String(receipt.verificationRunID), context.runID, 'Verification must belong to this workflow run')
  assert.equal(String(receipt.verificationRunAttempt), context.runAttempt, 'Verification must belong to this workflow attempt')
  assert.equal(receipt.app, expectedApp)
  assert.match(receipt.manifest?.executableSHA256 ?? '', SHA256)
  assert.match(receipt.manifest?.javascriptSHA256 ?? '', SHA256)
  assert.equal(hashes.executableSHA256, receipt.manifest.executableSHA256, 'Verified app executable changed')
  assert.equal(hashes.javascriptSHA256, receipt.manifest.javascriptSHA256, 'Verified JavaScript changed')
  return receipt
}

export function createArtifactBoundaryVerifier({ readReceipt, readHashes, verifyMetadata, context, app }) {
  let baseline, baselineReceipt
  return () => {
    const receipt = readReceipt()
    const hashes = readHashes()
    assert.match(hashes.infoPlistSHA256 ?? '', SHA256)
    validateVerification(receipt, context, app, hashes)
    if (!baseline) {
      verifyMetadata(receipt)
      assert.deepEqual(readHashes(), hashes, 'Artifact changed during initial native metadata verification')
      baseline = { ...hashes }
      baselineReceipt = structuredClone(receipt)
    } else {
      // SDK/platform/ABI metadata is a property of these exact bytes. Rehash all
      // three files at every install/seed boundary without relaunching Xcode
      // tools while a fresh simulator is performing expensive first-boot work.
      assert.deepEqual(hashes, baseline, 'Artifact bytes changed after native metadata verification')
      assert.deepEqual(receipt, baselineReceipt, 'Artifact verification receipt changed after native metadata verification')
    }
    return { ...receipt, infoPlistSHA256: hashes.infoPlistSHA256 }
  }
}

export function captureHostDiagnostics({ run, write, owned, stage, includeSimulatorLog = false }) {
  assert.match(owned.udid, UUID)
  assert.ok(['before-boot', 'before-install-failure'].includes(stage))
  const report = { stage, udid: owned.udid, readings: [], noProcessArguments: true }
  const commands = [
    ['/usr/bin/vm_stat', []],
    ['/usr/sbin/sysctl', ['hw.memsize', 'vm.swapusage']],
    ['/bin/ps', ['-axo', 'pid,ppid,%cpu,%mem,rss,comm']],
  ]
  if (includeSimulatorLog) {
    const predicate = `eventMessage CONTAINS[c] "${owned.udid}" OR ((process == "CoreSimulatorService" OR subsystem BEGINSWITH "com.apple.CoreSimulator") AND (eventMessage CONTAINS[c] "failed" OR eventMessage CONTAINS[c] "error" OR eventMessage CONTAINS[c] "migration"))`
    commands.push(['/usr/bin/log', ['show', '--style', 'compact', '--last', '10m', '--predicate', predicate]])
    commands.push(['xcrun', ['simctl', 'spawn', owned.udid, 'log', 'show', '--style', 'compact',
      '--last', '10m', '--predicate', 'process == "installd" OR process == "installcoordinationd"']])
    commands.push(['xcrun', ['simctl', 'get_app_container', owned.udid, BUNDLE_ID, 'app']])
  }
  for (const [command, args] of commands) {
    try { report.readings.push({ command, args, output: run(command, args, 10_000).slice(0, 128_000) }) }
    catch (error) { report.readings.push({ command, args, error: String(error.message).slice(0, 1000) }) }
  }
  write(`${stage}-host-diagnostics.json`, report)
  return { path: `${stage}-host-diagnostics.json`, simulatorLogRequested: includeSimulatorLog }
}

export function captureDeviceHubProcessDiagnostics({ run, write, owned, context, stage }) {
  validateOwnership(owned, context)
  assert.ok(['devicehub-discovery', 'duo-postures'].includes(context.suite))
  assert.ok(['before', 'after'].includes(stage))
  const report = { schemaVersion: 1, stage, udid: owned.udid, processes: [], logStatus: 'pending' }
  try {
    const found = run('/usr/bin/pgrep', ['-x', 'DevicesTrampoline|DeviceHub|DevicesSystemUpdater'], 10_000).trim()
    const pids = [...new Set(found ? found.split(/\s+/) : [])]
    assert.ok(pids.length <= 16)
    assert.ok(pids.every(pid => /^[1-9][0-9]*$/.test(pid) && Number(pid) <= 2147483647))
    if (pids.length) {
      report.processes = run('/bin/ps', ['-p', pids.join(','), '-o', 'pid=,ppid=,etime=,comm='], 10_000)
        .split('\n').filter(Boolean).slice(0, 16).map(line => line.slice(0, 2048))
    }
    report.processStatus = pids.length ? 'observed' : 'not_observed'
  } catch { report.processStatus = 'no_matching_process_or_query_failed' }
  try {
    run('/usr/bin/log', ['show', '--style', 'compact', '--last', '10m', '--predicate',
      'process == "DevicesTrampoline" OR process == "DeviceHub" OR process == "DevicesSystemUpdater"'], 20_000)
    report.logStatus = 'captured_in_command_log'
  } catch { report.logStatus = 'query_failed' }
  write(`${stage}-devicehub-processes.json`, report)
  return report
}

export function appPayloadHashes(directory) {
  assert.equal(realpathSync(directory), directory, 'App must be a canonical directory')
  const files = {}
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  let totalBytes = 0, entries = 0
  const visit = relative => {
    const file = path.join(directory, relative)
    const info = lstatSync(file)
    assert.ok(!info.isSymbolicLink(), 'Packaged app links are forbidden')
    assert.ok(++entries <= 65536, 'App inventory exceeds package entry bound')
    if (info.isDirectory()) {
      for (const name of readdirSync(file).sort()) visit(path.join(relative, name))
    } else {
      assert.ok(info.isFile())
      totalBytes += info.size
      assert.ok(totalBytes <= 2 * 1024 ** 3)
      const digest = createHash('sha256')
      const descriptor = openSync(file, 'r')
      let bytes = 0
      try {
        for (let count; (count = readSync(descriptor, buffer, 0, buffer.length, null)) > 0;) {
          bytes += count
          assert.ok(bytes <= info.size, 'Packaged file changed during inventory')
          digest.update(buffer.subarray(0, count))
        }
      } finally { closeSync(descriptor) }
      assert.equal(bytes, info.size, 'Packaged file changed during inventory')
      files[relative] = digest.digest('hex')
    }
  }
  visit('')
  for (const required of ['AgentsDock', 'main.jsbundle', 'Info.plist']) assert.match(files[required] ?? '', SHA256)
  return files
}

export function installVerifiedApp({ run, owned, context, app, verifyArtifact, verifyInstalledPayload, write }) {
  validateOwnership(owned, context)
  const report = { status: 'starting', udid: owned.udid, installAttempts: 1, timeoutMs: 300_000 }
  try {
    run('xcrun', ['simctl', 'install', owned.udid, app], report.timeoutMs)
    report.status = 'installed'
  } catch (error) {
    report.status = 'failed'
    if (error?.cause?.code !== 'ETIMEDOUT') {
      write('installation-status.json', report)
      throw error
    }
    report.cliTimedOut = true
    try {
      const devices = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', '--json'], 30_000)).devices
      assertSeedDevice({ owned, context, devices })
      verifyArtifact()
      const installed = run('xcrun', ['simctl', 'get_app_container', owned.udid, BUNDLE_ID, 'app'], 30_000).trim()
      assert.ok(installed.includes(`/Devices/${owned.udid}/data/Containers/Bundle/Application/`))
      verifyInstalledPayload(installed)
      report.status = 'reconciled_completed'
      report.registeredPayloadMatches = true
    } catch (failure) {
      report.reconciliationFailure = String(failure.message).slice(0, 2000)
      write('installation-status.json', report)
      throw new Error('Installation timed out and the exact registered payload could not be verified', { cause: failure })
    }
  }
  write('installation-status.json', report)
  return report
}

export function validateInstalledMetadata(info, manifest, architecture, executableBuild) {
  assert.equal(info.CFBundleExecutable, 'AgentsDock')
  assert.equal(manifest.bundleId, BUNDLE_ID)
  assert.equal(info.CFBundleIdentifier, manifest.bundleId)
  assert.equal(typeof manifest.version, 'string')
  assert.equal(typeof manifest.build, 'string')
  assert.equal(info.CFBundleShortVersionString, manifest.version)
  assert.equal(info.CFBundleVersion, manifest.build)
  assert.equal(manifest.platform, 'iPhoneSimulator')
  assert.deepEqual(info.CFBundleSupportedPlatforms, ['iPhoneSimulator'])
  assert.deepEqual(info.UIDeviceFamily, [1, 2])
  assert.equal(info.UIRequiresFullScreen, false)
  assert.equal(info.MinimumOSVersion, '16.4')
  assert.equal(manifest.sdk, 'iphonesimulator27.2')
  assert.equal(info.DTSDKName, manifest.sdk)
  assert.equal(info.DTXcodeBuild, manifest.xcode)
  assert.match(info.DTXcode ?? '', /^[0-9]{4}$/)
  assert.ok(Number(info.DTXcode) >= 2720)
  assert.equal(manifest.architecture, 'arm64')
  assert.equal(architecture, manifest.architecture)
  const records = field => [...executableBuild.matchAll(new RegExp(`^\\s*${field} (\\S+)\\s*$`, 'gm'))].map(match => match[1])
  assert.deepEqual(records('platform'), ['IOSSIMULATOR'])
  assert.deepEqual(records('sdk'), ['27.2'])
  assert.deepEqual(records('minos'), ['16.4'])
}

export function validateOwnership(owned, context) {
  assert.equal(owned.schemaVersion, 1)
  assert.match(owned.udid ?? '', UUID)
  for (const key of ['runID', 'runAttempt', 'source', 'infrastructureSource', 'name', 'target', 'suite']) assert.equal(owned[key], context[key], `Owned device ${key} mismatch`)
  assert.ok(Object.hasOwn(NATIVE_QA_TARGETS, context.target))
  assert.equal(owned.deviceType, NATIVE_QA_TARGETS[context.target].deviceType)
  assert.equal(owned.runtime, NATIVE_QA_TARGETS[context.target].runtime)
}

export function cleanupOwnedDevice({ run, owned, context }) {
  validateOwnership(owned, context)
  const inventory = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', '--json'], 30_000)).devices
  const matches = Object.entries(inventory).flatMap(([runtime, devices]) => devices
    .filter(device => device.udid === owned.udid).map(device => ({ ...device, runtime })))
  assert.ok(matches.length <= 1, 'Owned UUID must be unique')
  if (!matches.length) return { status: 'already_absent', udid: owned.udid }
  const actual = matches[0]
  assert.equal(actual.name, owned.name, 'Refusing to clean a renamed/unowned simulator')
  assert.equal(actual.runtime, owned.runtime)
  assert.equal(actual.deviceTypeIdentifier, owned.deviceType)
  let shutdown = 'already_shutdown'
  if (actual.state !== 'Shutdown') {
    run('xcrun', ['simctl', 'shutdown', owned.udid], 60_000)
    shutdown = 'passed'
  }
  run('xcrun', ['simctl', 'delete', owned.udid], 60_000)
  return { status: 'deleted', udid: owned.udid, shutdown }
}

function assertSeedDevice({ owned, context, devices }) {
  validateOwnership(owned, context)
  const matches = Object.entries(devices).flatMap(([runtime, values]) => values
    .filter(device => device.udid === owned.udid).map(device => ({ ...device, runtime })))
  assert.equal(matches.length, 1)
  const actual = matches[0]
  assert.equal(actual.name, owned.name)
  assert.equal(actual.runtime, owned.runtime)
  assert.equal(actual.deviceTypeIdentifier, owned.deviceType)
  assert.equal(actual.state, 'Booted')
}

function ownedAppPID(launchctl) {
  const pids = launchctl.split('\n').filter(line => line.includes(`UIKitApplication:${BUNDLE_ID}[`))
    .map(line => /^\s*([1-9][0-9]*)\s/.exec(line)?.[1]).filter(Boolean)
  assert.ok(pids.length <= 1, 'Expected at most one running owned app process')
  return pids.length ? Number(pids[0]) : null
}

// A first launch on a freshly booted Duo can outlast simctl's client. Check
// the installed candidate's live process before treating a timeout as failure.
export function launchInstalledApp({ run, owned, context }) {
  validateOwnership(owned, context)
  try {
    const output = run('xcrun', ['simctl', 'launch', owned.udid, BUNDLE_ID], 180_000)
    return { pid: launchedPID(output), status: 'launched' }
  } catch (error) {
    if (error?.cause?.code !== 'ETIMEDOUT') throw error
    const devices = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', '--json'], 30_000)).devices
    assertSeedDevice({ owned, context, devices })
    const processes = run('xcrun', ['simctl', 'spawn', owned.udid, 'launchctl', 'list'], 30_000)
    const pid = ownedAppPID(processes)
    assert.ok(pid, 'Timed-out launch has no live process for the installed app')
    return { pid, status: 'reconciled_running' }
  }
}

export function assertSeedBoundary({ owned, context, devices, launchctl }) {
  assertSeedDevice({ owned, context, devices })
  assert.equal(ownedAppPID(launchctl), null, 'Stop the exact owned app before writing its cache')
}

export function stopOwnedAppForSeed({ owned, context, run }) {
  validateOwnership(owned, context)
  const devices = () => JSON.parse(run('xcrun', ['simctl', 'list', 'devices', '--json'], 60_000)).devices
  const processes = () => run('xcrun', ['simctl', 'spawn', owned.udid, 'launchctl', 'list'], 30_000)
  assertSeedDevice({ owned, context, devices: devices() })
  const previousPID = ownedAppPID(processes())
  let status = 'already_stopped'
  if (previousPID != null) {
    try {
      run('xcrun', ['simctl', 'terminate', owned.udid, BUNDLE_ID], 30_000)
      status = 'terminated'
    } catch (error) {
      // XCTest can exit the AUT between the observation and terminate. Only
      // that explicit error plus a fresh absence observation permits seeding.
      if (!/found nothing to terminate|no such process|(?:app|application).*not running/i.test(String(error.message))
        || ownedAppPID(processes()) != null) throw error
      status = 'exited_during_termination'
    }
  }
  const inventory = devices()
  assertSeedBoundary({ owned, context, devices: inventory, launchctl: processes() })
  const result = { status, previousPID, appStopped: true, udid: owned.udid }
  if (context.suite === 'duo-postures') {
    const actual = inventory[owned.runtime].find(device => device.udid === owned.udid)
    result.postureInventory = { runID: context.runID, runAttempt: context.runAttempt, source: context.source,
      device: { udid: actual.udid, name: actual.name, state: actual.state, isAvailable: actual.isAvailable,
        deviceTypeIdentifier: actual.deviceTypeIdentifier }, runtime: owned.runtime,
      uniqueName: Object.values(inventory).flat().filter(device => device.name === owned.name).length === 1 }
  }
  return result
}

export async function runArtifactNativeQA({ run, write, wait, verifyArtifact, checkHeadroom,
  captureAX, hostDiagnostics, runServerSetup, discoverDeviceHub, runPoseDraft, verifyInstalledPayload, seedOfflineFixture, cleanupOfflineFixture, app, directory, products, xctestrun, configureScript, context }) {
  const duo = NATIVE_QA_TARGETS[context.target]?.family === 'duo'
  const pose = duo ? 'default-unverified' : 'not-applicable-standard-device'
  const report = { schemaVersion: 1, status: 'failed', ...context, pose,
    nativeAcceptance: 'pending', duoAcceptance: duo ? 'pending' : 'not-tested',
    foldAcceptance: duo ? 'pending' : 'not-applicable-standard-device', visualReview: 'pending',
    providerTurns: 0, savedCredentials: false, productRebuilt: false, screenshots: [], stages: [] }
  let owned
  const simctl = (args, timeout = 60_000) => run('xcrun', ['simctl', ...args], timeout)
  const capture = async stage => {
    const facts = { stage }
    const knownDisplays = context.suite === 'duo-postures' ? report.stages[0]?.displayCapture?.displays : undefined
    try {
      facts.displayCapture = captureSimulatorDisplays({ run, udid: owned.udid, directory, stage, knownDisplays })
      report.screenshots.push(...facts.displayCapture.screenshots)
    } catch (error) { facts.screenshotError = String(error.message).slice(0, 2000) }
    try {
      if (['devicehub-discovery', 'duo-postures'].includes(context.suite)) facts.deviceHubAX = { status: 'native-runner-owns-discovery' }
      else facts.deviceHubAX = duo ? await captureAX(stage, owned) : { status: 'not-requested-standard-device' }
    }
    catch (error) { facts.deviceHubAX = { status: 'unavailable', error: String(error.message).slice(0, 2000) } }
    report.stages.push(facts)
  }
  try {
    const verification = verifyArtifact()
    report.artifactRunId = verification.runId
    report.artifactId = verification.artifactId
    checkHeadroom()
    const runtimes = JSON.parse(simctl(['list', 'runtimes', '--json'])).runtimes
    const types = JSON.parse(simctl(['list', 'devicetypes', '--json'])).devicetypes
    const target = selectNativeQATarget(runtimes, types, context.target)
    const runtime = target.runtime
    const udid = simctl(['create', context.name, target.deviceType, runtime]).trim()
    assert.match(udid, UUID, 'Create must return exactly one owned UUID')
    owned = { schemaVersion: 1, ...context, udid, runtime, runtimeVersion: target.version,
      runtimeBuild: target.build, deviceType: target.deviceType }
    // Persist ownership before boot, including run/attempt/source identity, so
    // the always() cleanup step remains safe after interruption.
    write('owned-device.json', owned)
    report.device = owned
    checkHeadroom()
    if (hostDiagnostics) report.beforeBootDiagnostics = hostDiagnostics('before-boot', owned, false)
    simctl(['boot', udid])
    const boot = simctl(['bootstatus', udid, '-b'], 300_000)
    assert.doesNotMatch(boot, /migration failed/i, 'bootstatus can exit zero even after a migration failure')
    const installVerification = verifyArtifact() // Rehash and recheck plist/Mach-O immediately before installation.
    report.installBoundaryVerification = {
      executableSHA256: installVerification.manifest.executableSHA256,
      javascriptSHA256: installVerification.manifest.javascriptSHA256,
      infoPlistSHA256: installVerification.infoPlistSHA256,
      sdk: installVerification.manifest.sdk, source: installVerification.source,
    }
    report.installation = installVerifiedApp({ run, owned, context, app, verifyArtifact, verifyInstalledPayload, write })
    report.initialLaunch = launchInstalledApp({ run, owned, context })
    report.initialAppPID = report.initialLaunch.pid
    await wait(5_000)
    if (context.suite !== 'duo-postures') {
      assert.ok(processIsAlive(simctl(['spawn', udid, 'launchctl', 'list']), report.initialAppPID), 'Verified app exited before UI tests')
    }
    await capture('before-tests')
    if (context.suite === 'duo-postures') {
      const errors = []
      const record = (stage, error) => errors.push({ stage, error: String(error.message).slice(0, 1500) })
      try { report.offlineFixture = await seedOfflineFixture(owned, verifyArtifact()) }
      catch (error) { record('seed', error) }
      let sessionPID = report.initialAppPID
      try {
        report.draftSessionLaunch = launchInstalledApp({ run, owned, context })
        sessionPID = report.draftSessionLaunch.pid
      } catch (error) { record('draft-launch', error) }
      const checkDraft = (phase, pose, stage) => {
        try { runPoseDraft(owned, phase, pose, stage) } catch (error) { record(stage, error) }
      }
      if (!errors.length) checkDraft('pose-prepare', 'default-unverified', 'prepare')
      const prepared = errors.length === 0
      try { report.controlDiscovery = await discoverDeviceHub(owned, 'observe', 'discovery', sessionPID) }
      catch (error) {
        // Each requested control independently verifies the selected device,
        // action and app process. Preserve a slow initial observation as context.
        if (error.code === 'ETIMEDOUT') {
          report.controlDiscovery = { status: 'timed_out', warning: String(error.message).slice(0, 1500) }
        } else { record('discovery', error) }
      }
      for (const [stage, action] of [
        ['flat', 'open'], ['book', 'partial'], ['tabletop-right', 'rotate-right'],
        ['book-return', 'rotate-left'], ['tabletop-left', 'rotate-left'], ['folded', 'closed'],
      ]) {
        try {
          const control = await discoverDeviceHub(owned, action, stage, sessionPID)
          report[stage] = control
          if (!control.sameCandidateProcess) {
            record(stage, new Error('Original app PID and executable were not confirmed by the host'))
          }
        } catch (error) { record(stage, error) }
        await wait(1000)
        await capture(stage)
        if ((report.stages.at(-1)?.displayCapture?.screenshots?.length ?? 0) < 2) record(stage, new Error('Missing one or both Duo display captures'))
      }
      if (prepared) checkDraft('pose-verify', 'closed', 'folded-draft')
      report.draftVerificationErrors = errors
      assert.ok(errors.length === 0, 'Duo verification failed at ' + errors.map(({ stage }) => stage).join(', '))
      report.draftAndProcessRetained = true
      report.status = 'passed_pending_pose_visual_review'
      return report
    }
    if (context.suite === 'devicehub-discovery') {
      assert.equal(typeof discoverDeviceHub, 'function')
      report.deviceHubDiscovery = await discoverDeviceHub(owned)
      await capture('after-devicehub-discovery')
      report.status = 'discovery_completed_pending_review'
      return report
    }
    if (context.suite === 'server-setup') {
      // No token-bearing command, screenshot or exception may pass through the
      // ordinary public command/capture path after this explicit boundary.
      report.privatePhaseStarted = true
      delete report.savedCredentials
      report.credentialScope = 'ephemeral-loopback-fixture'
      assert.equal(typeof runServerSetup, 'function')
      report.realServerSetup = await runServerSetup(owned)
      report.status = report.realServerSetup.status === 'passed' ? 'passed_pending_visual_review' : 'failed'
      return report
    }
    if (context.suite === 'layout') {
      const configured = path.join(products, `${context.target}-form.xctestrun`)
      run('python3', [configureScript, xctestrun, configured, '--pose', pose, '--source', context.source,
        '--target', context.target, '--phase', 'form'], 30_000)
      report.xctestrun = configured
      report.resultBundle = path.join(directory, `${context.target}-form.xcresult`)
      run('xcodebuild', ['test-without-building', '-xctestrun', configured,
        '-destination', `platform=iOS Simulator,id=${udid}`, '-parallel-testing-enabled', 'NO',
        '-maximum-concurrent-test-simulator-destinations', '1', '-only-testing:DuoInstalledAppTests/DuoInstalledAppTests/testUnsavedServerFormKeyboardRotationsAndDismissal',
        '-resultBundlePath', report.resultBundle], 600_000)
      const summary = JSON.parse(run('xcrun', ['xcresulttool', 'get', 'test-results', 'summary', '--path', report.resultBundle], 30_000))
      write('test-summary.json', summary)
      assert.equal(summary.totalTestCount, 1, 'Exactly one native test must actually execute')
      assert.equal(summary.passedTests, 1)
      assert.equal(summary.failedTests, 0)
      assert.equal(summary.skippedTests, 0, 'A skipped disposable-device guard is not acceptance')
      report.formTestResult = 'passed'
      await capture('after-form')
    } else {
      assert.equal(context.suite, 'offline-chat')
      report.formTestResult = 'not_requested'
    }
    report.offlineFixture = await seedOfflineFixture(owned, verifyArtifact())
    write('offline-chat-fixture.json', report.offlineFixture)
    const chatConfiguration = path.join(products, `${context.target}-offline-chat.xctestrun`)
    run('python3', [configureScript, xctestrun, chatConfiguration, '--pose', pose,
      '--source', context.source, '--target', context.target, '--phase', 'offline-chat'], 30_000)
    report.chatResultBundle = path.join(directory, `${context.target}-offline-chat.xcresult`)
    run('xcodebuild', ['test-without-building', '-xctestrun', chatConfiguration,
      '-destination', `platform=iOS Simulator,id=${udid}`, '-parallel-testing-enabled', 'NO',
      '-maximum-concurrent-test-simulator-destinations', '1', '-only-testing:DuoInstalledAppTests/DuoInstalledAppTests/testOfflineChatSidebarDraftAndResizing',
      '-resultBundlePath', report.chatResultBundle], 900_000)
    const chatSummary = JSON.parse(run('xcrun', ['xcresulttool', 'get', 'test-results', 'summary', '--path', report.chatResultBundle], 30_000))
    write('offline-chat-test-summary.json', chatSummary)
    assert.equal(chatSummary.totalTestCount, 1)
    assert.equal(chatSummary.passedTests, 1)
    assert.equal(chatSummary.failedTests, 0)
    assert.equal(chatSummary.skippedTests, 0, 'A skipped offline-chat test is not acceptance')
    report.offlineChatTestResult = 'passed'
    report.uiTestResult = 'passed'
    await capture('after-offline-chat')
    report.status = duo ? 'passed_pending_visual_and_fold_review' : 'passed_pending_visual_review'
  } catch (error) {
    report.error = report.privatePhaseStarted ? 'Private server-setup phase failed; review the sanitized phase receipt.'
      : String(error?.message ?? error).slice(0, 4000)
    if (owned && !report.initialAppPID && hostDiagnostics) {
      report.failureDiagnostics = hostDiagnostics('before-install-failure', owned, true)
    }
    if (owned && !report.privatePhaseStarted) await capture('failure')
  } finally {
    if (owned) {
      try { report.offlineServerCleanup = !['layout', 'offline-chat', 'duo-postures'].includes(context.suite) ? { status: 'not_requested' } : cleanupOfflineFixture(owned) }
      catch (error) {
        report.offlineServerCleanup = { status: 'failed', error: String(error.message).slice(0, 2000) }
        report.status = 'failed'
      }
      try { report.cleanup = cleanupOwnedDevice({ run, owned, context }) }
      catch (error) {
        report.cleanup = { status: 'failed', error: String(error.message).slice(0, 2000) }
        report.status = 'failed'
      }
    }
    write('receipt.json', report)
  }
  return report
}

export function commandOutput(result, command, args) {
  if (result.error) throw new Error(`${command} ${JSON.stringify(args)}: ${result.error.message}`, { cause: result.error })
  if (result.status !== 0) throw new Error(`${command} failed (${result.status ?? result.signal ?? 'unknown'}): ${String(result.stderr ?? '').slice(0, 2000)}`)
  // bootstatus can report migration failure on stderr even with exit zero.
  // Other commands return clean stdout for their JSON/plist consumers.
  return command === 'xcrun' && args[0] === 'simctl' && args[1] === 'bootstatus'
    ? `${result.stdout ?? ''}\n${result.stderr ?? ''}` : result.stdout ?? ''
}

function requireOnePassedTest(run, bundle) {
  const summary = JSON.parse(run('xcrun', ['xcresulttool', 'get', 'test-results', 'summary', '--path', bundle], 30_000))
  assert.equal(summary.totalTestCount, 1)
  assert.equal(summary.passedTests, 1)
  assert.equal(summary.failedTests, 0)
  assert.equal(summary.skippedTests, 0)
  return summary
}

// One Swift process keeps the live AX connection while Node captures the two
// screens after each command. Opening Device Hub repeatedly during simulator
// work can exhaust the hosted Mac's available memory.
function startPostureControl(script, directory, sessionPID) {
  const child = spawn('python3', [script, '--direct-ax', '--session-pid', String(sessionPID),
    '--owned-device', path.join(directory, 'owned-device.json')], { stdio: ['pipe', 'pipe', 'pipe'] })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let failure = '', closed = false
  child.stderr.on('data', data => { failure = (failure + data).slice(-1200) })
  child.on('error', error => { failure = String(error.message) })
  child.stdin.on('error', error => { failure = String(error.message) })
  child.on('close', () => { closed = true })
  const close = () => { child.stdin.end(); if (!closed) child.kill() }
  return { close, async read(action) {
    assert.ok(!closed && !child.killed, 'The Device Hub control session exited: ' + failure)
    let timer
    try {
      child.stdin.write(action + '\n')
      const result = await Promise.race([lines.next(), new Promise((_, reject) => {
        timer = setTimeout(() => {
          close()
          reject(Object.assign(new Error('Timed out waiting for Device Hub: ' + failure), { code: 'ETIMEDOUT' }))
        }, 300_000)
      })])
      assert.ok(!result.done, 'Device Hub control ended: ' + failure)
      return JSON.parse(result.value)
    } finally { clearTimeout(timer) }
  } }
}

export function nativeCommandRecovery(command, args, timeout) {
  const read = command === 'xcrun' && args[0] === 'simctl' && (
    args[1] === 'list' || args[1] === 'get_app_container' ||
    (args[1] === 'io' && args[3] === 'enumerate' && args.length === 4) ||
    (args[1] === 'spawn' && ((args[3] === 'launchctl' && args[4] === 'list' && args.length === 5) ||
      (args[3] === 'log' && args[4] === 'show'))))
  return { timeout: read ? Math.max(timeout, 180_000) : timeout, retryTimeout: read }
}

async function main() {
  const context = hostedContext(process.env)
  assert.ok(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === '--cleanup'))
  const temp = realpathSync(process.env.RUNNER_TEMP)
  const directory = path.join(temp, 'agentsdock-ios-artifact-native-qa')
  let callIndex = 0
  const logPrefix = process.argv[2] === '--cleanup' ? 'cleanup-command' : 'command'
  const run = (command, args, requestedTimeout = 60_000) => {
    const { timeout, retryTimeout } = nativeCommandRecovery(command, args, requestedTimeout)
    const sequence = `${logPrefix}-${String(++callIndex).padStart(3, '0')}`
    const started = performance.now()
    // Live progress deliberately excludes arguments and command output.
    console.log(JSON.stringify({ nativeQACommand: sequence, executable: path.basename(command), state: 'started' }))
    if (existsSync(directory)) writeFileSync(path.join(directory, `${sequence}-started.json`), JSON.stringify({
      command, args, timeout, killSignal: 'SIGKILL', startedAt: new Date().toISOString(),
    }))
    const execute = () => spawnSync(command, args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024 })
    let result = execute()
    if (retryTimeout && result.error?.code === 'ETIMEDOUT') {
      console.log(JSON.stringify({ nativeQACommand: sequence, state: 'retry_read_after_timeout' }))
      result = execute()
    }
    console.log(JSON.stringify({ nativeQACommand: sequence, executable: path.basename(command), state: 'finished',
      durationMs: Math.round(performance.now() - started), exitCode: result.status, signal: result.signal }))
    const failed = result.error || result.status !== 0
    let loggedOutput = result.stdout ?? ''
    if (command === 'xcrun' && args[0] === 'simctl' && args[1] === 'io' && args[3] === 'enumerate') {
      // enumerate also contains unrelated host audio/rendering inventory.
      try { loggedOutput = JSON.stringify({ displays: simulatorDisplays(loggedOutput) }) }
      catch { loggedOutput = 'No recognized display metadata; raw host inventory omitted.' }
    }
    if (existsSync(directory)) writeFileSync(path.join(directory, `${sequence}${failed ? '-failed' : ''}.log`),
      `${command} ${JSON.stringify(args)}\n${loggedOutput}\n${result.stderr ?? ''}`)
    return commandOutput(result, command, args)
  }
  const write = (name, value) => writeFileSync(path.join(directory, name), `${JSON.stringify(value, null, 2)}\n`)
  if (process.argv[2] === '--cleanup') {
    let owned
    try { owned = JSON.parse(readFileSync(path.join(directory, 'owned-device.json'), 'utf8')) }
    catch (error) { if (error.code === 'ENOENT') return; throw error }
    validateOwnership(owned, context)
    let responderError
    if (context.suite === 'server-setup' && existsSync(path.join(directory, 'real-server-phase.json'))) {
      try {
        const { cleanupRealServerFixture } = await import('./ios-real-server-native-qa.mjs')
        const result = await cleanupRealServerFixture({ owned, context, env: process.env,
          fixtureScript: path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'ios-real-server-fixture.py') })
        write('real-server-cleanup.json', result)
        if (result.status === 'failed') responderError = new Error('Private fixture cleanup failed')
      } catch {
        responderError = new Error('Private fixture cleanup failed')
        write('real-server-cleanup.json', { status: 'failed', reason: 'private_fixture_cleanup_failed' })
      }
    }
    try { write('offline-server-cleanup.json', cleanupOfflineResponder({ directory, owned, run })) }
    catch (error) { responderError = error; write('offline-server-cleanup.json', { status: 'failed', error: String(error.message) }) }
    write('cleanup-receipt.json', cleanupOwnedDevice({ run, owned, context }))
    if (responderError) throw responderError
    return
  }
  mkdirSync(directory) // Refuse to replace evidence or start a second owned device.
  const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
  const appPath = path.join(temp, 'agentsdock-ios-qa-verified/unpacked/AgentsDock.app')
  const discoverySuite = context.suite === 'devicehub-discovery'
  const products = path.join(temp, discoverySuite ? 'agentsdock-devicehub-ui-runner/DerivedData/Build/Products' : 'agentsdock-ios-ui-runner/DerivedData/Build/Products')
  const configureScript = path.resolve(scriptDirectory, discoverySuite ? '../tests/devicehub-qa/configure_run.py' : '../tests/installed-app-qa/configure_run.py')
  try {
    const app = realpathSync(appPath)
    assert.equal(app, appPath, 'Verified app must be the exact unpacked artifact, not a symlink')
    const xctestruns = readdirSync(products).filter(name => name.endsWith('.xctestrun'))
    assert.equal(xctestruns.length, 1, 'Exactly one separately built runner xctestrun is required')
    const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
    const verifyMetadataBoundary = createArtifactBoundaryVerifier({
      context, app,
      readReceipt: () => JSON.parse(readFileSync(path.join(temp, 'agentsdock-ios-qa-verified/verification-receipt.json'), 'utf8')),
      readHashes: () => ({
        executableSHA256: hash(path.join(app, 'AgentsDock')),
        javascriptSHA256: hash(path.join(app, 'main.jsbundle')),
        infoPlistSHA256: hash(path.join(app, 'Info.plist')),
      }),
      verifyMetadata: verification => {
        const info = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Info.plist')]))
        const binary = path.join(app, 'AgentsDock')
        const architecture = run('/usr/bin/lipo', ['-archs', binary], 30_000).trim()
        const executableBuild = run('xcrun', ['vtool', '-show-build', binary], 30_000)
        validateInstalledMetadata(info, verification.manifest, architecture, executableBuild)
      },
    })
    let expectedPayload
    const verifyArtifact = () => {
      const verification = verifyMetadataBoundary()
      if (!expectedPayload) expectedPayload = appPayloadHashes(app)
      return verification
    }
    let poseControl
    const report = await runArtifactNativeQA({ run, write, app, directory, products, context, configureScript,
      xctestrun: path.join(products, xctestruns[0]), verifyArtifact,
      verifyInstalledPayload: installed => assert.deepEqual(appPayloadHashes(installed), expectedPayload,
        'Registered app differs from the complete verified package'),
      hostDiagnostics: (stage, owned, includeSimulatorLog) => captureHostDiagnostics({ run, write, owned, stage, includeSimulatorLog }),
      runServerSetup: async owned => {
        write('real-server-phase.json', { ...owned, started: true })
        const { runRealServerNativeQA } = await import('./ios-real-server-native-qa.mjs')
        return runRealServerNativeQA({ owned, context, directory,
          xctestrun: path.join(products, xctestruns[0]), configureScript,
          fixtureScript: path.join(scriptDirectory, 'ios-real-server-fixture.py'), env: process.env })
      },
      runPoseDraft: (owned, phase, pose, stage) => {
        validateOwnership(owned, context)
        assert.equal(context.suite, 'duo-postures')
        const config = path.join(products, `duo-${stage}-${phase}.xctestrun`)
        run('python3', [configureScript, path.join(products, xctestruns[0]), config,
          '--pose', pose, '--source', context.source, '--target', context.target, '--phase', phase], 30_000)
        const method = phase === 'pose-prepare' ? 'testPrepareRetainedDraftForPosture' : 'testVerifyRetainedDraftAfterPosture'
        const bundle = path.join(directory, `draft-${stage}.xcresult`)
        run('xcodebuild', ['test-without-building', '-xctestrun', config,
          '-destination', `platform=iOS Simulator,id=${owned.udid}`, '-parallel-testing-enabled', 'NO',
          `-only-testing:DuoInstalledAppTests/DuoInstalledAppTests/${method}`, '-resultBundlePath', bundle], 300_000)
        requireOnePassedTest(run, bundle)
      },
      discoverDeviceHub: async (owned, action = 'observe', stage = 'discovery', sessionPID) => {
        validateOwnership(owned, context)
        if (action === 'observe' && context.suite !== 'duo-postures') captureDeviceHubProcessDiagnostics({ run, write, owned, context, stage: 'before' })
        try {
          if (context.suite === 'duo-postures') {
            poseControl ??= startPostureControl(path.resolve(scriptDirectory, '../tests/devicehub-qa/configure_run.py'), directory, sessionPID)
            let observed
            try { observed = await poseControl.read(action) } catch (error) {
              poseControl.close()
              poseControl = undefined
              throw error
            }
            if (Number.isSafeInteger(observed.hostWindowID) && observed.hostWindowID > 0) {
              const screenshot = `devicehub-${stage}-window.png`
              try {
                run('/usr/sbin/screencapture', ['-x', '-o', '-l', String(observed.hostWindowID), path.join(directory, screenshot)], 15_000)
                observed.hostScreenshot = screenshot
              } catch { observed.hostScreenshotError = 'Could not capture this owned Device Hub window' }
            }
            write(`devicehub-${stage}-observations.json`, observed)
            assert.notEqual(observed.status, 'failed', observed.error)
            assert.equal(observed.runID, context.runID)
            assert.equal(observed.source, context.source)
            assert.equal(observed.infrastructureSource, context.infrastructureSource)
            assert.equal(observed.ownedDeviceUUID, owned.udid)
            assert.equal(observed.ownedRowSelected, true)
            assert.equal(observed.requestedAction, action)
            assert.equal(observed.postureActionsPerformed, action !== 'observe')
            return { action, status: observed.status, sameCandidateProcess: observed.sameCandidateProcess === true, foldAcceptance: 'pending-visual-review' }
          }
          const macProducts = path.join(temp, 'agentsdock-devicehub-ui-runner/DerivedData/Build/Products')
          const templates = readdirSync(macProducts).filter(name => name.endsWith('.xctestrun') && !name.startsWith('owned-devicehub-'))
          assert.equal(templates.length, 1)
          const configured = path.join(macProducts, `owned-devicehub-${stage}.xctestrun`)
          run('python3', [path.resolve(scriptDirectory, '../tests/devicehub-qa/configure_run.py'),
            path.join(macProducts, templates[0]), configured, '--action', action,
            '--owned-device', path.join(directory, 'owned-device.json')], 90_000)
          const resultBundle = path.join(directory, `devicehub-${stage}.xcresult`)
          const output = run('xcodebuild', ['test-without-building', '-xctestrun', configured,
            '-destination', 'platform=macOS,arch=arm64', '-parallel-testing-enabled', 'NO',
            '-only-testing:DeviceHubDiscoveryTests/DeviceHubDiscoveryTests/testDiscoverOwnedDevice',
            '-resultBundlePath', resultBundle], 255_000)
          const summary = requireOnePassedTest(run, resultBundle)
          write(`devicehub-${stage}-test-summary.json`, summary)
          const marker = 'AGENTSDOCK_DEVICEHUB_CHECKPOINT '
          const checkpoints = output.split('\n').filter(line => line.startsWith(marker))
            .map(line => JSON.parse(line.slice(marker.length))).filter(row => row.checkpoint === 'devicehub-native-final')
          assert.equal(checkpoints.length, 1)
          const observed = checkpoints[0]
          assert.equal(observed.runID, context.runID)
          assert.equal(observed.source, context.source)
          assert.equal(observed.infrastructureSource, context.infrastructureSource)
          assert.equal(observed.ownedDeviceUUID, owned.udid)
          assert.equal(observed.ownedRowSelected, true)
          assert.equal(observed.requestedAction, action)
          assert.equal(observed.postureActionsPerformed, action !== 'observe')
          write(`devicehub-${stage}-observations.json`, observed)
          return { action, resultBundle, status: observed.status, foldAcceptance: 'pending-visual-review' }
        } finally {
          if (action === 'observe' && context.suite !== 'duo-postures') captureDeviceHubProcessDiagnostics({ run, write, owned, context, stage: 'after' })
        }
      },
      wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
      seedOfflineFixture: async (owned, verification) => {
        validateOwnership(owned, context)
        assert.equal(verification.source, owned.source)
        assert.ok(verification.offlineContract, 'Source-pinned offline cache contract is required')
        write('offline-app-stop.json', stopOwnedAppForSeed({ owned, context, run }))
        const installed = realpathSync(run('xcrun', ['simctl', 'get_app_container', owned.udid, BUNDLE_ID, 'app'], 30_000).trim())
        assert.ok(installed.includes(`/Devices/${owned.udid}/data/Containers/Bundle/Application/`))
        assert.equal(hash(path.join(installed, 'AgentsDock')), verification.manifest.executableSHA256)
        assert.equal(hash(path.join(installed, 'main.jsbundle')), verification.manifest.javascriptSHA256)
        assert.equal(hash(path.join(installed, 'Info.plist')), verification.infoPlistSHA256)
        const container = run('xcrun', ['simctl', 'get_app_container', owned.udid, BUNDLE_ID, 'data'], 30_000).trim()
        const server = await startOfflineResponder({ owned, directory, write,
          wait: ms => new Promise(resolve => setTimeout(resolve, ms)) })
        return seedOfflineCache({ container, owned, contract: verification.offlineContract, endpoint: server.endpoint })
      },
      cleanupOfflineFixture: owned => cleanupOfflineResponder({ directory, owned, run }),
      checkHeadroom: () => {
        const disk = statfsSync(temp)
        const availableBytes = disk.bavail * disk.bsize
        write('headroom.json', { availableBytes, requiredBytes: DUO_MINIMUM_FREE_BYTES })
        assert.ok(availableBytes >= DUO_MINIMUM_FREE_BYTES, 'At least12GiB free is required; never clean unrelated data')
      },
      captureAX: async (stage, owned) => {
        assert.ok(process.env.DEVELOPER_DIR, 'Explicit Xcode developer directory required')
        validateOwnership(owned, context)
        const deviceHub = path.resolve(process.env.DEVELOPER_DIR, '../Applications/DeviceHub.app')
        return captureDeviceHubReadiness({ run, write, owned, stage, deviceHub,
          wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
          script: path.join(scriptDirectory, 'ios-devicehub-ax.js') })
      },
    })
    poseControl?.close()
    console.log(JSON.stringify({ status: report.status, evidence: directory,
      nativeAcceptance: report.nativeAcceptance, foldAcceptance: report.foldAcceptance }))
    if (report.draftVerificationErrors?.length) {
      // Only runner-defined stage names belong in the public Actions annotation.
      const stages = report.draftVerificationErrors.map(({ stage }) => stage).join(', ')
      console.error('::error title=Duo verification failed::Failed stages: ' + stages)
    }
    if (report.status === 'failed') process.exitCode = 1
  } catch (error) {
    write('preflight-error.json', { status: 'failed', ...context, error: String(error.message).slice(0, 4000) })
    throw error
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
