import assert from 'node:assert/strict'
import { saveCachedSessions, loadWorkspacePreferences } from '../storage/cache'
import type { Job, PublicServerProfile, Session } from '../types'
import { client, useAppStore } from './useAppStore'

function deferred<T = void>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

const timestamp = '2026-07-31T12:00:00Z'
const profile = (id: string, serverURL: string): PublicServerProfile => ({
  id,
  name: id,
  serverURL,
  serverIdentity: `identity-${id}`,
  serverConfigured: true,
  credentialVersion: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
  hasAccessToken: true,
  connectionState: id === 'uninitialized' ? 'online' : 'cached',
  cachedUnreadCount: 0,
})

client.markValidated()
const originalClient = client
const reconnectProfile = useAppStore.getState().reconnect
const profiles = [
  profile('uninitialized', 'http://127.0.0.1:7850'),
  profile('profile-b', 'http://127.0.0.1:7851'),
]
useAppStore.setState({
  initialized: true,
  profiles,
  activeProfileId: 'uninitialized',
  profileGeneration: 0,
  serverURL: 'http://127.0.0.1:7850',
  connected: true,
  connecting: false,
  switchingProfileId: null,
  sendingSessionIds: new Set(['chat-sending']),
  error: null,
})

let state = useAppStore.getState()
await assert.rejects(
  useAppStore.getState().updateServerProfile('uninitialized', { serverURL: 'http://127.0.0.1:7999' }),
  /message is still sending/i,
  'editing the active connection must be rejected before probing or persisting it',
)
state = useAppStore.getState()
assert.equal(state.serverURL, 'http://127.0.0.1:7850')
assert.equal(state.profiles[0]?.serverURL, 'http://127.0.0.1:7850')
assert.equal(client, originalClient)

useAppStore.setState({ sendingSessionIds: new Set(), error: null, jobs: [] })
let jobsCalls = 0
const jobsGate = deferred<void>()
const returnedJob: Job = {
  id: 'job-1',
  session_id: 'chat-1',
  title: 'Status report',
  prompt: 'Report status',
  interval_seconds: null,
}
const originalJobs = originalClient.jobs.bind(originalClient)
originalClient.jobs = async () => {
  jobsCalls += 1
  await jobsGate.promise
  return [returnedJob]
}
try {
  const firstRefresh = useAppStore.getState().refreshJobs(0)
  const coalescedRefresh = useAppStore.getState().refreshJobs(0)
  const alsoCoalescedRefresh = useAppStore.getState().refreshJobs(0)
  await Promise.resolve()
  assert.equal(jobsCalls, 1, 'same-scope job refreshes must share one server request')
  jobsGate.resolve(undefined)
  await Promise.all([firstRefresh, coalescedRefresh, alsoCoalescedRefresh])
  assert.equal(jobsCalls, 2, 'invalidations received in flight must collapse into exactly one trailing refresh')
  assert.deepEqual(useAppStore.getState().jobs, [returnedJob])
} finally {
  originalClient.jobs = originalJobs
}

async function assertMutationSurvivesStaleJobRefresh(
  label: string,
  initialJobs: Job[],
  staleJobs: Job[],
  expectedJobs: Job[],
  mutate: () => Promise<void>,
): Promise<void> {
  useAppStore.setState({ jobs: initialJobs })
  const staleGate = deferred<void>()
  const trailingGate = deferred<void>()
  let calls = 0
  let refresh: Promise<void> | null = null
  originalClient.jobs = async () => {
    calls += 1
    if (calls === 1) {
      await staleGate.promise
      return staleJobs
    }
    await trailingGate.promise
    return expectedJobs
  }
  try {
    refresh = useAppStore.getState().refreshJobs(0)
    await Promise.resolve()
    assert.equal(calls, 1, `${label} must begin with one job refresh`)

    await mutate()
    assert.deepEqual(useAppStore.getState().jobs, expectedJobs, `${label} must update the local list immediately`)

    staleGate.resolve(undefined)
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(calls, 2, `${label} must invalidate an older job response and start a trailing refresh`)
    assert.deepEqual(useAppStore.getState().jobs, expectedJobs, `${label} must not be overwritten by the stale response`)

    trailingGate.resolve(undefined)
    await refresh
    assert.deepEqual(useAppStore.getState().jobs, expectedJobs, `${label} must converge on the authoritative list`)
  } finally {
    staleGate.resolve(undefined)
    trailingGate.resolve(undefined)
    if (refresh) await refresh.catch(() => undefined)
    originalClient.jobs = originalJobs
  }
}

