import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { validateDownload, validateManifest, validateProvenance, validateRequest } from '../scripts/ios-qa-artifact.mjs'

const source = 'a'.repeat(40)
const request = { source, runId: 1234 }
const validEnv = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REPOSITORY: 'ZhengyiLuo/AgentsDock',
  RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'macOS', RUNNER_ARCH: 'ARM64', GITHUB_REF: 'refs/heads/release/qa',
  SOURCE_SHA: 'b'.repeat(40), GITHUB_SHA: 'b'.repeat(40), ARTIFACT_SOURCE_SHA: source, ARTIFACT_RUN_ID: '1234', GITHUB_RUN_ID: '5678', GITHUB_RUN_ATTEMPT: '1' }
const names = ['Require a canonical hosted dispatch and exact reviewed source', 'Verify the checkout and workflow guards',
  'Build only the unsigned arm64 Release Simulator app', 'Require the built app to use the Duo SDK',
  'Verify and package only the app with its source manifest', 'Retain only the reviewed Simulator candidate for native QA']
function provenance() {
  return { workflow: { id: 7, path: '.github/workflows/ios-mobile-qa.yml' },
    run: { id: 1234, workflow_id: 7, path: '.github/workflows/ios-mobile-qa.yml', repository: { full_name: 'ZhengyiLuo/AgentsDock' },
      head_repository: { full_name: 'ZhengyiLuo/AgentsDock' }, event: 'workflow_dispatch', head_branch: 'release/candidate', head_sha: source,
      run_attempt: 1, status: 'completed', conclusion: 'failure' },
    jobs: { total_count: 1, jobs: [{ name: 'simulator', labels: ['xcode-27'], steps: names.map(name => ({ name, status: 'completed', conclusion: 'success' })) }] },
    artifacts: { total_count: 1, artifacts: [{ id: 98, name: `agentsdock-ios-simulator-${source}`, expired: false,
      workflow_run: { id: 1234, head_sha: source }, digest: `sha256:${'c'.repeat(64)}`, size_in_bytes: 100 }] } }
}

test('artifact mode refuses partial inputs, unreviewed infrastructure and non-hosted contexts', () => {
  assert.deepEqual(validateRequest(validEnv), request)
  for (const change of [{ ARTIFACT_RUN_ID: '' }, { ARTIFACT_SOURCE_SHA: '' }, { ARTIFACT_RUN_ID: '1/zip' },
    { ARTIFACT_SOURCE_SHA: `${source}\n` }, { ARTIFACT_RUN_ID: '1234\n' },
    { ARTIFACT_RUN_ID: '9007199254740992' }, { ARTIFACT_SOURCE_SHA: source.toUpperCase() }, { SOURCE_SHA: source },
    { GITHUB_REF: 'refs/pull/1/head' }, { GITHUB_REPOSITORY: 'fork/AgentsDock' }, { RUNNER_ENVIRONMENT: 'self-hosted' },
    { RUNNER_ARCH: 'X64' }, { RUNNER_OS: 'Linux' }, { GITHUB_EVENT_NAME: 'push' }, { GITHUB_RUN_ATTEMPT: '' }]) {
    assert.throws(() => validateRequest({ ...validEnv, ...change }), undefined, JSON.stringify(change))
  }
})

test('canonical package steps must pass even when the later smoke job fails', () => {
  assert.equal(validateProvenance(provenance(), request).id, 98)
  for (const mutate of [
    value => { value.run.repository.full_name = 'fork/AgentsDock' },
    value => { value.run.head_repository.full_name = 'fork/AgentsDock' },
    value => { value.run.head_sha = 'd'.repeat(40) },
    value => { value.run.path = '.github/workflows/other.yml' },
    value => { value.run.workflow_id = 8 },
    value => { value.run.event = 'pull_request' },
    value => { value.run.run_attempt = 0 },
    value => { value.jobs.total_count = 2 },
    value => { value.jobs.jobs[0].steps.at(-1).conclusion = 'failure' },
    value => { value.jobs.jobs[0].steps.at(-1).status = 'in_progress' },
    value => { value.jobs.jobs[0].steps.push(value.jobs.jobs[0].steps[0]) },
    value => { value.artifacts.artifacts[0].expired = true },
    value => { value.artifacts.artifacts[0].name = 'untrusted-artifact' },
    value => { value.artifacts.artifacts[0].workflow_run.id = 99 },
    value => { value.artifacts.artifacts[0].workflow_run.head_sha = 'd'.repeat(40) },
    value => { value.artifacts.artifacts[0].digest = 'sha1:bad' },
    value => { value.artifacts.artifacts[0].size_in_bytes = 1024 ** 3 },
    value => { value.artifacts.artifacts.push(value.artifacts.artifacts[0]); value.artifacts.total_count++ },
  ]) { const value = provenance(); mutate(value); assert.throws(() => validateProvenance(value, request)) }
  const artifact = provenance().artifacts.artifacts[0]
  validateDownload(artifact, 100, 'c'.repeat(64))
  assert.throws(() => validateDownload(artifact, 99, 'c'.repeat(64)))
  assert.throws(() => validateDownload(artifact, 100, 'd'.repeat(64)))
})

