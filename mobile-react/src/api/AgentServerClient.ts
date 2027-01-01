import { parseWorkspaceSnapshot, type WorkspaceDocument, type WorkspaceSnapshot } from '../lib/chat-workspaces'
import { fromByteArray } from 'base64-js'
import { openVoiceSocket } from './voice-socket'
import { parseChatInboxDelete, parseChatInboxPage } from '../lib/chat-inbox'
import type {
  AgentFile,
  AgentCrossChatRoutesSnapshot,
  DeleteAgentCrossChatRouteResponse,
  QueuedCrossChatDeliveryIdentity,
  CodexBackgroundTerminalTerminateInput,
  CodexBackgroundTerminalsCleanInput,
  CodexBackgroundTerminalsSnapshot,
  CodexGoalInput,
  CodexGoalSnapshot,
  CodexGoalsConfiguration,
  CodexOperationAccepted,
  CodexPendingInteraction,
  CodexPermissionProfile,
  CodexReviewInput,
  CodexRollbackInput,
  CodexRollbackResult,
  CodexRuntimeSnapshot,
  CodexShellInput,
  ClaudePendingInteraction,
  ClaudeMcpControlInput,
  ClaudeMcpSnapshot,
  ClaudeRuntimeSnapshot,
  GeminiRuntimeSnapshot,
  ProviderPendingInteraction,
  ChatReference,
  TeamReference,
  SendTurnResult,
  TurnDeliveryMode,
  CreateJobInput,
  CreateSessionInput,
  Event,
  CrossChatExchange,
  CrossChatHandoff,
  CrossChatHandoffSummary,
  FilesPage,
  Health,
  Job,
  JobRunResponse,
  JobRunHistoryPage,
  JsonValue,
  ProcessSnapshot,
  ProviderReloadResult,
  ProviderRuntimeChanged,
  QueuedRunNowResponse,
  QueuedTurn,
  RuntimeCatalog,
  ServerUpdateStatus,
  Session,
  TerminalAction,
  TerminalWindowsSnapshot,
  TimelineIndex,
  TimelinePage,
  TimelineTracePage,
  TimelineSearchResult,
  TmuxPane,
  TurnStopResult,
  UpdateJobInput,
  UploadRef,
  WorkspaceEntriesPage,
  WorkspaceCreateResult,
  WorkingDirectoryCompletion,
  WorkspaceFile,
  WorkspaceInfo,
  WorkspaceRemoveResult,
  WorkspaceRenameResult,
  WorkspaceSearchPage,
} from '../types'
import { normalizeServerURL } from '../lib/format'
import { isUserQueuedTurn } from '../lib/queue'
import { createUploadFormData } from '../lib/upload-form'
import { teamNetworkRequestPath } from '../lib/team-network'
import { isSideChatIdentifier, parseSyncedSideChat, parseSyncedSideChats, validateSideQuestionInput, SIDE_CHAT_MAX_RESPONSE_BYTES, type SideChatDeleteScope, type SideQuestionInput, type SyncedSideChat } from '../lib/side-chat'

interface SessionResponse {
  session: Session
  events: Event[]
  queued_turns?: QueuedTurn[]
  events_omitted_before?: number
  events_omitted_after?: number
  next_before?: number | null
  semantic_item_count?: number | null
  semantic_total?: number | null
  semantic_omitted_before?: number | null
  semantic_omitted_after?: number | null
  next_semantic_before?: number | null
  latest_seq?: number
  event_count?: number
}

const TIMELINE_REQUEST_TIMEOUT_MS = 12_000
const STREAM_CONNECT_TIMEOUT_MS = 10_000
const STREAM_RETRY_INITIAL_MS = 500
const STREAM_RETRY_MAX_MS = 30_000
const STREAM_STABLE_CONNECTION_MS = 10_000
const FATAL_WEBSOCKET_CLOSE_CODES = new Set([4401, 4404, 4409])

export interface ServerErrorDetail {
  code?: string
  message?: string
  action?: string
  retryable?: boolean
  delivery_uncertain?: boolean
  queued_id?: string
  [key: string]: unknown
}

export interface CodeDiffResponse {
  text: string
  truncated: boolean
}

export interface VoiceSettings {
  selected: string
  voices: Array<{ id: string; name: string }>
}

function validVoiceField(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Array.from(value).length <= 128
}

export const CODE_DIFF_MAX_BYTES = 512 * 1024

export class ServerError extends Error {
  constructor(public status: number, message: string, public detail?: unknown) { super(message) }
}

export class AgentServerRequestTimeoutError extends Error {
  constructor() {
    super('The server request timed out. Please try again.')
    this.name = 'AgentServerRequestTimeoutError'
  }
}

export class AgentServerRequestInterruptedError extends Error {
  constructor() {
    super('The connection was interrupted. Please try again.')
    this.name = 'AgentServerRequestInterruptedError'
  }
}

export class AgentServerClientDisposedError extends Error {
  constructor() {
    super('Agent server client has been disposed')
    this.name = 'AgentServerClientDisposedError'
  }
}

export class AgentServerClientUnvalidatedError extends Error {
  constructor() {
    super('Agent server client has not passed server identity validation')
    this.name = 'AgentServerClientUnvalidatedError'
  }
}

export class AgentServerTurnAcceptedError extends Error {
  constructor(cause: unknown) {
    super('The server accepted this message, but its response could not be reconciled. Refresh the chat before sending it again.', { cause })
    this.name = 'AgentServerTurnAcceptedError'
  }
}

export class AgentServerTurnPendingError extends Error {
  constructor() {
    super('The server is still accepting this message. Retry the same draft to check delivery.')
    this.name = 'AgentServerTurnPendingError'
  }
}

export class WebSocketConnectionError extends Error {
  constructor(
    public code: number,
    public reason: string,
    public fatal: boolean,
    transport: 'timeline' | 'terminal',
  ) {
    super(reason || `${transport === 'timeline' ? 'Timeline' : 'Terminal'} connection closed (${code})`)
    this.name = 'WebSocketConnectionError'
  }
}

export interface WebSocketStateDetail {
  code: number
  reason: string
  fatal: boolean
  retrying: boolean
  error: WebSocketConnectionError
}

export interface TerminalConnection {
  write(data: string): void
  resize(columns: number, rows: number): void
  scroll(delta: number): void
  close(): void
}

interface ClientConfiguration {
  readonly baseURL: string
  readonly token: string
}

interface ClientScope {
  readonly configuration: ClientConfiguration
  readonly signal: AbortSignal
}

type TurnPayload = [
  prompt: string, fileIds: string[], model?: string | null, effort?: string | null,
  clientCapabilities?: readonly string[], chatReferences?: readonly ChatReference[], teamReferences?: readonly TeamReference[],
]
type TurnArguments = [...TurnPayload, deliveryMode?: TurnDeliveryMode]
type ReserveTurnRequest = (payload: TurnPayload, mode?: TurnDeliveryMode) => Promise<{ id: string; deliveryMode?: TurnDeliveryMode }>

export interface RetainedTurnDelivery {
  sendTurn(...args: TurnArguments): Promise<SendTurnResult>
  runQueuedNow(queuedId: string): Promise<QueuedRunNowResponse>
  queue(): Promise<QueuedTurn[]>
  release(): void
}

interface TurnDeliveryScope extends ClientScope {
  sessionId: string
  controller: AbortController
}

export interface AgentServerClientOptions {
  /** Restrict this instance to health checks until markValidated() is called. */
  requireValidation?: boolean
  /** Called synchronously after the active scope rejects authenticated access. */
  onAuthorizationFailure?: (error: ServerError | WebSocketConnectionError) => void
  /** Called synchronously for an HTTP rejection from the active request scope. */
  onServerError?: (error: ServerError) => void
}

export class AgentServerClient {
  private configuration: ClientConfiguration
  private scopeController = new AbortController()
  private voiceController = new AbortController()
  private readonly transportStops = new Set<() => void>()
  private readonly sideChatListeners = new Set<(sessionId: string, revision: number, sideChatId?: string) => void>()
  private readonly validationRequired: boolean
  private readonly onAuthorizationFailure?: (error: ServerError | WebSocketConnectionError) => void
  private readonly onServerError?: (error: ServerError) => void
  private validated: boolean
  private validationRevisionValue = 0
  private disposed = false
  private navigationDisposed = false
  private readonly deliveries = new Map<symbol, TurnDeliveryScope>()
  private deliveryExpiry?: ReturnType<typeof setTimeout>

  constructor(baseURL: string, token = '', options: AgentServerClientOptions = {}) {
    this.configuration = createConfiguration(baseURL, token)
    this.validationRequired = options.requireValidation === true
    this.onAuthorizationFailure = options.onAuthorizationFailure
    this.onServerError = options.onServerError
    this.validated = !this.validationRequired
  }

  /** @deprecated Create and dispose client instances instead of reconfiguring one instance. */
  configure(baseURL: string, token: string): void {
    this.revokeDeliveries()
    this.assertActive()
    const next = createConfiguration(baseURL, token)
    if (next.baseURL === this.configuration.baseURL && next.token === this.configuration.token) return
    this.stopCurrentScope()
    this.sideChatListeners.clear()
    this.configuration = next
    this.scopeController = new AbortController()
    this.validated = !this.validationRequired
    this.validationRevisionValue += 1
  }