const createdJob: Job = {
  id: 'job-created',
  session_id: 'chat-1',
  title: 'Created job',
  prompt: 'Create status',
  interval_seconds: 600,
}
const originalCreateJob = originalClient.createJob.bind(originalClient)
originalClient.createJob = async () => createdJob
try {
  await assertMutationSurvivesStaleJobRefresh('createJob', [], [], [createdJob], async () => {
    const created = await useAppStore.getState().createJob({
      session_id: 'chat-1',
      title: createdJob.title,
      prompt: createdJob.prompt,
      interval_seconds: createdJob.interval_seconds,
      loop: true,
      enabled: true,
    }, 0)
    assert.equal(created, true)
  })
} finally {
  originalClient.createJob = originalCreateJob
}

const updatedJob: Job = {
  id: 'job-updated',
  session_id: 'chat-1',
  title: 'Updated job',
  prompt: 'Updated status',
  interval_seconds: 1200,
}
const originalUpdateJob = originalClient.updateJob.bind(originalClient)
originalClient.updateJob = async () => updatedJob
try {
  await assertMutationSurvivesStaleJobRefresh('updateJob', [], [], [updatedJob], async () => {
    const updated = await useAppStore.getState().updateJob(updatedJob.id, { title: updatedJob.title }, 0)
    assert.equal(updated, true)
  })
} finally {
  originalClient.updateJob = originalUpdateJob
}

const deletedJob: Job = {
  id: 'job-deleted',
  session_id: 'chat-1',
  title: 'Deleted job',
  prompt: 'Delete status',
  interval_seconds: 1800,
}
const originalDeleteJob = originalClient.deleteJob.bind(originalClient)
originalClient.deleteJob = async () => undefined
try {
  await assertMutationSurvivesStaleJobRefresh('deleteJob', [deletedJob], [deletedJob], [], async () => {
    await useAppStore.getState().deleteJob(deletedJob.id, 0)
  })
} finally {
  originalClient.deleteJob = originalDeleteJob
}

const jobBeforeRun: Job = {
  id: 'job-run',
  session_id: 'chat-1',
  title: 'Run job',
  prompt: 'Run status',
  interval_seconds: 1800,
  run_count: 0,
  manual_run_pending: false,
}
const jobAfterRun: Job = {
  ...jobBeforeRun,
  manual_run_pending: true,
}
const originalRunJob = originalClient.runJob.bind(originalClient)
let runJobCalls = 0
originalClient.runJob = async () => {
  runJobCalls += 1
  return {
    ok: true,
    queued: true,
    deferred: true,
    job_id: jobAfterRun.id,
    job: jobAfterRun,
    message: 'Waiting for this chat to become idle.',
  }
}
try {
  await assertMutationSurvivesStaleJobRefresh('runJob', [jobBeforeRun], [jobBeforeRun], [jobAfterRun], async () => {
    const [result, duplicateResult] = await Promise.all([
      useAppStore.getState().runJob(jobBeforeRun.id, 0),
      useAppStore.getState().runJob(jobBeforeRun.id, 0),
    ])
    assert.equal(runJobCalls, 1, 'runJob must coalesce duplicate requests across mounted controls')
    assert.equal(result?.deferred, true)
    assert.equal(duplicateResult?.deferred, true)
    assert.equal(result?.job?.manual_run_pending, true)
  })

  originalClient.runJob = async () => { throw new Error('manual run rejected') }
  useAppStore.setState({ error: null })
  const failedResult = await useAppStore.getState().runJob(jobBeforeRun.id, 0)
  assert.equal(failedResult?.ok, false)
  assert.match(failedResult?.error ?? '', /manual run rejected/)
  assert.equal(useAppStore.getState().error, null, 'inline job-run errors must not leak behind the modal as a stale global error')
  assert.equal(useAppStore.getState().pendingJobRunIds.has(jobBeforeRun.id), false, 'failed run requests must release their pending gate')
} finally {
  originalClient.runJob = originalRunJob
}