function packageFacts() {
  const manifest = { sourceCommit: source, version: '0.1.4', build: '199', bundleId: 'com.zhengyiluo.ZenithDock', platform: 'iPhoneSimulator',
    architecture: 'arm64', configuration: 'Release', signing: 'disabled', nativeAcceptance: 'pending', javascriptSHA256: 'a'.repeat(64), executableSHA256: 'b'.repeat(64), sdk: 'iphonesimulator27.2', xcode: '27B52' }
  return { manifest, info: { CFBundleExecutable: 'AgentsDock', CFBundleIdentifier: manifest.bundleId, CFBundleVersion: '199', CFBundleShortVersionString: '0.1.4',
    CFBundleSupportedPlatforms: ['iPhoneSimulator'], UIDeviceFamily: [1, 2], UIRequiresFullScreen: false, MinimumOSVersion: '16.4', DTSDKName: manifest.sdk, DTXcodeBuild: '27B52', DTXcode: '2720' },
    config: { expo: { version: '0.1.4', ios: { buildNumber: '199', bundleIdentifier: manifest.bundleId } } },
    build: ' platform IOSSIMULATOR\n sdk 27.2\n minos 16.4\n', architecture: 'arm64', hashes: { javascript: manifest.javascriptSHA256, executable: manifest.executableSHA256 } }
}

test('manifest, actual binary SDK, arm64 platform and both payload hashes must agree', () => {
  const check = facts => validateManifest(facts.manifest, facts.info, facts.config, source, facts.build, facts.architecture, facts.hashes)
  check(packageFacts())
  for (const mutate of [value => { value.manifest.sourceCommit = 'c'.repeat(40) }, value => { value.info.CFBundleVersion = '198' },
    value => { value.manifest.signing = 'enabled' }, value => { value.info.CFBundleExecutable = '../escape' },
    value => { value.build = value.build.replace('27.2', '27.0') }, value => { value.build += value.build },
    value => { value.build = value.build.replace('IOSSIMULATOR', 'IOS') }, value => { value.architecture = 'arm64 x86_64' },
    value => { value.info.UIRequiresFullScreen = true }, value => { value.info.MinimumOSVersion = '12.4' },
    value => { value.hashes.javascript = 'c'.repeat(64) }, value => { value.hashes.executable = 'c'.repeat(64) },
    value => { value.info.DTSDKName = 'iphonesimulator27.0' }, value => { value.info.DTXcode = '2700' }]) {
    const facts = packageFacts(); mutate(facts); assert.throws(() => check(facts))
  }
})

test('real ZIP/tar extraction rejects traversal, duplicates, links and device entries before writing output', () => {
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'ios-qa-unpack-test-'))
  try {
    execFileSync('python3', ['-c', `
import importlib.util, io, pathlib, sys, tarfile, zipfile
spec=importlib.util.spec_from_file_location('unpack',sys.argv[1]); module=importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
root=pathlib.Path(sys.argv[2])
def member(name,kind=tarfile.REGTYPE):
 m=tarfile.TarInfo(name); m.type=kind; m.mode=0o755 if kind==tarfile.DIRTYPE else 0o644
 if kind in (tarfile.SYMTYPE,tarfile.LNKTYPE): m.linkname='../../outside'
 return m
def package(label, extras, zipname='agentsdock-ios-simulator-qa.tar.gz'):
 payload=io.BytesIO()
 with tarfile.open(fileobj=payload,mode='w:gz') as tar:
  for item in [member('AgentsDock.app',tarfile.DIRTYPE),member('manifest.json'),*extras]: tar.addfile(item,io.BytesIO())
 archive=root/(label+'.zip')
 with zipfile.ZipFile(archive,'w') as z: z.writestr(zipname,payload.getvalue())
 return archive
valid=package('valid',[member('AgentsDock.app/AgentsDock')])
assert module.unpack(valid,root/'valid-output')['pathContainment']
assert (root/'valid-output/AgentsDock.app/AgentsDock').is_file()
bad=[member('../outside'),member('/outside'),member('AgentsDock.app/../../outside'),member('AgentsDock.app//double'),member('AgentsDock.app/./dot'),member('manifest.json'),member('AgentsDock.app/link',tarfile.SYMTYPE),member('AgentsDock.app/hard',tarfile.LNKTYPE),member('AgentsDock.app/device',tarfile.CHRTYPE),member('other-root')]
for i,item in enumerate(bad):
 output=root/('bad-output-'+str(i))
 try: module.unpack(package('bad-'+str(i),[item]),output)
 except (ValueError,tarfile.TarError): pass
 else: raise AssertionError('unsafe entry accepted: '+item.name)
 assert not output.exists(), 'validation must precede extraction'
try: module.unpack(package('wrong-zip',[], '../outside.tar.gz'),root/'wrong-zip-output')
except ValueError: pass
else: raise AssertionError('wrong zip member accepted')
try: module.unpack(valid,root/'valid-output')
except ValueError: pass
else: raise AssertionError('existing extraction output overwritten')
assert not (root/'outside').exists()
`, fileURLToPath(new URL('../scripts/ios-qa-unpack.py', import.meta.url)), temporary], { encoding: 'utf8', timeout: 15_000 })
  } finally { rmSync(temporary, { recursive: true, force: true }) }
})
