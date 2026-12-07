// @vitest-environment node
import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Health, ServerUpdateStatus } from '../shared/types'
import { AgentServerClient, ServerError } from './server-client'
import { CoordinatedUpdateManager, compareReleaseVersions, verifyPairedRelease,
  SERVER_RELEASE_PUBLIC_KEY, type CoordinatedProfile, type CoordinatedUpdatePlan, type SignedServerRelease } from './coordinated-updates'

const keys = generateKeyPairSync('ed25519')
const publicKey = keys.publicKey.export({ format: 'pem', type: 'spki' }).toString()
function signed(version = '1.2.0-beta.2', extra: Record<string, unknown> = {}): SignedServerRelease {
  const bytes = Buffer.from(JSON.stringify({ schema: 2, distribution: 'npm', version,
    track: version.includes('-') ? 'beta' : 'stable', api_contract_version: 28, minimum_server_api_contract: 8, ...extra }))
  return { manifest_base64: bytes.toString('base64'), signature_base64: sign(null, bytes, keys.privateKey).toString('base64') }
}
function health(id = 'a', overrides: Partial<Health> = {}): Health {
  return { ok: true, server_identity: `server-${id}`, server_instance_id: `boot-${id}`,
    server_version: '1.1.0-beta.1', api_contract_version: 28,
    capabilities: { server_updates: { available: true, version: 11 }, server_update_ensure_v1: { available: true, version: 1 } }, ...overrides }
}
function splitHealth(executionVersion: string, gatewayVersion: string): Health {
  return health('a', {
    server_version: executionVersion,
    gateway: { protocol: 1, instance_id: 'gateway-boot', pid: 101, version: gatewayVersion, restart_preserves_execution: true },
    execution_service: { protocol: 1, instance_id: 'execution-boot', pid: 102, version: executionVersion,
      worker_upgrade_policy: 'when_idle', rolling_worker_upgrade: false }
  })
}
function fixture(ids = ['a']) {
  const profiles: CoordinatedProfile[] = ids.map((id, index) => ({ id, name: `Server ${id}`, serverIdentity: `server-${id}`, active: index === 0 }))
  const clients = Object.fromEntries(ids.map(id => [id, {
    health: vi.fn(async () => health(id)),
    ensureServerUpdate: vi.fn(async (): Promise<ServerUpdateStatus> => ({ phase: 'pending', current_version: '1.1.0-beta.1',
      server_identity: `server-${id}`, server_instance_id: `boot-${id}`, target_version: '1.2.0-beta.2', schedule_id: 'schedule-a', message: 'Queued until idle.' })),
    serverUpdateStatus: vi.fn(async (): Promise<ServerUpdateStatus> => ({ phase: 'pending', current_version: '1.1.0-beta.1', track: 'beta',
      target_version: '1.2.0-beta.2', server_identity: `server-${id}`, server_instance_id: `boot-${id}` })),
    checkServerUpdate: vi.fn(async (): Promise<ServerUpdateStatus> => ({ phase: 'available', current_version: '1.1.0-beta.1', latest_version: '1.1.0-beta.3', track: 'beta' })),
    startServerUpdate: vi.fn(async (): Promise<ServerUpdateStatus> => ({ phase: 'pending', current_version: '1.1.0-beta.1',
      server_identity: `server-${id}`, server_instance_id: `boot-${id}`, schedule_id: 'bridge-schedule' })),
    restartServer: vi.fn(async (request: { request_id: string; expected_update_schedule_id?: string }) => ({
      phase: 'accepted' as const, request_id: request.request_id,
      update_schedule_id: request.expected_update_schedule_id, message: 'Restart accepted.'
    })),
    cancelServerUpdate: vi.fn(async (): Promise<ServerUpdateStatus> => ({ phase: 'idle', current_version: '1.1.0-beta.1',
      server_identity: `server-${id}`, server_instance_id: `boot-${id}` })),
    dispose: vi.fn()
  }]))
  let saved: CoordinatedUpdatePlan | null = null
  const store = { read: () => saved, write: vi.fn((value: CoordinatedUpdatePlan) => { saved = structuredClone(value) }) }
  const assertCurrent = vi.fn()
  const options = { profiles: () => profiles, connect: vi.fn(async (profile: CoordinatedProfile) => ({ client: clients[profile.id], assertCurrent, loopback: false })),
    store, publish: vi.fn(), publicKey }
  return { manager: new CoordinatedUpdateManager(options), options, clients, profiles, store, assertCurrent, saved: () => saved }
}

