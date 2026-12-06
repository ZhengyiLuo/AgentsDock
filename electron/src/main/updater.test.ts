import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GenericProvider } from 'electron-updater/out/providers/GenericProvider'
import { AppUpdater } from 'electron-updater/out/AppUpdater'

interface MockUpdateCheckResult {
  cancellationToken?: { cancel(): void }
  downloadPromise?: Promise<unknown> | null
}

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  let channel: string | null = null
  const autoUpdater = {
    autoDownload: false,
    autoInstallOnAppQuit: true,
    allowDowngrade: true,
    allowPrerelease: true,
    get channel() { return channel },
    set channel(value: string | null) {
      channel = value
      // Match the real electron-updater setter: it enables downgrade whenever
      // the effective metadata channel changes, even without a user action.
      this.allowDowngrade = true
    },
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn<() => Promise<MockUpdateCheckResult | null>>().mockResolvedValue(null),
    quitAndInstall: vi.fn(),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener])
      return autoUpdater
    })
  }
  const netFetch = vi.fn<typeof fetch>()
  const updateSession = vi.fn(() => ({ fetch: netFetch }))
  const persistentFetch = vi.fn(() => { throw new Error('Persistent cookie store is blocked') })
  const emit = (event: string, ...args: unknown[]) => {
    for (const listener of listeners.get(event) ?? []) listener(...args)
  }
  return { autoUpdater, emit, listeners, netFetch, updateSession, persistentFetch, appVersion: '1.2.3', appIsPackaged: true }
})

vi.mock('electron', () => ({
  app: {
    get isPackaged() { return mocks.appIsPackaged },
    getVersion: () => mocks.appVersion
  },
  net: { fetch: mocks.persistentFetch },
  session: { fromPartition: mocks.updateSession }
}))
vi.mock('electron-updater', () => ({ autoUpdater: mocks.autoUpdater }))
vi.mock('./logger', () => ({ appLog: vi.fn() }))

import { AppUpdateManager, defaultAppUpdateTrack } from './updater'

