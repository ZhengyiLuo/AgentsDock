import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateStatus, CoordinatedServerUpdate } from '@shared/types'
import { setLocale } from '@shared/i18n'
import { UpdateInstallProgress } from './UpdateInstallProgress'
import { updateDescription } from './CoordinatedServerUpdateRow'

const sonic: CoordinatedServerUpdate = { profileId: 'sonic', name: 'Sonic', serverIdentity: 'sonic',
  targetVersion: '1.0.12-beta.9', phase: 'pending', preparationPhase: 'ready', message: 'Scheduled when idle.',
  blockerCounts: { active_runs: 1, queued_turns: 0, provider_background_tasks: 2, in_flight_server_changes: 0 } }
const status: AppUpdateStatus = { state: 'installing', currentVersion: '1.0.12-beta.8', availableVersion: '1.0.12-beta.9',
  channel: 'direct', track: 'beta', serverUpdates: [sonic, { ...sonic, profileId: 'air', name: 'AIR',
    phase: 'offline', message: 'Offline.' }] }
afterEach(() => { cleanup(); setLocale('en'); Reflect.deleteProperty(window, 'agentsDock') })

describe('update progress without a blocking overlay', () => {
  it('confirms waiting servers from the notice and never restarts on cancellation', async () => {
    const finishServerUpdate = vi.fn().mockResolvedValue(status)
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: {
      updates: { finishServerUpdate, status: vi.fn().mockResolvedValue(status) }
    } })
    render(<UpdateInstallProgress status={{ ...status, serverUpdates: [{ ...sonic, updateRequested: true }, status.serverUpdates![1]] }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Force update now' }))
    expect(within(screen.getByRole('dialog')).getByText('Sonic')).toBeVisible()
    expect(within(screen.getByRole('dialog')).queryByText('AIR')).not.toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    expect(finishServerUpdate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Force update now' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Force update now' }))
    await waitFor(() => expect(finishServerUpdate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      profileId: 'sonic', serverIdentity: 'sonic', targetVersion: sonic.targetVersion, confirmed: true, force: true
    })))
    const result = within(screen.getByRole('dialog'))
    expect(await result.findByText(/Waiting for 1 running chat/)).toBeVisible()
    fireEvent.click(result.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    Reflect.deleteProperty(window, 'agentsDock')
  })

  it('names the servers and actual reasons, allows chat input, and stays dismissed across progress events', () => {
    const view = render(<><input aria-label="Chat message" /><UpdateInstallProgress status={status} /></>)
    expect(screen.getByText('Sonic')).toBeVisible()
    expect(screen.getByText('AIR')).toBeVisible()
    expect(screen.getByText('Update prepared. Waiting for 1 running chat, 2 background tasks to finish.')).toBeVisible()
    expect(screen.getByText('Cannot connect to AIR. Reconnect, then retry its update.')).toBeVisible()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep working' } })
    expect(screen.getByRole('textbox')).toHaveValue('Keep working')
    fireEvent.click(screen.getByRole('button', { name: 'Hide update progress' }))
    view.rerender(<><input aria-label="Chat message" /><UpdateInstallProgress status={{ ...status,
      serverUpdates: [{ ...sonic, phase: 'current', message: 'Server is up to date.' }] }} /></>)
    expect(screen.queryByText('Sonic')).not.toBeInTheDocument()
    expect(screen.getByRole('textbox')).toHaveValue('Keep working')
  })
  it('supports keyboard dismissal and shows a new notice for a later attempt', () => {
    const view = render(<UpdateInstallProgress status={status} />)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Hide update progress' }), { key: 'Escape' })
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    view.unmount()
    render(<UpdateInstallProgress status={status} />)
    expect(screen.getByRole('button', { name: 'Hide update progress' })).toBeVisible()
  })
  it('preserves concrete server messages while preparing, when counts are unknown, or after failure', () => {
    for (const change of [{ blockerCounts: undefined }, { preparationPhase: 'staging' as const },
      { phase: 'failed' as const }, { blockerCounts: { active_runs: 0, queued_turns: 0, provider_background_tasks: 0, in_flight_server_changes: 0 } }]) {
      expect(updateDescription({ ...sonic, ...change, message: 'Specific server explanation.' })).toBe('Specific server explanation.')
    }
  })
  it('includes queued work and server changes and localizes the explanation', () => {
    const server = { ...sonic, blockerCounts: { active_runs: 2, queued_turns: 1, provider_background_tasks: 1, in_flight_server_changes: 1 } }
    expect(updateDescription(server)).toBe('Update prepared. Waiting for 2 running chats, 1 queued turn, 1 background task, 1 server change to finish.')
    setLocale('zh-CN')
    expect(updateDescription(server)).toContain('2 个运行中的对话')
    render(<UpdateInstallProgress status={status} />)
    expect(screen.getByRole('button', { name: '隐藏更新进度' })).toBeVisible()
  })
})
