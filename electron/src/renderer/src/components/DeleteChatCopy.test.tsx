import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setLocale } from '@shared/i18n'
import { useAppStore } from '../store/app-store'
import { ConfirmDeleteDialog } from './Dialogs'

const original = useAppStore.getState()
afterEach(() => { cleanup(); setLocale('en'); useAppStore.setState(original) })

it.each([
  { locale: 'en' as const, title: 'Delete from AgentsDock?', button: 'Delete from AgentsDock', cancel: 'Cancel',
    description: '“Example” will be deleted from AgentsDock. Its history in the original agent will be kept.' },
  { locale: 'zh-CN' as const, title: '从 AgentsDock 删除？', button: '从 AgentsDock 删除', cancel: '取消',
    description: '“Example”将从 AgentsDock 删除，原始 Agent 中的会话历史会保留。' }
])('states the deletion scope and retained native history in $locale', async ({ locale, title, button, cancel, description }) => {
  setLocale(locale)
  const remove = vi.fn().mockResolvedValue(true)
  useAppStore.setState({ deleteSession: remove })
  render(<ConfirmDeleteDialog />)
  const open = () => act(() => window.dispatchEvent(new CustomEvent('agentsdock:confirm-delete', {
    detail: { id: 'copy-test', title: 'Example', backend: 'codex' }
  })))
  open()
  expect(screen.getByRole('dialog', { name: title })).toHaveAccessibleDescription(description)
  fireEvent.click(screen.getByRole('button', { name: cancel }))
  expect(remove).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  open()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: button })))
  expect(remove).toHaveBeenCalledExactlyOnceWith('copy-test')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it.each([
  ['codex', 'Codex', 'Delete from AgentsDock and Codex', null],
  ['claude', 'Claude', 'Delete from AgentsDock and Claude', null],
  ['claude', 'Codex and Claude', 'Delete chat and provider history', 'previous-codex-thread']
] as const)('opts in to deleting provider history for %s (%s), including retry and consent reset', async (backend, provider, confirm, codexThreadId) => {
  const scope = { profileId: 'server', profileGeneration: 2, serverIdentity: null }
  const remove = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
  useAppStore.setState({ activeProfileId: scope.profileId, profileGeneration: scope.profileGeneration,
    health: { ok: true, capabilities: { provider_history_delete: { backends: ['claude', 'codex'] } } },
    deleteSession: remove, error: 'Provider history could not be deleted.' })
  render(<ConfirmDeleteDialog />)
  const open = () => act(() => window.dispatchEvent(new CustomEvent('agentsdock:confirm-delete', {
    detail: { id: 'chat', title: 'Example', backend, codex_thread_id: codexThreadId }
  })))
  open()
  const choice = screen.getByRole('checkbox', { name: `Also delete from ${provider}` })
  expect(choice).not.toBeChecked()
  expect(screen.getByRole('button', { name: 'Delete from AgentsDock' })).toBeVisible()
  fireEvent.click(choice)
  expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/every provider used by this chat, including its saved side chats and subagent threads/)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(remove).not.toHaveBeenCalled()
  open()
  expect(screen.getByRole('checkbox')).not.toBeChecked()
  fireEvent.click(screen.getByRole('checkbox'))
  await act(async () => fireEvent.click(screen.getByRole('button', { name: confirm })))
  expect(screen.getByRole('alert')).toHaveTextContent('Provider history could not be deleted.')
  expect(screen.getByRole('checkbox')).toBeChecked()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: confirm })))
  expect(remove.mock.calls).toEqual([['chat', scope], ['chat', scope]])
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  open()
  expect(screen.getByRole('checkbox')).not.toBeChecked()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Delete from AgentsDock' })))
  expect(remove).toHaveBeenLastCalledWith('chat')
})

it.each([
  ['codex', true, true], ['claude', true, true], ['gemini', true, false], ['codex', false, false]
] as const)('explains server availability for %s when health is loaded (%s)', (backend, loaded, showHint) => {
  useAppStore.setState({ activeProfileId: 'server', health: loaded ? { ok: true } : null })
  render(<ConfirmDeleteDialog />)
  act(() => window.dispatchEvent(new CustomEvent('agentsdock:confirm-delete', { detail: { id: 'chat', title: 'Example', backend } })))
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  expect(Boolean(screen.queryByText(/Update AgentsServer to also delete history/))).toBe(showHint)
})

it('warns about stopping work in both deletion scopes only while the chat is running', () => {
  useAppStore.setState({ activeProfileId: 'server', activeSessionIds: new Set(['chat']),
    health: { ok: true, capabilities: { provider_history_delete: { backends: ['codex'] } } } })
  render(<ConfirmDeleteDialog />)
  act(() => window.dispatchEvent(new CustomEvent('agentsdock:confirm-delete', { detail: { id: 'chat', title: 'Example', backend: 'codex' } })))
  expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/Deleting this chat stops its running work/)
  fireEvent.click(screen.getByRole('checkbox'))
  expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/Deleting this chat stops its running work/)
  act(() => useAppStore.setState({ activeSessionIds: new Set() }))
  expect(screen.getByRole('dialog')).not.toHaveAccessibleDescription(/stops its running work/)
})

it('drops an earlier profile’s provider-delete confirmation when switching servers', () => {
  const remove = vi.fn()
  useAppStore.setState({ activeProfileId: 'first', profileGeneration: 1, deleteSession: remove,
    health: { ok: true, capabilities: { provider_history_delete: { backends: ['codex'] } } } })
  render(<ConfirmDeleteDialog />)
  act(() => window.dispatchEvent(new CustomEvent('agentsdock:confirm-delete', { detail: { id: 'chat', title: 'Example', backend: 'codex' } })))
  fireEvent.click(screen.getByRole('checkbox'))
  act(() => useAppStore.setState({ activeProfileId: 'second', profileGeneration: 2 }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(remove).not.toHaveBeenCalled()
})

it('leaves a newly opened chat confirmation alone when a dismissed deletion finishes', async () => {
  let resolve!: (ok: boolean) => void
  const remove = vi.fn().mockReturnValue(new Promise<boolean>(done => { resolve = done }))
  useAppStore.setState({ activeProfileId: 'server', deleteSession: remove })
  render(<ConfirmDeleteDialog />)
  const open = (id: string) => act(() => window.dispatchEvent(new CustomEvent('agentsdock:confirm-delete', {
    detail: { id, title: id, backend: 'claude' }
  })))
  open('First')
  fireEvent.click(screen.getByRole('button', { name: 'Delete from AgentsDock' }))
  expect(screen.getByRole('button', { name: 'Deleting…' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  open('Second')
  await act(async () => resolve(true))
  expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/Second/)
  expect(remove).toHaveBeenCalledExactlyOnceWith('First')
})
