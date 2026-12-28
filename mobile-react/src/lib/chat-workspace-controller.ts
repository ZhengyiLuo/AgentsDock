import { editWorkspaceDocument, type SharedWorkspace, type WorkspaceDocument, type WorkspaceEdit, type WorkspaceSnapshot } from './chat-workspaces'

interface WorkspaceTransport {
  workspaceLayout(): Promise<WorkspaceSnapshot | null>
  saveWorkspaceLayout(revision: number, document: WorkspaceDocument): Promise<{ snapshot: WorkspaceSnapshot; conflict: boolean }>
  watchWorkspaceLayout(listener: (snapshot: WorkspaceSnapshot) => void): () => void
}

type Status = 'loading' | 'ready' | 'offline' | 'unsupported' | 'error'
interface State { workspaces: SharedWorkspace[]; status: Status }
const offlineError = () => new Error('Reconnect to this server to change workspaces.')

export class ChatWorkspaceController {
  private state: State = { workspaces: [], status: 'loading' }
  private snapshot: WorkspaceSnapshot | null = null
  private epoch = 0
  private read = 0
  private stopWatch?: () => void
  private active = false
  private readonly listeners = new Set<() => void>()
  // If the response is lost after the server commits, a repeated submit must
  // use the original workspace ID. Distinct successful creates may share titles.
  private readonly pendingCreations = new Map<string, string>()

  constructor(private readonly transport: WorkspaceTransport, private readonly isCurrent: () => boolean) {}

  getState = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private notify(status: Status, workspaces = this.snapshot?.document.workspaces ?? this.state.workspaces) {
    if (this.state.status === status && this.state.workspaces === workspaces) return
    this.state = { status, workspaces }
    for (const listener of this.listeners) listener()
  }

  private live(epoch: number) { return this.active && this.epoch === epoch && this.isCurrent() }

  private accept(snapshot: WorkspaceSnapshot) {
    if (!this.snapshot || snapshot.revision > this.snapshot.revision) this.snapshot = snapshot
    this.notify('ready')
  }

  start() {
    if (this.active || !this.isCurrent()) return
    this.active = true
    // A restored server may legitimately restart revision numbering. A fresh
    // connection reads its authoritative base before it can submit edits.
    this.snapshot = null
    void this.refresh()
  }

  stop() {
    this.active = false
    this.epoch++
    this.stopWatch?.()
    this.stopWatch = undefined
    this.notify('offline')
  }

  refresh = async (): Promise<void> => {
    const epoch = this.epoch
    if (!this.live(epoch)) return
    const read = ++this.read
    if (!this.snapshot) this.notify('loading')
    try {
      const snapshot = await this.transport.workspaceLayout()
      if (!this.live(epoch) || this.read !== read) return
      if (snapshot === null) {
        this.stopWatch?.()
        this.stopWatch = undefined
        this.snapshot = null
        this.notify('unsupported', [])
        return
      }
      this.accept(snapshot)
      if (!this.stopWatch) this.stopWatch = this.transport.watchWorkspaceLayout(next => {
        if (this.live(epoch)) this.accept(next)
      })
    } catch {
      if (this.live(epoch) && this.read === read) this.notify(this.snapshot ? 'ready' : 'error')
    }
  }

  createWorkspace = async (name: string, sessionId?: string): Promise<SharedWorkspace> => {
    const title = name.trim()
    if (!title) throw new Error('Enter a workspace name.')
    const key = JSON.stringify([title, sessionId])
    const id = this.pendingCreations.get(key) ?? globalThis.crypto?.randomUUID?.() ?? `workspace-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    this.pendingCreations.set(key, id)
    const result = await this.apply({ kind: 'create', workspaceId: id, title, sessionId })
    if (this.pendingCreations.get(key) === id) this.pendingCreations.delete(key)
    return result
  }

  addChat = (workspaceId: string, sessionId: string) => this.apply({ kind: 'add', workspaceId, sessionId })
  renameWorkspace = (workspaceId: string, title: string) => this.apply({ kind: 'rename', workspaceId, title })
  removeChat = (workspaceId: string, sessionId: string) => this.apply({ kind: 'remove', workspaceId, sessionId })
  moveChatBefore = (workspaceId: string, sessionId: string, beforeId: string) => this.apply({ kind: 'moveBefore', workspaceId, sessionId, beforeId })

  private async apply(edit: WorkspaceEdit): Promise<SharedWorkspace> {
    const epoch = this.epoch
    // Replay only this intent against the latest document on a CAS conflict.
    // Remote renames, reorders, occupancy and unrelated layouts are untouched.
    for (let attempt = 0; attempt < 4; attempt++) {
      if (!this.live(epoch) || this.state.status !== 'ready' || !this.snapshot) throw offlineError()
      const previous = this.snapshot
      const document = editWorkspaceDocument(previous.document, edit)
      if (document !== previous.document) {
        const result = await this.transport.saveWorkspaceLayout(previous.revision, document)
        if (!this.live(epoch)) throw offlineError()
        this.accept(result.snapshot)
        if (result.conflict) continue
      }
      const workspace = this.snapshot.document.workspaces.find(item => item.id === edit.workspaceId)
      if (!workspace) throw new Error('This workspace is no longer available.')
      return workspace
    }
    throw new Error('The workspace changed on another device. Try again.')
  }
}
