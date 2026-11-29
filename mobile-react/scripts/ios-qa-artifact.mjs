// Read-only GitHub download and fail-closed validation; never installs an app.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync, writeSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { OFFLINE_CONTRACT_PATHS, offlineCacheContract } from './ios-offline-chat-fixture.mjs'

export const REPOSITORY = 'ZhengyiLuo/AgentsDock'
export const WORKFLOW = '.github/workflows/ios-mobile-qa.yml'
export const MAX_ARTIFACT_BYTES = 512 * 1024 ** 2
const SHA = /^[0-9a-f]{40}$/
const HASH = /^[0-9a-f]{64}$/
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export function validateRequest(env) {
  assert.equal(env.GITHUB_ACTIONS, 'true')
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch')
  assert.equal(env.GITHUB_REPOSITORY, REPOSITORY)
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(env.RUNNER_OS, 'macOS')
  assert.equal(env.RUNNER_ARCH, 'ARM64')
  assert.match(env.GITHUB_REF ?? '', /^refs\/heads\/(?:main|release\/.+)$/)
  assert.match(env.SOURCE_SHA ?? '', SHA)
  assert.equal(env.SOURCE_SHA.length, 40)
  assert.equal(env.SOURCE_SHA, env.GITHUB_SHA, 'Infrastructure must match the reviewed workflow SHA')
  assert.match(env.GITHUB_RUN_ID ?? '', /^[1-9][0-9]*$/)
  assert.match(env.GITHUB_RUN_ATTEMPT ?? '', /^[1-9][0-9]*$/)
  assert.match(env.ARTIFACT_SOURCE_SHA ?? '', SHA)
  assert.equal(env.ARTIFACT_SOURCE_SHA.length, 40)
  assert.match(env.ARTIFACT_RUN_ID ?? '', /^[1-9][0-9]*$/)
  assert.ok(Number.isSafeInteger(Number(env.ARTIFACT_RUN_ID)))
  assert.equal(String(Number(env.ARTIFACT_RUN_ID)), env.ARTIFACT_RUN_ID)
  return { source: env.ARTIFACT_SOURCE_SHA, runId: Number(env.ARTIFACT_RUN_ID) }
}

export function validateProvenance({ run, workflow, jobs, artifacts }, { source, runId }) {
  assert.equal(workflow.path, WORKFLOW)
  assert.ok(Number.isSafeInteger(workflow.id) && workflow.id > 0)
  assert.equal(run.id, runId)
  assert.equal(run.workflow_id, workflow.id)
  assert.equal(run.path, WORKFLOW)
  assert.equal(run.repository?.full_name, REPOSITORY)
  assert.equal(run.head_repository?.full_name, REPOSITORY)
  assert.equal(run.event, 'workflow_dispatch')
  assert.match(run.head_branch ?? '', /^(?:main|release\/.+)$/)
  assert.equal(run.head_sha, source)
  assert.ok(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0)
  assert.equal(jobs.total_count, jobs.jobs.length, 'Unexpected job pagination')
  const builders = jobs.jobs.filter(job => job.name === 'simulator')
  assert.equal(builders.length, 1, 'Require the canonical product packaging job')
  const builder = builders[0]
  assert.ok(builder.labels?.includes('xcode-27'))
  for (const name of [
    'Require a canonical hosted dispatch and exact reviewed source',
    'Verify the checkout and workflow guards',
    'Build only the unsigned arm64 Release Simulator app',
    'Require the built app to use the Duo SDK',
    'Verify and package only the app with its source manifest',
    'Retain only the reviewed Simulator candidate for native QA',
  ]) {
    const steps = builder.steps.filter(step => step.name === name)
    assert.equal(steps.length, 1, `Expected one packaging step: ${name}`)
    assert.equal(steps[0].status, 'completed', name)
    assert.equal(steps[0].conclusion, 'success', name)
  }
  // A later Duo smoke failure does not invalidate an already verified package.
  assert.equal(artifacts.total_count, artifacts.artifacts.length, 'Unexpected artifact pagination')
  const matches = artifacts.artifacts.filter(item => item.name === `agentsdock-ios-simulator-${source}`)
  assert.equal(matches.length, 1, 'Require exactly one canonical candidate artifact')
  const artifact = matches[0]
  assert.ok(Number.isSafeInteger(artifact.id) && artifact.id > 0)
  assert.equal(artifact.expired, false)
  assert.equal(artifact.workflow_run?.id, runId)
  assert.equal(artifact.workflow_run?.head_sha, source)
  assert.match(artifact.digest ?? '', /^sha256:[0-9a-f]{64}$/)
  assert.ok(Number.isSafeInteger(artifact.size_in_bytes) && artifact.size_in_bytes > 0 && artifact.size_in_bytes <= MAX_ARTIFACT_BYTES)
  return artifact
}

