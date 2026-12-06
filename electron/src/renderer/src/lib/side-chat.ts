import { trackOperation } from './analytics'
import { type SideChatDeleteScope, sideChatDeleteAvailable, sideChatMultipleAvailable, sideChatSyncAvailable, sideChatRuntimeSettingsAvailable, type SyncedSideChat, type SyncedSideChatList, type SideChatActivityItem, sideQuestionLimit, sideQuestionsAvailable, sideQuestionOwnerKey,
  SIDE_QUESTION_MAX_HISTORY_CHARS, SIDE_QUESTION_MAX_HISTORY_ITEMS,
  type SideQuestionHistoryItem, type SideQuestionScope } from '@shared/side-questions'
import type { PublicServerProfile, Session } from '@shared/types'
import { useAppStore } from '../store/app-store'

export interface SideChatExchange {
  id: string
  question: string
  answer?: string
  activity?: SideChatActivityItem[]
  state: 'pending' | 'answered' | 'cancelled' | 'error'
  error?: string
}
export interface SideChatSnapshot {
  sideChatId: string
  synced?: boolean
  hasCodexForks?: boolean
  connectionGeneration?: number
  revision?: number
  loading?: boolean
  lastRequestId?: string
  draft: string
  exchanges: SideChatExchange[]
  pending: string | null
  contextNote: string
  historyOmitted: boolean
  error: string | null
  model?: string
  effort?: string
  /** A local choice for the next send; provider replies cannot overwrite it. */
  runtimeSettings?: { model?: string; effort: string }
  submittedRuntimeSettings?: { requestId: string; settings: NonNullable<SideChatSnapshot['runtimeSettings']> }
}
export interface SideChatScrollPosition {
  scrollTop: number
  atBottom: boolean
}
const emptySnapshot = (): SideChatSnapshot => ({ sideChatId: crypto.randomUUID(), draft: '', exchanges: [], pending: null, contextNote: '', historyOmitted: false, error: null })

export function sideChatHistory(exchanges: SideChatExchange[], maxItems = SIDE_QUESTION_MAX_HISTORY_ITEMS,
  maxChars = SIDE_QUESTION_MAX_HISTORY_CHARS): { history: SideQuestionHistoryItem[]; omitted: boolean } {
  const answered = exchanges.filter(item => item.state === 'answered' && item.answer !== undefined)
  const history: SideQuestionHistoryItem[] = []
  let chars = 0
  for (const exchange of [...answered].reverse()) {
    const pairChars = Array.from(exchange.question).length + Array.from(exchange.answer!).length
    if (history.length + 2 > maxItems || chars + pairChars > maxChars) break
    history.unshift({ role: 'user', text: exchange.question }, { role: 'assistant', text: exchange.answer! })
    chars += pairChars
  }
  return { history, omitted: history.length < answered.length * 2 }
}

/** Server-owned history when supported; old servers retain their transient path. */
class SideChatConversationController {
  constructor(private targetSideChatId?: string, private reconcile?: () => Promise<void>) {}
  target(id: string): void { this.targetSideChatId = id }
  private snapshots = new Map<string, SideChatSnapshot>()
  private scopes = new Map<string, SideQuestionScope>()
  private listeners = new Map<string, Set<() => void>>()
  private requests = new Map<string, { scope: SideQuestionScope; sessionId: string; requestId: string }>()
  private detailsOffsets = new Map<string, number>()
  private historyPositions = new Map<string, SideChatScrollPosition>()
  private reads = new Map<string, { promise: Promise<void>; dirty: boolean; generation: number }>()
  private optimistic = new Map<string, { requestId: string; sideChatId: string; accepted?: Promise<SyncedSideChat> }>()
  private clearing = new Set<string>()
  private epoch = 0
  private key(scope: SideQuestionScope, sessionId: string): string { return JSON.stringify([sideQuestionOwnerKey(scope), sessionId]) }