  get isDisposed(): boolean { return this.disposed }
  get lifetimeSignal(): AbortSignal { return this.scopeController.signal }
  get voiceLifetimeSignal(): AbortSignal { return this.voiceController.signal }
  get isValidated(): boolean { return !this.disposed && this.validated }
  /** Monotonic epoch used to reject health results older than an invalidation. */
  get validationRevision(): number { return this.validationRevisionValue }

  markValidated(): void {
    this.assertActive()
    if (this.validated) return
    this.validated = true
  }

  /** Return a validation-required client to health-only mode and stop authenticated work. */
  revokeValidation(): void {
    this.revokeDeliveries()
    if (this.navigationDisposed) return
    this.assertActive()
    this.invalidateValidation()
  }

  // Pause new authenticated work and retire reads while rechecking health.
  // A call already has an authenticated socket. An actual validation failure,
  // new credentials or disposal must still close it during this window.
  beginRevalidation(): void {
    this.assertActive()
    this.invalidateValidation(false, true)
  }

  dispose(): void {
    this.navigationDisposed = false
    this.revokeDeliveries()
    this.retire()
  }

  /** Navigation ends normal reads and streams immediately. A submitted turn can
   * still return its receipt and steer its own queue entry at the original server. */
  disposeForNavigation(): void {
    if (this.disposed) return
    this.navigationDisposed = true
    this.retire()
    if (this.deliveries.size) this.deliveryExpiry = setTimeout(() => this.revokeDeliveries(), 120_000)
  }

  private retire(): void {
    if (this.disposed) return
    this.disposed = true
    this.validationRevisionValue += 1
    this.stopCurrentScope()
    this.sideChatListeners.clear()
  }

  retainTurnDelivery(
    sessionId: string,
    options: { queuedId?: string; previousQueuedIds?: ReadonlySet<string>; reserveRequest?: ReserveTurnRequest } = {},
  ): RetainedTurnDelivery {
    this.assertValidated()
    const key = Symbol()
    const controller = new AbortController()
    this.deliveries.set(key, { sessionId, configuration: this.configuration, signal: controller.signal, controller })
    const selectedId = options.queuedId
    const previousIds = new Set(options.previousQueuedIds)
    let submittedPrompt: string | undefined
    let needsQueueLookup = false
    let allowedId = selectedId
    let steered = false

    return {
      sendTurn: async (prompt, files, model, effort, capabilities, chats, teams, requestedMode) => {
        this.assertValidated()
        this.turnScope(sessionId, key)
        if (selectedId !== undefined || submittedPrompt !== undefined) throw new Error('This delivery cannot submit another turn.')
        submittedPrompt = prompt.trim()
        const payload: TurnPayload = [prompt, files, model, effort, capabilities, chats, teams]
        const receipt = options.reserveRequest ? await options.reserveRequest(payload, requestedMode) : undefined
        const deliveryMode = receipt ? receipt.deliveryMode : requestedMode
        const result = await this.sendTurn(sessionId, ...payload, deliveryMode, receipt?.id, key)
        if (deliveryMode || result.delivery_held || result.delivery_uncertain || result.event?.claude_followup_pending) return result
        allowedId = result.queued_id || result.event?.queued_id || undefined
        needsQueueLookup = !allowedId && Boolean(result.queued || result.event?.type === 'turn_queued')
        return result
      },
      queue: async () => {
        this.turnScope(sessionId, key)
        if (!needsQueueLookup) throw new Error('This turn has no pending queue lookup.')
        needsQueueLookup = false
        const rows = await this.queue(sessionId, key)
        // Legacy receipts can omit the queue ID. Only a unique, newly queued
        // user prompt in this session can authorize the follow-up mutation.
        const matches = rows.filter(row => isUserQueuedTurn(row) && !row.claude_followup_pending && !previousIds.has(row.queued_id)
          && (!row.session_id || row.session_id === sessionId)
          && (row.display_prompt || row.prompt)?.trim() === submittedPrompt)
        if (matches.length === 1) allowedId = matches[0].queued_id
        return matches
      },
      runQueuedNow: async queuedId => {
        this.turnScope(sessionId, key)
        if (steered || !queuedId || allowedId !== queuedId) {
          throw new Error('This queue entry is outside the submitted turn.')
        }
        steered = true
        return this.runQueuedNow(sessionId, queuedId, key)
      },
      release: () => this.releaseDelivery(key),
    }
  }

  private turnScope(sessionId: string, key: symbol): TurnDeliveryScope {
    const scope = this.deliveries.get(key)
    if (!scope || scope.sessionId !== sessionId) throw new AgentServerClientDisposedError()
    return scope
  }

  private releaseDelivery(key: symbol): void {
    const scope = this.deliveries.get(key)
    if (!scope) return
    this.deliveries.delete(key)
    scope.controller.abort(new AgentServerClientDisposedError())
    if (!this.deliveries.size && this.deliveryExpiry !== undefined) {
      clearTimeout(this.deliveryExpiry)
      this.deliveryExpiry = undefined
    }
  }

  private revokeDeliveries(): void {
    for (const key of this.deliveries.keys()) this.releaseDelivery(key)
  }

  url(path: string): string {
    this.assertValidated()
    return buildURL(this.configuration.baseURL, path)
  }
  fileURL(sessionId: string, fileId: string): string {
    return this.url(`/api/sessions/${encodeURIComponent(sessionId)}/files/${encodeURIComponent(fileId)}`)
  }
  workspacePreviewURL(sessionId: string, path: string): string {
    return this.url(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/preview?path=${encodeURIComponent(path)}`)
  }
  workspaceDownloadURL(sessionId: string, path: string): string {
    return this.url(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/download?path=${encodeURIComponent(path)}`)
  }
  authHeaders(): Record<string, string> {
    this.assertValidated()
    return authHeaders(this.configuration.token)
  }

