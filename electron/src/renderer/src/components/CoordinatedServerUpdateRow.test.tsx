import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateStatus, CoordinatedServerUpdate } from '@shared/types'
import { setLocale, t } from '@shared/i18n'
import { useAppStore } from '../store/app-store'
import { AppSettingsDialog, FinishServerUpdatesDialog } from './Dialogs'

const failed: CoordinatedServerUpdate = {
  profileId: 'remote-server', name: 'Studio', serverIdentity: 'identity-studio',
  targetVersion: '1.0.5', phase: 'blocked', paused: true,
  message: 'HTTP 503: the previous server update could not be safely finalized'
}

function show(update: CoordinatedServerUpdate, retryResult?: Promise<AppUpdateStatus>, state: AppUpdateStatus['state'] = 'not-available') {
  const status: AppUpdateStatus = { state, channel: 'direct', track: 'stable',
    currentVersion: '1.0.5', serverUpdates: [update] }
  let current = status
  const retryServers = vi.fn(async () => {
    current = await (retryResult ?? Promise.resolve({ ...status,
      serverUpdates: [{ ...update, phase: 'current' as const, paused: false, message: 'Up to date' }] }))
    return current
  })
  const finishServerUpdate = vi.fn(async () => {
    current = await (retryResult ?? Promise.resolve({ ...status,
      serverUpdates: [{ ...update, phase: 'current' as const, updateRequested: false, message: 'Up to date' }] }))
    return current
  })
  Object.defineProperty(window, 'agentsDock', { configurable: true, value: {
    updates: { status: vi.fn(() => Promise.resolve(current)), check: vi.fn().mockResolvedValue(status), retryServers, finishServerUpdate },
    events: { on: vi.fn().mockReturnValue(() => undefined) }
  } })
  useAppStore.setState(state => ({ profiles: [], activeProfileId: 'another-server', health: null, error: null,
    modals: { ...state.modals, appSettings: true, settings: false } }))
  render(<AppSettingsDialog />)
  fireEvent.click(screen.getByRole('button', { name: t('settings.updates') }))
  return { retryServers, finishServerUpdate }
}

afterEach(() => { cleanup(); setLocale('en'); window.localStorage.clear(); Reflect.deleteProperty(window, 'agentsDock') })