  snapshot(scope: SideQuestionScope, sessionId: string): SideChatSnapshot {
    const key = this.key(scope, sessionId)
    this.scopes.set(key, scope)
    if (!this.snapshots.has(key)) this.snapshots.set(key, emptySnapshot())
    const snapshot = this.snapshots.get(key)!
    // The same verified server can be revisited with changed credentials.
    // Reauthorize history before displaying a previous connection's data.
    if (snapshot.synced && snapshot.connectionGeneration !== scope.profileGeneration) {
      this.snapshots.set(key, { ...emptySnapshot(), synced: true, loading: true, connectionGeneration: scope.profileGeneration })
      this.optimistic.delete(key)
    }
    return this.snapshots.get(key)!
  }
  subscribe(scope: SideQuestionScope, sessionId: string, listener: () => void): () => void {
    const key = this.key(scope, sessionId)
    const listeners = this.listeners.get(key) ?? new Set()
    listeners.add(listener)
    this.listeners.set(key, listeners)
    return () => { listeners.delete(listener); if (!listeners.size) this.listeners.delete(key) }
  }
  private update(scope: SideQuestionScope, sessionId: string, update: (state: SideChatSnapshot) => SideChatSnapshot): void {
    const key = this.key(scope, sessionId)
    this.snapshots.set(key, update(this.snapshot(scope, sessionId)))
    for (const listener of this.listeners.get(key) ?? []) listener()
  }
  setDraft(scope: SideQuestionScope, sessionId: string, draft: string): void { this.update(scope, sessionId, state => ({ ...state, draft })) }
  setRuntimeSettings(scope: SideQuestionScope, session: Session, settings: { model?: string; effort: string }): void {
    if (!this.current(scope) || !sideChatRuntimeSettingsAvailable(useAppStore.getState().health, session.backend)) return
    this.update(scope, session.id, state => ({ ...state, runtimeSettings: settings }))
  }
  detailsScroll(scope: SideQuestionScope, sessionId: string): number { return this.detailsOffsets.get(this.key(scope, sessionId)) ?? 0 }
  saveDetailsScroll(scope: SideQuestionScope, sessionId: string, offset: number): void { this.detailsOffsets.set(this.key(scope, sessionId), offset) }
  historyScroll(scope: SideQuestionScope, sessionId: string): SideChatScrollPosition | undefined {
    return this.historyPositions.get(this.key(scope, sessionId))
  }
  saveHistoryScroll(scope: SideQuestionScope, sessionId: string, sideChatId: string, position: SideChatScrollPosition): void {
    const key = this.key(scope, sessionId)
    // A closing view must not restore the position of a cleared conversation.
    if (this.snapshots.get(key)?.sideChatId !== sideChatId) return
    this.historyPositions.set(key, position)
  }
  private current(scope: SideQuestionScope): boolean {
    const state = useAppStore.getState()
    return state.activeProfileId === scope.profileId && state.profileGeneration === scope.profileGeneration && !state.switchingProfileId
      && (!scope.serverIdentity || state.profiles.find(profile => profile.id === scope.profileId)?.serverIdentity === scope.serverIdentity)
  }

  /** Opening and reconnecting reconcile once; pushes invalidate without polling. */
  connect(scope: SideQuestionScope, session: Session): () => void {
    if (!sideChatSyncAvailable(useAppStore.getState().health) || !window.agentsDock.sideQuestions?.read) return () => undefined
    void this.refresh(scope, session.id)
    const owned = (event: { profileId: string; profileGeneration: number; sessionId: string }) =>
      event.profileId === scope.profileId && event.profileGeneration === scope.profileGeneration && event.sessionId === session.id && this.current(scope)
    const changed = window.agentsDock.events?.on('side-chat:changed', event => {
      if (owned(event) && event.revision > (this.snapshot(scope, session.id).revision ?? -1)) void this.refresh(scope, session.id)
    })
    const app = useAppStore.getState()
    let live = (app.syncBySession[session.id]?.status
      ?? (app.syncSessionId === session.id ? app.syncStatus : undefined)) === 'live'
    const reconnected = window.agentsDock.events?.on('server:sync', event => {
      if (!owned(event)) return
      const wasLive = live
      live = event.state === 'live'
      // Main-process health/activity notices repeat the existing live state.
      // Only a stream transition can have missed an invalidation and needs GET.
      if (live && !wasLive) void this.refresh(scope, session.id)
    })
    return () => { changed?.(); reconnected?.() }
  }

  async refresh(scope: SideQuestionScope, sessionId: string): Promise<void> {
    const read = window.agentsDock.sideQuestions?.read
    if (!read || !this.current(scope) || !sideChatSyncAvailable(useAppStore.getState().health)) return
    const key = this.key(scope, sessionId)
    const existing = this.reads.get(key)
    if (existing?.generation === scope.profileGeneration) { existing.dirty = true; return existing.promise }
    const epoch = this.epoch
    this.update(scope, sessionId, state => ({ ...state, synced: true, connectionGeneration: scope.profileGeneration, loading: state.revision === undefined, error: null }))
    const record = { promise: Promise.resolve(), dirty: false, generation: scope.profileGeneration }
    const current = () => this.epoch === epoch && this.current(scope) && this.reads.get(key) === record
    record.promise = (async () => {
      do {
        record.dirty = false
        try {
          const snapshot = await (this.targetSideChatId ? read(scope, sessionId, this.targetSideChatId) : read(scope, sessionId))
          if (!current()) return
          this.applySynced(scope, sessionId, snapshot)
        } catch {
          if (current()) this.update(scope, sessionId, state => ({ ...state, loading: false, error: 'side_chat_sync_failed' }))
          return
        }
      } while (record.dirty && current())
    })().finally(() => { if (this.reads.get(key) === record) this.reads.delete(key) })
    this.reads.set(key, record)
    return record.promise
  }