  health(timeoutMs = 30_000, signal?: AbortSignal): Promise<Health> { return this.request('/api/health', { redirect: 'error', signal }, timeoutMs, true) }
  /** Invalidation only: side progress must never advance the main history cursor. */
  subscribeSideChatChanges(listener: (sessionId: string, revision: number, sideChatId?: string) => void): () => void {
    this.assertActive()
    this.sideChatListeners.add(listener)
    return () => { this.sideChatListeners.delete(listener) }
  }
  async readSyncedSideChat(sessionId: string, sideChatId?: string): Promise<SyncedSideChat> {
    if (sideChatId !== undefined && !isSideChatIdentifier(sideChatId)) throw new Error('side_question_invalid_request')
    const suffix = sideChatId === undefined ? 'side-chat' : `side-chats/${encodeURIComponent(sideChatId)}`
    const result = parseSyncedSideChat(await this.syncedSideChatRequest(sessionId, suffix, {}, 200), sessionId)
    if (sideChatId !== undefined && result.side_chat_id !== sideChatId) throw new Error('side_question_invalid_response')
    return result
  }
  async listSyncedSideChats(sessionId: string): Promise<SyncedSideChat[]> {
    return parseSyncedSideChats(await this.syncedSideChatRequest(sessionId, 'side-chats', {}, 200), sessionId)
  }
  async createSyncedSideChat(sessionId: string, sideChatId: string): Promise<SyncedSideChat> {
    if (!isSideChatIdentifier(sideChatId)) throw new Error('side_question_invalid_request')
    const result = parseSyncedSideChat(await this.syncedSideChatRequest(sessionId, 'side-chats', {
      method: 'POST', body: JSON.stringify({ side_chat_id: sideChatId }),
    }, 201), sessionId)
    if (result.side_chat_id !== sideChatId) throw new Error('side_question_invalid_response')
    return result
  }
  async submitSyncedSideChat(sessionId: string, input: SideQuestionInput): Promise<SyncedSideChat> {
    const body = validateSideQuestionInput(input)
    const result = parseSyncedSideChat(await this.syncedSideChatRequest(sessionId, 'side-chat', { method: 'POST', body: JSON.stringify(body) }, 202), sessionId)
    if (result.side_chat_id !== body.side_chat_id
      || !result.exchanges.some(exchange => exchange.request_id === body.request_id && exchange.question === body.question)) {
      throw new Error('side_question_invalid_response')
    }
    return result
  }
  async stopSyncedSideChat(sessionId: string, requestId: string, sideChatId?: string): Promise<SyncedSideChat> {
    if (!isSideChatIdentifier(requestId) || (sideChatId !== undefined && !isSideChatIdentifier(sideChatId))) throw new Error('side_question_invalid_request')
    const query = sideChatId ? `?side_chat_id=${encodeURIComponent(sideChatId)}` : ''
    const result = parseSyncedSideChat(await this.syncedSideChatRequest(sessionId, `side-chat/requests/${encodeURIComponent(requestId)}${query}`, { method: 'DELETE' }, 200), sessionId)
    if ((sideChatId !== undefined && result.side_chat_id !== sideChatId)
      || result.exchanges.some(exchange => exchange.request_id === requestId && exchange.status === 'running')) {
      throw new Error('side_question_invalid_response')
    }
    return result
  }
  async removeSyncedSideChat(sessionId: string, sideChatId: string, scope?: SideChatDeleteScope): Promise<SyncedSideChat[]> {
    if (!isSideChatIdentifier(sideChatId) || (scope !== undefined && scope !== 'local' && scope !== 'provider')) {
      throw new Error('side_question_invalid_request')
    }
    const route = `side-chats/${encodeURIComponent(sideChatId)}/conversation${scope ? `/${scope}` : ''}`
    const result = await this.syncedSideChatRequest(sessionId, route, { method: 'DELETE' }, 200)
    const remaining = parseSyncedSideChats(result, sessionId)
    if (remaining.some(chat => chat.side_chat_id === sideChatId)) throw new Error('side_question_invalid_response')
    return remaining
  }
  async clearSyncedSideChat(sessionId: string, sideChatId: string): Promise<SyncedSideChat> {
    if (!isSideChatIdentifier(sideChatId)) throw new Error('side_question_invalid_request')
    const result = parseSyncedSideChat(await this.syncedSideChatRequest(sessionId, `side-chat/${encodeURIComponent(sideChatId)}`, { method: 'DELETE' }, 200), sessionId)
    if (result.side_chat_id === sideChatId) throw new Error('side_question_invalid_response')
    return result
  }
  private async syncedSideChatRequest(sessionId: string, suffix: string, init: RequestInit, status: number): Promise<unknown> {
    if (!isSideChatIdentifier(sessionId)) throw new Error('side_question_invalid_request')
    return this.request<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}/${suffix}`,
      { ...init, redirect: 'error', credentials: 'omit' }, 30_000, false, 'native-control', undefined,
      { status, maxBytes: SIDE_CHAT_MAX_RESPONSE_BYTES })
  }
  codexServerGoals(): Promise<CodexGoalsConfiguration> {
    return this.request('/api/admin/codex/goals', {}, 30_000, false, 'native-control')
  }
  setCodexServerGoals(enabled: boolean): Promise<CodexGoalsConfiguration> {
    return this.request('/api/admin/codex/goals', {
      method: 'PUT', body: JSON.stringify({ enabled }),
    }, 30_000, false, 'native-control')
  }
  serverUpdateStatus(): Promise<ServerUpdateStatus> { return this.get('/api/admin/update') }
  cancelServerUpdate(scheduleId: string): Promise<ServerUpdateStatus> {
    return this.post('/api/admin/update/cancel', { schedule_id: scheduleId })
  }
  runtimeCatalog(refresh = false): Promise<RuntimeCatalog> {
    return this.get(`/api/runtime/catalog${refresh ? '?refresh=true' : ''}`)
  }
  providerAccountCatalog(accountId: string, refresh = false): Promise<RuntimeCatalog> {
    return this.get(`/api/provider-accounts/${encodeURIComponent(accountId)}/catalog${refresh ? '?refresh=true' : ''}`)
  }
  teamNetworkGet<T>(basePath: string, path: string): Promise<T> {
    return this.request(teamNetworkRequestPath(basePath, path), { redirect: 'error' }, 30_000, false, 'team-network')
  }
  teamNetworkPost<T>(basePath: string, path: string, body: unknown): Promise<T> {
    return this.request(
      teamNetworkRequestPath(basePath, path),
      { method: 'POST', body: JSON.stringify(body) },
      30_000,
      false,
      'team-network',
    )
  }
  async sessions(): Promise<Session[]> { return (await this.get<{ sessions: Session[] }>('/api/sessions?summary=true')).sessions }
  async jobs(): Promise<Job[]> { return (await this.get<{ jobs: Job[] }>('/api/jobs')).jobs }

  workspaceInfo(sessionId: string): Promise<WorkspaceInfo> {
    return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/workspace`)
  }
  workspaceEntries(sessionId: string, path = '', offset = 0, limit = 500): Promise<WorkspaceEntriesPage> {
    return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/entries?path=${encodeURIComponent(path)}&offset=${offset}&limit=${limit}`)
  }
  workspaceSearch(sessionId: string, query = '', limit = 100): Promise<WorkspaceSearchPage> {
    return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/search?q=${encodeURIComponent(query)}&limit=${limit}`)
  }
  completeWorkingDirectory(path: string, limit = 24): Promise<WorkingDirectoryCompletion> {
    const query = new URLSearchParams({ path, limit: String(limit) })
    return this.get(`/api/working-directories/complete?${query}`)
  }
  workspaceFile(sessionId: string, path: string): Promise<WorkspaceFile> {
    return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/file?path=${encodeURIComponent(path)}`)
  }
  workspaceWriteFile(sessionId: string, path: string, content: string, expectedRevision: string): Promise<WorkspaceFile> {
    return this.put(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/file`, {
      path,
      content,
      expected_revision: expectedRevision,
    })
  }
  workspaceCreateEntry(sessionId: string, path: string, kind: 'file' | 'directory'): Promise<WorkspaceCreateResult> {
    return this.post(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/entry`, { path, kind })
  }
  workspaceRenameEntry(sessionId: string, path: string, newName: string, expectedRevision: string): Promise<WorkspaceRenameResult> {
    return this.patch(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/entry`, {
      path,
      new_name: newName,
      expected_revision: expectedRevision,
    })
  }
  workspaceRemoveEntry(sessionId: string, path: string, expectedRevision: string, recursive = false): Promise<WorkspaceRemoveResult> {
    const query = new URLSearchParams({
      path,
      expected_revision: expectedRevision,
      recursive: String(recursive),
    })
    return this.delete(`/api/sessions/${encodeURIComponent(sessionId)}/workspace/entry?${query}`)
  }

  async createSession(input: CreateSessionInput): Promise<Session> {
    return (await this.post<{ session: Session }>('/api/sessions', {
      title: input.title,
      folder: input.folder,
      cwd: input.cwd,
      backend: input.backend,
      ...(input.provider_account_id ? { provider_account_id: input.provider_account_id } : {}),
      ...(input.codex_provider ? { codex_provider: input.codex_provider } : {}),
      ...(input.provider_connection ? { provider_connection: input.provider_connection } : {}),
      model: input.model || null,
      effort: input.effort || null,
      system_prompt: input.system_prompt || null,
      codex_approval_policy: input.codex_approval_policy ?? null,
      codex_sandbox_mode: input.codex_sandbox_mode ?? null,
      codex_permission_profile: input.codex_permission_profile ?? null,
      codex_approvals_reviewer: input.codex_approvals_reviewer ?? null,
      claude_permission_mode: input.claude_permission_mode ?? null,
      cursor_permission_mode: input.cursor_permission_mode ?? null,
      opencode_permission_mode: input.opencode_permission_mode ?? null,
      gemini_permission_mode: input.gemini_permission_mode ?? null,
      provider_jobs_access: input.provider_jobs_access ?? null,
      provider_session_id: input.providerId || null,
      import_history: Boolean(input.providerId),
    })).session
  }

  async updateSession(sessionId: string, patch: Partial<Session>): Promise<Session> {
    return (await this.patch<{ session: Session }>(`/api/sessions/${encodeURIComponent(sessionId)}`, patch)).session
  }
  async reloadProvider(sessionId: string): Promise<ProviderReloadResult> {
    try {
      return await this.post<ProviderReloadResult>(
        `/api/sessions/${encodeURIComponent(sessionId)}/provider/reload`,
        {},
      )
    } catch (error) {
      const routeIsUnavailable = error instanceof ServerError && (
        [405, 501].includes(error.status)
        || (error.status === 404 && error.message.trim().toLowerCase() === 'not found')
      )
      if (routeIsUnavailable) {
        throw new Error('This AgentsServer version does not support reloading a chat agent. Update the server and try again.')
      }
      throw error
    }
  }
  async deleteSession(sessionId: string): Promise<boolean> {
    const result = await this.delete<{ deleted?: boolean }>(`/api/sessions/${encodeURIComponent(sessionId)}`)
    return result.deleted !== false
  }
  forkSession(sessionId: string): Promise<{ session: Session; sessions?: Session[] }> {
    return this.post(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {})
  }
  async reorderSession(sessionId: string, targetId: string, placement: 'before' | 'after'): Promise<Session[]> {
    return (await this.post<{ sessions: Session[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/order`, { target_id: targetId, placement })).sessions
  }
  async markRead(sessionId: string, seq?: number | null): Promise<Session> {
    return (await this.post<{ session: Session }>(`/api/sessions/${encodeURIComponent(sessionId)}/read`, { last_read_agent_event_seq: seq ?? null })).session
  }
  async markUnread(sessionId: string): Promise<Session> {
    return (await this.post<{ session: Session }>(`/api/sessions/${encodeURIComponent(sessionId)}/unread`, {})).session
  }

  async acknowledgeEmergency(sessionId: string, alertId: string): Promise<Session> {
    return (await this.post<{ session: Session }>(`/api/sessions/${encodeURIComponent(sessionId)}/emergency/acknowledge`, {
      expected_alert_id: alertId,
    })).session
  }

  async sessionPage(sessionId: string, options: { after?: number; before?: number; limit?: number; tail?: boolean; visible?: boolean; compact?: boolean; pageMode?: 'semantic' } = {}): Promise<TimelinePage> {
    const query = new URLSearchParams()
    if (options.after != null) query.set('after', String(options.after))
    if (options.before != null) query.set('before', String(options.before))
    query.set('limit', String(options.limit ?? 240))
    query.set('tail', String(options.tail ?? true))
    query.set('visible', String(options.visible ?? true))
    if (options.compact === true) query.set('compact', 'true')
    if (options.pageMode === 'semantic') query.set('page_mode', 'semantic')
    const response = await this.get<SessionResponse>(`/api/sessions/${encodeURIComponent(sessionId)}?${query}`, TIMELINE_REQUEST_TIMEOUT_MS)
    const semanticRequested = options.pageMode === 'semantic'
    const semanticHonored = semanticRequested && response.semantic_item_count != null
    const nextSemanticBefore = response.next_semantic_before ?? null
    return {
      session: response.session,
      events: response.events,
      queued_turns: response.queued_turns ?? [],
      has_more: semanticHonored
        ? (response.semantic_omitted_before ?? response.events_omitted_before ?? 0) > 0
        : (response.events_omitted_before ?? 0) > 0,
      before: response.events[0]?.seq ?? null,
      next_before: semanticHonored
        ? nextSemanticBefore
        : response.next_before ?? response.events[0]?.seq ?? null,
      total: response.event_count ?? null,
      latest_seq: response.latest_seq ?? response.events.at(-1)?.seq ?? null,
      events_omitted_before: response.events_omitted_before ?? 0,
      events_omitted_after: response.events_omitted_after ?? 0,
      semantic_item_count: response.semantic_item_count ?? null,
      semantic_total: response.semantic_total ?? null,
      semantic_omitted_before: response.semantic_omitted_before ?? null,
      semantic_omitted_after: response.semantic_omitted_after ?? null,
      next_semantic_before: nextSemanticBefore,
      semantic_paging: semanticRequested ? semanticHonored : null,
    }
  }

  timelineIndex(sessionId: string): Promise<TimelineIndex> {
    return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/timeline-index`)
  }
  runTrace(
    sessionId: string,
    runId: string,
    anchorSeq: number,
    afterSeq = 0,
    limit = 160,
  ): Promise<TimelineTracePage> {
    const query = new URLSearchParams()
    const normalizedAnchor = Math.max(0, Math.floor(anchorSeq))
    // A zero anchor is not an actual timeline occurrence. Omitting it lets the
    // server select the newest occurrence of a reused run ID instead of
    // accidentally binding the request to the start of history.
    if (normalizedAnchor > 0) query.set('anchor_seq', String(normalizedAnchor))
    query.set('after_seq', String(Math.max(0, Math.floor(afterSeq))))
    query.set('limit', String(limit))
    return this.get(
      `/api/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/trace?${query}`,
      TIMELINE_REQUEST_TIMEOUT_MS,
    )
  }
  async jobRuns(
    sessionId: string,
    jobId: string,
    beforeSeq?: number | null,
    limit = 20,
  ): Promise<JobRunHistoryPage> {
    const query = new URLSearchParams({ limit: String(limit) })
    if (beforeSeq != null) query.set('before_seq', String(beforeSeq))
    const response = await this.get<Omit<JobRunHistoryPage, 'supported'>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/jobs/${encodeURIComponent(jobId)}/runs?${query}`,
      TIMELINE_REQUEST_TIMEOUT_MS,
    )
    return { ...response, supported: true }
  }
  codeDiff(sessionId: string, runId: string): Promise<CodeDiffResponse> {
    return this.requestBoundedText(
      `/api/sessions/${encodeURIComponent(sessionId)}/diffs/${encodeURIComponent(runId)}`,
      CODE_DIFF_MAX_BYTES,
    )
  }
  async searchTimeline(sessionId: string, query: string, limit = 50): Promise<TimelineSearchResult[]> {
    const params = new URLSearchParams({ q: query, limit: String(limit) })
    return (await this.get<{ results?: TimelineSearchResult[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/search?${params}`)).results ?? []
  }
  async searchSessions(query: string, limit = 80): Promise<TimelineSearchResult[]> {
    const params = new URLSearchParams({ q: query, limit: String(limit) })
    return (await this.get<{ results?: TimelineSearchResult[] }>(`/api/search?${params}`)).results ?? []
  }

  async sendTurn(
    sessionId: string,
    prompt: string,
    fileIds: string[],
    model?: string | null,
    effort?: string | null,
    clientCapabilities: readonly string[] = [],
    chatReferences: readonly ChatReference[] = [],
    teamReferences: readonly TeamReference[] = [],
    deliveryMode?: TurnDeliveryMode,
    clientRequestId?: string,
    delivery?: symbol,
  ): Promise<SendTurnResult> {
    const body: Record<string, unknown> = {
      prompt,
      file_ids: fileIds,
      model: model ?? '',
      effort: effort ?? '',
    }
    // Interactive requests can pause waiting for an approval or user answer.
    // Mobile callers must opt in only after they can surface those prompts.
    if (clientCapabilities.length) body.client_capabilities = [...clientCapabilities]
    if (chatReferences.length) body.chat_references = chatReferences.map(reference => ({ ...reference }))
    if (teamReferences.length) body.team_references = teamReferences.map(reference => ({ ...reference }))
    if (deliveryMode) body.delivery_mode = deliveryMode
    if (clientRequestId) body.client_request_id = clientRequestId
    let accepted = false
    try {
      const response = await this.request<SendTurnResult | { acceptance: 'pending'; request_id: string; retry_same_request: boolean }>(
        `/api/sessions/${encodeURIComponent(sessionId)}/turns`,
        { method: 'POST', body: JSON.stringify(body) },
        30_000, false, 'standard', () => { accepted = true }, undefined,
        delivery === undefined ? undefined : this.turnScope(sessionId, delivery),
      )
      if (response && 'acceptance' in response) {
        if (clientRequestId && response.acceptance === 'pending' && response.request_id === clientRequestId && response.retry_same_request === true) {
          throw new AgentServerTurnPendingError()
        }
        throw new Error('Invalid turn response')
      }
      if (response?.session?.id !== sessionId || (response.event && response.event.session_id !== sessionId)) {
        throw new Error('Invalid turn response')
      }
      return response
    } catch (error) {
      // A received HTTP success is not an unsent draft, even if body reading,
      // decoding or scope validation subsequently fails. Never replay it.
      if (accepted && !(error instanceof AgentServerTurnPendingError)) throw new AgentServerTurnAcceptedError(error)
      throw error
    }
  }
  async stopTurn(sessionId: string): Promise<TurnStopResult> {
    const response = await this.post<Partial<TurnStopResult>>(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, {})
    return {
      ...response,
      // Older servers returned only { ok: true }. Preserve that compatibility
      // while retaining all additive acknowledgement fields on newer servers.
      stopped: response.stopped ?? response.ok ?? true,
    }
  }

  codexRuntime(sessionId: string): Promise<CodexRuntimeSnapshot> {
    return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/codex/runtime`)
  }

  async resolveCodexInteraction(
    sessionId: string,
    interactionId: string,
    response: Record<string, JsonValue>,
  ): Promise<CodexPendingInteraction> {
    return (await this.post<{ interaction: CodexPendingInteraction }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/codex/interactions/${encodeURIComponent(interactionId)}/resolve`,
      { response },
    )).interaction
  }

  claudeRuntime(sessionId: string): Promise<ClaudeRuntimeSnapshot> {
    return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/claude/runtime`)
  }

  geminiRuntime(sessionId: string): Promise<GeminiRuntimeSnapshot> {
    return this.request(`/api/sessions/${encodeURIComponent(sessionId)}/gemini/runtime`, {}, 30_000, false, 'native-control')
  }

  async resolveGeminiInteraction(sessionId: string, interactionId: string, response: Record<string, JsonValue>): Promise<ProviderPendingInteraction> {
    return (await this.request<{ interaction: ProviderPendingInteraction }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/gemini/interactions/${encodeURIComponent(interactionId)}/resolve`,
      { method: 'POST', body: JSON.stringify({ response }) }, 30_000, false, 'native-control',
    )).interaction
  }

  claudeMcp(sessionId: string): Promise<ClaudeMcpSnapshot> {
    return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/claude/mcp`)
  }

  controlClaudeMcp(sessionId: string, input: ClaudeMcpControlInput): Promise<ClaudeMcpSnapshot> {
    return this.post(`/api/sessions/${encodeURIComponent(sessionId)}/claude/mcp`, input)
  }

  refreshClaudeContextUsage(sessionId: string): Promise<ClaudeRuntimeSnapshot> {
    return this.post(
      `/api/sessions/${encodeURIComponent(sessionId)}/claude/context-usage/refresh`,
      {},
    )
  }

  async resolveClaudeInteraction(
    sessionId: string,
    interactionId: string,
    response: Record<string, JsonValue>,
  ): Promise<ClaudePendingInteraction> {
    return (await this.post<{ interaction: ClaudePendingInteraction }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/claude/interactions/${encodeURIComponent(interactionId)}/resolve`,
      { response },
    )).interaction
  }

  async codexPermissionProfiles(sessionId: string): Promise<CodexPermissionProfile[]> {
    return (await this.get<{ profiles: CodexPermissionProfile[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/codex/permission-profiles`,
    )).profiles
  }

  codexGoal(sessionId: string): Promise<CodexGoalSnapshot> {
    return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/codex/goal`)
  }

  setCodexGoal(sessionId: string, input: CodexGoalInput): Promise<CodexGoalSnapshot> {
    return this.put(`/api/sessions/${encodeURIComponent(sessionId)}/codex/goal`, input)
  }

  clearCodexGoal(sessionId: string): Promise<CodexGoalSnapshot> {
    return this.delete(`/api/sessions/${encodeURIComponent(sessionId)}/codex/goal`)
  }

  compactCodexThread(sessionId: string): Promise<CodexOperationAccepted> {
    return this.post(`/api/sessions/${encodeURIComponent(sessionId)}/codex/compact`, {})
  }

  rollbackCodexThread(sessionId: string, input: CodexRollbackInput): Promise<CodexRollbackResult> {
    return this.post(`/api/sessions/${encodeURIComponent(sessionId)}/codex/rollback`, input)
  }

  reviewCodexThread(sessionId: string, input: CodexReviewInput): Promise<CodexOperationAccepted> {
    return this.post(`/api/sessions/${encodeURIComponent(sessionId)}/codex/review`, {
      target: input.target,
      delivery: input.delivery ?? 'inline',
    })
  }

  shellCodexThread(sessionId: string, input: CodexShellInput): Promise<CodexOperationAccepted> {
    return this.post(`/api/sessions/${encodeURIComponent(sessionId)}/codex/shell`, input)
  }

  codexBackgroundTerminals(sessionId: string): Promise<CodexBackgroundTerminalsSnapshot> {
    return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/codex/background-terminals`)
  }

  async terminateCodexBackgroundTerminal(
    sessionId: string,
    input: CodexBackgroundTerminalTerminateInput,
  ): Promise<boolean> {
    return (await this.post<{ terminated: boolean }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/codex/background-terminals/terminate`,
      input,
    )).terminated
  }

  async cleanCodexBackgroundTerminals(
    sessionId: string,
    input: CodexBackgroundTerminalsCleanInput,
  ): Promise<boolean> {
    return (await this.post<{ cleaned: boolean }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/codex/background-terminals/clean`,
      input,
    )).cleaned
  }
  async queue(sessionId: string, delivery?: symbol): Promise<QueuedTurn[]> {
    if (delivery === undefined) return (await this.sessionPage(sessionId, { limit: 1, tail: true, visible: false })).queued_turns
    const page = await this.request<SessionResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}?limit=1&tail=true&visible=false`, {}, TIMELINE_REQUEST_TIMEOUT_MS,
      false, 'standard', undefined, undefined, this.turnScope(sessionId, delivery),
    )
    if (page.session?.id !== sessionId) throw new Error('Invalid turn queue response')
    return page.queued_turns ?? []
  }
  async updateQueued(
    sessionId: string,
    queuedId: string,
    prompt: string,
    chatReferences?: readonly ChatReference[],
    clientCapabilities?: readonly string[],
    teamReferences?: readonly TeamReference[],
  ): Promise<void> {
    await this.patch(`/api/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queuedId)}`, {
      prompt,
      ...(chatReferences ? { chat_references: chatReferences.map(reference => ({ ...reference })) } : {}),
      ...(clientCapabilities ? { client_capabilities: [...clientCapabilities] } : {}),
      ...(teamReferences ? { team_references: teamReferences.map(reference => ({ ...reference })) } : {}),
    })
  }
  async chatInbox(sessionId: string, cursor: string | null = null, limit = 25) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 25 || cursor !== null && !/^\d+$/.test(cursor)) throw new Error('Invalid inbox page request.')
    const query = new URLSearchParams({ limit: String(limit) })
    if (cursor !== null) query.set('cursor', cursor)
    return parseChatInboxPage(await this.get<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}/inbox?${query}`), sessionId, limit)
  }

  async deleteChatInboxMessage(sessionId: string, messageId: string) {
    return parseChatInboxDelete(await this.delete<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}/inbox/${encodeURIComponent(messageId)}`), sessionId, messageId)
  }

  async crossChatHandoff(envelopeId: string): Promise<CrossChatHandoff> {
    return (await this.get<{ handoff: CrossChatHandoff }>(
      `/api/cross-chat/handoffs/${encodeURIComponent(envelopeId)}`,
    )).handoff
  }
  agentHandoffRoutes(sessionId: string): Promise<AgentCrossChatRoutesSnapshot> {
    return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/agent-handoff-routes?unlimited_routes=true`)
  }
  deleteAgentHandoffRoute(sessionId: string, routeId: string, expectedRevision: string): Promise<DeleteAgentCrossChatRouteResponse> {
    if (!expectedRevision.trim()) throw new Error('Refresh this grant before revoking it.')
    const params = new URLSearchParams({ expected_revision: expectedRevision })
    return this.delete(`/api/sessions/${encodeURIComponent(sessionId)}/agent-handoff-routes/${encodeURIComponent(routeId)}?${params}`)
  }
  async cancelCrossChatHandoff(envelopeId: string): Promise<CrossChatHandoffSummary> {
    return (await this.post<{ handoff: CrossChatHandoffSummary }>(
      `/api/cross-chat/handoffs/${encodeURIComponent(envelopeId)}/cancel`,
      {},
    )).handoff
  }
  async crossChatExchange(exchangeId: string): Promise<CrossChatExchange> {
    return (await this.get<{ exchange: CrossChatExchange }>(
      `/api/cross-chat/exchanges/${encodeURIComponent(exchangeId)}`,
    )).exchange
  }
  async cancelCrossChatExchange(exchangeId: string): Promise<CrossChatExchange> {
    return (await this.post<{ exchange: CrossChatExchange }>(
      `/api/cross-chat/exchanges/${encodeURIComponent(exchangeId)}/cancel`,
      {},
    )).exchange
  }
  async skipQueuedCrossChatDelivery(
    sessionId: string,
    queuedId: string,
    identity: QueuedCrossChatDeliveryIdentity,
  ): Promise<void> {
    await this.post(
      `/api/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queuedId)}/skip-cross-chat-delivery`,
      identity,
    )
  }
  async removeQueued(sessionId: string, queuedId: string): Promise<void> {
    await this.delete(`/api/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queuedId)}`)
  }
  async moveQueued(sessionId: string, queuedId: string, direction: 'up' | 'down'): Promise<void> {
    await this.post(`/api/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queuedId)}/move`, { direction })
  }
  async runQueuedNow(sessionId: string, queuedId: string, delivery?: symbol): Promise<QueuedRunNowResponse> {
    return this.request(`/api/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queuedId)}/run-now`, {
      method: 'POST', body: JSON.stringify({ accept_deferred_queue_response: true }),
    }, 30_000, false, 'standard', undefined, undefined, delivery === undefined ? undefined : this.turnScope(sessionId, delivery))
  }

  async createJob(input: CreateJobInput): Promise<Job> { return (await this.post<{ job: Job }>('/api/jobs', input)).job }
  async updateJob(jobId: string, patch: UpdateJobInput): Promise<Job> { return (await this.patch<{ job: Job }>(`/api/jobs/${encodeURIComponent(jobId)}`, patch)).job }
  async deleteJob(jobId: string): Promise<void> { await this.delete(`/api/jobs/${encodeURIComponent(jobId)}`) }
  runJob(jobId: string): Promise<JobRunResponse> {
    return this.post(`/api/jobs/${encodeURIComponent(jobId)}/run`, {})
  }

  files(sessionId: string, offset = 0, limit = 60, contentPrefix?: string): Promise<FilesPage> {
    const query = new URLSearchParams({ offset: String(offset), limit: String(limit) })
    if (contentPrefix) query.set('content_prefix', contentPrefix)
    return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/files?${query}`)
  }
  async upload(sessionId: string, file: UploadRef): Promise<AgentFile> {
    this.assertValidated()
    const form = createUploadFormData(file)
    return (await this.request<{ file: AgentFile }>(`/api/sessions/${encodeURIComponent(sessionId)}/files`, { method: 'POST', body: form })).file
  }

  processes(sessionId: string): Promise<ProcessSnapshot> { return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/processes`) }
  async processLog(sessionId: string, path: string, lines = 300): Promise<string> {
    const query = new URLSearchParams({ path, lines: String(lines) })
    const value = await this.get<{ text?: string; output?: string }>(`/api/sessions/${encodeURIComponent(sessionId)}/processes/log?${query}`)
    return value.text ?? value.output ?? ''
  }
  async tmux(sessionId: string, includeAll = false): Promise<TmuxPane[]> {
    return (await this.get<{ panes?: TmuxPane[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/tmux?include_all=${includeAll}`)).panes ?? []
  }
  async captureTmux(sessionId: string, paneId: string, lines = 500): Promise<string> {
    const query = new URLSearchParams({ pane_id: paneId, lines: String(lines) })
    const value = await this.get<{ text?: string; output?: string }>(`/api/sessions/${encodeURIComponent(sessionId)}/tmux/capture?${query}`)
    return value.text ?? value.output ?? ''
  }
  terminalWindows(sessionId: string): Promise<TerminalWindowsSnapshot> { return this.get(`/api/sessions/${encodeURIComponent(sessionId)}/terminal/windows`) }
  terminalAction(sessionId: string, action: TerminalAction, target?: string): Promise<TerminalWindowsSnapshot> {
    return this.post(`/api/sessions/${encodeURIComponent(sessionId)}/terminal/action`, { action, target: target ?? null })
  }
  async deleteTerminal(sessionId: string): Promise<void> { await this.delete(`/api/sessions/${encodeURIComponent(sessionId)}/terminal`) }

  async previewDigest(sourceSessionId: string, targetSessionId: string, detail: string, userPrompt: string): Promise<string> {
    return (await this.post<{ digest: string }>(`/api/sessions/${encodeURIComponent(sourceSessionId)}/digest`, {
      target_session_id: targetSessionId || null,
      detail,
      user_prompt: userPrompt || null,
    })).digest
  }
  async sendDigest(sourceSessionId: string, targetSessionId: string, detail: string, userPrompt: string): Promise<void> {
    await this.post(`/api/sessions/${encodeURIComponent(sourceSessionId)}/digest/send`, {
      target_session_id: targetSessionId,
      detail,
      user_prompt: userPrompt || null,
    })
  }

  async workspaceLayout(): Promise<WorkspaceSnapshot | null> {
    try {
      return parseWorkspaceSnapshot(await this.request('/api/workspace-layout', { redirect: 'error', credentials: 'omit' }, 30_000, false, 'native-control'))
    } catch (error) {
      if (error instanceof ServerError && error.status === 404) return null
      throw error
    }
  }

  async saveWorkspaceLayout(revision: number, document: WorkspaceDocument): Promise<{ snapshot: WorkspaceSnapshot; conflict: boolean }> {
    try {
      const result = await this.request('/api/workspace-layout', {
        method: 'PUT', redirect: 'error', credentials: 'omit', body: JSON.stringify({ expected_revision: revision, document }),
      }, 30_000, false, 'native-control')
      return { snapshot: parseWorkspaceSnapshot(result), conflict: false }
    } catch (error) {
      if (error instanceof ServerError && error.status === 409) return { snapshot: parseWorkspaceSnapshot(error.detail), conflict: true }
      throw error
    }
  }

  watchWorkspaceLayout(onSnapshot: (snapshot: WorkspaceSnapshot) => void): () => void {
    const scope = this.captureScope()
    const endpoint = new URL(buildURL(scope.configuration.baseURL, '/api/workspace-layout/events'))
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
    // React Native accepts authentication headers as a third constructor
    // argument. Its merged DOM typings only expose the browser overload.
    const WorkspaceSocket = WebSocket as new (url: string, protocols: string[], options: { headers: Record<string, string> }) => WebSocket
    const headers = teamNetworkAuthHeaders(scope.configuration.token)
    let stopped = false
    let socket: WebSocket | null = null
    let delay = STREAM_RETRY_INITIAL_MS
    let retry: ReturnType<typeof setTimeout> | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (stopped) return
      retry = setTimeout(connect, delay)
      delay = Math.min(delay * 2, STREAM_RETRY_MAX_MS)
    }
    const connect = () => {
      if (stopped) return
      let current: WebSocket
      try { current = new WorkspaceSocket(endpoint.toString(), ['agentsdock.workspace-layout.v1'], { headers }) }
      catch { schedule(); return }
      socket = current
      timeout = setTimeout(() => current.close(), STREAM_CONNECT_TIMEOUT_MS)
      current.onmessage = event => {
        if (stopped || socket !== current) return
        try {
          const message = JSON.parse(String(event.data))
          if (message.type !== 'workspace_layout_changed') return
          const snapshot = parseWorkspaceSnapshot(message)
          clearTimeout(timeout)
          delay = STREAM_RETRY_INITIAL_MS
          onSnapshot(snapshot)
        } catch { current.close() }
      }
      current.onerror = () => { if (!stopped && socket === current) current.close() }
      current.onclose = event => {
        if (stopped || socket !== current) return
        clearTimeout(timeout)
        socket = null
        if (!FATAL_WEBSOCKET_CLOSE_CODES.has(event.code)) schedule()
      }
    }
    const stop = () => {
      stopped = true
      clearTimeout(timeout)
      clearTimeout(retry)
      socket?.close()
      this.transportStops.delete(stop)
    }
    this.transportStops.add(stop)
    connect()
    return stop
  }

  stream(
    sessionId: string,
    after: number,
    onEvent: (event: Event) => void,
    onState: (connected: boolean, detail?: WebSocketStateDetail) => void,
    onProviderRuntime?: (event: ProviderRuntimeChanged) => void,
  ): () => void {
    const scope = this.captureScope()
    const endpoint = new URL(buildURL(scope.configuration.baseURL, `/api/sessions/${encodeURIComponent(sessionId)}/events`))
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
    const token = scope.configuration.token
    let socket: WebSocket | null = null
    let stopped = false
    let lastSeq = after
    let retryDelay = STREAM_RETRY_INITIAL_MS
    let retry: ReturnType<typeof setTimeout> | null = null
    let connectTimeout: ReturnType<typeof setTimeout> | null = null
    let stableConnectionTimer: ReturnType<typeof setTimeout> | null = null
    let reportedState: boolean | null = null
    const reportState = (connected: boolean, detail?: WebSocketStateDetail) => {
      if (reportedState === connected && !detail) return
      reportedState = connected
      onState(connected, detail)
    }
    const clearConnectTimeout = () => {
      if (connectTimeout) clearTimeout(connectTimeout)
      connectTimeout = null
    }
    const clearStableConnectionTimer = () => {
      if (stableConnectionTimer) clearTimeout(stableConnectionTimer)
      stableConnectionTimer = null
    }
    const unregister = () => { this.transportStops.delete(stop) }
    const scheduleRetry = () => {
      if (stopped || retry) return
      const delay = retryDelay
      retryDelay = Math.min(STREAM_RETRY_MAX_MS, retryDelay * 2)
      retry = setTimeout(() => {
        retry = null
        connect()
      }, delay)
    }
    const connect = () => {
      if (stopped) return
      clearConnectTimeout()
      const url = new URL(endpoint)
      url.searchParams.set('after', String(lastSeq))
      url.searchParams.set('visible', 'true')
      if (token) url.searchParams.set('token', token)
      try {
        socket = new WebSocket(url.toString())
      } catch (error) {
        reportState(false, websocketErrorDetail('timeline', error))
        scheduleRetry()
        return
      }
      const connectingSocket = socket
      connectTimeout = setTimeout(() => {
        if (stopped || socket !== connectingSocket || connectingSocket.readyState !== WebSocket.CONNECTING) return
        reportState(false)
        connectingSocket.close()
      }, STREAM_CONNECT_TIMEOUT_MS)
      socket.onopen = () => {
        if (stopped || socket !== connectingSocket) return
        clearConnectTimeout()
        clearStableConnectionTimer()
        // Do not reset backoff merely because a failing endpoint completed
        // the WebSocket handshake. Servers and proxies can accept and then
        // immediately drop a socket, which otherwise creates a permanent
        // two-connects-per-second battery loop.
        stableConnectionTimer = setTimeout(() => {
          stableConnectionTimer = null
          if (!stopped && socket === connectingSocket && connectingSocket.readyState === WebSocket.OPEN) {
            retryDelay = STREAM_RETRY_INITIAL_MS
          }
        }, STREAM_STABLE_CONNECTION_MS)
        reportState(true)
      }
      socket.onmessage = message => {
        if (stopped || socket !== connectingSocket) return
        try {
          const packet = JSON.parse(String(message.data)) as unknown
          if (packet && typeof packet === 'object' && 'type' in packet && packet.type === 'side_chat_updated') {
            const update = packet as { session_id?: unknown; revision?: unknown; side_chat_id?: unknown }
            if (update.session_id === sessionId && Number.isSafeInteger(update.revision) && (update.revision as number) >= 0) {
              for (const listener of this.sideChatListeners) {
                try { listener(sessionId, update.revision as number, isSideChatIdentifier(update.side_chat_id) ? update.side_chat_id : undefined) } catch { /* isolate observer failures */ }
              }
            }
            return
          }
          if (isProviderRuntimeChanged(packet)) {
            if (packet.session_id === sessionId) onProviderRuntime?.(packet)
            return
          }
          const event = packet as Event
          if (Number.isFinite(event.seq) && event.seq > lastSeq) { lastSeq = event.seq; onEvent(event) }
        } catch { /* malformed packets are ignored */ }
      }
      socket.onclose = event => {
        clearConnectTimeout()
        clearStableConnectionTimer()
        if (socket === connectingSocket) socket = null
        if (stopped) return
        const fatal = FATAL_WEBSOCKET_CLOSE_CODES.has(event.code)
        const detail = websocketCloseDetail('timeline', event.code, event.reason, fatal, !fatal)
        // A 4401 is an explicit authentication rejection. Return validation-
        // required clients to health-only mode before notifying UI callers so
        // no HTTP work can slip through while the reconnect UI is catching up.
        if (event.code === 4401) {
          this.invalidateValidation(true)
          this.reportAuthorizationFailure(detail.error)
        }
        reportState(false, detail)
        if (fatal) {
          stopped = true
          unregister()
          return
        }
        scheduleRetry()
      }
      socket.onerror = () => { if (!stopped) reportState(false) }
    }
    const stop = () => {
      if (stopped) {
        unregister()
        return
      }
      stopped = true
      clearConnectTimeout()
      clearStableConnectionTimer()
      if (retry) clearTimeout(retry)
      retry = null
      const activeSocket = socket
      socket = null
      unregister()
      activeSocket?.close()
    }
    this.transportStops.add(stop)
    connect()
    return stop
  }

  voiceSettings(sessionId: string): Promise<VoiceSettings> {
    return this.requestVoiceSettings(sessionId, {})
  }

  // This choice belongs to the chat's Codex account, not to a single call.
  async selectVoice(sessionId: string, voice: string): Promise<VoiceSettings> {
    if (!validVoiceField(voice)) throw new Error('Invalid Codex voice.')
    return this.requestVoiceSettings(sessionId, { method: 'POST', body: JSON.stringify({ voice }) })
  }

  private async requestVoiceSettings(sessionId: string, init: RequestInit): Promise<VoiceSettings> {
    if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) throw new Error('Invalid voice chat.')
    if (!this.configuration.token) throw new Error('Voice requires an authenticated connection.')
    const settings = await this.request<VoiceSettings>(`/api/sessions/${encodeURIComponent(sessionId)}/voice/settings`,
      { ...init, redirect: 'error', credentials: 'omit' }, 30_000, false, 'native-control')
    if (typeof settings?.selected !== 'string' || !Array.isArray(settings.voices) || !settings.voices.length
      || !settings.voices.every(item => validVoiceField(item?.id) && validVoiceField(item?.name))) {
      throw new Error('The server returned invalid voice settings.')
    }
    return settings
  }

  voiceSocket(sessionId: string, open = openVoiceSocket) {
    const { configuration } = this.captureScope()
    const endpoint = new URL(buildURL(configuration.baseURL, `/api/sessions/${encodeURIComponent(sessionId)}/voice/ws`))
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
    const protocols = ['agentsdock.voice.v1']
    if (!configuration.token) throw new Error('Voice requires an authenticated connection.')
    const encoded = fromByteArray(new TextEncoder().encode(configuration.token))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    protocols.push('agentsdock-token.' + encoded)
    const socket = open(endpoint.toString(), protocols)
    const lifetime = this.voiceLifetimeSignal
    const stop = () => socket.close()
    lifetime.addEventListener('abort', stop)
    socket.onClosed(() => lifetime.removeEventListener('abort', stop))
    return socket
  }

  terminal(
    sessionId: string,
    columns: number,
    rows: number,
    cwd: string | null,
    onData: (data: string) => void,
    onState: (connected: boolean, name?: string, detail?: WebSocketStateDetail) => void,
  ): TerminalConnection {
    const scope = this.captureScope()
    const endpoint = new URL(buildURL(scope.configuration.baseURL, `/api/sessions/${encodeURIComponent(sessionId)}/terminal/ws`))
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
    endpoint.searchParams.set('columns', String(columns))
    endpoint.searchParams.set('rows', String(rows))
    if (cwd) endpoint.searchParams.set('cwd', cwd)
    if (scope.configuration.token) endpoint.searchParams.set('token', scope.configuration.token)
    const socket = new WebSocket(endpoint.toString())
    let closed = false
    const unregister = () => { this.transportStops.delete(close) }
    const close = () => {
      if (closed) {
        unregister()
        return
      }
      closed = true
      unregister()
      socket.close()
      onState(false)
    }
    this.transportStops.add(close)
    socket.binaryType = 'arraybuffer'
    socket.onmessage = message => {
      if (closed) return
      if (typeof message.data === 'string') {
        try {
          const control = JSON.parse(message.data) as { type?: string; name?: string }
          if (control.type === 'ready') onState(true, control.name)
          return
        } catch { onData(message.data); return }
      }
      if (message.data instanceof ArrayBuffer) onData(new TextDecoder().decode(new Uint8Array(message.data)))
    }
    socket.onclose = event => {
      if (closed) return
      closed = true
      unregister()
      const fatal = FATAL_WEBSOCKET_CLOSE_CODES.has(event.code)
      const detail = fatal ? websocketCloseDetail('terminal', event.code, event.reason, true, false) : undefined
      if (event.code === 4401 && detail) {
        this.invalidateValidation(true)
        this.reportAuthorizationFailure(detail.error)
      }
      onState(false, undefined, detail)
    }
    return {
      write: data => { if (!closed && socket.readyState === WebSocket.OPEN) socket.send(new TextEncoder().encode(data)) },
      resize: (nextColumns, nextRows) => { if (!closed && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'resize', columns: nextColumns, rows: nextRows })) },
      scroll: delta => { if (!closed && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'scroll', delta })) },
      close,
    }
  }

  private get<T>(path: string, timeoutMs?: number): Promise<T> { return this.request(path, {}, timeoutMs) }
  private post<T>(path: string, body: unknown): Promise<T> { return this.request(path, { method: 'POST', body: JSON.stringify(body) }) }
  private put<T>(path: string, body: unknown): Promise<T> { return this.request(path, { method: 'PUT', body: JSON.stringify(body) }) }
  private patch<T>(path: string, body: unknown): Promise<T> { return this.request(path, { method: 'PATCH', body: JSON.stringify(body) }) }
  private delete<T>(path: string): Promise<T> { return this.request(path, { method: 'DELETE' }) }

  private async requestBoundedText(path: string, maxBytes: number): Promise<CodeDiffResponse> {
    const scope = this.captureScope()
    const headers = new Headers(authHeaders(scope.configuration.token))
    headers.set('Accept', 'text/plain')
    headers.set('Range', `bytes=0-${Math.max(0, maxBytes - 1)}`)
    return this.fetchWithTimeout(
      buildURL(scope.configuration.baseURL, path),
      { headers },
      30_000,
      scope.signal,
      async (response, signal) => this.readBoundedText(response, scope, maxBytes, signal),
    )
  }
  private async readBoundedText(response: Response, scope: ClientScope, maxBytes: number, signal: AbortSignal): Promise<CodeDiffResponse> {
    if (!response.ok) {
      const error = await this.serverError(response)
      this.assertScopeActive(scope)
      throwIfAborted(signal)
      throw error
    }
    const contentLengthHeader = response.headers.get('content-length')
    const contentLength = contentLengthHeader && /^\d+$/u.test(contentLengthHeader) ? Number(contentLengthHeader) : null
    const contentRange = response.headers.get('content-range')?.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/iu) ?? null
    const rangeStart = contentRange ? Number(contentRange[1]) : null
    const rangeEnd = contentRange ? Number(contentRange[2]) : null
    const rangeLength = rangeStart != null && rangeEnd != null && rangeEnd >= rangeStart ? rangeEnd - rangeStart + 1 : null
    const rangeTotal = contentRange?.[3] && contentRange[3] !== '*' ? Number(contentRange[3]) : null
    const validRangeTotal = contentRange?.[3] === '*' || (rangeTotal != null && rangeEnd != null && rangeTotal >= rangeEnd + 1)
    const boundedResponse = response.status === 206
      ? contentLength != null
        && contentLength <= maxBytes
        && rangeStart === 0
        && rangeLength === contentLength
        && rangeLength <= maxBytes
        && validRangeTotal
      : contentLength != null && contentLength <= maxBytes
    if (!boundedResponse) {
      try { await response.body?.cancel() } catch { /* React Native may already have buffered the body. */ }
      this.assertScopeActive(scope)
      return { text: '', truncated: true }
    }
    const text = await response.text()
    this.assertScopeActive(scope)
    const rangeTruncated = Boolean(
      contentRange
      && contentRange[3] !== '*'
      && Number(contentRange[2]) + 1 < Number(contentRange[3]),
    )
    return {
      text: text.slice(0, maxBytes),
      truncated: response.status === 206 && contentRange?.[3] === '*'
        ? true
        : rangeTruncated || text.length > maxBytes,
    }
  }
  private async request<T>(
    path: string,
    init: RequestInit = {},
    timeoutMs = 30_000,
    allowUnvalidated = false,
    authentication: 'standard' | 'team-network' | 'native-control' = 'standard',
    onAccepted?: () => void,
    responseContract?: { status: number; maxBytes: number },
    deliveryScope?: TurnDeliveryScope,
  ): Promise<T> {
    const scope = deliveryScope ?? this.captureScope(allowUnvalidated)
    const headers = new Headers(init.headers)
    const credentials = authentication !== 'standard'
      ? teamNetworkAuthHeaders(scope.configuration.token)
      : authHeaders(scope.configuration.token)
    for (const [key, value] of Object.entries(credentials)) headers.set(key, value)
    if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json')
    const requestInit = { ...init, headers }
    if (deliveryScope) requestInit.redirect = 'error'
    return this.fetchWithTimeout(buildURL(scope.configuration.baseURL, path), requestInit, timeoutMs, scope.signal, async (response, signal) => {
      // consume runs only while this request is live; late canceled responses
      // must not change its outcome.
      if (response.ok) onAccepted?.()
      if (!response.ok) {
        const error = await this.serverError(response)
        this.assertScopeActive(scope)
        throwIfAborted(signal)
        throw error
      }
      if (response.status === 204) {
        this.assertScopeActive(scope)
        return undefined as T
      }
      let value: T
      if (responseContract) {
        if (response.status !== responseContract.status) throw new Error('side_question_invalid_response')
        const length = response.headers.get('content-length')
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > responseContract.maxBytes)) {
          throw new Error('side_question_invalid_response')
        }
        const body = await response.text()
        if (new TextEncoder().encode(body).byteLength > responseContract.maxBytes) throw new Error('side_question_invalid_response')
        try { value = JSON.parse(body) as T } catch { throw new Error('side_question_invalid_response') }
      } else value = await response.json() as T
      this.assertScopeActive(scope)
      return value
    })
  }
  private async fetchWithTimeout<T>(url: string, init: RequestInit, timeoutMs: number, scopeSignal: AbortSignal, consume: (response: Response, signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    const externalSignals = [scopeSignal, init.signal].filter((signal): signal is AbortSignal => Boolean(signal))
    const abortListeners: Array<{ signal: AbortSignal; listener: () => void }> = []
    for (const signal of externalSignals) {
      const listener = () => abortController(controller, signal)
      if (signal.aborted) listener()
      else {
        signal.addEventListener('abort', listener, { once: true })
        abortListeners.push({ signal, listener })
      }
    }
    let timedOut = false
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return
      timedOut = true
      controller.abort()
    }, timeoutMs)
    let rejectAborted: () => void = () => {}
    let receivedResponse: Response | undefined
    const aborted = new Promise<never>((_, reject) => {
      rejectAborted = () => reject(controller.signal.reason ?? new DOMException('Request canceled', 'AbortError'))
      controller.signal.addEventListener('abort', rejectAborted, { once: true })
    })
    try {
      if (scopeSignal.aborted) this.throwScopeAbort(scopeSignal)
      throwIfAborted(controller.signal)
      // Expo's native text/json body reader can remain pending after cancel.
      // Bound the entire read independently, while also aborting the transport.
      const value = await Promise.race([aborted, (async () => {
        const response = await fetch(url, { ...init, signal: controller.signal })
        throwIfAborted(controller.signal)
        receivedResponse = response
        return consume(response, controller.signal)
      })()])
      if (scopeSignal.aborted) this.throwScopeAbort(scopeSignal)
      if (init.signal) throwIfAborted(init.signal)
      if (timedOut) throw new AgentServerRequestTimeoutError()
      return value
    } catch (error) {
      if (scopeSignal.aborted) this.throwScopeAbort(scopeSignal)
      if (init.signal) throwIfAborted(init.signal)
      if (timedOut) {
        // A stalled error body must not turn an already confirmed 401/403 into
        // a retryable network failure or leave authenticated access validated.
        if (receivedResponse && !receivedResponse.ok) {
          error = new ServerError(receivedResponse.status, `${receivedResponse.status} ${receivedResponse.statusText || ''}`.trim())
        } else throw new AgentServerRequestTimeoutError()
      }
      if (error instanceof ServerError) {
        // Revoke only after the request race settles, preserving the actual
        // HTTP error for this call while canceling other requests in its scope.
        if (!this.disposed) this.reportServerError(error)
        this.revokeForAuthorizationFailure(error)
        throw error
      }
      if (error instanceof Error) {
        // Expo can wrap URLSession errors, including a Swift source location.
        const reason = error.message
          .replace(/^fetch failed:\s*/i, '')
          .replace(/^(?:UnexpectedException|FetchRequestCanceledException):\s*/i, '')
          .replace(/\s*\(at [^()]+\.swift:\d+\)\s*$/i, '')
          .trim()
        if (error.name === 'AbortError'
          || /^Fetch request has been cancel(?:l)?ed\b/i.test(reason)
          || /^(?:The network connection was lost|The Internet connection appears to be offline|Could not connect to the server|Network request failed|Failed to fetch)\.?$/i.test(reason)) {
          throw new AgentServerRequestInterruptedError()
        }
        if (/^The request timed out\.?$/i.test(reason)) throw new AgentServerRequestTimeoutError()
      }
      throw error
    } finally {
      clearTimeout(timer)
      controller.signal.removeEventListener('abort', rejectAborted)
      for (const { signal, listener } of abortListeners) signal.removeEventListener('abort', listener)
    }
  }
  private async serverError(response: Response): Promise<ServerError> {
    let detail = `${response.status} ${response.statusText}`
    let structuredDetail: unknown
    try {
      const body = await response.json() as { detail?: unknown }
      structuredDetail = body.detail ?? body
      detail = formatServerDetail(structuredDetail, detail)
    } catch { /* retain status */ }
    return new ServerError(response.status, detail, structuredDetail)
  }

  private assertActive(): void {
    if (this.disposed) throw new AgentServerClientDisposedError()
  }

  private assertValidated(): void {
    this.assertActive()
    if (!this.validated) throw new AgentServerClientUnvalidatedError()
  }

  private captureScope(allowUnvalidated = false): ClientScope {
    if (allowUnvalidated) this.assertActive()
    else this.assertValidated()
    return { configuration: this.configuration, signal: this.scopeController.signal }
  }

  private assertScopeActive(scope: ClientScope): void {
    if (scope.signal.aborted) this.throwScopeAbort(scope.signal)
  }

  private revokeForAuthorizationFailure(error: ServerError): void {
    // AgentsServer uses 401 for bearer-token failures. A 403 is an authenticated
    // domain permission response (for example, a workspace file becoming
    // read-only) and must not tear down the validated client or discard UI state.
    if (error.status !== 401) return
    this.invalidateValidation(true)
    if (!this.disposed) this.reportAuthorizationFailure(error)
  }

  private invalidateValidation(alwaysAdvance = false, rechecking = false): void {
    this.revokeDeliveries()
    if (this.disposed || !this.validationRequired) return
    if (!this.validated && !alwaysAdvance) {
      if (!rechecking) this.stopVoice()
      return
    }
    this.validated = false
    this.validationRevisionValue += 1
    this.stopCurrentScope(new AgentServerClientUnvalidatedError(), rechecking)
    this.scopeController = new AbortController()
  }

  private reportAuthorizationFailure(error: ServerError | WebSocketConnectionError): void {
    try { this.onAuthorizationFailure?.(error) } catch { /* validation remains revoked */ }
  }

  private reportServerError(error: ServerError): void {
    try { this.onServerError?.(error) } catch { /* preserve the original server rejection */ }
  }

  private throwScopeAbort(signal: AbortSignal): never {
    if (this.disposed) throw new AgentServerClientDisposedError()
    if (signal.reason instanceof Error) throw signal.reason
    const error = new Error('Agent server client connection changed')
    error.name = 'AbortError'
    throw error
  }

  private stopVoice(): void {
    this.voiceController.abort()
    this.voiceController = new AbortController()
  }

  private stopCurrentScope(reason?: unknown, rechecking = false): void {
    try { this.scopeController.abort(reason) } catch { this.scopeController.abort() }
    if (!rechecking) this.stopVoice()
    for (const stop of [...this.transportStops]) {
      try { stop() } catch { /* continue closing the remaining transports */ }
    }
    this.transportStops.clear()
  }
}

