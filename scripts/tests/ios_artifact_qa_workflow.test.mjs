import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const workflow = readFileSync(new URL('../../.github/workflows/ios-mobile-qa.yml', import.meta.url), 'utf8')
const job = workflow.split('\n  artifact:\n')[1].split('\n  host-access:\n')[0]
assert.ok(job, 'Missing separately scoped artifact QA job')
const bodies = [...job.matchAll(/^        run: \|\n((?:          .*\n|\n)+)/gm)]
  .map(match => match[1].split('\n').map(line => line.slice(10)).join('\n'))
const guard = bodies[0]

test('runner environment context is evaluated only in supported step-level env blocks', () => {
  assert.doesNotMatch(job.split('\n    steps:\n')[0], /\$\{\{\s*runner\./)
  const steps = job.split('\n      - ')
  for (const name of ['Require explicit artifact mode on a canonical hosted runner',
    'Download and verify only the pinned unsigned candidate',
    'Exercise the same candidate on one fresh explicitly selected device',
    "Always remove only the artifact test's owned device"]) {
    const step = steps.find(value => value.includes(`name: ${name}\n`))
    assert.ok(step, name)
    assert.match(step, /\n        env:\n(?:          [^\n]+\n)*          RUNNER_ENVIRONMENT: \$\{\{ runner\.environment \}\}\n/, name)
    assert.match(step, /ARTIFACT_DEVICE_TARGET: \$\{\{ matrix\.device \}\}/, name)
  }
})

test('artifact mode is optional, exclusive, hosted and bound to two explicit source pins', () => {
  for (const key of ['artifact_run_id', 'artifact_source_sha']) assert.match(workflow, new RegExp(`${key}:\\n[^]*?required: false\\n        type: string\\n        default: ''`))
  assert.match(job, /inputs\.artifact_run_id != '' \|\| inputs\.artifact_source_sha != ''/)
  assert.match(job, /runs-on: xcode-27/)
  assert.match(job, /contents: read\n      actions: read/)
  assert.match(job, /ref: \$\{\{ inputs\.source_sha \}\}/)
  assert.match(job, /persist-credentials: false/)
  const env = { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REPOSITORY: 'ZhengyiLuo/AgentsDock', RUNNER_ENVIRONMENT: 'github-hosted',
    RUNNER_OS: 'macOS', RUNNER_ARCH: 'ARM64', GITHUB_REF: 'refs/heads/release/qa', SOURCE_SHA: 'a'.repeat(40), GITHUB_SHA: 'a'.repeat(40),
    ARTIFACT_SOURCE_SHA: 'b'.repeat(40), ARTIFACT_RUN_ID: '12345', ARTIFACT_TARGET_REQUEST: 'duo', ARTIFACT_DEVICE_TARGET: 'duo',
    ARTIFACT_SUITE: 'layout' }
  const run = changes => spawnSync('/bin/bash', ['--noprofile', '--norc'], { input: guard, env: { ...env, ...changes }, encoding: 'utf8' }).status
  assert.equal(run({}), 0)
  for (const target of ['duo-27-1', 'phone', 'ipad']) assert.equal(run({ ARTIFACT_TARGET_REQUEST: target, ARTIFACT_DEVICE_TARGET: target }), 0)
  for (const target of ['phone', 'ipad', 'duo-27-1']) assert.equal(run({ ARTIFACT_TARGET_REQUEST: 'all-supported', ARTIFACT_DEVICE_TARGET: target }), 0)
  for (const target of ['phone', 'ipad']) assert.equal(run({ ARTIFACT_TARGET_REQUEST: 'phone-and-ipad', ARTIFACT_DEVICE_TARGET: target }), 0)
  for (const target of ['phone', 'ipad']) {
    assert.equal(run({ ARTIFACT_SUITE: 'server-setup', ARTIFACT_TARGET_REQUEST: target, ARTIFACT_DEVICE_TARGET: target }), 0)
    assert.equal(run({ ARTIFACT_SUITE: 'server-setup', ARTIFACT_TARGET_REQUEST: 'phone-and-ipad', ARTIFACT_DEVICE_TARGET: target }), 0)
  }
  for (const target of ['duo', 'duo-27-1']) {
    assert.equal(run({ ARTIFACT_SUITE: 'devicehub-discovery', ARTIFACT_TARGET_REQUEST: target, ARTIFACT_DEVICE_TARGET: target }), 0)
  }
  for (const changes of [{ ARTIFACT_RUN_ID: '' }, { ARTIFACT_SOURCE_SHA: '' }, { ARTIFACT_RUN_ID: '1;pwd' },
    { SOURCE_SHA: 'c'.repeat(40) }, { GITHUB_EVENT_NAME: 'push' }, { GITHUB_REPOSITORY: 'fork/AgentsDock' },
    { GITHUB_REF: 'refs/pull/3/head' }, { RUNNER_ENVIRONMENT: 'self-hosted' }, { RUNNER_OS: 'Linux' }, { RUNNER_ARCH: 'X64' },
    { ARTIFACT_TARGET_REQUEST: 'unknown' }, { ARTIFACT_DEVICE_TARGET: 'phone' },
    { ARTIFACT_TARGET_REQUEST: 'all-supported', ARTIFACT_DEVICE_TARGET: 'duo' },
    { ARTIFACT_TARGET_REQUEST: 'phone-and-ipad', ARTIFACT_DEVICE_TARGET: 'duo-27-1' },
    { ARTIFACT_SUITE: 'unknown' }, { ARTIFACT_SUITE: '' }, { ARTIFACT_SUITE: 'server-setup' },
    { ARTIFACT_SUITE: 'devicehub-discovery', ARTIFACT_TARGET_REQUEST: 'phone', ARTIFACT_DEVICE_TARGET: 'phone' },
    { ARTIFACT_SUITE: 'server-setup', ARTIFACT_TARGET_REQUEST: 'all-supported', ARTIFACT_DEVICE_TARGET: 'phone' }]) {
    assert.notEqual(run(changes), 0, JSON.stringify(changes))
  }
})

test('explicit native matrix preserves independent jobs and target-specific artifacts', () => {
  assert.match(workflow, /artifact_device_target:\n[^]*?type: choice\n        options: \[duo, duo-27-1, phone, ipad, phone-and-ipad, all-supported\]\n        default: duo/)
  assert.match(job, /strategy:\n      fail-fast: false\n      matrix:\n        device:/)
  assert.match(job, /inputs\.artifact_device_target == 'all-supported' && '\["phone","ipad","duo-27-1"\]'/)
  assert.match(job, /name: agentsdock-ios-artifact-native-qa-[^\n]+-\$\{\{ matrix\.device \}\}/)
})

test('reuse validates provenance before building only an isolated UI test runner', () => {
  assert.doesNotMatch(job, /pnpm|pod install|expo prebuild|AgentsDock\.xcworkspace|scheme AgentsDock|secrets\.|(?:contents|actions|packages|id-token): write|altool|exportArchive|allowProvisioning|gh release|curl /)
  assert.match(job, /GH_TOKEN: \$\{\{ github\.token \}\}/)
  assert.equal((job.match(/GH_TOKEN:/g) ?? []).length, 1)
  const tokenStep = job.split('        name: Download and verify only the pinned unsigned candidate\n')[1].split('\n      - ')[0]
  assert.match(tokenStep, /run: node mobile-react\/scripts\/ios-qa-artifact\.mjs/)
  assert.ok(job.indexOf('name: Validate artifact mode') < job.indexOf('GH_TOKEN:'))
  assert.match(job, /node --test [^\n]*tests\/ios-offline-chat-fixture\.test\.mjs [^\n]*tests\/ios-installed-app-harness\.test\.mjs/)
  assert.ok(job.indexOf('-checkFirstLaunchStatus') < job.indexOf('GH_TOKEN:'))
  assert.ok(job.indexOf('-checkFirstLaunchStatus') < job.indexOf('scripts/ios-artifact-native-qa.mjs'))
  assert.match(job, /if \[ "\$ARTIFACT_SUITE" = devicehub-discovery \] \|\| \[ "\$ARTIFACT_SUITE" = duo-postures \] \|\| \[ "\$CHECK_BEFORE" -ne 0 \]; then/)
  assert.match(job, /spawnSync\('\/usr\/bin\/sudo', \['-n', '\/usr\/bin\/env', `DEVELOPER_DIR=\$\{process\.env\.DEVELOPER_DIR\}`,[^]*?'\/usr\/bin\/xcodebuild', '-runFirstLaunch'\]/)
  assert.match(job, /timeout: 300000, killSignal: 'SIGKILL'/)
  assert.match(job, /setup-status\.json/)
  assert.ok(job.indexOf('check-after.log') < job.indexOf('test "$SETUP_STATUS" -eq 0'))
  assert.equal((job.match(/-checkFirstLaunchStatus/g) ?? []).length, 2)
  assert.ok(job.indexOf('scripts/ios-qa-artifact.mjs') < job.indexOf('xcodebuild -quiet build-for-testing'))
  assert.match(job, /assert\.match\(execFileSync\('xcodebuild', \['-version'\]/)
  assert.match(job, /assert\.equal\(execFileSync\('xcrun', \['--sdk', 'iphonesimulator', '--show-sdk-version'\]/)
  assert.match(job, /-project DuoInstalledAppQA\.xcodeproj -scheme DuoInstalledAppTests/)
  assert.match(job, /-derivedDataPath "\$STAGE\/DerivedData"/)
  assert.match(job, /CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO/)
  assert.doesNotMatch(job, /npm install|gem install|brew install|softwareupdate|simctl.*(?:booted|delete all|erase all)/)
})

test('native evidence survives test failures and cleanup targets only its orchestrator receipt', () => {
  assert.ok(job.includes("timeout-minutes: ${{ inputs.artifact_suite == 'duo-postures' && 55 || 40 }}"))
  assert.match(job, /- id: native\n        name: [^\n]+\n        timeout-minutes: \$\{\{ inputs\.artifact_suite == 'duo-postures' && 45 \|\| 30 \}\}\n/)
  assert.match(job, /run: node mobile-react\/scripts\/ios-artifact-native-qa\.mjs\n/)
  assert.match(job, /run: node mobile-react\/scripts\/ios-artifact-native-qa\.mjs --cleanup/)
  assert.match(job, /always\(\) && steps\.native\.outcome != '' && steps\.native\.outcome != 'skipped'/)
  assert.match(job, /name: agentsdock-ios-artifact-native-qa-\$\{\{ inputs\.artifact_source_sha \}\}-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/)
  assert.match(job, /agentsdock-ios-artifact-native-qa\//)
  assert.match(job, /agentsdock-ios-qa-verified\/verification-receipt\.json/)
  assert.match(job, /always\(\) && steps\.components\.outcome != '' && steps\.components\.outcome != 'skipped'/)
  assert.match(job, /agentsdock-ios-ui-runner\/build-for-testing\.xcresult/)
  assert.match(job, /agentsdock-ios-ui-preflight\//)
  assert.match(job, /name: Retain native test evidence with fold acceptance pending/)
  assert.doesNotMatch(job, /continue-on-error|conclusion: success/)
})

test('authenticated setup is explicit, isolated and cannot upload its private tree', () => {
  assert.match(workflow, /artifact_suite:\n[^]*?options: \[layout, offline-chat, server-setup, devicehub-discovery, duo-postures, devicehub-host-access\]\n        default: layout/)
  assert.match(job, /ARTIFACT_SUITE: \$\{\{ inputs\.artifact_suite \}\}/)
  const checkout = job.split('name: Check out the versioned setup compatibility server\n')[1].split('\n      - ')[0]
  assert.match(checkout, /if: inputs\.artifact_suite == 'server-setup'/)
  assert.match(checkout, /repository: ZhengyiLuo\/AgentsDock/)
  assert.match(checkout, /ref: b3fb08c073cfe65f53512490f6483376b965850b/)
  assert.match(checkout, /path: \.agentsdock-qa-server/)
  assert.match(checkout, /persist-credentials: false/)
  const runtimeStep = job.split('name: Prepare only the isolated real-server fixture runtime\n')[1].split('\n      - ')[0]
  assert.match(runtimeStep, /if: inputs\.artifact_suite == 'server-setup'/)
  assert.match(runtimeStep, /UV_PROJECT_ENVIRONMENT="\$RUNNER_TEMP\/agentsdock-real-setup\/runtime\/\.venv"/)
  assert.match(runtimeStep, /uv sync --project "\$GITHUB_WORKSPACE\/\.agentsdock-qa-server\/server" --python 3\.13 --frozen --no-dev/)
  const uploads = job.split('uses: actions/upload-artifact@')[1]
  assert.doesNotMatch(uploads, /agentsdock-real-setup|DerivedData|\*\*|runner\.temp \}\}\/$/)
})

test('DeviceHub discovery has an independent bounded runner and concurrency group', () => {
  assert.match(workflow, /cancel-in-progress: false/)
  const step = job.split('name: Build only the separate DeviceHub discovery runner\n')[1].split('\n      - ')[0]
  assert.match(step, /if: inputs\.artifact_suite == 'devicehub-discovery'/)
  assert.match(step, /-project DeviceHubDiscoveryQA\.xcodeproj -scheme DeviceHubDiscoveryTests/)
  assert.match(step, /-destination 'platform=macOS,arch=arm64'/)
  assert.match(step, /CODE_SIGN_IDENTITY=-/)
  assert.match(job, /python3 -m unittest discover -s mobile-react\/tests\/devicehub-qa -p test_configure\.py/)
})

test('complete artifact requests cannot replace a source build pending in its separate group', () => {
  const expression = workflow.match(/concurrency:\n  group: >-\n    \$\{\{ ([^]*?) \}\}\n  cancel-in-progress: false/)?.[1]
  assert.ok(expression)
  const github = { event_name: 'workflow_dispatch', repository: 'ZhengyiLuo/AgentsDock',
    ref: 'refs/heads/release/qa', sha: 'a'.repeat(40) }
  const inputs = { source_sha: github.sha, artifact_run_id: '123', artifact_source_sha: 'b'.repeat(40),
    artifact_suite: 'layout', artifact_device_target: 'all-supported' }
  const group = (inputChanges = {}, githubChanges = {}) => runInNewContext(expression,
    { inputs: { ...inputs, ...inputChanges }, github: { ...github, ...githubChanges },
      startsWith: (value, prefix) => value.startsWith(prefix), contains: (array, value) => array.includes(value), fromJSON: JSON.parse,
      format: (pattern, value) => pattern.replace('{0}', value) })
  const source = group({ artifact_run_id: '', artifact_source_sha: '' })
  assert.equal(source, 'agentsdock-ios-mobile-qa')
  assert.equal(group(), 'agentsdock-ios-layout-qa')
  assert.equal(group({ artifact_suite: 'offline-chat' }), 'agentsdock-ios-offline-chat-qa')
  assert.equal(group({ artifact_suite: 'server-setup', artifact_device_target: 'phone-and-ipad' }), 'agentsdock-ios-server-setup-qa')
  assert.equal(group({ artifact_suite: 'devicehub-discovery', artifact_device_target: 'duo-27-1' }), 'agentsdock-ios-devicehub-discovery')
  assert.equal(group({ artifact_suite: 'duo-postures', artifact_device_target: 'duo-27-1' }), 'agentsdock-ios-devicehub-discovery')
  for (const changes of [{ artifact_run_id: '' }, { artifact_source_sha: '' }, { source_sha: 'c'.repeat(40) },
    { artifact_suite: 'unknown' }, { artifact_device_target: 'unknown' },
    { artifact_suite: 'server-setup', artifact_device_target: 'duo' },
    { artifact_suite: 'devicehub-discovery', artifact_device_target: 'phone' }]) assert.equal(group(changes), source)
  for (const changes of [{ event_name: 'push' }, { repository: 'fork/AgentsDock' }, { ref: 'refs/pull/1/head' }]) {
    assert.equal(group({}, changes), source)
  }
})

test('artifact job shell and SDK checks parse without running any native or network action', () => {
  assert.equal(bodies.length, 6)
  for (const body of bodies) {
    const shell = spawnSync('/bin/bash', ['--noprofile', '--norc', '-n'], { input: body, encoding: 'utf8' })
    assert.equal(shell.status, 0, shell.stderr)
    const js = body.match(/node --input-type=module <<'JS'(?: \|\| SETUP_STATUS=\$\?)?\n([^]*?)\nJS(?:\n|$)/)?.[1]
    if (js) {
      const checked = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: js, encoding: 'utf8' })
      assert.equal(checked.status, 0, checked.stderr)
    }
  }
})

test('host capability check reads the exact Device Hub without booting a simulator or requesting consent', () => {
  const host = workflow.split('\n  host-access:\n')[1]
  assert.match(host, /inputs.source_sha == github.sha/)
  assert.match(host, /inputs.artifact_run_id == '' && inputs.artifact_source_sha == ''/)
  assert.match(host, /runner.environment/)
  assert.match(host, /runs-on: xcode-27/)
  assert.doesNotMatch(host, /simctl|xcodebuild|secrets|upload-artifact/)
  const source = readFileSync(new URL('../../mobile-react/tests/devicehub-qa/host_access.swift', import.meta.url), 'utf8')
  assert.match(source, /AXUIElementCreateApplication\(pid\)/)
  assert.match(source, /AXIsProcessTrusted\(\)/)
  assert.doesNotMatch(source, /AXIsProcessTrustedWithOptions|AXUIElementPerformAction|AXUIElementSetAttributeValue/)
})