  applySynced(scope: SideQuestionScope, sessionId: string, chat: SyncedSideChat): void {
    const key = this.key(scope, sessionId)
    const before = this.snapshot(scope, sessionId)
    if (chat.session_id !== sessionId || chat.revision < (before.revision ?? -1)) return
    const optimistic = this.optimistic.get(key)
    const exchanges: SideChatExchange[] = chat.exchanges.map(item => ({ id: item.request_id, question: item.question,
      answer: item.answer, activity: item.activity, state: item.status === 'running' ? 'pending' : item.status === 'completed' ? 'answered'
        : item.status === 'cancelled' ? 'cancelled' : 'error',
      error: item.status === 'interrupted' ? 'side_question_interrupted' : item.error }))
    // A read dispatched before POST acceptance may not contain our optimistic
    // question. A newer clear is authoritative and must not be resurrected.
    if (optimistic && chat.side_chat_id === optimistic.sideChatId && !exchanges.some(item => item.id === optimistic.requestId)) {
      const pending = before.exchanges.find(item => item.id === optimistic.requestId)
      if (pending) exchanges.push(pending)
    }
    const replaced = chat.side_chat_id !== before.sideChatId
    const submitted = before.submittedRuntimeSettings
    const submittedExchange = submitted && chat.exchanges.find(item => item.request_id === submitted.requestId)
    const settingsCompleted = submittedExchange?.status === 'completed'
    const settingsFinished = submittedExchange && submittedExchange.status !== 'running'
    if (this.targetSideChatId) this.targetSideChatId = chat.side_chat_id
    if (replaced) this.historyPositions.delete(key)
    this.update(scope, sessionId, state => ({ ...state, synced: true, loading: false, revision: chat.revision,
      connectionGeneration: scope.profileGeneration, sideChatId: chat.side_chat_id, lastRequestId: chat.last_request_id ?? undefined, exchanges,
      model: chat.model, effort: chat.effort, hasCodexForks: chat.has_codex_forks === true,
      // POST acknowledges admission before the provider applies its settings.
      // Keep that choice visible until completion; a newer next-send choice wins.
      runtimeSettings: replaced && before.revision !== undefined && !this.clearing.has(key)
        || settingsCompleted && state.runtimeSettings === submitted?.settings
        ? undefined : state.runtimeSettings,
      submittedRuntimeSettings: replaced || settingsFinished ? undefined : state.submittedRuntimeSettings,
      pending: exchanges.find(item => item.state === 'pending')?.id ?? null, error: null,
      contextNote: chat.exchanges.findLast(item => item.context_note)?.context_note ?? '' }))
  }

  private async sendSynced(scope: SideQuestionScope, session: Session, question: string): Promise<void> {
    const api = window.agentsDock.sideQuestions
    if (!api?.submit) return
    const before = this.snapshot(scope, session.id)
    const runtimeSettings = sideChatRuntimeSettingsAvailable(useAppStore.getState().health, session.backend) ? before.runtimeSettings : undefined
    const key = this.key(scope, session.id)
    if (before.revision === undefined || this.clearing.has(key)) return
    const epoch = this.epoch
    const requestId = crypto.randomUUID()
    this.optimistic.set(key, { requestId, sideChatId: before.sideChatId })
    this.update(scope, session.id, state => ({ ...state, draft: '', pending: requestId, error: null,
      submittedRuntimeSettings: runtimeSettings ? { requestId, settings: runtimeSettings } : undefined,
      exchanges: [...state.exchanges, { id: requestId, question, state: 'pending' }] }))
    try {
      const accepted = trackOperation('side_chat_message_submitted', () => api.submit!(scope, session.id, { request_id: requestId, question, side_chat_id: before.sideChatId,
        ...(before.lastRequestId ? { after_request_id: before.lastRequestId } : {}), ...runtimeSettings }))
      this.optimistic.get(key)!.accepted = accepted
      const result = await accepted
      if (this.epoch !== epoch || !this.current(scope)) return
      this.optimistic.delete(key)
      this.applySynced(scope, session.id, result)
    } catch (cause) {
      if (this.epoch !== epoch || !this.current(scope)) return
      this.optimistic.delete(key)
      const error = cause instanceof Error ? cause.message : String(cause)
      this.update(scope, session.id, state => ({ ...state, pending: null,
        exchanges: state.exchanges.map(item => item.id === requestId && item.state === 'pending' ? { ...item, state: 'error', error } : item) }))
      // The acknowledgement can be lost after server acceptance. Reconcile
      // once instead of resending and risking a duplicate provider request.
      await this.refresh(scope, session.id)
      if (this.epoch === epoch && this.current(scope) && !this.snapshot(scope, session.id).exchanges.some(item => item.id === requestId)) {
        this.update(scope, session.id, state => ({ ...state, draft: state.draft || question, error }))
      }
    } finally {
      if (this.optimistic.get(key)?.requestId === requestId) this.optimistic.delete(key)
    }
  }