export function validateManifest(manifest, info, config, source, executableBuild, architecture, hashes) {
  assert.equal(manifest.sourceCommit, source)
  assert.equal(manifest.version, config.expo.version)
  assert.equal(manifest.build, config.expo.ios.buildNumber)
  assert.equal(config.expo.ios.bundleIdentifier, 'com.zhengyiluo.ZenithDock')
  assert.equal(manifest.bundleId, config.expo.ios.bundleIdentifier)
  assert.equal(manifest.platform, 'iPhoneSimulator')
  assert.equal(manifest.architecture, 'arm64')
  assert.equal(manifest.configuration, 'Release')
  assert.equal(manifest.signing, 'disabled')
  assert.equal(manifest.nativeAcceptance, 'pending')
  assert.match(manifest.javascriptSHA256 ?? '', HASH)
  assert.match(manifest.executableSHA256 ?? '', HASH)
  assert.equal(manifest.javascriptSHA256, hashes.javascript)
  assert.equal(manifest.executableSHA256, hashes.executable)
  assert.equal(info.CFBundleExecutable, 'AgentsDock')
  assert.equal(info.CFBundleIdentifier, manifest.bundleId)
  assert.equal(info.CFBundleVersion, manifest.build)
  assert.equal(info.CFBundleShortVersionString, manifest.version)
  assert.deepEqual(info.CFBundleSupportedPlatforms, ['iPhoneSimulator'])
  assert.deepEqual(info.UIDeviceFamily, [1, 2])
  assert.equal(info.UIRequiresFullScreen, false)
  assert.equal(info.MinimumOSVersion, '16.4')
  assert.equal(architecture, 'arm64')
  assert.equal(manifest.sdk, 'iphonesimulator27.2')
  assert.equal(info.DTSDKName, manifest.sdk)
  assert.match(manifest.xcode ?? '', /^27[A-Z][0-9]+[a-z]?$/)
  assert.equal(info.DTXcodeBuild, manifest.xcode)
  assert.match(info.DTXcode ?? '', /^[0-9]{4}$/)
  assert.ok(Number(info.DTXcode) >= 2720)
  const records = field => [...executableBuild.matchAll(new RegExp(`^\\s*${field} (\\S+)\\s*$`, 'gm'))].map(match => match[1])
  assert.deepEqual(records('platform'), ['IOSSIMULATOR'])
  assert.deepEqual(records('sdk'), ['27.2'])
  assert.deepEqual(records('minos'), ['16.4'])
}

function api(resource) {
  // Resource paths are constructed only from fixed names and validated integers.
  return JSON.parse(execFileSync('gh', ['api', '--hostname', 'github.com', `repos/${REPOSITORY}/${resource}`], { encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 ** 2 }))
}

export function sourceBlob(contents, expectedPath) {
  assert.equal(contents.type, 'file')
  assert.equal(contents.encoding, 'base64')
  assert.equal(contents.path, expectedPath)
  const bytes = Buffer.from(contents.content, 'base64')
  assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), contents.sha)
  return bytes
}

export function validateDownload(artifact, bytes, digest) {
  assert.equal(bytes, artifact.size_in_bytes)
  assert.equal(`sha256:${digest}`, artifact.digest, 'GitHub artifact digest mismatch')
}

async function downloadArtifact(artifact, output) {
  const descriptor = openSync(output, 'wx')
  const hash = createHash('sha256')
  let bytes = 0
  try {
    await new Promise((resolve, reject) => {
      const child = spawn('gh', ['api', '--hostname', 'github.com', `repos/${REPOSITORY}/actions/artifacts/${artifact.id}/zip`], { stdio: ['ignore', 'pipe', 'pipe'] })
      let error = '', failed = false
      const fail = reason => { if (!failed) { failed = true; child.kill('SIGKILL'); reject(reason) } }
      const timer = setTimeout(() => fail(new Error('Artifact download timed out')), 180_000)
      child.stdout.on('data', chunk => {
        if (failed) return
        bytes += chunk.length
        if (bytes > artifact.size_in_bytes || bytes > MAX_ARTIFACT_BYTES) return fail(new Error('Artifact exceeds its declared size'))
        try {
          hash.update(chunk)
          for (let offset = 0; offset < chunk.length;) offset += writeSync(descriptor, chunk, offset, chunk.length - offset)
        } catch (reason) { fail(reason) }
      })
      child.stderr.on('data', chunk => { if (error.length < 2000) error += chunk.toString().slice(0, 2000 - error.length) })
      child.on('error', reason => { clearTimeout(timer); fail(reason) })
      child.on('close', code => { clearTimeout(timer); if (!failed) code === 0 ? resolve() : reject(new Error(`Canonical artifact download failed (${code}): ${error}`)) })
    })
  } finally { closeSync(descriptor) }
  const digest = hash.digest('hex')
  validateDownload(artifact, bytes, digest)
  return { bytes, sha256: digest }
}