describe('paired server recovery in Settings', () => {
  it('keeps force update available while installation waits for servers', async () => {
    const { finishServerUpdate } = show({ ...failed, phase: 'pending', paused: false }, undefined, 'installing')
    fireEvent.click(await screen.findByRole('button', { name: 'Update servers' }))
    fireEvent.click(screen.getByRole('button', { name: 'Force update now' }))
    await waitFor(() => expect(finishServerUpdate).toHaveBeenCalledWith(expect.objectContaining({force: true, confirmed: true})))
  })

  it('offers Update servers even when the app is current, and cancel never interrupts work', async () => {
    const { finishServerUpdate, retryServers } = show({ ...failed, phase: 'pending', paused: false })
    fireEvent.click(await screen.findByRole('button', { name: 'Update servers' }))
    expect(screen.getByText(/Some work may need to be restarted manually/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(finishServerUpdate).not.toHaveBeenCalled()
    expect(retryServers).not.toHaveBeenCalled()
  })
  it('confirms the displayed server, signed target and old reservation without switching the active server', async () => {
    const update = { ...failed, phase: 'pending' as const, paused: false,
      scheduleId: 'old-schedule', operationTargetVersion: '1.0.4', serverInstanceId: 'boot-studio' }
    const { finishServerUpdate, retryServers } = show(update)
    fireEvent.click(await screen.findByRole('button', { name: 'Update servers' }))
    expect(screen.getByText(/Replace the pending 1.0.4 update/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Force update now' }))
    await waitFor(() => expect(finishServerUpdate).toHaveBeenCalledExactlyOnceWith({
      profileId: update.profileId, serverIdentity: update.serverIdentity, targetVersion: update.targetVersion,
      confirmed: true, force: true, scheduleId: update.scheduleId, operationTargetVersion: update.operationTargetVersion, serverInstanceId: update.serverInstanceId
    }))
    expect(retryServers).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeProfileId).toBe('another-server')
  })
  it('shows per-server outcomes after partial success and closes without resubmitting accepted work', async () => {
    const sonic = { ...failed, name: 'Sonic', phase: 'pending' as const, paused: false }
    const studio = { ...sonic, profileId: 'studio', serverIdentity: 'studio', name: 'Studio' }
    const finishServerUpdate = vi.fn(async ({ profileId }: { profileId: string }) => {
      if (profileId === sonic.profileId) return { serverUpdates: [{ ...sonic, phase: 'failed', message: 'Reservation expired.' }] }
      return { serverUpdates: [{ ...studio, phase: 'updating', message: 'Restart accepted.' }] }
    })
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { updates: { finishServerUpdate } } })
    const close = vi.fn()
    render(<FinishServerUpdatesDialog servers={[sonic, studio]} onClose={close} />)
    // Confirmed server identities do not depend on which profile currently has focus.
    act(() => useAppStore.setState({ switchingProfileId: 'unrelated' }))
    try {
      const dialog = within(screen.getByRole('dialog'))
      const force = dialog.getByRole('button', { name: 'Force update now' })
      expect(force.closest('[inert]')).toBeNull()
      fireEvent.click(force)
      expect(await dialog.findByText('Reservation expired.')).toBeVisible()
      expect(dialog.getByText('Restart accepted.')).toBeVisible()
      expect(close).not.toHaveBeenCalled()
      expect(dialog.queryByRole('button', { name: 'Force update now' })).not.toBeInTheDocument()
      fireEvent.click(dialog.getByRole('button', { name: 'Done' }))
      expect(close).toHaveBeenCalledOnce()
      expect(finishServerUpdate).toHaveBeenCalledTimes(2)
    } finally { act(() => useAppStore.setState({ switchingProfileId: null })) }
  })

  it('prevents duplicate confirmation while the real operation is pending', async () => {
    let resolve!: (status: AppUpdateStatus) => void
    const result = new Promise<AppUpdateStatus>(done => { resolve = done })
    const { finishServerUpdate } = show({ ...failed, phase: 'pending', paused: false }, result)
    fireEvent.click(await screen.findByRole('button', { name: 'Update servers' }))
    const confirm = screen.getByRole('button', { name: 'Force update now' })
    fireEvent.click(confirm); fireEvent.click(confirm)
    expect(finishServerUpdate).toHaveBeenCalledOnce()
    expect(confirm).toBeDisabled()
    await act(async () => resolve({ state: 'not-available', channel: 'direct', track: 'stable', currentVersion: '1.0.5', serverUpdates: [] }))
    expect(screen.queryByRole('button', { name: 'Force update now' })).not.toBeInTheDocument()
  })
  it('localizes the legacy idle explanation and update confirmation', async () => {
    setLocale('zh-CN')
    show({ ...failed, phase: 'pending', paused: false, continuationAvailable: false, operationTargetVersion: failed.targetVersion })
    expect(await screen.findByText('更新已预约。此旧版服务端将在当前任务结束后更新，无法自动恢复被中断的任务。')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '更新服务端' }))
    expect(screen.getByRole('button', { name: '立即强制更新' })).toBeEnabled()
  })
  it.each(['failed', 'blocked', 'offline'] as const)('retries an unpaused %s row from the product update action', async phase => {
    const { retryServers } = show({ ...failed, phase, paused: false })
    const retry = await screen.findByRole('button', { name: 'Retry AgentsDock update' })
    expect(screen.queryByText(/npx @agentsdock\/server/)).not.toBeInTheDocument()
    expect(screen.queryByText('Advanced server recovery')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry server update' })).not.toBeInTheDocument()
    fireEvent.click(retry)
    await waitFor(() => expect(retry).not.toBeInTheDocument())
    expect(retryServers).toHaveBeenCalledExactlyOnceWith('remote-server')
  })

  it('keeps a retry in flight singular and usable after a failed request', async () => {
    let reject!: (error: Error) => void
    const pending = new Promise<AppUpdateStatus>((_, fail) => { reject = fail })
    const { retryServers } = show(failed, pending)
    const retry = await screen.findByRole('button', { name: 'Retry AgentsDock update' })
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(retryServers).toHaveBeenCalledTimes(1)
    expect(retry).toBeDisabled()
    await act(async () => reject(new Error('Connection lost')))
    expect(retry).toBeEnabled()
    expect(useAppStore.getState().error).toBe('Studio: Connection lost')
  })

  it('retries two incomplete servers from one action without submitting either twice', async () => {
    const second = { ...failed, profileId: 'remote-two', name: 'Laptop', serverIdentity: 'identity-laptop' }
    const status: AppUpdateStatus = { state: 'not-available', channel: 'direct', track: 'stable',
      currentVersion: '1.0.5', serverUpdates: [failed, second] }
    let current = status
    const retryServers = vi.fn(async (profileId: string) => {
      current = { ...current, serverUpdates: current.serverUpdates?.map(server => server.profileId === profileId
        ? { ...server, phase: 'current', paused: false, message: 'Up to date' } : server) }
      return current
    })
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: {
      updates: { status: vi.fn(() => Promise.resolve(current)), retryServers },
      events: { on: vi.fn().mockReturnValue(() => undefined) }
    } })
    useAppStore.setState(state => ({ profiles: [], activeProfileId: null, health: null, error: null,
      modals: { ...state.modals, appSettings: true, settings: false } }))
    render(<AppSettingsDialog />)
    fireEvent.click(screen.getByRole('button', { name: 'Updates' }))
    const retry = await screen.findByRole('button', { name: 'Retry AgentsDock update' })
    fireEvent.click(retry)
    fireEvent.click(retry)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry AgentsDock update' })).not.toBeInTheDocument())
    expect(retryServers.mock.calls.map(call => call[0])).toEqual(['remote-server', 'remote-two'])
  })

  it.each([
    'HTTP Error 429',
    'signed release check failed: HTTP Error 429: Too Many Requests',
    'GitHub temporarily limited update requests. Your server is still running.'
  ])('explains a release-service rate limit and keeps its original error in optional details: %s', async raw => {
    show({ ...failed, message: raw })
    expect(await screen.findByText('GitHub is limiting update requests. Try again shortly.')).toBeVisible()
    expect(screen.getByText(raw)).not.toBeVisible()
    fireEvent.click(screen.getByText('Error details'))
    expect(screen.getByText(raw)).toBeVisible()
  })

  it('localizes recovery and error details in Chinese', async () => {
    setLocale('zh-CN')
    show(failed)
    expect(await screen.findByText('Studio 上的上一次更新未完成，请重试以恢复。')).toBeVisible()
    expect(screen.getByRole('button', { name: '重试 AgentsDock 更新' })).toBeEnabled()
    expect(screen.getByText('错误详情')).toBeVisible()
  })

  it.each([
    ['Authentication denied', 'Reconnect to Studio and sign in again to update it.'],
    ["ENOSPC: no space left on device, open '/private/server/update.tgz'", "The server's disk is full. Free up space, then retry."],
    ["EACCES: permission denied, open '/private/server/update.tgz'", 'The server cannot access its update files. Check their permissions, then retry.'],
    ['Server update channel differs from this app release. Its channel was preserved.', 'This older server rejected a switch between Stable and Beta releases. The app can still update. Retry this server afterward.'],
    ['The signed server release descriptor is invalid. Download the application release again.', 'The app’s server update files could not be verified. Download AgentsDock again, then retry.'],
    ['Paired server release signature is invalid.', 'The app’s server update files could not be verified. Download AgentsDock again, then retry.']
  ])('shows a concrete explanation for %s', async (raw, explanation) => {
    show({ ...failed, message: raw })
    expect(await screen.findByText(explanation)).toBeVisible()
    expect(screen.getByText(raw)).not.toBeVisible()
  })

  it('keeps an already readable installation failure visible', async () => {
    const message = 'The package download stopped after the connection was lost. Retry the server update.'
    show({ ...failed, message })
    expect(await screen.findByText(message)).toBeVisible()
    expect(screen.queryByText('Error details')).not.toBeInTheDocument()
  })

  it('preserves a server-reported retry delay instead of replacing it with a vague wait', async () => {
    const message = 'GitHub temporarily limited update requests. Try again in 2349 seconds. Your server is still running.'
    show({ ...failed, message })
    expect(await screen.findByText(message)).toBeVisible()
    expect(screen.queryByText('Error details')).not.toBeInTheDocument()
  })

  it('names the offline server in its reconnect instruction', async () => {
    show({ ...failed, phase: 'offline', message: 'connect ECONNREFUSED 127.0.0.1' })
    expect(await screen.findByText('Cannot connect to Studio. Reconnect, then retry its update.')).toBeVisible()
  })

  it.each(['checking', 'pending', 'updating', 'current'] as const)('does not offer competing recovery controls during %s', async phase => {
    show({ ...failed, phase, paused: false, message: 'Working normally' })
    await screen.findByText(t(`coordinatedUpdate.${phase}`))
    expect(screen.queryByRole('button', { name: 'Retry AgentsDock update' })).not.toBeInTheDocument()
    expect(screen.queryByText('Error details')).not.toBeInTheDocument()
  })
})