function createConfiguration(baseURL: string, token: string): ClientConfiguration {
  return Object.freeze({ baseURL: normalizeServerURL(baseURL), token })
}

function buildURL(baseURL: string, path: string): string {
  return `${baseURL}${path.startsWith('/') ? path : `/${path}`}`
}

function authHeaders(token: string): Record<string, string> {
  return token ? { 'X-ZenithDock-Token': token } : {}
}

function teamNetworkAuthHeaders(token: string): Record<string, string> {
  return token ? { 'X-AgentsDock-Token': token } : {}
}

function abortController(controller: AbortController, source: AbortSignal): void {
  if (controller.signal.aborted) return
  try { controller.abort(source.reason) } catch { controller.abort() }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason ?? new DOMException('Request canceled', 'AbortError')
}

function isProviderRuntimeChanged(value: unknown): value is ProviderRuntimeChanged {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const packet = value as Record<string, unknown>
  return packet.type === 'provider_runtime_changed'
    && packet.ephemeral === true
    && packet.runtime === 'context_usage'
    && packet.backend === 'claude'
    && typeof packet.session_id === 'string'
    && packet.session_id.length > 0
}

function websocketCloseDetail(
  transport: 'timeline' | 'terminal',
  code: number,
  reason: string,
  fatal: boolean,
  retrying: boolean,
): WebSocketStateDetail {
  const resolvedReason = (typeof reason === 'string' ? reason.trim() : '') || fatalWebSocketReason(code)
  return {
    code,
    reason: resolvedReason,
    fatal,
    retrying,
    error: new WebSocketConnectionError(code, resolvedReason, fatal, transport),
  }
}