describe('explicit installed-app server update (mocked server boundary)', () => {
  const capabilities = {
    server_updates: { available: true, version: 12 },
    server_update_ensure_v1: { available: true, version: 1 },
    server_update_continuation_v1: { available: true, version: 2 },
    server_restart: { available: true, required: false, version: 2, message: 'Ready', action: null }
  }
  const pending = { phase: 'pending' as const, current_version: '1.1.0-beta.1', target_version: '1.2.0-beta.2',
    server_identity: 'server-a', server_instance_id: 'boot-a', schedule_id: 'a'.repeat(32),
    preparation_phase: 'ready' as const, cancelable: true }
  const request = { profileId: 'a', serverIdentity: 'server-a', targetVersion: '1.2.0-beta.2', confirmed: true as const }
  async function ready(ids = ['a']) {
    const f = fixture(ids)
    f.clients.a.health.mockResolvedValue(health('a', { capabilities }))
    f.clients.a.ensureServerUpdate.mockResolvedValue(pending)
    f.clients.a.serverUpdateStatus.mockResolvedValue(pending)
    await f.manager.resume(signed(), request.targetVersion)
    return f
  }
  it('never force-restarts from startup or a release check, then finishes the confirmed server only', async () => {
    const f = await ready(['a', 'b'])
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
    await f.manager.finish(request)
    expect(f.clients.a.restartServer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a', expected_update_schedule_id: pending.schedule_id,
      confirmed: true, force: true, force_confirmed: true, resume_interrupted_turns: true
    }))
    expect(f.clients.b.restartServer).not.toHaveBeenCalled()
    expect(f.manager.status()[0].phase).toBe('updating')
    await f.manager.finish(request)
    expect(f.clients.a.restartServer).toHaveBeenCalledOnce()
  })
  it('accepts explicit force during an app install wait with unresumable work', async () => {
    const f = await ready()
    Object.assign(f.manager, { preparingInstall: true })
    Object.assign((f.manager as unknown as {plan: CoordinatedUpdatePlan}).plan.records[0],
      { awaitingActivation: true, forceRetryAt: Date.now() + 30_000 })
    await f.manager.finish({ ...request, force: true })
    expect(f.clients.a.restartServer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      force: true, force_confirmed: true, confirmed: true,
      expected_update_schedule_id: pending.schedule_id
    }))
    expect(f.clients.a.restartServer.mock.calls[0][0]).not.toHaveProperty('resume_interrupted_turns')
    await f.manager.finish({ ...request, force: true })
    expect(f.clients.a.restartServer).toHaveBeenCalledOnce()
  })

  it('finishes the actual install loop after an explicit force overrides a continuation rejection', async () => {
    const f = await ready()
    f.clients.a.restartServer.mockImplementation(async request => {
      if ((request as {resume_interrupted_turns?: boolean}).resume_interrupted_turns) {
        throw new ServerError(409, 'Background tasks cannot resume')
      }
      f.clients.a.health.mockResolvedValue(health('a', { capabilities, server_version: '1.2.0-beta.2' }))
      return { phase: 'accepted', request_id: request.request_id, update_schedule_id: request.expected_update_schedule_id, message: 'Accepted' }
    })
    const install = f.manager.prepareForInstall(signed(), request.targetVersion)
    await vi.waitFor(() => expect(f.manager.status()[0].message).toContain('cannot be resumed'))
    await f.manager.finish({ ...request, force: true })
    await install
    expect(f.manager.status()[0].phase).toBe('current')
    expect(f.clients.a.restartServer.mock.calls.map(([body]) => (body as {resume_interrupted_turns?: boolean}).resume_interrupted_turns)).toEqual([true, undefined])
  })
  it('does not replace an ambiguous resumable restart with a different destructive request', async () => {
    const f = await ready()
    f.clients.a.restartServer.mockRejectedValue(new Error('Connection lost'))
    await f.manager.finish(request)
    const before = f.manager.status()[0]
    await f.manager.finish({ ...request, force: true })
    expect(f.clients.a.restartServer).toHaveBeenCalledOnce()
    expect(f.manager.status()[0].forceRequestId).toBe(before.forceRequestId)
    expect(f.manager.status()[0].forceUpdateRequested).toBe(false)
  })

  it('recovers a persisted beta.12 rejected force receipt on the next confirmed click', async () => {
    const f = await ready()
    const oldKey = 'fd4d71ec-f575-4079-9412-f9d8b97a4c35'
    const saved = f.saved()!
    Object.assign(saved.records[0], { phase: 'pending', awaitingActivation: true,
      forceRequestId: oldKey, forceRequestedScheduleId: pending.schedule_id, forceRetryAt: Date.now() + 30_000,
      updateRequested: false, forceUpdateRequested: false })
    const restarted = new CoordinatedUpdateManager(f.options)
    await restarted.resume(signed(), request.targetVersion)
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
    await restarted.finish({ ...request, force: true })
    expect(f.clients.a.restartServer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      request_id: oldKey, expected_update_schedule_id: pending.schedule_id, force: true
    }))
    expect(f.clients.a.restartServer.mock.calls[0][0]).not.toHaveProperty('resume_interrupted_turns')
    expect(restarted.status()[0].phase).toBe('updating')
  })

  it('retires a validation-rejected restart and allows an immediate confirmed retry', async () => {
    const f = await ready()
    f.clients.a.restartServer.mockRejectedValueOnce(new ServerError(422, 'Invalid restart request'))
    await f.manager.finish({ ...request, force: true })
    expect(f.manager.status()[0]).toMatchObject({ phase: 'failed', awaitingActivation: false,
      forceRequestId: undefined, forceRequestedScheduleId: undefined, forceRetryAt: undefined,
      updateRequested: false, message: 'Invalid restart request' })
    await f.manager.reconcileAll()
    expect(f.clients.a.restartServer).toHaveBeenCalledOnce()
    await f.manager.finish({ ...request, force: true })
    expect(f.clients.a.restartServer).toHaveBeenCalledTimes(2)
    expect(f.manager.status()[0].phase).toBe('updating')
  })

  it('supports explicit force on version 11 servers without continuation', async () => {
    const f = await ready()
    f.clients.a.health.mockResolvedValue(health('a', { capabilities: {
      ...capabilities, server_updates: { available: true, version: 11 },
      server_update_continuation_v1: { available: false, version: 2 }
    } }))
    await f.manager.finish({ ...request, force: true })
    expect(f.clients.a.restartServer).toHaveBeenCalledOnce()
    expect(f.clients.a.restartServer.mock.calls[0][0]).not.toHaveProperty('resume_interrupted_turns')
  })
  it('reports a rejected force request accurately and does not keep retrying it', async () => {
    const f = await ready()
    f.clients.a.restartServer.mockRejectedValue(new ServerError(409, 'Update reservation changed'))
    await f.manager.finish({ ...request, force: true })
    expect(f.manager.status()[0]).toMatchObject({phase: 'failed', message: 'Update reservation changed', forceUpdateRequested: false})
    f.manager.serverReachable('a', health('a', { capabilities }))
    await Promise.resolve()
    expect(f.clients.a.restartServer).toHaveBeenCalledOnce()
  })

  it('continues preparation through health callbacks after the confirmed action returns', async () => {
    const f = await ready()
    f.clients.a.ensureServerUpdate.mockResolvedValue({ ...pending, preparation_phase: 'staging' })
    await f.manager.finish(request)
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
    f.clients.a.ensureServerUpdate.mockResolvedValue(pending)
    f.manager.serverReachable('a', health('a', { capabilities, server_update: { phase: 'pending', preparation_phase: 'ready' } }))
    await vi.waitFor(() => expect(f.clients.a.restartServer).toHaveBeenCalledOnce())
  })
  it('keeps old servers on idle updates and explains the missing continuation capability', async () => {
    const f = await ready()
    f.clients.a.health.mockResolvedValue(health())
    await f.manager.finish(request)
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
    expect(f.manager.status()[0]).toMatchObject({ phase: 'pending', continuationAvailable: false })
    expect(f.manager.status()[0].message).toContain('after current work finishes')
  })
  it('keeps the admitted receipt across a lost restart response and explicit retry', async () => {
    const f = await ready()
    f.clients.a.restartServer.mockRejectedValue(new Error('Connection lost'))
    await f.manager.finish(request)
    const before = f.manager.status()[0]
    expect(before).toMatchObject({ phase: 'offline', awaitingActivation: true, updateRequested: true })
    expect(before.forceRequestId).toBeTruthy()
    await f.manager.retry('a')
    expect(f.clients.a.restartServer).toHaveBeenCalledOnce()
    expect(f.manager.status()[0].forceRequestId).toBe(before.forceRequestId)
    expect(f.manager.status()[0].scheduleId).toBe(before.scheduleId)
  })
  it('retains confirmed intent across app restart only for the same signed target and identity', async () => {
    const f = await ready()
    f.clients.a.ensureServerUpdate.mockResolvedValue({ ...pending, preparation_phase: 'staging' })
    await f.manager.finish(request)
    f.clients.a.ensureServerUpdate.mockResolvedValue(pending)
    const restarted = new CoordinatedUpdateManager(f.options)
    await restarted.resume(signed(), request.targetVersion)
    expect(f.clients.a.restartServer).toHaveBeenCalledOnce()
  })
  it.each([
    { confirmed: false }, { serverIdentity: 'other' }, { targetVersion: '1.2.0-beta.3' }
  ])('rejects changed identity/target or absent consent: %j', async change => {
    const f = await ready()
    await expect(f.manager.finish({ ...request, ...change } as typeof request)).rejects.toThrow()
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
    expect(f.clients.a.cancelServerUpdate).not.toHaveBeenCalled()
  })
  it('does not carry explicit consent to a later app release', async () => {
    const f = await ready()
    f.clients.a.ensureServerUpdate.mockResolvedValue({ ...pending, preparation_phase: 'staging' })
    await f.manager.finish(request)
    f.clients.a.ensureServerUpdate.mockResolvedValue({ ...pending, target_version: '1.2.0-beta.3' })
    await f.manager.resume(signed('1.2.0-beta.3'), '1.2.0-beta.3')
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
    expect(f.manager.status()[0].updateRequested).toBe(false)
  })
  async function older() {
    const f = fixture()
    const old = { ...pending, target_version: '1.1.0-beta.9', schedule_id: 'b'.repeat(32) }
    f.clients.a.health.mockResolvedValue(health('a', { capabilities }))
    f.clients.a.ensureServerUpdate.mockRejectedValue(new ServerError(409, 'server_update_pending', { code: 'server_update_pending' }))
    f.clients.a.serverUpdateStatus.mockResolvedValue(old)
    await f.manager.resume(signed(), request.targetVersion)
    return { ...f, old, confirmed: { ...request, scheduleId: old.schedule_id, operationTargetVersion: old.target_version, serverInstanceId: 'boot-a' } }
  }
  it('leaves foreign reservations alone until explicit confirmation, then replaces the exact older reservation', async () => {
    const f = await older()
    expect(f.clients.a.cancelServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
    f.clients.a.cancelServerUpdate.mockImplementation(async () => {
      f.clients.a.ensureServerUpdate.mockResolvedValue(pending)
      return { phase: 'idle', current_version: '1.1.0-beta.1', server_identity: 'server-a', server_instance_id: 'boot-a' }
    })
    await f.manager.finish(f.confirmed)
    expect(f.clients.a.cancelServerUpdate).toHaveBeenCalledExactlyOnceWith(f.old.schedule_id, {
      expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a'
    })
    expect(f.clients.a.restartServer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expected_update_schedule_id: pending.schedule_id }))
  })
  it.each([
    { schedule_id: 'c'.repeat(32) }, { phase: 'installing' as const }, { cancelable: false },
    { server_instance_id: 'another-boot' }, { target_version: '9.0.0' }
  ])('never cancels or force-restarts a changed reservation: %j', async changed => {
    const f = await older()
    f.clients.a.serverUpdateStatus.mockResolvedValue({ ...f.old, ...changed })
    await f.manager.finish(f.confirmed)
    expect(f.clients.a.cancelServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
    expect(f.manager.status()[0].phase).toBe('blocked')
  })
  it('rejects a stale confirmation before any cancellation', async () => {
    const f = await older()
    await expect(f.manager.finish({ ...f.confirmed, scheduleId: 'stale' })).rejects.toThrow('pending update changed')
    expect(f.clients.a.cancelServerUpdate).not.toHaveBeenCalled()
  })
  it('does not force an unrelated reservation when an offline profile retries', async () => {
    const f = await older()
    await f.manager.retry('a')
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
    expect(f.clients.a.cancelServerUpdate).not.toHaveBeenCalled()
  })
})

describe('signed coordinated release contract', () => {
  it('shares the server release trust root', () => {
    const keyDer = (pem: string) => createPublicKey(pem).export({ format: 'der', type: 'spki' })
    const serverPem = readFileSync(resolve(process.cwd(), '../server/release-public-key.pem'), 'utf8')
    const appKey = keyDer(SERVER_RELEASE_PUBLIC_KEY)
    expect(keyDer(serverPem)).toEqual(appKey)
    for (const newline of ['\n', '\r\n']) {
      expect(keyDer(serverPem.replace(/\r?\n/g, newline))).toEqual(appKey)
    }
    expect(keyDer(publicKey)).not.toEqual(appKey)
  })
  it('publishes live wait counts and clears them when a server becomes unreachable or omits them', async () => {
    const f = fixture()
    const counts = { active_runs: 1, queued_turns: 0, provider_background_tasks: 2, in_flight_server_changes: 0 }
    f.clients.a.ensureServerUpdate.mockResolvedValue({ phase: 'pending', current_version: '1.1.0-beta.1',
      server_identity: 'server-a', server_instance_id: 'boot-a', target_version: '1.2.0-beta.2',
      schedule_id: 'schedule-a', preparation_phase: 'ready', blocker_counts: counts })
    await f.manager.resume(signed())
    expect(f.manager.status()[0]).toMatchObject({ phase: 'pending', preparationPhase: 'ready', blockerCounts: counts })
    expect(f.options.publish).toHaveBeenLastCalledWith(expect.arrayContaining([expect.objectContaining({ blockerCounts: counts })]))
    f.clients.a.health.mockRejectedValueOnce(new Error('Server offline'))
    await f.manager.reconcileAll()
    expect(f.manager.status()[0]).toMatchObject({ phase: 'offline', blockerCounts: undefined })
    f.clients.a.ensureServerUpdate.mockResolvedValue({ phase: 'pending', current_version: '1.1.0-beta.1',
      server_identity: 'server-a', server_instance_id: 'boot-a', target_version: '1.2.0-beta.2', schedule_id: 'schedule-a' })
    await f.manager.reconcileAll()
    expect(f.manager.status()[0]).toMatchObject({ phase: 'pending', blockerCounts: undefined, preparationPhase: undefined })
  })
  it('removes deleted server profiles from a pending install and never waits on their stale records', async () => {
    vi.useFakeTimers()
    try {
      const f = fixture(['a', 'b'])
      const preparing = f.manager.prepareForInstall(signed(), '1.2.0-beta.2')
      await vi.waitFor(() => expect(f.manager.status()).toHaveLength(2))
      await vi.waitFor(() => expect(f.clients.b.ensureServerUpdate).toHaveBeenCalled())
      f.profiles.splice(1, 1)
      f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.2.0-beta.2' }))
      await vi.advanceTimersByTimeAsync(2_000)
      await preparing
      expect(f.manager.status()).toEqual([expect.objectContaining({ profileId: 'a', phase: 'current' })])
      expect(f.saved()?.records.map(record => record.profileId)).toEqual(['a'])
    } finally { vi.useRealTimers() }
  })

  it('does not restore a deleted profile when its update response arrives late', async () => {
    const f = fixture(['a', 'b'])
    let finish!: (status: ServerUpdateStatus) => void
    f.clients.b.ensureServerUpdate.mockReturnValue(new Promise(resolve => { finish = resolve }))
    const resuming = f.manager.resume(signed())
    await vi.waitFor(() => expect(f.clients.b.ensureServerUpdate).toHaveBeenCalled())
    f.profiles.splice(1, 1)
    finish({ phase: 'pending', current_version: '1.1.0-beta.1', server_identity: 'server-b', server_instance_id: 'boot-b' })
    await resuming
    expect(f.manager.status().map(record => record.profileId)).toEqual(['a'])
  })
  it('authenticates exact bytes, target version and compatibility before enrollment', () => {
    expect(verifyPairedRelease(signed(), '1.2.0-beta.2', publicKey).minimum_server_api_contract).toBe(8)
    expect(() => verifyPairedRelease(signed(), '1.2.0-beta.3', publicKey)).toThrow('does not match')
    expect(() => verifyPairedRelease(signed('1.2.0-beta.2', { minimum_server_api_contract: 29 }), undefined, publicKey)).toThrow('contract')
    const bad = signed(); bad.manifest_base64 = Buffer.from('{}').toString('base64')
    expect(() => verifyPairedRelease(bad, undefined, publicKey)).toThrow('signature')
    expect(() => verifyPairedRelease({ ...signed(), signature_base64: 'A'.repeat(1024) }, undefined, publicKey)).toThrow('bounds')
  })
  it('compares arbitrary precision versions and stable promotions without coercion', () => {
    expect(compareReleaseVersions('1.2.0-beta.10', '1.2.0-beta.2')).toBe(1)
    expect(compareReleaseVersions('1.2.0', '1.2.0-beta.999')).toBe(1)
    expect(compareReleaseVersions('1.1.9', '1.2.0-beta.1')).toBe(-1)
    expect(() => compareReleaseVersions('development', '1.2.0')).toThrow()
    expect(() => compareReleaseVersions('1.2.0-beta.2.local-test', '1.2.0-beta.2')).toThrow('not recognized')
  })

})