  async send(scope: SideQuestionScope, session: Session): Promise<void> {
    const api = window.agentsDock.sideQuestions
    const app = useAppStore.getState()
    const snapshot = this.snapshot(scope, session.id)
    const question = snapshot.draft.trim()
    if (!api || window.agentsDock.sharedChat || !this.current(scope) || !app.connected
      || !sideQuestionsAvailable(app.health, session.backend) || snapshot.pending
      || !question || Array.from(question).length > sideQuestionLimit(app.health)) return
    if (sideChatSyncAvailable(app.health)) { await this.sendSynced(scope, session, question); return }
    const requestId = crypto.randomUUID()
    const runtimeSettings = sideChatRuntimeSettingsAvailable(app.health, session.backend) ? snapshot.runtimeSettings : undefined
    const key = this.key(scope, session.id)
    const epoch = this.epoch
    this.requests.set(key, { scope, sessionId: session.id, requestId })
    this.update(scope, session.id, state => ({ ...state, draft: '', pending: requestId, error: null,
      model: state.model ?? session.model ?? '', effort: state.effort ?? session.effort ?? '',
      historyOmitted: false, exchanges: [...state.exchanges, { id: requestId, question, state: 'pending' }] }))
    const current = () => this.epoch === epoch && this.requests.get(key)?.requestId === requestId
    try {
      const answer = await trackOperation('side_chat_message_submitted', () => api.ask(scope, session.id, { request_id: requestId, question, side_chat_id: snapshot.sideChatId,
        ...(snapshot.lastRequestId ? { after_request_id: snapshot.lastRequestId } : {}), ...runtimeSettings }),
      value => value.request_id === requestId && value.session_id === session.id && value.backend === session.backend)
      if (!current()) return
      if (answer.request_id !== requestId || answer.session_id !== session.id || answer.backend !== session.backend) throw new Error('side_question_invalid_response')
      this.update(scope, session.id, state => ({ ...state, pending: null, lastRequestId: requestId, contextNote: answer.context_note ?? state.contextNote,
        model: answer.model ?? runtimeSettings?.model ?? state.model, effort: answer.effort ?? runtimeSettings?.effort ?? state.effort,
        runtimeSettings: state.runtimeSettings === runtimeSettings ? undefined : state.runtimeSettings,
        exchanges: state.exchanges.map(item => item.id === requestId ? { ...item, state: 'answered', answer: answer.answer } : item) }))
    } catch (cause) {
      if (!current()) return
      const error = cause instanceof Error ? cause.message : String(cause)
      this.update(scope, session.id, state => ({ ...state, pending: null,
        exchanges: state.exchanges.map(item => item.id === requestId ? { ...item, state: 'error', error } : item) }))
    } finally {
      if (this.requests.get(key)?.requestId === requestId) this.requests.delete(key)
    }
  }

