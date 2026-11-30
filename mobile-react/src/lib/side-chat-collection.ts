import { newSideChatRequestId, SideChatController, type SideChatPendingReceipt, type SideChatState, type SideChatTransport } from './side-chat-controller'
import type { SyncedSideChat } from './side-chat'

export interface SideChatCollectionTransport extends SideChatTransport {
  listSyncedSideChats(sessionId: string): Promise<SyncedSideChat[]>
  createSyncedSideChat(sessionId: string, sideChatId: string): Promise<SyncedSideChat>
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
}

const emptyState: SideChatCollectionState = {
  snapshot: null, loading: false, mutating: false, error: null, chats: [], selectedId: null, creating: false,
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
    if (!this.current() || !this.selected || !id) return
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
        this.batch = true
        try {
          const next = new Map<string, SideChatController>()
          for (const chat of chats) {
            const key = chatKey(chat), entry = this.entry(key)
            entry.accept(chat)
            next.set(key, entry)
          }
          for (const [key, entry] of this.entries) {
            if (!next.has(key)) { entry.dispose(); this.memory.receipts.delete(key) }
          }
          this.entries = next
          this.selected = this.memory.selected && next.has(this.memory.selected) ? this.memory.selected : next.keys().next().value
          this.memory.selected = this.selected
          this.collectionError = null
        } finally { this.batch = false }
        this.notify()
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
    this.dirty = false
    this.state = emptyState
  }
}
