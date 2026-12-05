import { newSideChatRequestId, SideChatController, type SideChatPendingReceipt, type SideChatState, type SideChatTransport } from './side-chat-controller'
import type { SideChatDeleteScope, SyncedSideChat } from './side-chat'

export interface SideChatCollectionTransport extends SideChatTransport {
  listSyncedSideChats(sessionId: string): Promise<SyncedSideChat[]>
  createSyncedSideChat(sessionId: string, sideChatId: string): Promise<SyncedSideChat>
  removeSyncedSideChat(sessionId: string, sideChatId: string, scope?: SideChatDeleteScope): Promise<SyncedSideChat[]>
}

export interface SideChatSelection {
  selected?: string
  creationId?: string
  drafts: Map<string, string>
  receipts: Map<string, SideChatPendingReceipt>
}

export interface SideChatCollectionState extends SideChatState {
  chats: SyncedSideChat[]
  selectedId: string | null
  creating: boolean
  removingId: string | null
}

const emptyState: SideChatCollectionState = {
  snapshot: null, loading: false, mutating: false, error: null, chats: [], selectedId: null, creating: false, removingId: null,
}
const chatKey = (chat: SyncedSideChat) => chat.conversation_id ?? chat.side_chat_id

/** Collection reads own tab membership; each conversation owns its revisions, writes and late receipts. */
export class SideChatCollectionController {
  private entries = new Map<string, SideChatController>()
  private listeners = new Set<() => void>()
  private state = emptyState
  private selected: string | undefined
  private selectionVersion = 0
  private membershipVersion = 0
  private collectionError: string | null = null
  private creating = false
  private removingId: string | null = null
  private batch = false
  private active = false
  private epoch = 0
  private listRead: Promise<void> | null = null
  private dirty = false

  constructor(private readonly transport: SideChatCollectionTransport, private readonly sessionId: string,
    private readonly valid: () => boolean, private readonly limit: number,
    private readonly multiple: boolean, private readonly memory: SideChatSelection) {}

  private current = () => this.active && this.valid()
  getSnapshot = () => this.state
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  private notify = () => {
    if (this.batch || !this.current()) return
    const selected = this.selected ? this.entries.get(this.selected)?.getSnapshot() : undefined
    this.state = { ...(selected || emptyState),
      chats: Array.from(this.entries.values()).flatMap(entry => entry.getSnapshot().snapshot ?? []),
      selectedId: selected?.snapshot?.side_chat_id ?? null, creating: this.creating,
      removingId: this.removingId,
      loading: Boolean(selected?.loading || (!selected && this.listRead)),
      error: this.collectionError ?? selected?.error ?? null,
    }
    for (const fn of this.listeners) fn()
  }
  private entry(key: string): SideChatController {
    const existing = this.entries.get(key)
    if (existing) return existing
    const receipt = this.memory.receipts.get(key) ?? { current: null }
    this.memory.receipts.set(key, receipt)
    const entry = new SideChatController(this.transport, this.sessionId, this.current, this.limit,
      newSideChatRequestId, receipt, this.multiple, this.memory.drafts)
    entry.subscribe(this.notify)
    this.entries.set(key, entry)
    return entry
  }
  private entryForId(id?: string) {
    if (id) for (const entry of this.entries.values()) {
      if (entry.getSnapshot().snapshot?.side_chat_id === id) return entry
    }
  }
  activeConversation(id: string | null): SideChatController | undefined {
    if (!this.current() || !this.selected || !id || this.removingId === id) return
    const entry = this.entries.get(this.selected)
    return entry?.getSnapshot().snapshot?.side_chat_id === id ? entry : undefined
  }
  select = (id: string) => {
    const entry = this.entryForId(id)
    const snapshot = entry?.getSnapshot().snapshot
    if (!this.current() || !this.multiple || !snapshot || !entry || this.selected === chatKey(snapshot)) return
    this.selectionVersion++
    this.memory.selected = this.selected = chatKey(snapshot)
    this.collectionError = null
    this.notify()
    void entry.refresh()
  }