function websocketErrorDetail(transport: 'timeline' | 'terminal', error: unknown): WebSocketStateDetail {
  const reason = error instanceof Error ? error.message : String(error)
  return {
    code: 0,
    reason,
    fatal: false,
    retrying: true,
    error: new WebSocketConnectionError(0, reason, false, transport),
  }
}

function fatalWebSocketReason(code: number): string {
  if (code === 4401) return 'WebSocket authentication failed'
  if (code === 4404) return 'WebSocket resource was not found'
  if (code === 4409) return 'WebSocket connection conflict'
  return `WebSocket connection closed (${code})`
}

function formatServerDetail(detail: unknown, fallback: string): string {
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    const messages = detail.flatMap(value => {
      if (!value || typeof value !== 'object') return []
      const message = (value as { msg?: unknown }).msg
      return typeof message === 'string' && message.trim() ? [message.trim()] : []
    })
    if (messages.length) return [...new Set(messages)].join(' ')
  }
  if (detail && typeof detail === 'object') {
    const value = detail as { message?: unknown; action?: unknown }
    const message = typeof value.message === 'string' ? value.message.trim() : ''
    const action = typeof value.action === 'string' ? value.action.trim() : ''
    if (message || action) return [message, action].filter(Boolean).join(' ')
    try { return JSON.stringify(detail) } catch { return fallback }
  }
  return fallback
}