describe('coordinated app/server reconciliation (mocked server boundary)', () => {
  it.each([2, 12])('waits for all %i saved servers and resumes each exact reservation once', async count => {
    const ids = Array.from({ length: count }, (_, index) => `multi-${index}`)
    const f = fixture(ids)
    const capabilities = {
      server_updates: { available: true, version: 12 },
      server_update_ensure_v1: { available: true, version: 1 },
      server_update_continuation_v1: { available: true, version: 1 },
      server_restart: { available: true, required: false, version: 2, message: 'Ready', action: null,
        force_restart: true, force_confirmation_required: true }
    }
    let releaseLast: (() => void) | undefined
    const lastRestart = new Promise<void>(resolve => { releaseLast = resolve })
    for (const [index, id] of ids.entries()) {
      const scheduleId = (index + 1).toString(16).padStart(32, '0')
      const client = f.clients[id]
      client.health.mockResolvedValue(health(id, { capabilities }))
      client.ensureServerUpdate.mockResolvedValue({ phase: 'pending', current_version: '1.1.0-beta.1',
        target_version: '1.2.0-beta.2', server_identity: `server-${id}`, server_instance_id: `boot-${id}`,
        schedule_id: scheduleId, preparation_phase: 'ready' })
      client.restartServer.mockImplementation(async request => {
        if (index === count - 1) await lastRestart
        client.health.mockResolvedValue(health(id, { server_version: '1.2.0-beta.2', capabilities }))
        return { phase: 'accepted', request_id: request.request_id,
          update_schedule_id: scheduleId, message: 'Restart accepted.' }
      })
    }
    let installerAllowed = false
    const installation = f.manager.prepareForInstall(signed(), '1.2.0-beta.2')
      .then(() => { installerAllowed = true })
    try {
      await vi.waitFor(() => expect(f.clients[ids[count - 1]].restartServer).toHaveBeenCalledOnce())
      expect(installerAllowed).toBe(false)
    } finally {
      releaseLast!()
    }
    await installation
    expect(f.manager.status()).toHaveLength(count)
    expect(f.manager.status().every(record => record.phase === 'current')).toBe(true)
    for (const [index, id] of ids.entries()) {
      expect(f.clients[id].restartServer).toHaveBeenCalledOnce()
      expect(f.clients[id].restartServer.mock.calls[0][0]).toMatchObject({
        expected_server_identity: `server-${id}`, expected_server_instance_id: `boot-${id}`,
        expected_update_schedule_id: (index + 1).toString(16).padStart(32, '0'),
        resume_interrupted_turns: true
      })
    }
  })

  it('prepares and verifies the server before allowing the app installer to run', async () => {
    const f = fixture()
    const scheduleId = 'a'.repeat(32)
    f.clients.a.health.mockResolvedValue(health('a', { capabilities: {
      server_updates: { available: true, version: 12 },
      server_update_ensure_v1: { available: true, version: 1 },
      server_update_continuation_v1: { available: true, version: 1 },
      server_restart: { available: true, required: false, version: 2, message: 'Ready', action: null,
        force_restart: true, force_confirmation_required: true }
    } }))
    f.clients.a.ensureServerUpdate.mockResolvedValue({ phase: 'pending', current_version: '1.1.0-beta.1',
      target_version: '1.2.0-beta.2', server_identity: 'server-a', server_instance_id: 'boot-a',
      schedule_id: scheduleId, preparation_phase: 'ready' })
    f.clients.a.restartServer.mockImplementation(async request => {
      f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.2.0-beta.2',
        capabilities: { server_updates: { available: true, version: 12 } } }))
      return { phase: 'accepted', request_id: request.request_id,
        update_schedule_id: request.expected_update_schedule_id, message: 'Restart accepted.' }
    })
    await f.manager.prepareForInstall(signed(), '1.2.0-beta.2')
    expect(f.clients.a.restartServer).toHaveBeenCalledOnce()
    expect(f.clients.a.restartServer.mock.calls[0][0]).toMatchObject({
      force: true, force_confirmed: true, resume_interrupted_turns: true,
      expected_update_schedule_id: scheduleId,
      expected_server_identity: 'server-a'
    })
    expect(f.manager.status()[0].phase).toBe('current')
  })

  it('waits for staging to finish before requesting a forced restart', async () => {
    const f = fixture()
    const capabilities = { server_updates: { available: true, version: 12 },
      server_update_ensure_v1: { available: true, version: 1 },
      server_update_continuation_v1: { available: true, version: 1 },
      server_restart: { available: true, required: false, version: 2, message: 'Ready', action: null,
        force_restart: true, force_confirmation_required: true } }
    f.clients.a.health.mockResolvedValue(health('a', { capabilities }))
    let prepared = false
    f.clients.a.ensureServerUpdate.mockImplementation(async () => ({ phase: 'pending',
      current_version: '1.1.0-beta.1', target_version: '1.2.0-beta.2',
      server_identity: 'server-a', server_instance_id: 'boot-a', schedule_id: 'a'.repeat(32),
      preparation_phase: prepared ? 'ready' : 'staging' }))
    f.clients.a.restartServer.mockImplementation(async request => {
      f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.2.0-beta.2', capabilities }))
      return { phase: 'accepted', request_id: request.request_id,
        update_schedule_id: request.expected_update_schedule_id, message: 'Restart accepted.' }
    })
    const installation = f.manager.prepareForInstall(signed(), '1.2.0-beta.2')
    await vi.waitFor(() => expect(f.clients.a.ensureServerUpdate).toHaveBeenCalled())
    expect(f.manager.status()[0].phase).toBe('pending')
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
    prepared = true
    await f.manager.reconcileAll()
    await installation
    expect(f.clients.a.restartServer).toHaveBeenCalledOnce()
    expect(f.manager.status()[0].phase).toBe('current')
  })

  it.each([
    ['connection loss', () => new Error('connection lost')],
    ['plain gateway 503', () => new ServerError(503, '503 Service Unavailable')]
  ] as const)('keeps one-click installation alive through an ambiguous force response and restart gap: %s', async (_name, restartError) => {
    const f = fixture()
    const capabilities = { server_updates: { available: true, version: 12 },
      server_update_ensure_v1: { available: true, version: 1 },
      server_update_continuation_v1: { available: true, version: 1 },
      server_restart: { available: true, required: false, version: 2, message: 'Ready', action: null,
        force_restart: true, force_confirmation_required: true } }
    f.clients.a.health.mockResolvedValue(health('a', { capabilities }))
    f.clients.a.ensureServerUpdate.mockResolvedValue({ phase: 'pending', current_version: '1.1.0-beta.1',
      target_version: '1.2.0-beta.2', server_identity: 'server-a', server_instance_id: 'boot-a',
      schedule_id: 'a'.repeat(32), preparation_phase: 'ready' })
    f.clients.a.restartServer.mockImplementationOnce(async () => {
      f.clients.a.health.mockRejectedValueOnce(restartError())
        .mockResolvedValue(health('a', { server_version: '1.2.0-beta.2', capabilities }))
      throw restartError()
    })
    await f.manager.prepareForInstall(signed(), '1.2.0-beta.2')
    expect(f.clients.a.restartServer).toHaveBeenCalledOnce()
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
    expect(f.manager.status()[0].phase).toBe('current')
    expect(f.saved()?.records[0].forceRequestId).toBe(f.clients.a.restartServer.mock.calls[0][0].request_id)
  }, 10_000)

  it.each([
    [503, 'Cannot write update files', undefined],
    [503, '503 Service Unavailable', { code: 'server_update_recovery_failed' }],
    [401, '503 Service Unavailable', undefined],
    [403, '503 Service Unavailable', undefined],
    [502, '502 Bad Gateway', undefined]
  ])('does not reinterpret terminal or structured restart failure (%s %s)', async (code, message, detail) => {
    const f = fixture()
    const capabilities = { server_updates: { available: true, version: 12 },
      server_update_ensure_v1: { available: true, version: 1 },
      server_update_continuation_v1: { available: true, version: 1 },
      server_restart: { available: true, required: false, version: 2, message: 'Ready', action: null,
        force_restart: true, force_confirmation_required: true } }
    f.clients.a.health.mockResolvedValue(health('a', { capabilities }))
    f.clients.a.ensureServerUpdate.mockResolvedValue({ phase: 'pending', current_version: '1.1.0-beta.1',
      target_version: '1.2.0-beta.2', server_identity: 'server-a', server_instance_id: 'boot-a',
      schedule_id: 'a'.repeat(32), preparation_phase: 'ready' })
    f.clients.a.restartServer.mockRejectedValueOnce(new ServerError(Number(code), String(message), detail))
    await expect(f.manager.prepareForInstall(signed(), '1.2.0-beta.2')).rejects.toThrow(String(message))
    expect(f.clients.a.restartServer).toHaveBeenCalledOnce()
    expect(f.manager.status()[0].phase).toBe('blocked')
  })

  it('does not reinterpret a plain 503 before an update was admitted', async () => {
    const f = fixture()
    f.clients.a.ensureServerUpdate.mockRejectedValueOnce(new ServerError(503, '503 Service Unavailable'))
    await expect(f.manager.prepareForInstall(signed(), '1.2.0-beta.2')).rejects.toThrow('503 Service Unavailable')
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
    expect(f.manager.status()[0].phase).toBe('blocked')
  })

  it.each([true, false])('only observes an admitted managed update for the same signed target (%s)', async sameTarget => {
    const f = fixture()
    f.clients.a.ensureServerUpdate.mockResolvedValue({phase: 'installing', current_version: '1.1.0-beta.1',
      target_version: sameTarget ? '1.2.0-beta.2' : '1.1.0-beta.9', update_id: 'admitted-operation',
      server_identity: 'server-a', server_instance_id: 'boot-a'})
    await f.manager.resume(signed(), '1.2.0-beta.2')
    expect(f.manager.status()[0].operationOwned).toBe(false)
    f.clients.a.health.mockRejectedValueOnce(new ServerError(503, '503 Service Unavailable'))
    await f.manager.reconcileAll()
    expect(f.manager.status()[0].phase).toBe(sameTarget ? 'offline' : 'blocked')
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
  })

  it.each(['current', 'failed', 'blocked', 'paused', 'wrong-target', 'wrong-identity', 'unmarked'] as const)(
    'does not revive a historical restart receipt across adoption: %s', async kind => {
      const f = fixture()
      f.store.write({ envelope: signed(), records: [{ profileId: 'a', name: 'Server a',
        serverIdentity: kind === 'wrong-identity' ? 'other-server' : 'server-a',
        targetVersion: kind === 'wrong-target' ? '1.1.0-beta.9' : '1.2.0-beta.2',
        phase: ['current', 'failed', 'blocked'].includes(kind) ? kind as 'current' | 'failed' | 'blocked' : 'pending',
        paused: kind === 'paused', message: 'Historical reservation.',
        awaitingActivation: kind !== 'unmarked', operationOwned: true,
        operationTargetVersion: '1.2.0-beta.2', operationId: 'old-operation', scheduleId: 'old-schedule',
        forceRequestId: 'old-request', forceRequestedScheduleId: 'old-schedule' }] })
      // Preflight succeeds, then the rolled-back server rejects new admission.
      f.clients.a.ensureServerUpdate.mockRejectedValue(new ServerError(503, '503 Service Unavailable'))
      await expect(f.manager.prepareForInstall(signed(), '1.2.0-beta.2')).rejects.toThrow('503 Service Unavailable')
      expect(f.manager.status()[0]).toMatchObject({ phase: 'blocked', awaitingActivation: false })
      expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
      expect(f.clients.a.restartServer).not.toHaveBeenCalled()
    })

  it('retains only a genuinely active admission across app adoption', async () => {
    const f = fixture()
    await f.manager.resume(signed(), '1.2.0-beta.2')
    expect(f.saved()?.records[0].awaitingActivation).toBe(true)
    f.clients.a.health.mockRejectedValueOnce(new ServerError(503, '503 Service Unavailable'))
    const resumed = new CoordinatedUpdateManager(f.options)
    await resumed.resume(signed(), '1.2.0-beta.2')
    expect(resumed.status()[0]).toMatchObject({ phase: 'offline', awaitingActivation: true })
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
    f.clients.a.health.mockResolvedValue(health('a', {server_version: '1.2.0-beta.2'}))
    await resumed.reconcileAll()
    expect(resumed.status()[0]).toMatchObject({phase: 'current', awaitingActivation: false})
  })

  it('bounds a persistent admitted gateway gap without replaying admission or restart', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.clients.a.ensureServerUpdate.mockImplementationOnce(async () => {
      f.clients.a.health.mockRejectedValue(new ServerError(503, '503 Service Unavailable'))
      return {phase: 'installing', current_version: '1.1.0-beta.1', target_version: '1.2.0-beta.2',
        server_identity: 'server-a', server_instance_id: 'boot-a', update_id: 'active-operation'}
    })
    try {
      const installation = f.manager.prepareForInstall(signed(), '1.2.0-beta.2')
      const rejection = expect(installation).rejects.toThrow('Server update is still running. The app was not replaced')
      await vi.advanceTimersByTimeAsync(15 * 60_000)
      await rejection
      expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
      expect(f.clients.a.restartServer).not.toHaveBeenCalled()
      expect(f.manager.status()[0]).toMatchObject({phase: 'offline', operationId: 'active-operation'})
    } finally { vi.useRealTimers() }
  })

  it.each(['current', 'identity-changed', 'api-incompatible'] as const)(
    'observes the real plain-text gateway HTTP shape without replaying restart: %s', async outcome => {
      // Actual native HTTP client and socket; the endpoint is a fixture, not
      // acceptance of the real server installer or application UI.
      const defaultFetchStub = globalThis.fetch
      vi.unstubAllGlobals()
      const calls: { path: string; method: string; body: unknown }[] = []
      const schedule = 'a'.repeat(32)
      const capabilities = { server_updates: { available: true, version: 12 },
        server_update_ensure_v1: { available: true, version: 1 },
        server_update_continuation_v1: { available: true, version: 1 },
        server_restart: { available: true, required: false, version: 2, message: 'Ready', action: null,
          force_restart: true, force_confirmation_required: true } }
      let restarting = false, gapSeen = false
      const server = createServer(async (request, response) => {
        const chunks: Buffer[] = []
        for await (const chunk of request) chunks.push(Buffer.from(chunk))
        const path = new URL(request.url!, 'http://localhost').pathname
        calls.push({ path, method: request.method!, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined })
        response.setHeader('Content-Type', 'application/json')
        if (path === '/api/admin/restart' || path === '/api/health' && restarting && !gapSeen) {
          if (path === '/api/admin/restart') restarting = true
          else gapSeen = true
          response.statusCode = 503
          response.setHeader('Content-Type', 'text/plain')
          response.end('Execution service unavailable')
        } else if (path === '/api/health') response.end(JSON.stringify(health('a', { capabilities,
          ...(restarting ? { server_version: '1.2.0-beta.2', server_instance_id: 'new-boot',
            ...(outcome === 'identity-changed' ? {server_identity: 'different-server'} : {}),
            ...(outcome === 'api-incompatible' ? {api_contract_version: 99} : {}) } : {}) })))
        else if (path === '/api/admin/update/ensure') response.end(JSON.stringify({
          phase: 'pending', current_version: '1.1.0-beta.1', target_version: '1.2.0-beta.2',
          server_identity: 'server-a', server_instance_id: 'boot-a', schedule_id: schedule, preparation_phase: 'ready' }))
        else { response.statusCode = 404; response.end('{}') }
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address() as {port: number}
      const f = fixture()
      const manager = new CoordinatedUpdateManager({ ...f.options, connect: async () => ({
        client: new AgentServerClient(`http://127.0.0.1:${address.port}`, 'owned-test-token'),
        assertCurrent: () => undefined, loopback: true
      }) })
      try {
        const installation = manager.prepareForInstall(signed(), '1.2.0-beta.2')
        if (outcome === 'current') await installation
        else await expect(installation).rejects.toThrow(outcome === 'identity-changed' ? 'server identity' : 'newer API')
        expect(manager.status()[0].phase).toBe(outcome === 'current' ? 'current' : 'blocked')
        expect(gapSeen).toBe(true)
        expect(calls.filter(call => call.path === '/api/admin/update/ensure')).toHaveLength(1)
        const restarts = calls.filter(call => call.path === '/api/admin/restart')
        expect(restarts).toHaveLength(1)
        expect(restarts[0].body).toMatchObject({expected_update_schedule_id: schedule,
          expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a'})
      } finally {
        vi.stubGlobal('fetch', defaultFetchStub)
        server.closeAllConnections()
        await new Promise<void>(resolve => server.close(() => resolve()))
      }
    }, 10_000)

  it('does not mutate any server when another saved server fails preflight', async () => {
    const f = fixture(['a', 'b'])
    f.clients.b.health.mockRejectedValue(new TypeError('fetch failed'))
    await expect(f.manager.prepareForInstall(signed(), '1.2.0-beta.2')).rejects.toThrow('server is offline or unreachable')
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.b.ensureServerUpdate).not.toHaveBeenCalled()
  })

  it('keeps a partially completed multi-server update for one-click retry', async () => {
    const f = fixture(['a', 'b'])
    const envelope = signed()
    f.clients.a.ensureServerUpdate.mockImplementation(async () => {
      f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.2.0-beta.2' }))
      return { phase: 'pending', current_version: '1.1.0-beta.1', target_version: '1.2.0-beta.2',
        server_identity: 'server-a', server_instance_id: 'boot-a', schedule_id: 'a-schedule' }
    })
    f.clients.b.ensureServerUpdate.mockRejectedValueOnce(new ServerError(503, 'Cannot write update files'))
      .mockImplementation(async () => {
        f.clients.b.health.mockResolvedValue(health('b', { server_version: '1.2.0-beta.2' }))
        return { phase: 'pending', current_version: '1.1.0-beta.1', target_version: '1.2.0-beta.2',
          server_identity: 'server-b', server_instance_id: 'boot-b', schedule_id: 'b-schedule' }
      })

    await expect(f.manager.prepareForInstall(envelope, '1.2.0-beta.2')).rejects.toThrow('Server b: Cannot write update files')
    expect(f.saved()?.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ profileId: 'a', targetVersion: '1.2.0-beta.2' }),
      expect.objectContaining({ profileId: 'b', phase: 'blocked', message: 'Cannot write update files' })
    ]))
    await f.manager.prepareForInstall(envelope, '1.2.0-beta.2')
    expect(f.manager.status().map(record => record.phase)).toEqual(['current', 'current'])
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
    expect(f.clients.b.ensureServerUpdate).toHaveBeenCalledTimes(2)
  }, 10_000)

  it('retries failed preparation from the main Update button without reusing its failed receipt', async () => {
    const f = fixture()
    const envelope = signed()
    f.store.write({ envelope, records: [{ profileId: 'a', name: 'Server a', serverIdentity: 'server-a',
      targetVersion: '1.2.0-beta.2', phase: 'failed', paused: true,
      scheduleId: 'failed-schedule', operationTargetVersion: '1.2.0-beta.2',
      message: 'Server update preparation failed.' }] })
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'failed', current_version: '1.1.0-beta.1',
      target_version: '1.2.0-beta.2', server_identity: 'server-a', server_instance_id: 'boot-a',
      schedule_id: 'failed-schedule' })
    f.clients.a.ensureServerUpdate.mockImplementation(async () => {
      f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.2.0-beta.2' }))
      return { phase: 'pending', current_version: '1.1.0-beta.1', target_version: '1.2.0-beta.2',
        server_identity: 'server-a', server_instance_id: 'boot-a', schedule_id: 'retry-schedule' }
    })

    await f.manager.prepareForInstall(envelope, '1.2.0-beta.2')
    expect(f.clients.a.serverUpdateStatus).not.toHaveBeenCalled()
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
    expect(f.manager.status()[0]).toMatchObject({ phase: 'current', paused: false })
  }, 10_000)

  it('pauses an unrecoverable legacy 1.0.4 attempt and retries the paired bridge after host repair', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.0.3',
      capabilities: { server_updates: { available: true, version: 9 } } }))
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'failed', current_version: '1.0.3', target_version: '1.0.4' })
    f.clients.a.startServerUpdate.mockRejectedValueOnce(new ServerError(503, 'the previous server update could not be safely finalized'))
    await f.manager.resume(signed('1.0.5'), '1.0.5')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'blocked', paused: true, targetVersion: '1.0.5' })
    expect(f.clients.a.startServerUpdate).toHaveBeenCalledOnce()
    await f.manager.retry('a')
    expect(f.clients.a.startServerUpdate).toHaveBeenCalledTimes(2)
    expect(f.clients.a.startServerUpdate).toHaveBeenLastCalledWith('1.0.5', 'stable', true,
      { expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a' })
    expect(f.manager.status()[0]).toMatchObject({ phase: 'pending', paused: false })
  })

  it('keeps the bundled update pending when only the gateway reaches the paired version', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(splitHealth('1.1.0-beta.1', '1.2.0-beta.2'))
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'pending', gatewayVersion: '1.2.0-beta.2', executionVersion: '1.1.0-beta.1' })
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
  })
  it('waits for the gateway when execution reaches the paired version first, without replacing the same runtime again', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(splitHealth('1.2.0-beta.2', '1.1.0-beta.1'))
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'pending', gatewayVersion: '1.1.0-beta.1', executionVersion: '1.2.0-beta.2' })
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
  })
  it('resumes a partial activation through the recovery-capable ensure contract', async () => {
    const f = fixture()
    const partial = splitHealth('1.2.0-beta.2', '1.1.0-beta.1')
    partial.capabilities = { server_update_ensure_v1: { available: true, version: 1, activation_recovery: true } }
    f.clients.a.health.mockResolvedValue(partial)
    f.clients.a.ensureServerUpdate.mockResolvedValue({ phase: 'restarting', current_version: '1.2.0-beta.2',
      target_version: '1.2.0-beta.2', server_identity: 'server-a', server_instance_id: 'boot-a', update_id: 'original-operation' })
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
    expect(f.manager.status()[0]).toMatchObject({ phase: 'updating', operationId: 'original-operation' })
  })
  it('shows failed recovery while the server keeps legacy work safely drained, and permits retry', async () => {
    const f = fixture()
    const partial = splitHealth('1.2.0-beta.2', '1.1.0-beta.1')
    partial.capabilities = { server_update_ensure_v1: { available: true, version: 1, activation_recovery: true } }
    f.clients.a.health.mockResolvedValue(partial)
    f.clients.a.ensureServerUpdate.mockResolvedValueOnce({ phase: 'installing', current_version: '1.2.0-beta.2',
      target_version: '1.2.0-beta.2', server_identity: 'server-a', server_instance_id: 'boot-a',
      update_id: 'original-operation', error_code: 'server_update_recovery_failed', retryable: true })
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'failed', paused: true })
    await f.manager.retry('a')
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledTimes(2)
    expect(f.manager.status()[0].paused).not.toBe(true)
  })
  it('reconciles a gateway version change without requiring the execution boot or update status to change', async () => {
    const f = fixture()
    const previous = splitHealth('1.2.0-beta.2', '1.1.0-beta.1')
    f.clients.a.health.mockResolvedValue(previous)
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    f.manager.serverReachable('a', previous)
    await f.manager.reconcileAll()
    expect(f.manager.status()[0].phase).toBe('pending')
    const completed = splitHealth('1.2.0-beta.2', '1.2.0-beta.2')
    f.clients.a.health.mockResolvedValue(completed)
    f.manager.serverReachable('a', completed)
    await vi.waitFor(() => expect(f.manager.status()[0]).toMatchObject({ phase: 'current', gatewayVersion: '1.2.0-beta.2' }))
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
  })
  it.each([
    { execution_service: undefined },
    { gateway: undefined },
    { gateway: null },
    { server_version: '1.3.0-beta.1' },
    { gateway: { protocol: 2, instance_id: 'gateway-boot', version: '1.2.0-beta.2' } }
  ])('rejects inconsistent or incomplete component health before automatic mutations: %j', async override => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue({ ...splitHealth('1.2.0-beta.2', '1.2.0-beta.2'), ...override } as Health)
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'blocked' })
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
  })
  it('retains a failed operation while the gateway is behind, and clears it only after both components recover', async () => {
    const f = fixture()
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    f.clients.a.health.mockResolvedValue(splitHealth('1.2.0-beta.2', '1.1.0-beta.1'))
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'failed', current_version: '1.2.0-beta.2',
      target_version: '1.2.0-beta.2', schedule_id: 'schedule-a', server_identity: 'server-a', server_instance_id: 'boot-a' })
    await f.manager.reconcileAll()
    expect(f.manager.status()[0]).toMatchObject({ phase: 'failed', paused: true })
    f.clients.a.health.mockResolvedValue(splitHealth('1.2.0-beta.2', '1.2.0-beta.2'))
    await f.manager.reconcileAll()
    expect(f.manager.status()[0]).toMatchObject({ phase: 'current', paused: false })
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
  })
  it.each([true, false])('preserves the concrete server failure when components are incomplete (owned operation: %s)', async owned => {
    const f = fixture()
    if (owned) await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    const message = 'The server could not write the update files because its disk is full. Free up space, then retry.'
    f.clients.a.health.mockResolvedValue(splitHealth('1.2.0-beta.2', '1.1.0-beta.1'))
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'failed', current_version: '1.2.0-beta.2',
      target_version: '1.2.0-beta.2', schedule_id: 'schedule-a', server_identity: 'server-a', server_instance_id: 'boot-a', message })

    if (owned) await f.manager.reconcileAll()
    else await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')

    expect(f.manager.status()[0]).toMatchObject({ phase: 'failed', paused: true, message })
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledTimes(owned ? 1 : 0)
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
  })
  it('does not accept a complete operation receipt while authenticated component health still shows an old gateway', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(splitHealth('1.2.0-beta.2', '1.1.0-beta.1'))
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'complete', current_version: '1.2.0-beta.2',
      installed_version: '1.2.0-beta.2', server_identity: 'server-a', server_instance_id: 'boot-a' })
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'blocked', message: 'The server update is incomplete. Reconnect to check recovery.' })
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
  })
  it('keeps a healthy candidate pending until the installer releases its admission hold', async () => {
    const f = fixture()
    const held = splitHealth('1.2.0-beta.2', '1.2.0-beta.2')
    held.execution_service!.maintenance_held = true
    f.clients.a.health.mockResolvedValue(held)
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    f.manager.serverReachable('a', held)
    await f.manager.reconcileAll()
    expect(f.manager.status()[0].phase).toBe('pending')
    const released = structuredClone(held)
    released.execution_service!.maintenance_held = false
    f.clients.a.health.mockResolvedValue(released)
    f.manager.serverReachable('a', released)
    await vi.waitFor(() => expect(f.manager.status()[0].phase).toBe('current'))
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
  })
  it('keeps a matching operation pending when new health arrives before its installer finishes', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.2.0-beta.2',
      server_update: { phase: 'installing', target_version: '1.2.0-beta.2' } }))
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.manager.status()[0].phase).toBe('pending')
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
  })
  it.each(['recovering', 'failed'] as const)('does not finish the update before chat recovery is ready: %s', async state => {
    const f = fixture()
    const unavailable = health('a', { server_version: '1.2.0-beta.2',
      chat_readiness: { ready: false, state, message: 'Saved messages are not ready.' } })
    f.clients.a.health.mockResolvedValue(unavailable)
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.manager.status()[0]).toMatchObject({ phase: state === 'recovering' ? 'pending' : 'failed',
      message: 'Saved messages are not ready.' })
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    f.manager.serverReachable('a', unavailable)
    await f.manager.reconcileAll()
    const ready = { ...unavailable, chat_readiness: { ready: true, state: 'ready' as const, message: null } }
    f.clients.a.health.mockResolvedValue(ready)
    f.manager.serverReachable('a', ready)
    await f.manager.reconcileAll()
    expect(f.manager.status()[0].phase).toBe('current')
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
  })
  it('queues compatible busy servers independently and persists identity-bound operation receipts', async () => {
    const f = fixture(['a', 'b'])
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    for (const id of ['a', 'b']) expect(f.clients[id].ensureServerUpdate).toHaveBeenCalledWith(signed(), {
      expected_server_identity: `server-${id}`, expected_server_instance_id: `boot-${id}`
    })
    expect(f.saved()?.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ profileId: 'a', serverIdentity: 'server-a', phase: 'pending', scheduleId: 'schedule-a' }),
      expect.objectContaining({ profileId: 'b', serverIdentity: 'server-b', phase: 'pending' })
    ]))
  })
  it('leaves newer compatible shared servers alone, including beta to older stable requests', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.3.0-beta.1' }))
    await f.manager.resume(signed('1.2.0'), '1.2.0')
    expect(f.manager.status()[0].phase).toBe('current')
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
  })
  it('does not downgrade stable 1.0.8 components for the 1.0.8-beta.1 app', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(splitHealth('1.0.8', '1.0.8'))
    await f.manager.resume(signed('1.0.8-beta.1'), '1.0.8-beta.1')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'current', gatewayVersion: '1.0.8', executionVersion: '1.0.8' })
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.serverUpdateStatus).not.toHaveBeenCalled()
  })
  it.each([
    ['1.0.8', '1.0.7'], ['1.0.8-beta.1', '1.0.7'],
    ['1.0.7', '1.0.8'], ['1.0.7', '1.0.8-beta.1']
  ])('waits for both 1.0.8 components (execution %s, gateway %s)', async (execution, gateway) => {
    const f = fixture()
    const pending: ServerUpdateStatus = { phase: 'pending', current_version: execution,
      target_version: '1.0.8-beta.1', schedule_id: 'existing-update', server_identity: 'server-a', server_instance_id: 'boot-a' }
    f.clients.a.health.mockResolvedValue(splitHealth(execution, gateway))
    f.clients.a.ensureServerUpdate.mockResolvedValue(pending)
    f.clients.a.serverUpdateStatus.mockResolvedValue(pending)
    await f.manager.resume(signed('1.0.8-beta.1'), '1.0.8-beta.1')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'pending', gatewayVersion: gateway, executionVersion: execution })
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledTimes(execution === '1.0.7' ? 1 : 0)
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()

    const completed = splitHealth(execution === '1.0.7' ? '1.0.8-beta.1' : execution,
      gateway === '1.0.7' ? '1.0.8-beta.1' : gateway)
    f.clients.a.health.mockResolvedValue(completed)
    f.manager.serverReachable('a', completed)
    await f.manager.reconcileAll()
    expect(f.manager.status()[0]).toMatchObject({ phase: 'current' })
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledTimes(execution === '1.0.7' ? 1 : 0)
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
  })
  it('does not replace a compatible same-version server with the public release bytes', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.2.0-beta.2' }))
    await f.manager.prepareForInstall(signed(), '1.2.0-beta.2')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'current', message: 'Server is up to date.' })
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
  })
  it('does not replace a local-suffix server during public update preflight', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.2.0-beta.2.local-test' }))
    await expect(f.manager.prepareForInstall(signed(), '1.2.0-beta.2')).rejects.toThrow('not recognized')
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
  })
  it.each([7, 29])('reports a newer server outside the supported API range without replacing it (%s)', async api => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.3.0-beta.1', api_contract_version: api }))
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'blocked' })
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
  })
  it('accepts a newer server within the supported API range', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.3.0-beta.1', api_contract_version: 20 }))
    await f.manager.resume(signed(), '1.2.0-beta.2')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'current', message: 'Server is up to date.' })
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
  })
  it.each([
    ['1.0.12-beta.13', '1.0.14'],
    ['1.0.11', '1.0.14-beta.1']
  ])('bridges the affected legacy npm runner from %s to %s before it can fail activation', async (current, version) => {
    const f = fixture()
    const track = version.includes('-') ? 'beta' : 'stable'
    f.clients.a.health.mockResolvedValue(health('a', { server_version: current }))
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'failed', current_version: current,
      target_version: '1.0.13', message: 'automatic npm updates cannot change release channels',
      server_identity: 'server-a', server_instance_id: 'boot-a' })
    f.clients.a.startServerUpdate.mockResolvedValue({ phase: 'pending', current_version: current,
      target_version: version, track, schedule_id: 'bridge-schedule',
      server_identity: 'server-a', server_instance_id: 'boot-a' })
    await f.manager.resume(signed(version), version)
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).toHaveBeenCalledExactlyOnceWith(version, track, true,
      { expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a' })
    expect(f.manager.status()[0]).toMatchObject({ phase: 'pending', operationOwned: true })
    // Reconciliation joins the bridge; it neither creates another reservation
    // nor switches back to the known-broken npm activation path.
    f.clients.a.serverUpdateStatus.mockResolvedValue(await f.clients.a.startServerUpdate.mock.results[0].value)
    await f.manager.reconcileAll()
    expect(f.clients.a.startServerUpdate).toHaveBeenCalledOnce()
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.cancelServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.restartServer).not.toHaveBeenCalled()
  })
  it.each([
    health('a', { server_version: '1.0.14' }),
    splitHealth('1.0.12-beta.13', '1.0.12-beta.13'),
    health('a', { server_version: '1.0.11' })
  ])('keeps npm for corrected runners, split services and same-track updates', async current => {
    const f = fixture()
    const version = current.server_version === '1.0.14' ? '1.0.15-beta.1' : '1.0.14'
    f.clients.a.health.mockResolvedValue(current)
    f.clients.a.ensureServerUpdate.mockResolvedValue({ phase: 'pending', current_version: current.server_version!,
      target_version: version, server_identity: 'server-a', server_instance_id: 'boot-a' })
    await f.manager.resume(signed(version), version)
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
  })
  it('does not substitute another route for an unstructured server rejection', async () => {
    const f = fixture()
    f.clients.a.ensureServerUpdate.mockRejectedValue(new ServerError(409, 'Server channel must be preserved.'))
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'blocked', message: 'Server channel must be preserved.' })
    expect(f.clients.a.checkServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
  })
  it.each([401, 403, 409])('does not fall back for unrelated HTTP %s responses', async status => {
    const f = fixture()
    f.clients.a.ensureServerUpdate.mockRejectedValue(new ServerError(status, 'Server rejected this update.', {
      code: status === 409 ? 'server_identity_changed' : 'server_update_channel_conflict'
    }))
    await f.manager.resume(signed('1.0.5'), '1.0.5')
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
  })
  it.each([3, 11])('uses native HTTP to bridge legacy capability %s to the exact bundled release', async version => {
    const defaultFetchStub = globalThis.fetch
    vi.unstubAllGlobals() // This case uses only its owned loopback HTTP listener.
    const calls: { path: string; method: string; body: Record<string, unknown>; token?: string }[] = []
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
      const path = new URL(request.url!, 'http://localhost').pathname
      calls.push({ path, method: request.method!, body, token: request.headers['x-agentsdock-token'] as string })
      response.setHeader('Content-Type', 'application/json')
      if (path === '/api/health') response.end(JSON.stringify(health('a', { server_version: '0.1.25',
        ...(version === 3 ? { capabilities: { server_updates: { available: true, version } } } : {}) })))
      else if (path === '/api/admin/update/ensure') {
        response.statusCode = 409
        response.end(JSON.stringify({ detail: { code: 'server_update_channel_conflict',
          message: "Automatic updates cannot change this server's release channel." } }))
      } else if (path === '/api/admin/update') response.end(JSON.stringify({ phase: 'current', current_version: '1.0.4-beta.12', track: 'beta' }))
      else if (path === '/api/admin/update/start') response.end(JSON.stringify({ phase: 'pending', current_version: '1.0.4-beta.12',
        target_version: '1.0.5', track: 'stable', server_identity: 'server-a', server_instance_id: 'boot-a', schedule_id: 'bridge' }))
      else { response.statusCode = 404; response.end('{}') }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }
    const client = new AgentServerClient(`http://127.0.0.1:${address.port}`, 'owned-test-token')
    const f = fixture()
    const manager = new CoordinatedUpdateManager({ ...f.options,
      connect: async () => ({ client, assertCurrent: () => undefined, loopback: false }) })
    try {
      await manager.resume(signed('1.0.5'), '1.0.5')
      expect(manager.status()).toEqual([expect.objectContaining({ phase: 'pending' })])
      expect(calls.map(call => `${call.method} ${call.path}`)).toEqual([
        'GET /api/health', ...(version >= 9 ? ['POST /api/admin/update/ensure'] : []), 'GET /api/admin/update', 'POST /api/admin/update/start'
      ])
      expect(calls.every(call => call.token === 'owned-test-token')).toBe(true)
      if (version >= 9) expect(calls[1].body).toMatchObject({ ...signed('1.0.5'), expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a' })
      expect(calls.at(-1)!.body).toEqual({ version: '1.0.5', track: 'stable',
        ...(version >= 9 ? { when_idle: true, expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a' } : {}) })
      expect(manager.status()[0]).toMatchObject({ phase: 'pending', operationOwned: true, operationTargetVersion: '1.0.5' })
    } finally {
      client.dispose()
      vi.stubGlobal('fetch', defaultFetchStub)
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
  it('queues the existing signed bridge without canceling reservations or forcing restart', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { capabilities: { server_updates: { available: true, version: 11 } } }))
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'current', current_version: '1.1.0-beta.1', track: 'beta' })
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.clients.a.startServerUpdate).toHaveBeenCalledWith('1.2.0-beta.2', 'beta', true,
      { expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a' })
    expect(f.manager.status()[0].scheduleId).toBe('bridge-schedule')
  })
  it.each([
    ['1.0.3', 'stable', '1.0.5', 'stable'],
    ['1.0.4-beta.9', 'beta', '1.0.5', 'stable'],
    ['1.0.3', 'stable', '1.0.5-beta.1', 'beta']
  ] as const)('updates %s (%s) to the app-paired %s (%s)', async (current, currentTrack, version, track) => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { server_version: current,
      capabilities: { server_updates: { available: true, version: 9 } } }))
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'current', current_version: current, track: currentTrack })
    f.clients.a.checkServerUpdate.mockRejectedValue(new ServerError(502, 'signed release check failed: HTTP Error 429: Too Many Requests'))
    f.clients.a.startServerUpdate.mockResolvedValue({ phase: 'pending', current_version: current,
      target_version: version, track, server_identity: 'server-a', server_instance_id: 'boot-a', schedule_id: 'paired-upgrade' })

    await f.manager.resume(signed(version), version)
    expect(f.clients.a.checkServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).toHaveBeenCalledExactlyOnceWith(version, track, true,
      { expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a' })
    expect(f.manager.status()[0]).toMatchObject({ phase: 'pending', scheduleId: 'paired-upgrade' })
  })
  it('reconciles a persisted channel error after startup even when update status is unavailable', async () => {
    const f = fixture()
    f.store.write({ envelope: signed('1.0.5'), records: [{ profileId: 'a', name: 'Server a',
      serverIdentity: 'server-a', targetVersion: '1.0.5', phase: 'blocked',
      message: 'Server update channel differs from this app release. Its channel was preserved.' }] })
    f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.0.4-beta.9',
      capabilities: { server_updates: { available: true, version: 9 } } }))
    f.clients.a.serverUpdateStatus.mockRejectedValue(new ServerError(502, 'Update status is temporarily unavailable.'))

    await f.manager.resume(signed('1.0.5'), '1.0.5')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'blocked' })
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
  })
  it('joins an existing beta reservation while the stable paired update waits', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.0.4-beta.9',
      capabilities: { server_updates: { available: true, version: 9 } } }))
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'pending', current_version: '1.0.4-beta.9',
      target_version: '1.0.4-beta.12', track: 'beta', schedule_id: 'existing-beta-choice',
      server_identity: 'server-a', server_instance_id: 'boot-a' })

    await f.manager.resume(signed('1.0.5'), '1.0.5')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'pending', scheduleId: 'existing-beta-choice', operationTargetVersion: '1.0.4-beta.12' })
    expect(f.clients.a.checkServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
  })
  it('joins an existing legacy reservation and never substitutes an older target', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { capabilities: { server_updates: { available: true, version: 11 } } }))
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'pending', current_version: '1.1.0-beta.1',
      target_version: '1.3.0-beta.1', schedule_id: 'someone-elses-schedule', server_identity: 'server-a', server_instance_id: 'boot-a' })
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.clients.a.checkServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
    expect(f.manager.status()[0].scheduleId).toBe('someone-elses-schedule')
  })
  it.each(['failed', 'available'] as const)('observes legacy terminal %s on unchanged health and stops after pausing', async phase => {
    const f = fixture()
    const unchanged = health('a', { capabilities: { server_updates: { available: true, version: 9 } } })
    const starting: ServerUpdateStatus = { phase: 'starting', current_version: '1.1.0-beta.1',
      target_version: '1.2.0-beta.2', update_id: 'legacy-operation',
      server_identity: 'server-a', server_instance_id: 'boot-a' }
    f.clients.a.health.mockResolvedValue(unchanged)
    f.clients.a.serverUpdateStatus.mockResolvedValue({ ...starting, phase: 'current' })
    f.clients.a.startServerUpdate.mockResolvedValue(starting)
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    f.clients.a.serverUpdateStatus.mockResolvedValue(starting)
    f.manager.serverReachable('a', unchanged)
    await f.manager.reconcileAll()
    expect(f.manager.status()[0]).toMatchObject({ phase: 'updating', operationOwned: true })

    f.clients.a.serverUpdateStatus.mockResolvedValue({ ...starting, phase })
    f.manager.serverReachable('a', unchanged)
    await vi.waitFor(() => expect(f.manager.status()[0]).toMatchObject({ phase: phase === 'failed' ? 'failed' : 'blocked', paused: true }))
    const calls = f.options.connect.mock.calls.length
    f.manager.serverReachable('a', unchanged)
    await Promise.resolve()
    expect(f.options.connect).toHaveBeenCalledTimes(calls)
    expect(f.clients.a.startServerUpdate).toHaveBeenCalledOnce()
    expect(f.clients.a.checkServerUpdate).not.toHaveBeenCalled()
  })
  it('coalesces unchanged legacy health during a pending status read without retrying a failure', async () => {
    const f = fixture()
    const unchanged = health('a', { capabilities: { server_updates: { available: true, version: 9 } } })
    const starting: ServerUpdateStatus = { phase: 'starting', current_version: '1.1.0-beta.1',
      target_version: '1.2.0-beta.2', update_id: 'legacy-operation',
      server_identity: 'server-a', server_instance_id: 'boot-a' }
    f.clients.a.health.mockResolvedValue(unchanged)
    f.clients.a.serverUpdateStatus.mockResolvedValue(starting)
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    let complete!: (value: ServerUpdateStatus) => void
    f.clients.a.serverUpdateStatus.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    const calls = f.clients.a.serverUpdateStatus.mock.calls.length
    f.manager.serverReachable('a', unchanged)
    await vi.waitFor(() => expect(f.clients.a.serverUpdateStatus).toHaveBeenCalledTimes(calls + 1))
    for (let index = 0; index < 5; index++) f.manager.serverReachable('a', unchanged)
    complete({ ...starting, phase: 'failed' })
    await f.manager.reconcileAll()
    await vi.waitFor(() => expect(f.manager.status()[0]).toMatchObject({ phase: 'failed', paused: true }))
    await f.manager.reconcileAll()
    expect(f.clients.a.serverUpdateStatus).toHaveBeenCalledTimes(calls + 1)
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.checkServerUpdate).not.toHaveBeenCalled()
  })
  it('does not recheck idle legacy profiles on unchanged health', async () => {
    const f = fixture()
    const unchanged = health('a', { server_version: '1.2.0-beta.2',
      capabilities: { server_updates: { available: true, version: 9 } } })
    f.clients.a.health.mockResolvedValue(unchanged)
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    f.manager.serverReachable('a', unchanged)
    await f.manager.reconcileAll()
    const calls = f.options.connect.mock.calls.length
    f.manager.serverReachable('a', unchanged)
    await Promise.resolve()
    expect(f.options.connect).toHaveBeenCalledTimes(calls)
    expect(f.clients.a.serverUpdateStatus).not.toHaveBeenCalled()
  })
  it.each(['code', 'error_code'])('joins a retryable older reservation (%s) and retries on same-boot operation transitions without polling', async field => {
    const f = fixture()
    f.clients.a.ensureServerUpdate.mockRejectedValueOnce(new ServerError(409, 'Another update must finish.', { [field]: 'server_update_pending' }))
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'pending', current_version: '1.1.0-beta.1',
      server_identity: 'server-a', server_instance_id: 'boot-a', schedule_id: 'older-schedule', target_version: '1.1.0-beta.3' })
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.manager.status()[0]).toMatchObject({ phase: 'pending', scheduleId: 'older-schedule' })
    const waiting = health('a', { server_update: { phase: 'pending', schedule_id: 'older-schedule', updated_at: 'one' } })
    f.manager.serverReachable('a', waiting)
    await f.manager.reconcileAll()
    const calls = f.clients.a.ensureServerUpdate.mock.calls.length
    f.manager.serverReachable('a', waiting)
    await Promise.resolve()
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledTimes(calls)
    f.manager.serverReachable('a', health('a', { server_update: { phase: 'available', updated_at: 'two' } }))
    await f.manager.reconcileAll()
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledTimes(calls + 1)
  })
  it.each([
    { code: 'server_update_pending', statusIdentity: 'server-a', statusPhase: 'pending', expected: 'pending' },
    { code: 'server_identity_changed', statusIdentity: 'server-a', statusPhase: 'pending', expected: 'blocked' },
    { code: 'server_update_pending', statusIdentity: 'another-server', statusPhase: 'pending', expected: 'blocked' },
    { code: 'server_update_pending', statusIdentity: 'server-a', statusPhase: 'failed', expected: 'blocked' }
  ] as const)('handles native pending-conflict HTTP ($code, $statusIdentity, $statusPhase)', async ({ code, statusIdentity, statusPhase, expected }) => {
    // Real production client/socket and coordinator; the bounded endpoint is a
    // fixture, not acceptance of server authorization, admission or installation.
    const defaultFetchStub = globalThis.fetch
    vi.unstubAllGlobals()
    const target = { expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a' }
    const envelope = signed('1.0.8-beta.1')
    const calls: { path: string; method: string; query: Record<string, string>; body: unknown; headers: import('node:http').IncomingHttpHeaders }[] = []
    let reservationFinished = false
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const url = new URL(request.url!, 'http://localhost')
      calls.push({ path: url.pathname, method: request.method!, query: Object.fromEntries(url.searchParams),
        body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined, headers: request.headers })
      response.setHeader('Content-Type', 'application/json')
      if (url.pathname === '/api/health') response.end(JSON.stringify(health('a', { server_version: '1.0.7-beta.1' })))
      else if (url.pathname === '/api/admin/update/ensure' && !reservationFinished) {
        response.statusCode = 409
        response.end(JSON.stringify({ detail: { code, message: 'Another server update must finish before this release can be reconciled.',
          retryable: true, schedule_id: 'older-schedule', target_version: '1.0.7-beta.3' } }))
      } else if (url.pathname === '/api/admin/update/ensure') response.end(JSON.stringify({
        phase: 'pending', current_version: '1.0.7-beta.1', target_version: '1.0.8-beta.1', schedule_id: 'paired-schedule',
        server_identity: 'server-a', server_instance_id: 'boot-a' }))
      else if (url.pathname === '/api/admin/update') response.end(JSON.stringify({
        phase: statusPhase, current_version: '1.0.7-beta.1', target_version: '1.0.7-beta.3', schedule_id: 'older-schedule',
        server_identity: statusIdentity, server_instance_id: 'boot-a' }))
      else { response.statusCode = 404; response.end('{}') }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }
    const f = fixture()
    const manager = new CoordinatedUpdateManager({ ...f.options, connect: async () => ({
      client: new AgentServerClient(`http://127.0.0.1:${address.port}`, 'owned-test-token'),
      assertCurrent: () => undefined, loopback: true
    }) })
    try {
      await manager.resume(envelope, '1.0.8-beta.1')
      expect(manager.status()[0]).toMatchObject({ phase: expected })
      expect(calls.map(call => `${call.method} ${call.path}`)).toEqual([
        'GET /api/health', 'POST /api/admin/update/ensure', ...(code === 'server_update_pending' ? ['GET /api/admin/update'] : [])
      ])
      expect(calls[1].body).toEqual({ ...envelope, ...target })
      if (code === 'server_update_pending') expect(calls[2].query).toEqual(target)
      if (expected === 'pending') {
        expect(manager.status()[0]).toMatchObject({ scheduleId: 'older-schedule', operationTargetVersion: '1.0.7-beta.3', operationOwned: false })
        const waiting = health('a', { server_version: '1.0.7-beta.1', server_update: { phase: 'pending', schedule_id: 'older-schedule' } })
        manager.serverReachable('a', waiting)
        await manager.reconcileAll()
        const count = calls.length
        manager.serverReachable('a', waiting)
        await Promise.resolve()
        expect(calls).toHaveLength(count)
        reservationFinished = true
        manager.serverReachable('a', { ...waiting, server_update: { phase: 'available' } })
        await manager.reconcileAll()
        expect(manager.status()[0]).toMatchObject({ phase: 'pending', scheduleId: 'paired-schedule', operationTargetVersion: '1.0.8-beta.1' })
      }
      expect(calls.some(call => /\/(start|cancel)$/.test(call.path))).toBe(false)
      for (const call of calls.filter(call => call.path.startsWith('/api/admin/'))) {
        expect(call.headers['x-agentsdock-token']).toBe('owned-test-token')
        expect(call.headers.origin).toBeUndefined()
        expect(call.headers.cookie).toBeUndefined()
        expect(call.headers['sec-fetch-mode']).toBeUndefined()
        expect(call.headers.authorization).toBeUndefined()
      }
    } finally {
      vi.stubGlobal('fetch', defaultFetchStub)
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
  it.each([3, 8])('uses the signed update route for a remote legacy server (capability %s)', async version => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { server_version: '0.1.25', capabilities: { server_updates: { available: true, version } } }))
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'current', current_version: '1.1.0', track: 'stable' })
    f.clients.a.startServerUpdate.mockResolvedValue({ phase: 'starting', current_version: '0.1.25',
      target_version: '1.2.0-beta.2', update_id: 'legacy-operation' })
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.clients.a.startServerUpdate).toHaveBeenCalledExactlyOnceWith('1.2.0-beta.2', 'beta', version >= 7, undefined)
    expect(f.manager.status()[0].phase).toBe('updating')

    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase: 'failed', current_version: '0.1.25',
      target_version: '1.2.0-beta.2', update_id: 'legacy-operation', message: 'Download failed.' })
    await f.manager.reconcileAll()
    expect(f.clients.a.serverUpdateStatus).toHaveBeenLastCalledWith(undefined)
    expect(f.manager.status()[0]).toMatchObject({ phase: 'failed', paused: true, message: 'Download failed.' })
    expect(f.clients.a.startServerUpdate).toHaveBeenCalledOnce()
  })
  it('reports server progress despite an old API contract and accepts verified new health', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('a', { api_contract_version: 7 }))
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.2.0-beta.2', server_instance_id: 'new-boot' }))
    await f.manager.reconcileAll()
    expect(f.manager.status()[0]).toMatchObject({ phase: 'current', serverInstanceId: 'new-boot' })
  })
  it('keeps offline profiles pending without blocking other profiles and resumes persisted intent', async () => {
    const f = fixture(['a', 'b'])
    f.clients.b.health.mockRejectedValue(new Error('offline'))
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.manager.status().map(record => record.phase)).toEqual(['pending', 'offline'])
    const resumed = new CoordinatedUpdateManager(f.options)
    f.clients.b.health.mockResolvedValue(health('b'))
    await resumed.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(resumed.status().map(record => record.phase)).toEqual(['pending', 'pending'])
  })
  it('does not lose a new boot observation while an earlier ensure response is still in flight', async () => {
    const f = fixture()
    let release!: (status: ServerUpdateStatus) => void
    f.clients.a.ensureServerUpdate.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const prepared = f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    await vi.waitFor(() => expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce())
    const completed = health('a', { server_instance_id: 'new-boot', server_version: '1.2.0-beta.2' })
    f.clients.a.health.mockResolvedValue(completed)
    f.manager.serverReachable('a', completed)
    release({ phase: 'starting', current_version: '1.1.0-beta.1', server_identity: 'server-a', server_instance_id: 'boot-a' })
    await prepared
    await vi.waitFor(() => expect(f.manager.status()[0]).toMatchObject({ phase: 'current', serverInstanceId: 'new-boot' }))
  })
  it.each(['failed', 'available'] as const)('persists %s owned updates as paused and requires explicit profile retry', async phase => {
    const f = fixture(['a', 'b'])
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    for (const id of ['a', 'b']) f.clients[id].serverUpdateStatus.mockResolvedValue({ phase,
      current_version: '1.1.0-beta.1', target_version: phase === 'failed' ? '1.2.0-beta.2' : undefined,
      latest_version: '1.2.0-beta.2', schedule_id: phase === 'failed' ? 'schedule-a' : undefined,
      server_identity: `server-${id}`, server_instance_id: `boot-${id}` })
    await f.manager.reconcileAll()
    expect(f.manager.status().every(record => record.paused)).toBe(true)
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
    const resumed = new CoordinatedUpdateManager(f.options)
    await resumed.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    resumed.serverReachable('a', health('a', { server_update: { phase, updated_at: 'changed' } }))
    await resumed.reconcileAll()
    expect(resumed.status().every(record => record.paused)).toBe(true)
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledOnce()
    await resumed.retry('a')
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledTimes(2)
    expect(f.clients.b.ensureServerUpdate).toHaveBeenCalledOnce()
    expect(resumed.status().find(record => record.profileId === 'b')?.paused).toBe(true)
  })
  it('only enrolls server updates when the installed app includes bundled metadata', async () => {
    const f = fixture()
    await f.manager.resume()
    expect(f.options.connect).not.toHaveBeenCalled()
    expect(f.store.write).not.toHaveBeenCalled()
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.options.connect).toHaveBeenCalledOnce()
    expect(f.manager.status()[0].phase).toBe('pending')
  })
  it.each([
    { phase: 'pending', version: '1.0.5' },
    { phase: 'failed', version: '1.0.5' },
    { phase: 'pending', version: '9.0.0' }
  ] as const)('leaves a saved $phase plan for $version untouched in an app-only release', async ({ phase, version }) => {
    const f = fixture()
    f.store.write({ envelope: signed(version), records: [{ profileId: 'a', name: 'Server a',
      serverIdentity: 'server-a', targetVersion: version, phase, paused: phase === 'failed',
      operationOwned: true, operationId: 'old-operation', operationTargetVersion: version, message: 'Saved update.' }] })
    const saved = f.saved()
    f.store.write.mockClear()
    const read = vi.spyOn(f.store, 'read')

    await f.manager.resume(undefined, '1.0.6-beta.1')
    f.manager.serverReachable('a', health())
    await f.manager.reconcileAll()
    await expect(f.manager.retry('a')).rejects.toThrow('no longer belongs')

    expect(read).not.toHaveBeenCalled()
    expect(f.store.write).not.toHaveBeenCalled()
    expect(f.saved()).toEqual(saved)
    expect(f.options.publish).toHaveBeenCalledExactlyOnceWith([])
    expect(f.manager.status()).toEqual([])
    expect(f.options.connect).not.toHaveBeenCalled()
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
  })
  it.each(['missing', 'corrupt'])('does not read a %s saved store in an app-only release', async condition => {
    const f = fixture()
    const read = vi.spyOn(f.store, 'read').mockImplementation(() => {
      if (condition === 'corrupt') throw new Error('Invalid saved JSON')
      return null
    })
    await f.manager.resume()
    expect(read).not.toHaveBeenCalled()
    expect(f.store.write).not.toHaveBeenCalled()
    expect(f.options.connect).not.toHaveBeenCalled()
    expect(f.options.publish).toHaveBeenCalledExactlyOnceWith([])
  })
  it('clears an in-memory paired plan without modifying its saved receipt when resuming app-only', async () => {
    const f = fixture()
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    const saved = f.saved()
    f.options.connect.mockClear()
    f.store.write.mockClear()
    f.clients.a.ensureServerUpdate.mockClear()

    await f.manager.resume()
    f.manager.serverReachable('a', health())
    await f.manager.reconcileAll()
    await expect(f.manager.retry('a')).rejects.toThrow('no longer belongs')

    expect(f.manager.status()).toEqual([])
    expect(f.options.publish).toHaveBeenLastCalledWith([])
    expect(f.saved()).toEqual(saved)
    expect(f.store.write).not.toHaveBeenCalled()
    expect(f.options.connect).not.toHaveBeenCalled()
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    expect(f.clients.a.startServerUpdate).not.toHaveBeenCalled()
  })
  it('uses the installed app bundle instead of a newer pre-install plan left by an older app', async () => {
    const f = fixture()
    f.store.write({ envelope: signed('1.3.0-beta.1'), records: [] })
    await f.manager.resume(signed('1.2.0'), '1.2.0')
    expect(f.saved()?.envelope).toEqual(signed('1.2.0'))
    expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledWith(signed('1.2.0'), {
      expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a'
    })
  })
  it.each([
    { legacy: false, phase: 'failed' }, { legacy: false, phase: 'available' },
    { legacy: true, phase: 'failed' }, { legacy: true, phase: 'available' }
  ] as const)('automatically starts a new bundle after an old owned $phase attempt (legacy: $legacy)', async ({ legacy, phase }) => {
    const f = fixture()
    f.store.write({ envelope: signed('1.0.4'), records: [{
      profileId: 'a', name: 'Server a', serverIdentity: 'server-a', targetVersion: '1.0.4',
      phase: phase === 'failed' ? 'failed' : 'blocked', message: 'Old update stopped.', paused: true,
      operationId: 'old-operation', scheduleId: 'old-schedule', operationTargetVersion: '1.0.4', operationOwned: true
    }] })
    f.clients.a.health.mockResolvedValue(health('a', { server_version: '1.0.3',
      ...(legacy ? { capabilities: { server_updates: { available: true, version: 9 } } } : {}) }))
    f.clients.a.serverUpdateStatus.mockResolvedValue({ phase, current_version: '1.0.3', target_version: '1.0.4',
      update_id: 'old-operation', schedule_id: 'old-schedule', server_identity: 'server-a', server_instance_id: 'boot-a' })
    const accepted: ServerUpdateStatus = { phase: 'starting', current_version: '1.0.3', target_version: '1.0.5',
      update_id: 'new-operation', server_identity: 'server-a', server_instance_id: 'boot-a' }
    f.clients.a.ensureServerUpdate.mockResolvedValue(accepted)
    f.clients.a.startServerUpdate.mockResolvedValue(accepted)

    await f.manager.resume(signed('1.0.5'), '1.0.5')

    expect(f.options.publish.mock.calls[0][0][0]).toMatchObject({ paused: false,
      operationId: undefined, scheduleId: undefined, operationTargetVersion: undefined, operationOwned: false })
    expect(f.manager.status()[0]).toMatchObject({ phase: 'updating', paused: false, targetVersion: '1.0.5',
      operationId: 'new-operation', scheduleId: undefined, operationTargetVersion: '1.0.5' })
    if (legacy) {
      expect(f.clients.a.startServerUpdate).toHaveBeenCalledExactlyOnceWith('1.0.5', 'stable', true,
        { expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a' })
      expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    } else {
      expect(f.clients.a.ensureServerUpdate).toHaveBeenCalledExactlyOnceWith(signed('1.0.5'),
        { expected_server_identity: 'server-a', expected_server_instance_id: 'boot-a' })
      expect(f.clients.a.serverUpdateStatus).not.toHaveBeenCalled()
    }
  })
  it('rejects wrong server identities before mutation and fences profile changes after credential reads', async () => {
    const f = fixture()
    f.clients.a.health.mockResolvedValue(health('other'))
    await f.manager.resume(signed('1.2.0-beta.2'), '1.2.0-beta.2')
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
    expect(f.manager.status()[0].phase).toBe('blocked')
    f.clients.a.health.mockResolvedValue(health())
    f.assertCurrent.mockImplementation(() => { throw new Error('Server profile identity changed.') })
    await f.manager.reconcileAll()
    expect(f.clients.a.ensureServerUpdate).not.toHaveBeenCalled()
  })
})