  create = async (): Promise<void> => {
    if (!this.current() || !this.multiple || this.creating || !this.entries.size) return
    const epoch = this.epoch, selectionVersion = this.selectionVersion
    const id = this.memory.creationId ?? newSideChatRequestId()
    this.memory.creationId = id
    this.creating = true
    this.collectionError = null
    this.notify()
    try {
      const chat = await this.transport.createSyncedSideChat(this.sessionId, id)
      if (!this.current() || epoch !== this.epoch) return
      this.membershipVersion++
      this.entry(chatKey(chat)).accept(chat)
      if (this.selectionVersion === selectionVersion) this.memory.selected = this.selected = chatKey(chat)
      this.memory.creationId = undefined
    } catch (err) {
      if (!this.current() || epoch !== this.epoch) return
      await this.refresh()
      if (!this.current() || epoch !== this.epoch) return
      const created = this.entryForId(id)?.getSnapshot().snapshot
      if (created) {
        this.memory.creationId = undefined
        if (this.selectionVersion === selectionVersion) this.memory.selected = this.selected = chatKey(created)
      } else {
        const status = err && typeof err === 'object' && 'status' in err ? err.status : null
        if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408) this.memory.creationId = undefined
        this.collectionError = err instanceof Error ? err.message : 'Could not create side chat.'
      }
    } finally {
      if (this.current() && epoch === this.epoch) { this.creating = false; this.notify() }
    }
  }

  private applyList(chats: SyncedSideChat[]) {
    this.batch = true
    try {
      const previous = [...this.entries.keys()]
      const next = new Map<string, SideChatController>()
      for (const chat of chats) {
        const key = chatKey(chat), entry = this.entry(key)
        entry.accept(chat)
        next.set(key, entry)
      }
      for (const [key, entry] of this.entries) {
        if (next.has(key)) continue
        const id = entry.getSnapshot().snapshot?.side_chat_id
        if (id) this.memory.drafts.delete(id)
        entry.dispose()
        this.memory.receipts.delete(key)
      }
      this.entries = next
      let selected = this.memory.selected
      if (!selected || !next.has(selected)) {
        const index = selected ? previous.indexOf(selected) : -1
        selected = undefined
        for (let distance = 1; index >= 0 && distance < previous.length && !selected; distance++) {
          selected = [previous[index + distance], previous[index - distance]].find(key => next.has(key))
        }
      }
      this.memory.selected = this.selected = selected ?? next.keys().next().value
      if (previous.length !== next.size || [...next.keys()].some((key, index) => previous[index] !== key)) this.membershipVersion++
      this.collectionError = null
    } finally { this.batch = false }
    this.notify()
  }

  remove = async (id: string, scope?: SideChatDeleteScope): Promise<boolean> => {
    const target = this.activeConversation(id)?.getSnapshot()
    if (!this.multiple || !target?.snapshot || target.mutating || this.removingId || this.creating) return false
    const key = chatKey(target.snapshot), epoch = this.epoch, version = ++this.membershipVersion
    const current = () => this.current() && epoch === this.epoch
    const request = () => this.transport.removeSyncedSideChat(this.sessionId, id, scope)
    this.removingId = id
    this.collectionError = null
    this.notify()
    try {
      let acknowledged = false
      let providerFailed = false
      try {
        const chats = await request()
        if (!current()) return false
        acknowledged = true
        if (version === this.membershipVersion) this.applyList(chats)
        else await this.refresh()
      } catch (error) {
        if (!current()) return false
        providerFailed = error instanceof Error && 'status' in error && error.status === 502
        // A GET already in flight may have sampled the list before the DELETE.
        // Reconcile its outcome with a read started after the request failed.
        if (this.listRead) await this.listRead
        if (!current()) return false
        await this.refresh()
      }
      if (!current() || this.collectionError) return false
      if (this.entries.has(key) || this.entryForId(id)) {
        this.collectionError = providerFailed ? 'Codex could not confirm deletion. Try removing the side chat again.' : 'Could not remove side chat. Please try again.'
        return false
      }
      // A missing tab proves local removal only. Repeating the scoped request
      // checks the server's recorded deletion scope after a lost acknowledgement.
      if (scope && !acknowledged) {
        try { await request() } catch {
          if (current()) this.collectionError = 'The tab is gone. The server could not confirm what happened to its provider history.'
          return false
        }
      }
      return current()
    } finally {
      if (current()) { this.removingId = null; this.notify() }
    }
  }

  refresh = (): Promise<void> => {
    if (!this.current()) return Promise.resolve()
    if (!this.multiple) return this.entry('default').refresh()
    if (this.listRead) return this.listRead
    const epoch = this.epoch
    const current = () => this.current() && epoch === this.epoch
    const read = async () => {
      do {
        this.dirty = false
        const version = this.membershipVersion
        const chats = await this.transport.listSyncedSideChats(this.sessionId)
        if (!current()) return
        if (version !== this.membershipVersion) { this.dirty = true; continue }
        this.applyList(chats)
      } while (this.dirty && current())
    }
    this.listRead = Promise.resolve().then(read).catch(err => {
      if (current()) this.collectionError = err instanceof Error ? err.message : 'Could not load side chats.'
    }).finally(() => {
      if (current()) { this.listRead = null; this.notify() }
    })
    this.notify()
    return this.listRead
  }

  invalidate = (revision: number, id?: string) => {
    if (!this.current()) return
    if (!this.multiple) { this.entry('default').invalidate(revision); return }
    const entry = this.entryForId(id)
    if (entry) entry.invalidate(revision)
    else if (this.listRead) this.dirty = true
    else void this.refresh()
  }
  activate() {
    this.active = true
    this.epoch++
    if (!this.multiple) { this.selected = 'default'; this.entry('default') }
  }
  dispose() {
    this.active = false
    this.epoch++
    for (const entry of this.entries.values()) entry.dispose()
    this.entries.clear()
    this.listRead = null
    this.creating = false
    this.removingId = null
    this.dirty = false
    this.state = emptyState
  }
}