// Navigating to a saved server releases the selector before any prior turn
// settles, and retires ordinary requests on the departed server immediately.
useAppStore.setState({ reconnect: async () => {}, error: null, sendingSessionIds: new Set(['a', 'b']) })
const superseded = useAppStore.getState().switchServerProfile('profile-b')
assert.equal(await useAppStore.getState().switchServerProfile('uninitialized'), true)
const switching = useAppStore.getState().switchServerProfile('profile-b')
assert.equal(await superseded, false)
assert.equal(await switching, true)
assert.equal(useAppStore.getState().activeProfileId, 'profile-b')
assert.equal(useAppStore.getState().error, null)
assert.equal(originalClient.isDisposed, true)
assert.equal(useAppStore.getState().sendingSessionIds.size, 0)
const retryFile = { id: 'file-b', filename: 'notes.txt' }
useAppStore.setState({ drafts: { shared: 'Retry in B' }, uploads: { shared: [retryFile] }, sendErrorsBySession: { shared: 'Send failed in B' } })
assert.equal(await useAppStore.getState().switchServerProfile('uninitialized'), true)
assert.deepEqual(useAppStore.getState().sendErrorsBySession, {})
assert.deepEqual(useAppStore.getState().uploads, {})
assert.equal(await useAppStore.getState().switchServerProfile('profile-b'), true)
assert.equal(useAppStore.getState().sendErrorsBySession.shared, 'Send failed in B')
assert.deepEqual(useAppStore.getState().uploads.shared, [retryFile])
assert.equal(useAppStore.getState().drafts.shared, 'Retry in B')

// Both servers deliberately use the same session ID. Their drafts, files and
// delivery receipts must remain independent through a switch and a return.
const shared: Session = { id: 'shared', backend: 'codex', title: 'Shared' }
const file = { id: 'source-file', filename: 'photo.png' }
for (const item of profiles) await saveCachedSessions(item.serverIdentity!, [shared])
async function open(id: string) {
  assert.equal(await useAppStore.getState().switchServerProfile(id), true)
  client.markValidated()
  useAppStore.setState({ connected: true, connecting: false, switchingProfileId: null, sessions: [shared],
    selectedSessionId: shared.id, health: { ok: true, server_identity: `identity-${id}` }, syncSelectedSession: async () => {} })
}
for (const kind of ['success', 'rejection', 'returned-rejection', 'steer'] as const) {
  await open('profile-b')
  useAppStore.setState({ drafts: { shared: kind }, uploads: { shared: [file] }, sendErrorsBySession: {}, error: null })
  const posted = deferred()
  const release = deferred()
  let submissions = 0, steers = 0
  client.sendTurn = async (id, text, fileIds) => {
    assert.deepEqual([id, text, fileIds], [shared.id, kind, [file.id]])
    submissions++
    posted.resolve()
    await release.promise
    if (kind.includes('rejection')) throw new Error('Origin server rejected the message')
    return { session: shared, queued: kind === 'steer', queued_id: kind === 'steer' ? 'original-queue-id' : undefined }
  }
  client.runQueuedNow = async (id, queuedId) => {
    assert.deepEqual([id, queuedId], [shared.id, 'original-queue-id'])
    steers++
    return { ok: true }
  }
  const sent = useAppStore.getState().sendPrompt(kind === 'steer')
  await posted.promise
  await open('uninitialized')
  useAppStore.getState().setSessionDraft(shared.id, 'Other server draft')
  assert.equal(useAppStore.getState().sendingSessionIds.has(shared.id), false)
  if (kind === 'returned-rejection') {
    await open('profile-b')
    assert.equal(useAppStore.getState().sendingSessionIds.has(shared.id), true)
    assert.equal(await useAppStore.getState().sendPrompt(), false)
    useAppStore.getState().setSessionDraft(shared.id, 'typing after returning')
  }
  release.resolve()
  assert.equal(await sent, !kind.includes('rejection'))
  assert.equal(submissions, 1)
  assert.equal(steers, Number(kind === 'steer'))
  if (kind !== 'returned-rejection') {
    assert.equal(useAppStore.getState().drafts.shared, 'Other server draft')
    assert.equal(useAppStore.getState().sendErrorsBySession.shared, undefined)
    assert.deepEqual(useAppStore.getState().uploads.shared ?? [], [])
    await open('profile-b')
  }
  const result = useAppStore.getState()
  assert.equal(result.sendingSessionIds.has(shared.id), false)
  if (kind.includes('rejection')) {
    assert.ok(result.drafts.shared.includes(kind))
    assert.match(result.sendErrorsBySession.shared ?? '', /Origin server rejected/)
    assert.deepEqual(result.uploads.shared, [file])
    if (kind === 'returned-rejection') assert.ok(result.drafts.shared.includes('typing after returning'))
    await open('uninitialized')
    assert.equal((await loadWorkspacePreferences('identity-profile-b')).drafts.shared, result.drafts.shared)
  } else {
    assert.equal(result.drafts.shared, '')
    assert.deepEqual(result.uploads.shared ?? [], [])
  }
}

