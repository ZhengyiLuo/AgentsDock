import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocale } from '@shared/i18n'
import type { SyncedSideChat } from '@shared/side-questions'
import { SideChatController } from '../lib/side-chat'
import { useAppStore } from '../store/app-store'
import { SideChatPopover } from './SideChatPopover'

const scope = { profileId: 'a', profileGeneration: 7, serverIdentity: 'server-a' }
const session = { id: 'parent', title: 'Research', backend: 'codex' as const }
function chat(id: string, question?: string): SyncedSideChat {
  return { session_id: session.id, side_chat_id: id, conversation_id: id, revision: question ? 1 : 0, last_request_id: question ? id : null,
    exchanges: question ? [{ request_id: id, question, status: 'completed', answer: `Answer for ${question}`, created_at: 'now', updated_at: 'now' }] : [] }
}
beforeEach(() => {
  localStorage.clear()
  setLocale('en')
  useAppStore.setState({ activeProfileId: 'a', profileGeneration: 7, switchingProfileId: null, connected: true,
    syncBySession: {}, syncSessionId: null, syncStatus: 'idle', runtimeCatalog: null,
    profiles: [{ id: 'a', name: 'A', serverUrl: 'http://server-a', serverIdentity: 'server-a', hasAccessToken: true,
      connectionState: 'online', serverSetupComplete: true, cachedUnreadCount: 0 }],
    health: { ok: true, capabilities: { side_questions: { available: true, version: 2, native_context: true, sync: true, multiple: true, delete_conversation: true, max_question_chars: 8000, backends: ['codex', 'claude'] } } } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('multiple side-chat tabs', () => {
  it('resizes from the corner, clamps to the window, and restores size after reopening', async () => {
    const api = { list: vi.fn().mockResolvedValue({ session_id: session.id, side_chats: [chat('original')] }) }
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { sideQuestions: api, events: { on: () => () => undefined } } })
    const controller = new SideChatController()
    const view = render(<SideChatPopover session={session} scope={scope} controller={controller} open focusVersion={0} onOpenChange={() => undefined} />)
    await screen.findByRole('tab', { name: 'Chat 1' })
    const handle = screen.getByRole('button', { name: /Resize side chat/ })
    const popup = handle.closest('.side-chat-popover') as HTMLElement
    vi.spyOn(popup, 'getBoundingClientRect').mockReturnValue({ width: 400, height: 300 } as DOMRect)
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 500, clientY: 300 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 300, clientY: 100 })
    fireEvent.pointerUp(handle, { pointerId: 1 })
    expect(popup.style.width).toBe('600px')
    expect(popup.style.height).toBe('500px')
    view.unmount()
    render(<SideChatPopover session={session} scope={scope} controller={controller} open focusVersion={0} onOpenChange={() => undefined} />)
    const reopened = screen.getByRole('button', { name: /Resize side chat/ }).closest('.side-chat-popover') as HTMLElement
    expect(reopened.style.width).toBe('600px')
    expect(reopened.style.height).toBe('500px')
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(400)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(350)
    fireEvent(window, new Event('resize'))
    expect(reopened.style.width).toBe('376px')
    expect(reopened.style.height).toBe('326px')
    expect(api.list).toHaveBeenCalledTimes(2)
  })

  it('shows Clear as unavailable until the selected server history has loaded', async () => {
    let resolve!: (value: unknown) => void
    const api = { list: vi.fn().mockReturnValue(new Promise(done => { resolve = done })), read: vi.fn() }
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { sideQuestions: api, events: { on: () => () => undefined } } })
    render(<SideChatPopover session={session} scope={scope} controller={new SideChatController()} open focusVersion={0} onOpenChange={() => undefined} />)
    expect(screen.getByRole('button', { name: 'Clear side chat' })).toBeDisabled()
    await act(async () => { resolve({ session_id: session.id, side_chats: [chat('original')] }) })
    expect(screen.getByRole('button', { name: 'Clear side chat' })).toBeEnabled()
  })

  it('clears history from the composer and deletes the open tab separately', async () => {
    const first = chat('first', 'Keep this')
    const middle = chat('middle', 'Clear this')
    const last = chat('last', 'Still here')
    const cleared = { ...chat('cleared-middle'), revision: 2, conversation_id: middle.conversation_id }
    const api = {
      list: vi.fn().mockResolvedValue({ session_id: session.id, side_chats: [first, middle, last] }),
      clear: vi.fn().mockResolvedValue(cleared),
      remove: vi.fn().mockResolvedValue({ session_id: session.id, side_chats: [first, last] })
    }
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { sideQuestions: api, events: { on: () => () => undefined } } })
    render(<SideChatPopover session={session} scope={scope} controller={new SideChatController()} open focusVersion={0} onOpenChange={() => undefined} />)
    fireEvent.click(await screen.findByRole('tab', { name: 'Chat 2' }))
    const send = screen.getByRole('button', { name: 'Send side message' })
    const clear = within(send.parentElement!).getByRole('button', { name: 'Clear side chat' })
    expect(clear).toHaveTextContent('Clear')
    fireEvent.click(clear)
    await waitFor(() => expect(screen.queryByText('Clear this')).not.toBeInTheDocument())
    expect(api.clear).toHaveBeenCalledWith(scope, session.id, 'middle')
    expect(screen.getAllByRole('tab')).toHaveLength(3)
    expect(screen.getByRole('tab', { name: 'Chat 2' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Delete Chat 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.remove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Delete Chat 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await screen.findByText('Answer for Still here')
    expect(api.remove).toHaveBeenCalledWith(scope, session.id, 'cleared-middle')
    expect(screen.getAllByRole('tab')).toHaveLength(2)
    fireEvent.click(screen.getByRole('tab', { name: 'Chat 1' }))
    expect(screen.getByText('Answer for Keep this')).toBeVisible()
  })

  it.each([
    ['codex', true, 'Delete Chat 1 from AgentsDock and Codex, including its Codex subagents?'],
    ['codex', false, 'Remove Chat 1 from AgentsDock? This server keeps its Codex history.'],
    ['claude', true, 'Delete Chat 1 and its history?']
  ] as const)('shows the deletion scope for %s with native deletion %s', async (backend, native, prompt) => {
    const health = useAppStore.getState().health!
    useAppStore.setState({ health: { ...health, capabilities: { ...health.capabilities, side_questions: {
      ...health.capabilities!.side_questions!, delete_codex_thread: native } } } })
    const api = { list: vi.fn().mockResolvedValue({ session_id: session.id, side_chats: [chat('first', 'Scope test')] }) }
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { sideQuestions: api, events: { on: () => () => undefined } } })
    render(<SideChatPopover session={{ ...session, backend }} scope={scope} controller={new SideChatController()} open focusVersion={0} onOpenChange={() => undefined} />)
    await screen.findByText('Answer for Scope test')
    fireEvent.click(screen.getByRole('button', { name: 'Delete Chat 1' }))
    expect(screen.getByText(prompt)).toBeVisible()
  })

  it.each([
    ['codex', 'local', false], ['codex', 'provider', false], ['claude', 'provider', false], ['codex', 'provider', true]
  ] as const)('offers scoped deletion on a %s parent (%s, fork opening %s)', async (backend, mode, opening) => {
    const health = useAppStore.getState().health!
    useAppStore.setState({ health: { ...health, capabilities: { ...health.capabilities, side_questions: {
      ...health.capabilities!.side_questions!, delete_codex_thread: true, delete_scope: true } } } })
    const keeper = chat('other', 'Still here')
    const target = chat('first', 'Scope test')
    if (opening) target.exchanges[0].status = 'running'
    else target.has_codex_forks = true
    const api = {
      list: vi.fn().mockResolvedValue({ session_id: session.id, side_chats: [target, keeper] }),
      remove: vi.fn().mockResolvedValue({ session_id: session.id, side_chats: [keeper] })
    }
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { sideQuestions: api, events: { on: () => () => undefined } } })
    render(<SideChatPopover session={{ ...session, backend }} scope={scope} controller={new SideChatController()} open focusVersion={0} onOpenChange={() => undefined} />)
    await screen.findByRole('tab', { name: 'Chat 2' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete Chat 1' }))
    const choice = screen.getByRole('checkbox', { name: 'Also delete from Codex' })
    expect(choice).not.toBeChecked()
    if (mode === 'provider') {
      fireEvent.click(choice)
      expect(screen.getByText(/including its Codex subagents/)).toBeVisible()
    }
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await screen.findByText('Answer for Still here')
    expect(api.remove).toHaveBeenCalledExactlyOnceWith(scope, session.id, 'first', mode)
  })

  it.each(['codex', 'claude'] as const)('keeps deletion local for a %s parent when the selected tab has no fork', async backend => {
    const health = useAppStore.getState().health!
    useAppStore.setState({ health: { ...health, capabilities: { ...health.capabilities, side_questions: {
      ...health.capabilities!.side_questions!, delete_codex_thread: true, delete_scope: true } } } })
    const tab = backend === 'claude' ? chat('first', 'Claude-only') : chat('first')
    const keeper = { ...chat('other', 'Still here'), has_codex_forks: true }
    const api = {
      list: vi.fn().mockResolvedValue({ session_id: session.id, side_chats: [tab, keeper] }),
      remove: vi.fn().mockResolvedValue({ session_id: session.id, side_chats: [keeper] })
    }
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { sideQuestions: api, events: { on: () => () => undefined } } })
    render(<SideChatPopover session={{ ...session, backend }} scope={scope} controller={new SideChatController()} open focusVersion={0} onOpenChange={() => undefined} />)
    await screen.findByRole('tab', { name: 'Chat 2' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete Chat 1' }))
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.getByText('Remove Chat 1 from AgentsDock?')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await screen.findByText('Answer for Still here')
    expect(api.remove).toHaveBeenCalledExactlyOnceWith(scope, session.id, 'first', 'local')
  })

  it('keeps the selected tab after an unconfirmed provider delete and retries the same tab', async () => {
    const health = useAppStore.getState().health!
    useAppStore.setState({ health: { ...health, capabilities: { ...health.capabilities, side_questions: {
      ...health.capabilities!.side_questions!, delete_codex_thread: true } } } })
    const survivor = chat('sibling', 'Keep sibling')
    const api = {
      list: vi.fn().mockResolvedValue({ session_id: session.id, side_chats: [chat('first', 'Keep until deleted'), survivor] }),
      remove: vi.fn().mockRejectedValueOnce(new Error('side_question_http_502: Could not confirm native deletion'))
        .mockResolvedValueOnce({ session_id: session.id, side_chats: [survivor] }),
    }
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { sideQuestions: api, events: { on: () => () => undefined } } })
    render(<SideChatPopover session={session} scope={scope} controller={new SideChatController()} open focusVersion={0} onOpenChange={() => undefined} />)
    await screen.findByText('Answer for Keep until deleted')
    fireEvent.click(screen.getByRole('button', { name: 'Delete Chat 1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Codex didn’t confirm deletion')
    expect(screen.getByText('Answer for Keep until deleted')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await screen.findByText('Answer for Keep sibling')
    expect(api.remove.mock.calls).toEqual([[scope, session.id, 'first'], [scope, session.id, 'first']])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('explains deletion on older servers and leaves Clear available', async () => {
    const api = { list: vi.fn().mockResolvedValue({ session_id: session.id, side_chats: [chat('first', 'Keep this')] }), clear: vi.fn(), remove: vi.fn() }
    const health = useAppStore.getState().health!
    useAppStore.setState({ health: { ...health, capabilities: { ...health.capabilities, side_questions: {
      ...health.capabilities!.side_questions!, delete_conversation: false } } } })
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { sideQuestions: api, events: { on: () => () => undefined } } })
    render(<SideChatPopover session={session} scope={scope} controller={new SideChatController()} open focusVersion={0} onOpenChange={() => undefined} />)
    await screen.findByText('Answer for Keep this')
    fireEvent.click(screen.getByRole('button', { name: 'Delete Chat 1' }))
    expect(screen.getByText(/Update AgentsServer to delete side chats/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Clear side chat' })).toBeEnabled()
    expect(api.remove).not.toHaveBeenCalled()
    expect(api.clear).not.toHaveBeenCalled()
  })

  it.each(['codex', 'claude'] as const)('creates a %s tab without erasing the original history and restores drafts on selection', async backend => {
    const api = { list: vi.fn().mockResolvedValue({ session_id: session.id, side_chats: [chat('original', 'Original question')] }),
      create: vi.fn().mockImplementation((_scope, _sessionId, id) => Promise.resolve(chat(id))), read: vi.fn(),
      clear: vi.fn(), close: vi.fn(), ask: vi.fn(), cancel: vi.fn() }
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { sideQuestions: api, native: { openExternal: vi.fn() }, events: { on: () => () => undefined } } })
    const controller = new SideChatController()
    render(<SideChatPopover session={{ ...session, backend }} scope={scope} controller={controller} open focusVersion={0} onOpenChange={() => undefined} />)
    await screen.findByText('Answer for Original question')
    const input = screen.getByRole('textbox', { name: 'Side message' })
    fireEvent.change(input, { target: { value: 'Original draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'New side chat' }))
    const second = await screen.findByRole('tab', { name: 'Chat 2' })
    expect(second).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveValue('')
    fireEvent.change(input, { target: { value: 'Second draft' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Chat 1' }))
    expect(input).toHaveValue('Original draft')
    expect(screen.getByText('Answer for Original question')).toBeVisible()
    fireEvent.click(second)
    expect(input).toHaveValue('Second draft')
    expect(screen.queryByText('Answer for Original question')).not.toBeInTheDocument()
    expect(api.clear).not.toHaveBeenCalled()
    expect(api.close).not.toHaveBeenCalled()
    // Tab keyboard navigation keeps a single tab stop and does not submit anything.
    fireEvent.keyDown(second, { key: 'Home' })
    expect(screen.getByRole('tab', { name: 'Chat 1' })).toHaveFocus()
    expect(screen.getByRole('tab', { name: 'Chat 1' })).toHaveAttribute('tabindex', '0')
    expect(second).toHaveAttribute('tabindex', '-1')
  })

  it('shows independent running activity and keeps the selected tab while the other finishes', async () => {
    const original = chat('original')
    original.revision = 1
    original.exchanges = [{ request_id: 'running', question: 'Background question', status: 'running',
      activity: [{ id: 'thinking', kind: 'reasoning', text: 'Background reasoning', status: 'running' }], created_at: 'now', updated_at: 'now' }]
    const api = { list: vi.fn().mockResolvedValue({ session_id: session.id, side_chats: [original, chat('second')] }), read: vi.fn(), ask: vi.fn(), cancel: vi.fn() }
    Object.defineProperty(window, 'agentsDock', { configurable: true, value: { sideQuestions: api, native: { openExternal: vi.fn() }, events: { on: () => () => undefined } } })
    const controller = new SideChatController()
    render(<SideChatPopover session={session} scope={scope} controller={controller} open focusVersion={0} onOpenChange={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Activity details' }))
    expect(screen.getByText('Background reasoning')).toBeVisible()
    expect(screen.getByLabelText('Working')).toBeVisible()
    fireEvent.click(screen.getByRole('tab', { name: 'Chat 2' }))
    expect(screen.queryByText('Background reasoning')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel side response' })).not.toBeInTheDocument()
    api.list.mockResolvedValue({ session_id: session.id, side_chats: [chat('original', 'Completed background question'), chat('second')] })
    await act(() => controller.refresh(scope, session.id))
    expect(screen.getByRole('tab', { name: 'Chat 2' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByLabelText('Working')).not.toBeInTheDocument()
  })
})