  async cancel(scope: SideQuestionScope, sessionId: string, userRequested = false): Promise<void> {
    const key = this.key(scope, sessionId)
    if (this.snapshot(scope, sessionId).synced) {
      const requestId = this.snapshot(scope, sessionId).pending
      if (!requestId || !this.current(scope)) return
      const epoch = this.epoch
      try {
        // Stop pressed immediately after Send must follow POST acceptance,
        // otherwise DELETE could arrive before the request exists remotely.
        await this.optimistic.get(key)?.accepted?.catch(() => undefined)
        if (this.epoch !== epoch || !this.current(scope)) return
        const stop = () => Promise.resolve(this.targetSideChatId
          ? window.agentsDock.sideQuestions?.stop?.(scope, sessionId, requestId, this.targetSideChatId)
          : window.agentsDock.sideQuestions?.stop?.(scope, sessionId, requestId))
        const result = await (userRequested ? trackOperation('side_chat_stop_requested', stop, value => Boolean(value)) : stop())
        if (result && this.epoch === epoch && this.current(scope)) this.applySynced(scope, sessionId, result)
      } catch {
        if (this.epoch === epoch && this.current(scope)) this.update(scope, sessionId, state => ({ ...state, error: 'side_question_cancel_failed' }))
      }
      return
    }
    const request = this.requests.get(key)
    if (!request) return
    this.requests.delete(key)
    this.update(scope, sessionId, state => ({ ...state, pending: null,
      exchanges: state.exchanges.map(item => item.id === request.requestId ? { ...item, state: 'cancelled' } : item) }))
    const epoch = this.epoch
    try {
      const stop = () => window.agentsDock.sideQuestions!.cancel(request.scope, sessionId, request.requestId)
      await (userRequested ? trackOperation('side_chat_stop_requested', stop) : stop())
    }
    catch {
      if (this.epoch !== epoch || !this.snapshots.has(key)) return
      this.update(scope, sessionId, state => ({ ...state,
        exchanges: state.exchanges.map(item => item.id === request.requestId && item.state === 'cancelled'
          ? { ...item, state: 'error', error: 'side_question_cancel_failed' } : item) }))
    }
  }
  clear(scope: SideQuestionScope, sessionId: string): void {
    const snapshot = this.snapshot(scope, sessionId)
    const sideChatId = snapshot.sideChatId
    if (snapshot.synced) { void this.clearSynced(scope, sessionId); return }
    void this.cancel(scope, sessionId)
    void window.agentsDock.sideQuestions?.close?.(scope, sessionId, sideChatId).catch(() => undefined)
    this.historyPositions.delete(this.key(scope, sessionId))
    this.update(scope, sessionId, () => emptySnapshot())
  }
  private async clearSynced(scope: SideQuestionScope, sessionId: string): Promise<void> {
    const key = this.key(scope, sessionId)
    const api = window.agentsDock.sideQuestions
    if (!api?.clear || !this.current(scope) || this.clearing.has(key)) return
    const snapshot = this.snapshot(scope, sessionId)
    if (snapshot.revision === undefined) return
    const epoch = this.epoch
    this.clearing.add(key)
    // Clear the draft at the user's action boundary. Anything typed while the
    // server closes the previous conversation belongs to the next one.
    this.update(scope, sessionId, state => ({ ...state, draft: '', runtimeSettings: undefined, submittedRuntimeSettings: undefined }))
    try {
      const result = await api.clear(scope, sessionId, snapshot.sideChatId)
      if (this.epoch !== epoch || !this.current(scope)) return
      this.optimistic.delete(key)
      this.applySynced(scope, sessionId, result)
    } catch {
      if (this.epoch === epoch && this.current(scope)) {
        await (this.reconcile?.() ?? this.refresh(scope, sessionId))
        if (this.epoch !== epoch || !this.current(scope)) return
        this.update(scope, sessionId, state => ({ ...state, error: 'side_chat_sync_failed' }))
      }
    } finally { this.clearing.delete(key) }
  }
  reconcileProfiles(profiles: PublicServerProfile[]): void {
    for (const [key, scope] of this.scopes) {
      const profile = profiles.find(profile => profile.id === scope.profileId)
      if (profile && (!scope.serverIdentity || profile.serverIdentity === scope.serverIdentity)) continue
      const [, sessionId] = JSON.parse(key)
      if (!this.snapshots.get(key)?.synced) this.clear(scope, sessionId)
      this.optimistic.delete(key)
      this.reads.delete(key)
      this.snapshots.delete(key)
      this.scopes.delete(key)
      this.detailsOffsets.delete(key)
      this.historyPositions.delete(key)
    }
  }
  reset(): void {
    this.epoch += 1
    const requests = [...this.requests.values()]
    this.requests.clear()
    for (const [key, snapshot] of this.snapshots) {
      const [, sessionId] = JSON.parse(key)
      if (!snapshot.synced) void window.agentsDock.sideQuestions?.close?.(this.scopes.get(key)!, sessionId, snapshot.sideChatId).catch(() => undefined)
    }
    this.snapshots.clear()
    this.reads.clear()
    this.optimistic.clear()
    this.clearing.clear()
    this.scopes.clear()
    this.detailsOffsets.clear()
    this.historyPositions.clear()
    for (const request of requests) void window.agentsDock.sideQuestions?.cancel(request.scope, request.sessionId, request.requestId).catch(() => undefined)
    for (const listeners of this.listeners.values()) for (const listener of listeners) listener()
  }
}

export interface SideChatTabsSnapshot {
  chats: SideChatSnapshot[]
  selectedId: string
  creating: boolean
  providerDeleteErrorId?: string
  error: string | null
}
interface SideChatEntry {
  controller: SideChatConversationController
  id: string
  conversationId?: string
}
interface SideChatCollection {
  scope: SideQuestionScope
  sessionId: string
  entries: SideChatEntry[]
  selected: SideChatEntry
  listeners: Set<() => void>
  snapshot: SideChatTabsSnapshot
  loaded: boolean
  mutation: number
  createId?: string
  read?: { promise: Promise<void>; dirty: boolean; generation: number }
}