// The server can answer Force Send just before navigation cancels the
// follow-up queue refresh. Its known result still belongs to the first chat.
for (const outcome of ['deferred', 'rejected', 'accepted'] as const) {
  await open('profile-b')
  const refreshStarted = deferred()
  const finishRefresh = deferred()
  const queuedId = 'at-refresh'
  let runs = 0
  client.runQueuedNow = async () => {
    runs++
    if (outcome === 'rejected') throw new Error('Origin refused the queued item')
    return { ok: true, deferred: outcome === 'deferred', message: 'Origin deferred the queued item' }
  }
  client.queue = async () => {
    refreshStarted.resolve()
    await finishRefresh.promise
    return []
  }
  const result = useAppStore.getState().runQueuedNow(shared.id, queuedId)
  await refreshStarted.promise
  await open('uninitialized')
  finishRefresh.resolve()
  assert.equal(await result, outcome === 'accepted')
  assert.equal(runs, 1)
  assert.equal(useAppStore.getState().queuedRunStatus.shared, undefined)
  await open('profile-b')
  const status = useAppStore.getState().queuedRunStatus.shared
  if (outcome === 'accepted') assert.equal(status, undefined)
  else {
    assert.equal(status?.queued_id, queuedId)
    assert.equal(status?.tone, outcome === 'deferred' ? 'info' : 'error')
    assert.match(status?.message ?? '', outcome === 'deferred' ? /Origin deferred/ : /Origin refused/)
  }
}

// Refreshing an already-validated connection must let an explicit queue
// admission settle, including when the composer itself has no pending send.
await open('uninitialized')
const queuePosted = deferred()
const queueReceipt = deferred()
let healthReads = 0
client.runQueuedNow = async () => { queuePosted.resolve(); await queueReceipt.promise; return { ok: true } }
client.queue = async () => []
client.health = async () => { healthReads++; throw new Error('End isolated reconnect fixture') }
const queueSend = useAppStore.getState().runQueuedNow(shared.id, 'standalone')
await queuePosted.promise
assert.equal(useAppStore.getState().sendingSessionIds.size, 0)
assert.ok(useAppStore.getState().pendingQueuedRunIds.has('standalone'))
const refreshing = reconnectProfile()
await Promise.resolve()
assert.equal(client.isValidated, true)
assert.equal(healthReads, 0)
queueReceipt.resolve()
await queueSend
await refreshing
assert.equal(healthReads, 1)

// B's original post has reached the server but its receipt was delayed. When
// returning to B reveals an explicit rejection, that receipt has no authority
// to steer a queue on the rejected endpoint. A transient outage is different.
for (const outcome of ['wrong-identity', 'unauthorized', 'temporary-outage']) {
  await open('profile-b')
  useAppStore.setState({ drafts: { shared: outcome }, uploads: {}, sendErrorsBySession: {}, error: null })
  const posted = deferred()
  const receipt = deferred()
  let steers = 0
  client.sendTurn = async () => { posted.resolve(); await receipt.promise; return { session: shared, queued: true, queued_id: 'accepted' } }
  client.runQueuedNow = async () => { steers++; return { ok: true } }
  const sending = useAppStore.getState().sendPrompt(true)
  await posted.promise
  await open('uninitialized')
  assert.equal(await useAppStore.getState().switchServerProfile('profile-b'), true)
  assert.equal(client.isValidated, false, 'the reopened profile has a new health-only client')
  useAppStore.getState().setSessionDraft(shared.id, 'Draft typed after returning')
  const fetchBefore = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, api_contract_version: 100, server_identity: 'different-identity' }),
      { status: outcome === 'unauthorized' ? 401 : outcome === 'temporary-outage' ? 503 : 200, headers: { 'Content-Type': 'application/json' } })
    await reconnectProfile()
  } finally { globalThis.fetch = fetchBefore }
  assert.equal(useAppStore.getState().connected, false)
  receipt.resolve()
  assert.equal(await sending, true, 'a known accepted original post must not be replayed')
  assert.equal(steers, outcome === 'temporary-outage' ? 1 : 0, outcome)
  assert.equal(useAppStore.getState().drafts.shared, 'Draft typed after returning')
  assert.equal(useAppStore.getState().sendingSessionIds.size, 0)
}

console.log('store send/profile and job-refresh mutation hardening regressions passed')
