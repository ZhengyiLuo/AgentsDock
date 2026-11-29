import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, statfsSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DUO_DEVICE_TYPE = 'com.apple.CoreSimulator.SimDeviceType.iPhone-Duo'
export const BUNDLE_ID = 'com.zhengyiluo.ZenithDock'
export const DUO_MINIMUM_FREE_BYTES = 12 * 1024 ** 3
const UUID = /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i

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
    nativeAcceptance: 'pending', foldAcceptance: 'not exercised', screenshots: [], cleanup: [] }
  const simctl = (args, timeout = 60_000) => run('xcrun', ['simctl', ...args], timeout)
  try {
    const runtimes = JSON.parse(simctl(['list', 'runtimes', '--json'])).runtimes
    const types = JSON.parse(simctl(['list', 'devicetypes', '--json'])).devicetypes
    report.runtime = selectDuoRuntime(runtimes, types)
    const udid = simctl(['create', name, DUO_DEVICE_TYPE, report.runtime]).trim()
    assert.match(udid, UUID, 'Create must return one exact owned Simulator UUID')
    report.udid = udid
    write('owned-device.json', { udid, name, runtime: report.runtime })
    simctl(['boot', udid])
    simctl(['bootstatus', udid, '-b'], 300_000)
    simctl(['install', udid, app], 120_000)
    const launch = simctl(['launch', '--terminate-running-process',
      `--stdout=${path.join(directory, 'app-stdout.log')}`, `--stderr=${path.join(directory, 'app-stderr.log')}`, udid, BUNDLE_ID])
    report.pid = launchedPID(launch)
    for (const [name, delay] of [['startup-5s.png', 5_000], ['startup-15s.png', 10_000]]) {
      await wait(delay)
      assert.ok(processIsAlive(simctl(['spawn', udid, 'launchctl', 'list']), report.pid), 'App exited during the native startup smoke check')
      simctl(['io', udid, 'screenshot', path.join(directory, name)])
      report.screenshots.push(name)
    }
    report.status = 'passed'
  } catch (error) {
    report.error = String(error?.message ?? error).slice(0, 4000)
    if (report.udid) {
      try { simctl(['io', report.udid, 'screenshot', path.join(directory, 'failure.png')]); report.screenshots.push('failure.png') } catch {}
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
  const run = (command, args, timeout) => execFileSync(command, args, { encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024 })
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