/** Each tab owns its async work. Selecting another tab never retargets a reply. */
export class SideChatController {
  private collections = new Map<string, SideChatCollection>()
  private listeners = new Map<string, Set<() => void>>()
  private key(scope: SideQuestionScope, sessionId: string): string { return JSON.stringify([sideQuestionOwnerKey(scope), sessionId]) }
  private current(scope: SideQuestionScope): boolean {
    const state = useAppStore.getState()
    return state.activeProfileId === scope.profileId && state.profileGeneration === scope.profileGeneration && !state.switchingProfileId
      && (!scope.serverIdentity || state.profiles.find(profile => profile.id === scope.profileId)?.serverIdentity === scope.serverIdentity)
  }
  private multiple(): boolean { return sideChatMultipleAvailable(useAppStore.getState().health) && Boolean(window.agentsDock.sideQuestions?.list) }
  private notify(collection: SideChatCollection): void {
    if (this.collections.get(this.key(collection.scope, collection.sessionId)) !== collection) return
    collection.snapshot = { ...collection.snapshot,
      chats: collection.entries.map(entry => entry.controller.snapshot(collection.scope, collection.sessionId)),
      selectedId: collection.selected.controller.snapshot(collection.scope, collection.sessionId).sideChatId }
    for (const listener of collection.listeners) listener()
  }
  private entry(collection: SideChatCollection, id?: string): SideChatEntry {
    const controller = new SideChatConversationController(id, () => this.refresh(collection.scope, collection.sessionId))
    const entry = { controller, id: controller.snapshot(collection.scope, collection.sessionId).sideChatId }
    controller.subscribe(collection.scope, collection.sessionId, () => {
      const nextId = controller.snapshot(collection.scope, collection.sessionId).sideChatId
      if (entry.id !== nextId) { entry.id = nextId; collection.mutation += 1 }
      this.notify(collection)
    })
    return entry
  }
  private collection(scope: SideQuestionScope, sessionId: string): SideChatCollection {
    const key = this.key(scope, sessionId)
    let collection = this.collections.get(key)
    if (!collection) {
      const listeners = this.listeners.get(key) ?? new Set()
      this.listeners.set(key, listeners)
      collection = { scope, sessionId, entries: [], listeners, loaded: false, mutation: 0,
        snapshot: { chats: [], selectedId: '', creating: false, error: null } } as unknown as SideChatCollection
      collection.selected = this.entry(collection)
      collection.entries = [collection.selected]
      this.collections.set(key, collection)
      this.notify(collection)
    } else if (collection.scope.profileGeneration !== scope.profileGeneration) {
      collection.scope = scope
      collection.loaded = false
      collection.snapshot = { ...collection.snapshot, creating: false, error: null }
      this.notify(collection)
    }
    return collection
  }
  snapshot(scope: SideQuestionScope, sessionId: string): SideChatSnapshot {
    return this.collection(scope, sessionId).selected.controller.snapshot(scope, sessionId)
  }
  tabs(scope: SideQuestionScope, sessionId: string): SideChatTabsSnapshot { return this.collection(scope, sessionId).snapshot }
  subscribe(scope: SideQuestionScope, sessionId: string, listener: () => void): () => void {
    const collection = this.collection(scope, sessionId)
    collection.listeners.add(listener)
    return () => { collection.listeners.delete(listener) }
  }
  select(scope: SideQuestionScope, sessionId: string, sideChatId: string): void {
    const collection = this.collection(scope, sessionId)
    const entry = collection.entries.find(entry => entry.controller.snapshot(scope, sessionId).sideChatId === sideChatId)
    if (!entry || collection.selected === entry) return
    collection.selected = entry
    this.notify(collection)
  }
  setDraft(scope: SideQuestionScope, sessionId: string, draft: string): void { this.collection(scope, sessionId).selected.controller.setDraft(scope, sessionId, draft) }
  setRuntimeSettings(scope: SideQuestionScope, session: Session, settings: { model?: string; effort: string }): void {
    this.collection(scope, session.id).selected.controller.setRuntimeSettings(scope, session, settings)
  }
  detailsScroll(scope: SideQuestionScope, sessionId: string): number { return this.collection(scope, sessionId).selected.controller.detailsScroll(scope, sessionId) }
  saveDetailsScroll(scope: SideQuestionScope, sessionId: string, offset: number): void { this.collection(scope, sessionId).selected.controller.saveDetailsScroll(scope, sessionId, offset) }
  historyScroll(scope: SideQuestionScope, sessionId: string): SideChatScrollPosition | undefined { return this.collection(scope, sessionId).selected.controller.historyScroll(scope, sessionId) }
  saveHistoryScroll(scope: SideQuestionScope, sessionId: string, sideChatId: string, position: SideChatScrollPosition): void {
    const entry = this.collection(scope, sessionId).entries.find(entry => entry.controller.snapshot(scope, sessionId).sideChatId === sideChatId)
    entry?.controller.saveHistoryScroll(scope, sessionId, sideChatId, position)
  }
  send(scope: SideQuestionScope, session: Session): Promise<void> { return this.collection(scope, session.id).selected.controller.send(scope, session) }
  cancel(scope: SideQuestionScope, sessionId: string, userRequested = false): Promise<void> { return this.collection(scope, sessionId).selected.controller.cancel(scope, sessionId, userRequested) }
  clear(scope: SideQuestionScope, sessionId: string): void {
    const collection = this.collection(scope, sessionId)
    if (this.multiple() && !collection.loaded) return
    collection.selected.controller.clear(scope, sessionId)
  }

