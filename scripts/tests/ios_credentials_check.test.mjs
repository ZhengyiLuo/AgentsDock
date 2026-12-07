import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

const workflow = readFileSync(new URL('../../.github/workflows/ios-credentials-check.yml', import.meta.url), 'utf8')
const script = readFileSync(new URL('../../mobile-react/scripts/ios-signing-inspection.mjs', import.meta.url), 'utf8')
const transport = readFileSync(new URL('../../mobile-react/scripts/ios-testflight-metadata.mjs', import.meta.url), 'utf8')

test('credential inspection cannot build, upload, mutate Apple, or print signing material', () => {
  assert.match(transport, /method: 'GET'/)
  assert.doesNotMatch(script + transport, /method: '(POST|PUT|PATCH|DELETE)'/)
  assert.match(script, /'fields\[certificates\]': 'certificateType,expirationDate'/)
  assert.doesNotMatch(script, /certificateContent|privateKey|console\.log\(.*(?:process\.env|certificates|bundles)\)/)
  assert.doesNotMatch(workflow, /xcodebuild|eas |npm |pnpm |upload-artifact|contents: write/)
  assert.match(workflow, /environment: direct-production/)
  assert.match(workflow, /persist-credentials: false/)
  assert.match(workflow, /if: github.event_name == 'workflow_dispatch'/)
})

test('inspection dispatch rejects unreviewed sources and noncanonical execution', () => {
  const guard = workflow.match(/run: \|\n((?:          .*\n)+)/)[1]
    .split('\n').map(line => line.slice(10)).join('\n')
  const env = {
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REPOSITORY: 'ZhengyiLuo/AgentsDock',
    RUNNER_ENVIRONMENT: 'github-hosted', GITHUB_REF: 'refs/heads/release/ios-notifications-229',
    SOURCE_SHA: 'a'.repeat(40), GITHUB_SHA: 'a'.repeat(40),
  }
  const run = changes => spawnSync('/bin/bash', ['--noprofile', '--norc'], { input: guard, env: { ...env, ...changes } }).status
  assert.equal(run({}), 0)
  for (const change of [
    { GITHUB_EVENT_NAME: 'push' }, { RUNNER_ENVIRONMENT: 'self-hosted' },
    { GITHUB_REPOSITORY: 'untrusted/repo' }, { GITHUB_REF: 'refs/heads/feature/x' },
    { SOURCE_SHA: 'b'.repeat(40) }, { SOURCE_SHA: '' },
  ]) assert.notEqual(run(change), 0, JSON.stringify(change))
})