describe('AppUpdateManager', () => {
  const originalPlatform = process.platform
  const originalAppImage = process.env.APPIMAGE
  const managers: AppUpdateManager[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    mocks.listeners.clear()
    mocks.autoUpdater.autoDownload = false
    mocks.autoUpdater.autoInstallOnAppQuit = true
    mocks.autoUpdater.allowDowngrade = true
    mocks.autoUpdater.allowPrerelease = true
    mocks.autoUpdater.channel = null
    mocks.autoUpdater.setFeedURL.mockReset()
    mocks.autoUpdater.checkForUpdates.mockReset().mockResolvedValue(null)
    mocks.updateSession.mockClear()
    mocks.persistentFetch.mockClear()
    mocks.netFetch.mockReset().mockResolvedValue(new Response(
      '<feed><entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.2.6-beta.1" /></entry></feed>',
      { status: 200 }
    ))
    mocks.autoUpdater.quitAndInstall.mockReset()
    mocks.appVersion = '1.2.3'
    mocks.appIsPackaged = true
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    process.env.APPIMAGE = '/tmp/AgentsDock.AppImage'
    Object.defineProperty(process, 'resourcesPath', { configurable: true, value: '/tmp/agentsdock-test-resources' })
    Object.defineProperty(process, 'mas', { configurable: true, value: false })
  })

  afterEach(() => {
    for (const manager of managers.splice(0)) manager.stop()
    Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
    if (originalAppImage === undefined) delete process.env.APPIMAGE
    else process.env.APPIMAGE = originalAppImage
    vi.useRealTimers()
  })

  const createManager = (lifecycle: ConstructorParameters<typeof AppUpdateManager>[1] = {}, track: 'stable' | 'beta' = 'stable') => {
    const manager = new AppUpdateManager(vi.fn(), lifecycle, {
      read: vi.fn(() => track),
      write: vi.fn()
    })
    managers.push(manager)
    manager.start()
    return manager
  }

  it('passes reviewed server-update consent through the updater without reinstalling the app', async () => {
    const finishServerUpdate = vi.fn().mockResolvedValue(undefined)
    const manager = createManager({ finishServerUpdate })
    const request = { profileId: 'fixture', serverIdentity: 'identity', targetVersion: '1.2.3', confirmed: true as const }
    await manager.finishServerUpdate(request)
    expect(finishServerUpdate).toHaveBeenCalledExactlyOnceWith(request)
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('accepts force consent while paired installation waits without quitting early', async () => {
    const finishServerUpdate = vi.fn().mockResolvedValue(undefined)
    const manager = createManager({ finishServerUpdate })
    Object.assign(manager, { preparingPairedInstall: true, value: { ...manager.status(), state: 'installing' } })
    const request = { profileId: 'a', serverIdentity: 'server-a', targetVersion: '1.0.12-beta.12', confirmed: true as const, force: true }
    await manager.finishServerUpdate(request)
    expect(finishServerUpdate).toHaveBeenCalledExactlyOnceWith(request)
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('checks public release metadata without opening the persistent browser cookie store', async () => {
    const manager = createManager({}, 'beta')
    await manager.check(true)

    expect(mocks.updateSession).toHaveBeenCalledWith('agentsdock-public-updates', { cache: false })
    expect(mocks.persistentFetch).not.toHaveBeenCalled()
    expect(mocks.netFetch).toHaveBeenCalledWith(
      'https://github.com/ZhengyiLuo/AgentsDock/releases.atom',
      expect.objectContaining({ credentials: 'omit', cache: 'no-store', signal: expect.any(AbortSignal) })
    )
  })

  it.each([504, 429, 'offline'] as const)('keeps a failed isolated release check retryable (%s)', async failure => {
    if (failure === 'offline') mocks.netFetch.mockRejectedValueOnce(new TypeError('Network unavailable'))
    else mocks.netFetch.mockResolvedValueOnce(new Response('Unavailable', { status: failure }))
    const manager = createManager({}, 'beta')

    expect(await manager.check(true)).toMatchObject({ state: 'error' })
    expect(manager.status().message).toContain(failure === 'offline' ? 'Network unavailable' : `HTTP ${failure}`)
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()

    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-not-available', { version: '1.2.3' })
      return null
    })
    expect(await manager.check(true)).toMatchObject({ state: 'not-available' })
    expect(mocks.netFetch).toHaveBeenCalledTimes(2)
    expect(mocks.persistentFetch).not.toHaveBeenCalled()
    for (const [, options] of mocks.netFetch.mock.calls) {
      expect(options).toMatchObject({ credentials: 'omit', cache: 'no-store' })
    }
  })

  it('fails closed on invalid UTF-8 in the isolated release feed', async () => {
    mocks.netFetch.mockResolvedValueOnce(new Response(new Uint8Array([0xc3, 0x28])))
    const manager = createManager({}, 'beta')
    expect(await manager.check(true)).toMatchObject({ state: 'error' })
    expect(manager.status().message).toContain('invalid UTF-8')
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it.each(['http', 'oversize', 'short-signature', 'invalid-signature'] as const)(
    'isolates paired metadata requests and refuses unsafe installation (%s)', async failure => {
      const prepareInstall = vi.fn()
      const beforeInstall = vi.fn()
      const manager = createManager({ prepareInstall, beforeInstall })
      mocks.emit('update-downloaded', { version: '1.2.4' })
      mocks.netFetch.mockImplementation(async input => {
        if (String(input).endsWith('.sig')) return new Response(new Uint8Array(failure === 'short-signature' ? 63 : 64))
        if (failure === 'http') return new Response('Gateway timeout', { status: 504 })
        if (failure === 'oversize') return new Response('x'.repeat(8 * 1024 + 1))
        return new Response('{}')
      })

      expect(await manager.install()).toBe(false)
      expect(manager.status()).toMatchObject({ state: 'downloaded', availableVersion: '1.2.4' })
      const expected = { http: 'HTTP 504', oversize: 'size limit', 'short-signature': 'invalid length', 'invalid-signature': 'signature' }
      expect(manager.status().message).toContain(expected[failure])
      expect(prepareInstall).not.toHaveBeenCalled()
      expect(beforeInstall).not.toHaveBeenCalled()
      expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
      expect(mocks.persistentFetch).not.toHaveBeenCalled()
      expect(mocks.netFetch.mock.calls.map(([url]) => url)).toEqual([
        'https://github.com/ZhengyiLuo/AgentsDock/releases/download/v1.2.4/agents-server-npm-manifest.json',
        'https://github.com/ZhengyiLuo/AgentsDock/releases/download/v1.2.4/agents-server-npm-manifest.sig'
      ])
      for (const [, options] of mocks.netFetch.mock.calls) {
        expect(options).toMatchObject({ credentials: 'omit', cache: 'no-store', headers: { Accept: 'application/octet-stream' } })
      }
    }
  )

  it('defaults fresh prerelease installs to the beta channel', () => {
    expect(defaultAppUpdateTrack('0.2.7-beta.6')).toBe('beta')
    expect(defaultAppUpdateTrack('0.2.6')).toBe('stable')
  })

  it('installs the final refreshed app version and joins duplicate Update actions', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const manager = createManager()
    mocks.emit('update-downloaded', { version: '1.2.4' })
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-downloaded', { version: '1.2.5' })
      return null
    })
    const first = manager.install()
    const second = manager.install()
    expect(first).toBe(second)
    expect(await first).toBe(true)
    expect(manager.status().availableVersion).toBe('1.2.5')
    expect(mocks.autoUpdater.quitAndInstall).toHaveBeenCalledOnce()
  })

  it.each(['blocked', 'failed', 'offline', 'pending', 'updating'] as const)(
    'installs the app independently when a saved server update is %s', async phase => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const manager = createManager()
    const savedReceipt = {
      profileId: 'saved-server', name: 'SuperSONIC', serverIdentity: 'server-one', targetVersion: '1.2.4',
      phase, activationBlocked: true, apiContractVersion: 1,
      message: 'Server update channel differs from this app release.',
    }
    manager.setServerUpdates([savedReceipt])
    mocks.emit('update-downloaded', { version: '1.2.4' })
    expect(await manager.install()).toBe(true)
    expect(manager.status()).toMatchObject({ state: 'installing', availableVersion: '1.2.4' })
    expect(manager.status().message).not.toContain('SuperSONIC')
    expect(mocks.autoUpdater.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('does not restart into a different artifact that arrived during native handoff', async () => {
    const manager = createManager()
    mocks.emit('update-downloaded', { version: '1.2.4' })
    const installation = manager.install()
    await vi.advanceTimersByTimeAsync(100)
    mocks.emit('update-downloaded', { version: '1.2.6' })
    await vi.advanceTimersByTimeAsync(8_000)
    expect(await installation).toBe(false)
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(manager.status()).toMatchObject({ state: 'downloaded', availableVersion: '1.2.6' })
  })

  it('allows the app to update when paired server metadata needs repair', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const manager = createManager()
    manager.setServerUpdateError('Paired server release signature is invalid.')
    mocks.emit('update-downloaded', { version: '1.2.4' })
    expect(await manager.install()).toBe(true)
    expect(mocks.autoUpdater.quitAndInstall).toHaveBeenCalledOnce()
    expect(manager.status().serverUpdateMessage).toContain('signature is invalid')
  })

  it('configures explicit direct updates without installing on ordinary quit', () => {
    const manager = createManager()

    expect(manager.status()).toMatchObject({ channel: 'direct', track: 'stable', state: 'idle', currentVersion: '1.2.3' })
    expect(mocks.autoUpdater.autoDownload).toBe(true)
    expect(mocks.autoUpdater.autoInstallOnAppQuit).toBe(false)
    expect(mocks.autoUpdater.allowDowngrade).toBe(false)
    expect(mocks.autoUpdater.allowPrerelease).toBe(false)
    expect(mocks.autoUpdater.channel).toBe('latest')
  })

  it('configures beta updates while keeping downgrades disabled', () => {
    const manager = createManager({}, 'beta')

    expect(manager.status()).toMatchObject({ channel: 'direct', track: 'beta', state: 'idle' })
    expect(mocks.autoUpdater.allowPrerelease).toBe(true)
    expect(mocks.autoUpdater.channel).toBe('beta')
    expect(mocks.autoUpdater.allowDowngrade).toBe(false)
  })

  it('disables automatic updates for the manual Linux tarball distribution', () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    delete process.env.APPIMAGE

    const manager = createManager({}, 'beta')

    expect(manager.status()).toMatchObject({ channel: 'development', state: 'disabled', track: 'beta' })
    expect(manager.status().message).toContain('Install the AppImage')
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('persists update channel choices without running the updater in development distributions', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    delete process.env.APPIMAGE
    const write = vi.fn()
    const manager = new AppUpdateManager(vi.fn(), {}, { read: () => 'stable', write })
    managers.push(manager)
    manager.start()

    await manager.setTrack('beta')

    expect(manager.status()).toMatchObject({ channel: 'development', state: 'disabled', track: 'beta' })
    expect(write).toHaveBeenCalledWith('beta')
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(mocks.autoUpdater.setFeedURL).not.toHaveBeenCalled()
  })

  it('checks the published stable metadata from an unpackaged build without downloading', async () => {
    mocks.appIsPackaged = false
    mocks.netFetch.mockResolvedValue(new Response(
      'version: 1.2.4\npath: AgentsDock-1.2.4-mac-universal.zip\n',
      { status: 200 }
    ))
    const manager = createManager()

    expect(manager.status()).toMatchObject({ channel: 'development', state: 'idle', track: 'stable' })
    await manager.check(true)

    expect(mocks.netFetch).toHaveBeenCalledWith(
      'https://github.com/ZhengyiLuo/AgentsDock/releases/latest/download/latest-mac.yml',
      {
        cache: 'no-store',
        credentials: 'omit',
        headers: { Accept: 'text/yaml, text/plain' },
        signal: expect.any(AbortSignal)
      }
    )
    expect(manager.status()).toMatchObject({
      channel: 'development',
      state: 'idle',
      track: 'stable',
      currentVersion: '1.2.3',
      availableVersion: '1.2.4',
      message: 'Latest published release on the Stable channel: 1.2.4. This local development build does not self-update; source freshness is determined by Git.'
    })
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(mocks.autoUpdater.setFeedURL).not.toHaveBeenCalled()
  })

  it('switches an unpackaged build to Beta and checks its published platform metadata', async () => {
    mocks.appIsPackaged = false
    mocks.netFetch.mockImplementation(async input => {
      const url = String(input)
      return new Response(url.endsWith('/releases.atom')
        ? '<feed><entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.2.6-beta.1" /></entry></feed>'
        : 'version: 1.2.6-beta.1\npath: AgentsDock-1.2.6-beta.1-mac-universal.zip\n', { status: 200 })
    })
    const write = vi.fn()
    const manager = new AppUpdateManager(vi.fn(), {}, { read: () => 'stable', write })
    managers.push(manager)
    manager.start()

    await manager.setTrack('beta')

    expect(write).toHaveBeenCalledWith('beta')
    expect(mocks.netFetch).toHaveBeenCalledTimes(2)
    expect(mocks.netFetch).toHaveBeenLastCalledWith(
      'https://github.com/ZhengyiLuo/AgentsDock/releases/download/v1.2.6-beta.1/beta-mac.yml',
      {
        cache: 'no-store',
        credentials: 'omit',
        headers: { Accept: 'text/yaml, text/plain' },
        signal: expect.any(AbortSignal)
      }
    )
    expect(manager.status()).toMatchObject({
      channel: 'development',
      state: 'idle',
      track: 'beta',
      availableVersion: '1.2.6-beta.1',
      message: 'Latest published release on the Beta channel: 1.2.6-beta.1. This local development build does not self-update; source freshness is determined by Git.'
    })
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(mocks.autoUpdater.setFeedURL).not.toHaveBeenCalled()
  })

  it('refreshes published release information without comparing it to local source freshness', async () => {
    mocks.appIsPackaged = false
    mocks.netFetch
      .mockResolvedValueOnce(new Response(
        'version: 1.2.4\npath: AgentsDock-1.2.4-mac-universal.zip\n',
        { status: 200 }
      ))
      .mockResolvedValueOnce(new Response(
        'version: 1.2.3\npath: AgentsDock-1.2.3-mac-universal.zip\n',
        { status: 200 }
      ))
    const manager = createManager()

    await manager.check(true)
    expect(manager.status().availableVersion).toBe('1.2.4')

    await manager.check(true)

    expect(manager.status()).toMatchObject({
      state: 'idle',
      availableVersion: '1.2.3',
      message: 'Latest published release on the Stable channel: 1.2.3. This local development build does not self-update; source freshness is determined by Git.'
    })
  })

  it('switches a stable install to beta and checks immediately', async () => {
    const write = vi.fn()
    const manager = new AppUpdateManager(vi.fn(), {}, { read: () => 'stable', write })
    managers.push(manager)
    manager.start()

    await manager.setTrack('beta')

    expect(write).toHaveBeenCalledWith('beta')
    expect(mocks.autoUpdater.allowPrerelease).toBe(true)
    expect(mocks.autoUpdater.channel).toBe('beta')
    expect(mocks.autoUpdater.allowDowngrade).toBe(false)
    expect(mocks.netFetch).toHaveBeenCalledWith(
      'https://github.com/ZhengyiLuo/AgentsDock/releases.atom',
      {
        cache: 'no-store',
        credentials: 'omit',
        headers: { Accept: 'application/atom+xml, application/xml, text/xml' },
        signal: expect.any(AbortSignal)
      }
    )
    expect(mocks.autoUpdater.setFeedURL).toHaveBeenCalledWith({
      provider: 'generic',
      url: 'https://github.com/ZhengyiLuo/AgentsDock/releases/download/v1.2.6-beta.1',
      channel: 'beta'
    })
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('selects the greatest compatible beta instead of the first Atom entry', async () => {
    mocks.netFetch.mockResolvedValue(new Response(
      '<feed>' +
      '<entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.2.6" /></entry>' +
      '<entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.3.0-beta.2" /></entry>' +
      '<entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.3.0-beta.11" /></entry>' +
      '</feed>',
      { status: 200 }
    ))
    const manager = createManager({}, 'beta')

    await manager.check(true)

    expect(mocks.autoUpdater.setFeedURL).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'generic',
      url: 'https://github.com/ZhengyiLuo/AgentsDock/releases/download/v1.3.0-beta.11'
    }))
    expect(mocks.autoUpdater.setFeedURL.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.autoUpdater.checkForUpdates.mock.invocationCallOrder[0])
  })

  it('discovers the public migration bridge from an old beta install', async () => {
    mocks.appVersion = '0.2.13-beta.33'
    mocks.netFetch.mockResolvedValue(new Response(
      '<feed><entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.0.0-beta.1" /></entry></feed>'
    ))
    const manager = createManager({}, 'beta')

    await manager.check(true)

    expect(mocks.netFetch).toHaveBeenCalledOnce()
    expect(mocks.netFetch.mock.calls[0][0]).toBe('https://github.com/ZhengyiLuo/AgentsDock/releases.atom')
    expect(mocks.autoUpdater.setFeedURL).toHaveBeenCalledWith({
      provider: 'generic',
      url: 'https://github.com/ZhengyiLuo/AgentsDock/releases/download/v1.0.0-beta.1',
      channel: 'beta'
    })
    expect(mocks.autoUpdater.allowDowngrade).toBe(false)
  })

  it('uses real provider stable metadata after bridge promotion and preserves the Beta preference', async () => {
    mocks.appVersion = '1.0.0-beta.1'
    mocks.netFetch.mockResolvedValue(new Response(
      '<feed>' +
      '<entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.0.0-beta.1" /></entry>' +
      '<entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.0.0" /></entry></feed>'
    ))
    const write = vi.fn()
    const manager = new AppUpdateManager(vi.fn(), {}, { read: () => 'beta', write })
    managers.push(manager)
    manager.start()
    const metadataRequest = vi.fn(async (_url: URL) => 'version: 1.0.0\nfiles: []\n')
    class ObservedProvider extends GenericProvider {
      protected override httpRequest(url: URL): Promise<string> { return metadataRequest(url) }
    }
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      const options = mocks.autoUpdater.setFeedURL.mock.lastCall?.[0]
      const provider = new ObservedProvider(options, mocks.autoUpdater as unknown as AppUpdater, {
        platform: 'darwin', executor: {} as never, isUseMultipleRangeRequest: false
      })
      const info = await provider.getLatestVersion()
      mocks.emit('update-not-available', info)
      return null
    })

    await manager.check(true)

    expect(metadataRequest.mock.calls[0][0].pathname)
      .toBe('/ZhengyiLuo/AgentsDock/releases/download/v1.0.0/latest-mac.yml')
    expect(mocks.autoUpdater.channel).toBe('latest')
    expect(mocks.autoUpdater.allowDowngrade).toBe(false)
    expect(manager.status().track).toBe('beta')
    expect(write).not.toHaveBeenCalled()
  })

  it('returns Beta subscribers to beta metadata for a newer prerelease after stable promotion', async () => {
    const manager = createManager({}, 'beta')
    mocks.netFetch
      .mockResolvedValueOnce(new Response('<feed><entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.0.0" /></entry></feed>'))
      .mockResolvedValueOnce(new Response('<feed><entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.1.0-beta.1" /></entry></feed>'))
    await manager.check(true)
    mocks.emit('update-not-available', { version: '1.0.0' })
    await manager.check(true)

    expect(mocks.autoUpdater.setFeedURL).toHaveBeenLastCalledWith({
      provider: 'generic',
      url: 'https://github.com/ZhengyiLuo/AgentsDock/releases/download/v1.1.0-beta.1',
      channel: 'beta'
    })
    expect(mocks.autoUpdater.channel).toBe('beta')
    expect(mocks.autoUpdater.allowDowngrade).toBe(false)
    expect(manager.status().track).toBe('beta')
  })

  it('does not permit a stale feed to downgrade an ordinary Beta check', async () => {
    mocks.appVersion = '1.0.0'
    mocks.netFetch.mockResolvedValue(new Response(
      '<feed><entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v0.2.12" /></entry></feed>'
    ))
    const manager = createManager({}, 'beta')

    await manager.check(true)

    expect(mocks.autoUpdater.channel).toBe('latest')
    expect(mocks.autoUpdater.allowDowngrade).toBe(false)
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
    // Exercise the installed updater's actual SemVer gate, not only our mock
    // configuration, without constructing an updater or touching user data.
    const availability = AppUpdater.prototype as unknown as {
      isUpdateAvailable(this: unknown, info: { version: string }): Promise<boolean>
    }
    const context = {
      currentVersion: mocks.appVersion,
      allowDowngrade: mocks.autoUpdater.allowDowngrade,
      isUpdateSupported: () => true,
      isUserWithinRollout: () => true
    }
    await expect(availability.isUpdateAvailable.call(context, { version: '0.2.12' })).resolves.toBe(false)
    await expect(availability.isUpdateAvailable.call(context, { version: '1.0.0-beta.1' })).resolves.toBe(false)
    await expect(availability.isUpdateAvailable.call({ ...context, currentVersion: '1.0.0-beta.1' }, { version: '1.0.0' }))
      .resolves.toBe(true)
    await expect(availability.isUpdateAvailable.call({ ...context, currentVersion: '0.2.12' }, { version: '1.0.0-beta.1' }))
      .resolves.toBe(true)
  })

  it('reports stable metadata on the Beta channel in development without self-updating', async () => {
    mocks.appIsPackaged = false
    mocks.netFetch
      .mockResolvedValueOnce(new Response('<feed><entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.0.0" /></entry></feed>'))
      .mockResolvedValueOnce(new Response('version: 1.0.0\nfiles: []\n'))
    const manager = createManager({}, 'beta')

    await manager.check(true)

    expect(mocks.netFetch.mock.calls[1][0]).toBe('https://github.com/ZhengyiLuo/AgentsDock/releases/download/v1.0.0/latest-mac.yml')
    expect(manager.status()).toMatchObject({ state: 'idle', track: 'beta', availableVersion: '1.0.0' })
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('rejects metadata mismatching the selected release', async () => {
    mocks.appIsPackaged = false
    mocks.netFetch
      .mockResolvedValueOnce(new Response('<feed><entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.0.0" /></entry></feed>'))
      .mockResolvedValueOnce(new Response('version: 0.2.12\nfiles: []\n'))
    const manager = createManager({}, 'beta')

    await expect(manager.check(true)).resolves.toMatchObject({ state: 'error' })

    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('fails closed on an empty compatible feed without falling back to the legacy repository', async () => {
    mocks.netFetch.mockResolvedValue(new Response('<feed><entry><title>android-v1.0.0</title></entry></feed>'))
    const manager = createManager({}, 'beta')

    await expect(manager.check(true)).resolves.toMatchObject({ state: 'error' })

    expect(mocks.netFetch).toHaveBeenCalledOnce()
    expect(mocks.autoUpdater.setFeedURL).not.toHaveBeenCalled()
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('retains the startup check and four-hour cadence without introducing fast polling', async () => {
    const manager = createManager()
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-not-available', { version: '1.2.3' })
      return null
    })

    await vi.advanceTimersByTimeAsync(14_999)
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000 - 15_001)
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2)
    manager.stop()
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('reads a bounded UTF-8 Atom feed before checking the resolved beta channel', async () => {
    const feed = '<feed><title>Béta releases 🚀</title>' +
      '<entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.2.7-beta.4" /></entry></feed>'
    mocks.netFetch.mockResolvedValue(new Response(feed, {
      status: 200,
      headers: { 'Content-Length': String(Buffer.byteLength(feed, 'utf8')) }
    }))
    const manager = createManager({}, 'beta')

    await manager.check(true)

    expect(mocks.autoUpdater.setFeedURL).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://github.com/ZhengyiLuo/AgentsDock/releases/download/v1.2.7-beta.4'
    }))
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('rejects and cancels an Atom feed whose declared length exceeds the cap', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({ cancel })
    mocks.netFetch.mockResolvedValue(new Response(body, {
      status: 200,
      headers: { 'Content-Length': String(512 * 1024 + 1) }
    }))
    const manager = createManager({}, 'beta')

    await expect(manager.check(true)).resolves.toMatchObject({ state: 'error' })

    expect(manager.status().message).toContain('response size limit')
    expect(cancel).toHaveBeenCalledOnce()
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('rejects and cancels a chunked Atom feed when streamed bytes exceed the cap', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(512 * 1024))
        controller.enqueue(new Uint8Array(1))
      },
      cancel
    })
    mocks.netFetch.mockResolvedValue(new Response(body, { status: 200 }))
    const manager = createManager({}, 'beta')

    await expect(manager.check(true)).resolves.toMatchObject({ state: 'error' })

    expect(manager.status().message).toContain('response size limit')
    expect(cancel).toHaveBeenCalledOnce()
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('leaves stable discovery on the GitHub latest-release provider', async () => {
    const manager = createManager()

    await manager.check(true)

    expect(mocks.netFetch).not.toHaveBeenCalled()
    expect(mocks.autoUpdater.setFeedURL).not.toHaveBeenCalled()
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('restores the GitHub provider after leaving a resolved beta feed', async () => {
    const write = vi.fn()
    const manager = new AppUpdateManager(vi.fn(), {}, { read: () => 'beta', write })
    managers.push(manager)
    manager.start()
    await manager.check(true)
    mocks.emit('update-not-available', { version: '1.2.3' })
    mocks.autoUpdater.setFeedURL.mockClear()
    mocks.autoUpdater.checkForUpdates.mockClear()

    await manager.setTrack('stable')

    expect(mocks.autoUpdater.setFeedURL).toHaveBeenCalledWith({
      provider: 'github',
      owner: 'ZhengyiLuo',
      repo: 'AgentsDock'
    })
    expect(mocks.netFetch).toHaveBeenCalledOnce()
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('allows an explicit beta-to-stable downgrade to the latest stable build', async () => {
    mocks.appVersion = '1.3.0-beta.5'
    const write = vi.fn()
    const publish = vi.fn()
    const manager = new AppUpdateManager(publish, {}, { read: () => 'beta', write })
    managers.push(manager)
    manager.start()

    expect(mocks.autoUpdater.allowDowngrade).toBe(false)
    await manager.setTrack('stable')

    expect(write).toHaveBeenCalledWith('stable')
    expect(mocks.autoUpdater.allowPrerelease).toBe(false)
    expect(mocks.autoUpdater.channel).toBe('latest')
    expect(mocks.autoUpdater.allowDowngrade).toBe(true)
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      track: 'stable',
      message: expect.stringContaining('latest stable build will replace this beta')
    }))
  })

  it('restores beta-to-stable downgrade permission after restarting before installation', () => {
    mocks.appVersion = '1.3.0-beta.5'
    const manager = createManager({}, 'stable')

    expect(manager.status()).toMatchObject({ channel: 'direct', track: 'stable' })
    expect(mocks.autoUpdater.allowDowngrade).toBe(true)
  })

  it('rejects unknown tracks but discards a ready update when changing channels', async () => {
    const manager = createManager()

    await expect(manager.setTrack('nightly' as 'beta')).rejects.toThrow('Unknown update channel')
    mocks.emit('update-downloaded', { version: '1.2.4' })
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-not-available', { version: '1.2.3' })
      return null
    })
    await expect(manager.setTrack('beta')).resolves.toMatchObject({ track: 'beta', state: 'not-available', availableVersion: undefined })
    expect(mocks.autoUpdater.channel).toBe('beta')
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('discards a downloaded update and suppresses automatic checks until an explicit check', async () => {
    const manager = createManager()
    mocks.emit('update-downloaded', { version: '1.2.4' })
    expect(manager.status().cancelable).toBe(true)

    expect(manager.cancel()).toMatchObject({ state: 'idle', cancelable: false, availableVersion: undefined, downloadedAt: undefined })
    mocks.emit('update-downloaded', { version: '1.2.4' })
    mocks.emit('error', new Error('late error'))
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000)
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(manager.status()).toMatchObject({ state: 'idle', availableVersion: undefined })
    await expect(manager.install()).resolves.toBe(false)
    expect(mocks.autoUpdater.autoInstallOnAppQuit).toBe(false)

    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-downloaded', { version: '1.2.5' })
      return null
    })
    await expect(manager.check(true)).resolves.toMatchObject({ state: 'downloaded', availableVersion: '1.2.5', cancelable: true })
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('cancels a download and ignores its late progress, completion and rejection', async () => {
    const manager = createManager()
    let rejectDownload!: (error: Error) => void
    const downloadPromise = new Promise((_resolve, reject) => { rejectDownload = reject })
    const cancel = vi.fn()
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-available', { version: '1.2.4' })
      return { cancellationToken: { cancel }, downloadPromise }
    })
    const check = manager.check(true)
    await Promise.resolve()
    mocks.emit('download-progress', { percent: 25 })
    expect(manager.status()).toMatchObject({ state: 'downloading', cancelable: true })

    manager.cancel()
    expect(cancel).toHaveBeenCalledOnce()
    mocks.emit('download-progress', { percent: 75 })
    mocks.emit('update-downloaded', { version: '1.2.4' })
    mocks.emit('error', new Error('download canceled'))
    rejectDownload(new Error('download canceled'))
    await expect(check).resolves.toMatchObject({ state: 'idle', availableVersion: undefined, cancelable: false })
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('cancels metadata immediately and serializes a retry behind the late download cleanup', async () => {
    const manager = createManager()
    let finishMetadata!: (result: MockUpdateCheckResult) => void
    let finishDownload!: () => void
    const downloadPromise = new Promise<void>(resolve => { finishDownload = resolve })
    const cancel = vi.fn()
    mocks.autoUpdater.checkForUpdates.mockImplementationOnce(() => new Promise(resolve => { finishMetadata = resolve }))
    const oldCheck = manager.check(true)

    expect(manager.cancel()).toMatchObject({ state: 'idle', cancelable: false })
    const retry = manager.check(true)
    expect(manager.status().cancelable).toBe(true)
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
    mocks.emit('update-available', { version: '1.2.4' })
    finishMetadata({ cancellationToken: { cancel }, downloadPromise })
    await Promise.resolve()
    expect(cancel).toHaveBeenCalledOnce()
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
    mocks.emit('update-downloaded', { version: '1.2.4' })
    mocks.autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      mocks.emit('update-downloaded', { version: '1.2.5' })
      return null
    })
    finishDownload()

    await Promise.all([oldCheck, retry])
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2)
    expect(manager.status()).toMatchObject({ state: 'downloaded', availableVersion: '1.2.5' })
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('keeps a retry canceled while the prior metadata request finishes', async () => {
    const manager = createManager()
    let finish!: () => void
    mocks.autoUpdater.checkForUpdates.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(null) }))
    const oldCheck = manager.check(true)
    manager.cancel()
    const retry = manager.check(true)
    manager.cancel()
    finish()

    await Promise.all([oldCheck, retry])
    expect(manager.status()).toMatchObject({ state: 'idle', cancelable: false })
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
  })

  it('cancels a Beta feed lookup without starting its eventual updater download', async () => {
    const manager = createManager({}, 'beta')
    let finish!: (response: Response) => void
    mocks.netFetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const check = manager.check(true)
    manager.cancel()
    finish(new Response('<feed><entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.2.6-beta.1" /></entry></feed>'))

    await expect(check).resolves.toMatchObject({ state: 'idle', availableVersion: undefined })
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(mocks.autoUpdater.setFeedURL).not.toHaveBeenCalled()
  })

  it('cancels install preflight even when a later check downloads a valid update', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    const beforeInstall = vi.fn()
    const manager = createManager({ beforeInstall })
    mocks.emit('update-downloaded', { version: '1.2.4' })
    let finish!: () => void
    mocks.autoUpdater.checkForUpdates.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(null) }))
    const installation = manager.install()
    expect(manager.status()).toMatchObject({ state: 'checking', cancelable: true })
    manager.cancel()
    mocks.autoUpdater.checkForUpdates.mockImplementationOnce(async () => {
      mocks.emit('update-downloaded', { version: '1.2.5' })
      return null
    })
    const retry = manager.check(true)
    finish()

    await expect(installation).resolves.toBe(false)
    await retry
    expect(manager.status()).toMatchObject({ state: 'downloaded', availableVersion: '1.2.5' })
    expect(beforeInstall).not.toHaveBeenCalled()
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('cancels the macOS settle wait before service shutdown or native installation', async () => {
    const beforeInstall = vi.fn()
    const installFailed = vi.fn()
    const manager = createManager({ beforeInstall, installFailed })
    mocks.emit('update-downloaded', { version: '1.2.4' })
    const installation = manager.install()
    await vi.advanceTimersByTimeAsync(100)
    expect(manager.status()).toMatchObject({ state: 'installing', cancelable: true })

    expect(manager.cancel()).toMatchObject({ state: 'idle', cancelable: false })
    await expect(installation).resolves.toBe(false)
    await vi.advanceTimersByTimeAsync(8_000)
    expect(beforeInstall).not.toHaveBeenCalled()
    expect(installFailed).not.toHaveBeenCalled()
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(manager.status().state).toBe('idle')
  })

  it('stops advertising cancellation before the irreversible native handoff', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    let manager!: AppUpdateManager
    const beforeInstall = vi.fn(() => {
      expect(manager.status()).toMatchObject({ state: 'installing', cancelable: false })
      expect(manager.cancel()).toMatchObject({ state: 'installing', cancelable: false })
    })
    manager = createManager({ beforeInstall })
    mocks.emit('update-downloaded', { version: '1.2.4' })

    await expect(manager.install()).resolves.toBe(true)
    expect(beforeInstall).toHaveBeenCalledOnce()
    expect(mocks.autoUpdater.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('suppresses overlapping checks', async () => {
    let finish: (() => void) | undefined
    mocks.autoUpdater.checkForUpdates.mockImplementation(() => new Promise(resolve => { finish = () => resolve(null) }))
    const manager = createManager()

    const first = manager.check(true)
    const second = manager.check(true)
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    finish?.()
    await Promise.all([first, second])
  })

  it('times out a stalled beta feed and allows a later check', async () => {
    mocks.netFetch.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    const manager = createManager({}, 'beta')

    const check = manager.check(true)
    await vi.advanceTimersByTimeAsync(15_000)

    await expect(check).resolves.toMatchObject({ state: 'error' })
    expect(manager.status().message).toContain('timed out')

    mocks.netFetch.mockResolvedValue(new Response(
      '<feed><entry><link href="https://github.com/ZhengyiLuo/AgentsDock/releases/tag/v1.2.6-beta.1" /></entry></feed>',
      { status: 200 }
    ))
    mocks.autoUpdater.checkForUpdates.mockResolvedValue(null)
    await manager.check(true)
    expect(mocks.netFetch).toHaveBeenCalledTimes(2)
  })

  it('keeps the beta-feed deadline active while a response body stalls', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({ cancel })
    mocks.netFetch.mockResolvedValue(new Response(body, { status: 200 }))
    const manager = createManager({}, 'beta')

    const check = manager.check(true)
    await vi.advanceTimersByTimeAsync(15_000)

    await expect(check).resolves.toMatchObject({ state: 'error' })
    expect(manager.status().message).toContain('timed out')
    expect(cancel).toHaveBeenCalledOnce()
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('replaces a ready beta with the newest beta on a later check', async () => {
    const manager = createManager({}, 'beta')
    mocks.emit('update-downloaded', { version: '1.2.4' })
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-available', { version: '1.2.6' })
      mocks.emit('update-downloaded', { version: '1.2.6' })
      return null
    })

    expect(manager.status()).toMatchObject({ state: 'downloaded', availableVersion: '1.2.4', progress: 100 })
    await manager.check(true)
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
    expect(manager.status()).toMatchObject({ state: 'downloaded', availableVersion: '1.2.6', progress: 100 })
  })

  it('preserves a ready update when its freshness check fails', async () => {
    const manager = createManager({}, 'beta')
    mocks.emit('update-downloaded', { version: '1.2.4' })
    mocks.autoUpdater.checkForUpdates.mockRejectedValue(new Error('offline'))

    await manager.check(true)

    expect(manager.status()).toMatchObject({ state: 'downloaded', availableVersion: '1.2.4', progress: 100 })
    expect(manager.status().message).toContain('still ready')
    expect(manager.status().message).toContain('offline')
  })

  it('discards a withdrawn cached update when the public feed rolls back', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    mocks.appVersion = '1.0.4'
    const manager = createManager()
    mocks.emit('update-downloaded', { version: '1.0.5' })
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-not-available', { version: '1.0.3' })
      return null
    })

    await expect(manager.install()).resolves.toBe(false)

    expect(manager.status()).toMatchObject({ state: 'not-available', availableVersion: undefined })
    expect(manager.status().message).toContain('no longer offered')
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('retains the downloaded update when the feed still confirms the same version', async () => {
    const manager = createManager()
    mocks.emit('update-downloaded', { version: '1.2.4' })
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-not-available', { version: '1.2.4' })
      return null
    })
    await expect(manager.check(true)).resolves.toMatchObject({ state: 'downloaded', availableVersion: '1.2.4' })
  })

  it('consumes a failed auto-download during a regular update check', async () => {
    const manager = createManager({}, 'beta')
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-available', { version: '1.2.6' })
      return { downloadPromise: Promise.reject(new Error('automatic download failed')) }
    })

    await expect(manager.check(false)).resolves.toMatchObject({
      state: 'error',
      availableVersion: '1.2.6'
    })
    expect(manager.status().message).toBe('Automatic update check will retry later.')
  })

  it('does not install a stale beta after its replacement download fails', async () => {
    const manager = createManager({}, 'beta')
    mocks.emit('update-downloaded', { version: '1.2.4' })
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-available', { version: '1.2.6' })
      return { downloadPromise: Promise.reject(new Error('replacement download failed')) }
    })

    await expect(manager.install()).resolves.toBe(false)

    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(manager.status()).toMatchObject({ state: 'error', availableVersion: '1.2.6' })
    expect(manager.status().message).toContain('replacement download failed')
  })

  it('revalidates, replaces, and settles a macOS update before installing once', async () => {
    const beforeInstall = vi.fn()
    const installFailed = vi.fn()
    const manager = createManager({ beforeInstall, installFailed }, 'beta')
    mocks.emit('update-downloaded', { version: '1.2.4' })
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-available', { version: '1.2.6' })
      const downloadPromise = Promise.resolve().then(() => {
        mocks.emit('update-downloaded', { version: '1.2.6' })
      })
      return { downloadPromise }
    })

    const installation = manager.install()
    await vi.advanceTimersByTimeAsync(7_999)
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    await expect(installation).resolves.toBe(true)
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledOnce()
    expect(beforeInstall).toHaveBeenCalledOnce()
    expect(mocks.autoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true)
    expect(installFailed).not.toHaveBeenCalled()
    expect(manager.status()).toMatchObject({ state: 'installing', availableVersion: '1.2.6' })
  })

  it('restores the service when restart fails synchronously', async () => {
    const beforeInstall = vi.fn()
    const installFailed = vi.fn()
    mocks.autoUpdater.quitAndInstall.mockImplementation(() => { throw new Error('restart denied') })
    const manager = createManager({ beforeInstall, installFailed })
    mocks.emit('update-downloaded', { version: '1.2.4' })

    const installation = manager.install()
    await vi.advanceTimersByTimeAsync(8_000)

    await expect(installation).resolves.toBe(false)
    expect(beforeInstall).toHaveBeenCalledOnce()
    expect(installFailed).toHaveBeenCalledOnce()
    expect(manager.status()).toMatchObject({ state: 'downloaded', availableVersion: '1.2.4' })
    expect(manager.status().message).toContain('restart denied')

    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-available', { version: '1.2.4' })
      mocks.emit('update-downloaded', { version: '1.2.4' })
      return null
    })
    await manager.check(false)
    expect(manager.status()).toMatchObject({ state: 'downloaded', availableVersion: '1.2.4' })
    expect(manager.status().message).toContain('restart denied')

    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => {
      mocks.emit('update-available', { version: '1.2.5' })
      mocks.emit('update-downloaded', { version: '1.2.5' })
      return null
    })
    await manager.check(true)
    expect(manager.status().message).toBe('AgentsDock 1.2.5 is ready to install.')
  })
})