  async create(scope: SideQuestionScope, sessionId: string): Promise<void> {
    const api = window.agentsDock.sideQuestions
    const collection = this.collection(scope, sessionId)
    if (!this.multiple() || !api?.create || !this.current(scope) || !collection.loaded || collection.snapshot.creating) return
    // Retrying a lost acknowledgement uses the same ID, so it cannot create a second tab.
    const id = collection.createId ??= crypto.randomUUID()
    collection.snapshot = { ...collection.snapshot, creating: true, error: null }
    const mutation = ++collection.mutation
    this.notify(collection)
    const current = () => this.current(scope) && this.collections.get(this.key(scope, sessionId)) === collection
    try {
      const chat = await api.create(scope, sessionId, id)
      if (!current()) return
      const findCreated = () => collection.entries.find(entry => entry.id === chat.side_chat_id
        || chat.conversation_id && entry.conversationId === chat.conversation_id)
      let entry = findCreated()
      if (!entry && collection.mutation !== mutation) {
        // A change notice can expose the new tab before this response; the tab may already be deleted.
        await this.refresh(scope, sessionId)
        if (!current() || collection.snapshot.error) return
        entry = findCreated()
        if (!entry) { collection.createId = undefined; return }
      }
      if (!entry) { entry = this.entry(collection, chat.side_chat_id); collection.entries.push(entry) }
      entry.conversationId = chat.conversation_id
      entry.controller.applySynced(scope, sessionId, chat)
      collection.selected = entry
      collection.createId = undefined
      collection.mutation += 1
    } catch {
      if (current()) collection.snapshot = { ...collection.snapshot, error: 'side_chat_sync_failed' }
    } finally {
      if (current()) { collection.snapshot = { ...collection.snapshot, creating: false }; this.notify(collection) }
    }
  }

  private applyList(collection: SideChatCollection, result: SyncedSideChatList): void {
    const { scope, sessionId, entries: previous } = collection
    if (result.session_id !== sessionId || !result.side_chats.length) throw new Error('side_question_invalid_response')
    const entries = result.side_chats.map((chat, index) => {
      const entry = previous.find(entry => entry.id === chat.side_chat_id)
        ?? previous.find(entry => chat.conversation_id && entry.conversationId === chat.conversation_id)
        ?? (!collection.loaded && index === 0 ? previous[0] : this.entry(collection, chat.side_chat_id))
      entry.conversationId = chat.conversation_id
      entry.controller.applySynced(scope, sessionId, chat)
      entry.controller.target(entry.id)
      return entry
    })
    const survivors = new Set(entries)
    if (!survivors.has(collection.selected)) {
      const index = previous.indexOf(collection.selected)
      let next: SideChatEntry | undefined
      for (let distance = 1; distance < previous.length && !next; distance++) {
        const right = previous[index + distance]
        const left = previous[index - distance]
        if (survivors.has(right)) next = right
        else if (survivors.has(left)) next = left
      }
      collection.selected = next ?? entries[0]
    }
    if (entries.length !== previous.length || entries.some((entry, index) => previous[index] !== entry)) collection.mutation += 1
    collection.entries = entries
    collection.loaded = true
    collection.snapshot = { ...collection.snapshot, error: null }
    for (const entry of previous) if (!survivors.has(entry)) entry.controller.reset()
    this.notify(collection)
  }