async function main() {
  assert.equal(process.platform, 'darwin')
  const request = validateRequest(process.env)
  const source = request.source
  const run = api(`actions/runs/${request.runId}`)
  assert.ok(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0)
  const workflow = api('actions/workflows/ios-mobile-qa.yml')
  const jobs = api(`actions/runs/${request.runId}/attempts/${run.run_attempt}/jobs?per_page=100`)
  const artifacts = api(`actions/runs/${request.runId}/artifacts?per_page=100`)
  const artifact = validateProvenance({ run, workflow, jobs, artifacts }, request)
  const configBytes = sourceBlob(api(`contents/mobile-react/app.json?ref=${source}`), 'mobile-react/app.json')
  const config = JSON.parse(configBytes)
  const sources = {}, expectedSources = {}
  for (const name of OFFLINE_CONTRACT_PATHS) {
    sources[name] = sourceBlob(api(`contents/${name}?ref=${source}`), name)
    expectedSources[name] = readFileSync(path.resolve(scriptDirectory, '../..', name))
  }
  const sourcePackage = JSON.parse(sourceBlob(api(`contents/mobile-react/package.json?ref=${source}`), 'mobile-react/package.json'))
  const offlineContract = offlineCacheContract(source, sources, sourcePackage, expectedSources)
  const output = path.join(realpathSync(process.env.RUNNER_TEMP), 'agentsdock-ios-qa-verified')
  assert.equal(existsSync(output), false, 'Never overwrite an earlier verification output')
  mkdirSync(output)
  const zip = path.join(output, 'artifact.zip')
  const download = await downloadArtifact(artifact, zip)
  const unpacked = path.join(output, 'unpacked')
  const archiveCheck = JSON.parse(execFileSync('python3', [path.join(scriptDirectory, 'ios-qa-unpack.py'), zip, unpacked], { encoding: 'utf8', timeout: 120_000 }))
  const app = realpathSync(path.join(unpacked, 'AgentsDock.app'))
  assert.equal(app, path.join(unpacked, 'AgentsDock.app'))
  const manifest = JSON.parse(readFileSync(path.join(unpacked, 'manifest.json'), 'utf8'))
  const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Info.plist')], { encoding: 'utf8' }))
  const binary = path.join(app, 'AgentsDock')
  const executableBuild = execFileSync('xcrun', ['vtool', '-show-build', binary], { encoding: 'utf8', timeout: 30_000 })
  const architecture = execFileSync('/usr/bin/lipo', ['-archs', binary], { encoding: 'utf8', timeout: 30_000 }).trim()
  validateManifest(manifest, info, config, source, executableBuild, architecture, {
    javascript: sha256(readFileSync(path.join(app, 'main.jsbundle'))), executable: sha256(readFileSync(binary)),
  })
  const nativeABI = execFileSync(process.execPath, [path.join(scriptDirectory, 'verify-ios-framework-abi.mjs'), app], { encoding: 'utf8', timeout: 120_000, maxBuffer: 4 * 1024 ** 2 }).trim()
  const receipt = { schemaVersion: 1, verified: true, repository: REPOSITORY, workflow: WORKFLOW,
    infrastructureSource: process.env.SOURCE_SHA,
    verificationRunID: process.env.GITHUB_RUN_ID, verificationRunAttempt: process.env.GITHUB_RUN_ATTEMPT,
    runId: request.runId, attempt: run.run_attempt, source, workflowStatus: run.status, workflowConclusion: run.conclusion,
    artifactId: artifact.id, artifactName: artifact.name, artifactSHA256: download.sha256, artifactSize: download.bytes,
    archiveCheck, manifest, app, executableBuild, nativeABI, offlineContract, simulatorInstalled: false, nativeAcceptance: 'pending' }
  writeFileSync(path.join(output, 'verification-receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx' })
  console.log(JSON.stringify({ source, artifactId: artifact.id, verified: true, simulatorInstalled: false, nativeAcceptance: 'pending' }))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1 })
