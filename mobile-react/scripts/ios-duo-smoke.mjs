import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, statfsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DUO_DEVICE_TYPE = 'com.apple.CoreSimulator.SimDeviceType.iPhone-Duo'
export const BUNDLE_ID = 'com.zhengyiluo.ZenithDock'
export const DUO_MINIMUM_FREE_BYTES = 12 * 1024 ** 3
const UUID = /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i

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

export function captureSimulatorDisplays({ run, udid, directory, stage }) {
  const displays = simulatorDisplays(run('xcrun', ['simctl', 'io', udid, 'enumerate'], 30_000))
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

export function selectDuoRuntime(runtimes, deviceTypes) {
  assert.ok(deviceTypes.some(device => device.identifier === DUO_DEVICE_TYPE), 'Installed iPhone Duo device type is required')
  const matches = runtimes.filter(runtime => runtime.isAvailable === true && runtime.version === '27.2'
    && /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-27-2(?:-[A-Za-z0-9-]+)?$/.test(runtime.identifier)
    && Array.isArray(runtime.supportedDeviceTypes)
    && runtime.supportedDeviceTypes.some(device => device.identifier === DUO_DEVICE_TYPE))
  assert.equal(matches.length, 1, 'Exactly one available iOS27.2 runtime is required; do not download or substitute a runtime')
  return matches[0].identifier
}

export function launchedPID(output) {
  const match = /^com\.zhengyiluo\.ZenithDock: ([1-9][0-9]*)\s*$/m.exec(output)
  assert.ok(match, 'Simulator did not return the expected app process')
  return Number(match[1])
}

export function processIsAlive(list, pid) {
  return list.split('\n').some(line => {
    const fields = line.trim().split(/\s+/)
    return fields[0] === String(pid) && fields.slice(2).join(' ').includes(BUNDLE_ID)
  })
}

export async function runDuoSmoke({ run, write, wait, app, directory, name, captureAX }) {
  const report = { status: 'failed', runtime: null, deviceType: DUO_DEVICE_TYPE, udid: null,
    nativeAcceptance: 'pending', foldAcceptance: 'not exercised', screenshots: [], displayCaptures: [], cleanup: [] }
  const trackedRun = (command, args, timeout) => {
    report.currentOperation = { command, args, timeout }
    return run(command, args, timeout)
  }
  const simctl = (args, timeout = 60_000) => trackedRun('xcrun', ['simctl', ...args], timeout)
  const capture = stage => {
    const result = captureSimulatorDisplays({ run: trackedRun, udid: report.udid, directory, stage })
    report.displayCaptures.push({ stage, ...result })
    report.screenshots.push(...result.screenshots)
    return result
  }
  try {
    const runtimes = JSON.parse(simctl(['list', 'runtimes', '--json'])).runtimes
    const types = JSON.parse(simctl(['list', 'devicetypes', '--json'])).devicetypes
    report.runtime = selectDuoRuntime(runtimes, types)
    const udid = simctl(['create', name, DUO_DEVICE_TYPE, report.runtime]).trim()
    assert.match(udid, UUID, 'Create must return one exact owned Simulator UUID')
    report.udid = udid
    write('owned-device.json', { udid, name, runtime: report.runtime })
    simctl(['boot', udid])
    const boot = simctl(['bootstatus', udid, '-b'], 300_000)
    assert.doesNotMatch(boot, /migration failed/i, 'bootstatus can exit zero after a migration failure')
    simctl(['install', udid, app], 120_000)
    const launch = simctl(['launch', '--terminate-running-process',
      `--stdout=${path.join(directory, 'app-stdout.log')}`, `--stderr=${path.join(directory, 'app-stderr.log')}`, udid, BUNDLE_ID])
    report.pid = launchedPID(launch)
    for (const [name, delay] of [['startup-5s', 5_000], ['startup-15s', 10_000]]) {
      await wait(delay)
      assert.ok(processIsAlive(simctl(['spawn', udid, 'launchctl', 'list']), report.pid), 'App exited during the native startup smoke check')
      assert.ok(capture(name).screenshots.length > 0, 'No integrated display could be captured')
    }
    report.status = 'passed'
  } catch (error) {
    report.failedOperation = report.currentOperation
    report.error = String(error?.message ?? error).slice(0, 4000)
    if (report.udid) {
      try { capture('failure') } catch (captureError) { report.failureCaptureError = String(captureError.message).slice(0, 2000) }
    }
  } finally {
    try { report.deviceHubAX = await captureAX() } catch (error) { report.deviceHubAX = { status: 'unavailable', error: String(error?.message ?? error).slice(0, 2000) } }
    if (report.udid) {
      for (const operation of ['shutdown', 'delete']) {
        try { simctl([operation, report.udid]); report.cleanup.push({ operation, status: 'passed' }) }
        catch (error) { report.cleanup.push({ operation, status: 'failed', error: String(error?.message ?? error).slice(0, 2000) }) }
      }
      if (report.cleanup.some(entry => entry.operation === 'delete' && entry.status !== 'passed')) report.status = 'failed'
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

function assertHosted(env) {
  assert.equal(process.platform, 'darwin')
  assert.equal(env.GITHUB_ACTIONS, 'true')
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(env.GITHUB_REPOSITORY, 'ZhengyiLuo/AgentsDock')
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch')
  assert.match(env.GITHUB_RUN_ID ?? '', /^[0-9]+$/)
  assert.match(env.GITHUB_RUN_ATTEMPT ?? '', /^[0-9]+$/)
}

async function main() {
  assertHosted(process.env)
  const temp = realpathSync(process.env.RUNNER_TEMP)
  const directory = path.join(temp, 'agentsdock-ios-duo-smoke')
  let callIndex = 0
  const prefix = process.argv[2] === '--cleanup' ? 'cleanup-command' : 'command'
  const run = (command, args, timeout) => {
    const sequence = `${prefix}-${String(++callIndex).padStart(3, '0')}`
    if (existsSync(directory)) writeFileSync(path.join(directory, `${sequence}-started.json`), JSON.stringify({
      command, args, timeout, killSignal: 'SIGKILL', startedAt: new Date().toISOString(),
    }))
    const result = spawnSync(command, args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 })
    let output = result.stdout ?? ''
    if (command === 'xcrun' && args[0] === 'simctl' && args[1] === 'io' && args[3] === 'enumerate') {
      try { output = JSON.stringify({ displays: simulatorDisplays(output) }) }
      catch { output = 'No recognized display metadata; raw host inventory omitted.' }
    }
    if (existsSync(directory)) writeFileSync(path.join(directory, `${sequence}${result.error || result.status !== 0 ? '-failed' : ''}.log`),
      `${command} ${JSON.stringify(args)}\n${output}\n${result.stderr ?? ''}`)
    return commandOutput(result, command, args)
  }
  if (process.argv[2] === '--cleanup') {
    // An interrupted workflow can clean up only the UUID recorded by this run.
    let owned
    try { owned = JSON.parse(readFileSync(path.join(directory, 'owned-device.json'), 'utf8')) } catch (error) { if (error.code === 'ENOENT') return; throw error }
    assert.match(owned.udid, UUID)
    assert.equal(owned.name, `AgentsDock-Duo-QA-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`)
    const devices = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', '--json'], 30_000)).devices
    const actual = Object.values(devices).flat().find(device => device.udid === owned.udid)
    if (!actual) return
    assert.equal(actual.name, owned.name)
    try { run('xcrun', ['simctl', 'shutdown', owned.udid], 60_000) } catch {}
    run('xcrun', ['simctl', 'delete', owned.udid], 60_000)
    return
  }
  assert.equal(process.argv.length, 2)
  mkdirSync(directory)
  const write = (name, value) => writeFileSync(path.join(directory, name), `${JSON.stringify(value, null, 2)}\n`)
  try { run('xcodebuild', ['-checkFirstLaunchStatus'], 30_000) }
  catch (error) {
    write('preflight-error.json', { operation: 'xcodebuild -checkFirstLaunchStatus', error: String(error.message).slice(0, 2000), nativeAcceptance: 'pending' })
    throw error
  }
  const app = realpathSync(path.join(temp, 'agentsdock-ios-qa-derived-data/Build/Products/Release-iphonesimulator/AgentsDock.app'))
  assert.ok(app.startsWith(`${temp}${path.sep}`), 'Only the current unsigned QA app may be installed')
  const disk = statfsSync(temp)
  const availableBytes = disk.bavail * disk.bsize
  write('headroom.json', { availableBytes, requiredBytes: DUO_MINIMUM_FREE_BYTES })
  assert.ok(availableBytes >= DUO_MINIMUM_FREE_BYTES, 'At least12GiB free is required before booting the disposable Duo; no cleanup of unrelated files is allowed')
  const name = `AgentsDock-Duo-QA-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`
  const report = await runDuoSmoke({ run, write, app, directory,
    name,
    wait: delay => new Promise(resolve => setTimeout(resolve, delay)),
    captureAX: async () => {
      const deviceHub = path.resolve(process.env.DEVELOPER_DIR, '../Applications/DeviceHub.app')
      try { run('/usr/bin/open', ['-g', '-a', deviceHub], 15_000) } catch (error) { write('devicehub-open.json', { error: String(error.message).slice(0, 2000) }) }
      await new Promise(resolve => setTimeout(resolve, 2_000))
      // main() has already required the canonical ephemeral GitHub-hosted run.
      // Its DeviceHub can have a generic window title; retain its bounded tree
      // to find the exact owned Simulator row without inspecting other apps.
      const output = run('/usr/bin/osascript', ['-l', 'JavaScript', path.join(path.dirname(fileURLToPath(import.meta.url)), 'ios-devicehub-ax.js'), name, '--hosted-full-window-trees'], 30_000)
      const result = JSON.parse(output)
      write('devicehub-ax.json', result)
      return { status: result.status }
    },
  })
  console.log(JSON.stringify({ status: report.status, nativeAcceptance: report.nativeAcceptance, foldAcceptance: report.foldAcceptance, evidence: directory }))
  if (report.status !== 'passed') process.exitCode = 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