  async remove(scope: SideQuestionScope, sessionId: string, sideChatId: string, deleteScope?: SideChatDeleteScope): Promise<boolean> {
    const remove = window.agentsDock.sideQuestions?.remove
    if (!remove || !this.current(scope) || !sideChatDeleteAvailable(useAppStore.getState().health)) return false
    const collection = this.collection(scope, sessionId)
    const target = collection.entries.find(entry => entry.id === sideChatId)
    if (!collection.loaded || !target) return false
    const current = () => this.current(scope) && this.collections.get(this.key(scope, sessionId)) === collection
    const mutation = ++collection.mutation
    const request = () => deleteScope ? remove(scope, sessionId, sideChatId, deleteScope) : remove(scope, sessionId, sideChatId)
    let providerFailed = false
    let acknowledged = false
    try {
      const list = await request()
      acknowledged = true
      if (!current()) return false
      // An older DELETE response may predate another tab being created, reset or removed.
      if (collection.mutation === mutation) this.applyList(collection, list)
      else await this.refresh(scope, sessionId)
    } catch (error) {
      if (!current()) return false
      providerFailed = /\bside_question_http_502\b/.test(String(error))
      // A lost acknowledgement can follow a committed delete. Read back before offering a retry.
      await this.refresh(scope, sessionId)
    }
    if (!current()) return false
    const stillPresent = collection.entries.some(entry => entry.id === sideChatId
      || target.conversationId && entry.conversationId === target.conversationId)
    if (!collection.snapshot.error && !stillPresent) {
      if (!deleteScope || acknowledged) return true
      // A missing tab alone cannot tell which scope won on another client.
      // An idempotent retry checks the scope recorded when the server removed it.
      try { await request(); return current() } catch {
        if (!current()) return false
        collection.snapshot = { ...collection.snapshot, error: 'side_chat_delete_unconfirmed' }
        this.notify(collection)
        return false
      }
    }
    if (stillPresent && providerFailed && !collection.snapshot.error) {
      collection.snapshot = { ...collection.snapshot, providerDeleteErrorId: sideChatId }
    } else {
      collection.snapshot = { ...collection.snapshot, error: 'side_chat_sync_failed' }
    }
    this.notify(collection)
    return false
  }

  async refresh(scope: SideQuestionScope, sessionId: string): Promise<void> {
    const collection = this.collection(scope, sessionId)
    if (!this.multiple()) return collection.selected.controller.refresh(scope, sessionId)
    const list = window.agentsDock.sideQuestions?.list
    if (!list || !this.current(scope)) return
    if (collection.read?.generation === scope.profileGeneration) { collection.read.dirty = true; return collection.read.promise }
    const record = { promise: Promise.resolve(), dirty: false, generation: scope.profileGeneration }
    collection.snapshot = { ...collection.snapshot, error: null }
    const current = () => this.current(scope) && this.collections.get(this.key(scope, sessionId)) === collection && collection.read === record
    record.promise = (async () => {
      do {
        record.dirty = false
        const mutation = collection.mutation
        try {
          const result = await list(scope, sessionId)
          if (!current()) return
          if (mutation !== collection.mutation) { record.dirty = true; continue }
          this.applyList(collection, result)
        } catch {
          if (current()) { collection.snapshot = { ...collection.snapshot, error: 'side_chat_sync_failed' }; this.notify(collection) }
          return
        }
      } while (record.dirty && current())
    })().finally(() => { if (collection.read === record) collection.read = undefined })
    collection.read = record
    return record.promise
  }

  connect(scope: SideQuestionScope, session: Session): () => void {
    const collection = this.collection(scope, session.id)
    if (!this.multiple()) return collection.selected.controller.connect(scope, session)
    void this.refresh(scope, session.id)
    const owned = (event: { profileId: string; profileGeneration: number; sessionId: string }) =>
      event.profileId === scope.profileId && event.profileGeneration === scope.profileGeneration && event.sessionId === session.id && this.current(scope)
    const changed = window.agentsDock.events?.on('side-chat:changed', event => {
      if (!owned(event)) return
      const entry = event.sideChatId && collection.entries.find(entry => entry.id === event.sideChatId)
      if (!entry) { void this.refresh(scope, session.id); return }
      if (event.revision > (entry.controller.snapshot(scope, session.id).revision ?? -1)) void entry.controller.refresh(scope, session.id)
    })
    const app = useAppStore.getState()
    let live = (app.syncBySession[session.id]?.status ?? (app.syncSessionId === session.id ? app.syncStatus : undefined)) === 'live'
    const reconnected = window.agentsDock.events?.on('server:sync', event => {
      if (!owned(event)) return
      const wasLive = live
      live = event.state === 'live'
      if (live && !wasLive) void this.refresh(scope, session.id)
    })
    return () => { changed?.(); reconnected?.() }
  }
  reconcileProfiles(profiles: PublicServerProfile[]): void {
    for (const [key, collection] of this.collections) {
      for (const entry of collection.entries) entry.controller.reconcileProfiles(profiles)
      const profile = profiles.find(profile => profile.id === collection.scope.profileId)
      if (profile && (!collection.scope.serverIdentity || profile.serverIdentity === collection.scope.serverIdentity)) continue
      this.collections.delete(key)
    }
  }
  reset(): void {
    const collections = [...this.collections.values()]
    this.collections.clear()
    for (const collection of collections) {
      for (const entry of collection.entries) entry.controller.reset()
      for (const listener of collection.listeners) listener()
    }
  }
}
