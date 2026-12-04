export const workspacePanes = ['primary', 'secondary', 'tertiary', 'quaternary'] as const
type Pane = typeof workspacePanes[number]
type PaneCount = 1 | 2 | 3 | 4

export interface SharedWorkspace {
  id: string
  title: string | null
  paneCount: PaneCount
  panes: Partial<Record<Pane, string | null>>
  threePaneLayout: 'split' | 'columns'
}
export interface WorkspaceDocument { workspaces: SharedWorkspace[] }
export interface WorkspaceSnapshot { revision: number; document: WorkspaceDocument }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseWorkspaceSnapshot(value: unknown): WorkspaceSnapshot {
  const invalid = () => new Error('The server returned an invalid workspace layout.')
  if (!record(value) || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0
    || !record(value.document) || !Array.isArray(value.document.workspaces)) throw invalid()
  const ids = new Set<string>()
  for (const workspace of value.document.workspaces) {
    if (!record(workspace) || typeof workspace.id !== 'string' || !workspace.id || ids.has(workspace.id)
      || (workspace.title !== null && typeof workspace.title !== 'string')
      || typeof workspace.paneCount !== 'number' || ![1, 2, 3, 4].includes(workspace.paneCount)
      || (workspace.threePaneLayout !== 'split' && workspace.threePaneLayout !== 'columns') || !record(workspace.panes)
      || Object.entries(workspace.panes).some(([key, id]) => !workspacePanes.includes(key as Pane) || (id !== null && typeof id !== 'string'))) throw invalid()
    ids.add(workspace.id)
  }
  return { revision: value.revision as number, document: value.document as unknown as WorkspaceDocument }
}

// Preserve pane order, including retained assignments in a smaller desktop layout.
export function workspaceChatIds(workspace: SharedWorkspace): string[] {
  const ids = workspacePanes.map(pane => workspace.panes[pane]).filter((id): id is string => Boolean(id))
  return [...new Set(ids)]
}

export function availableWorkspaceSlot(workspace: SharedWorkspace): boolean {
  return workspacePanes.some(pane => !workspace.panes[pane])
}

export type WorkspaceEdit =
  | { kind: 'create'; workspaceId: string; title: string; sessionId?: string }
  | { kind: 'add'; workspaceId: string; sessionId: string }

export function editWorkspaceDocument(document: WorkspaceDocument, edit: WorkspaceEdit): WorkspaceDocument {
  const existing = document.workspaces.find(workspace => workspace.id === edit.workspaceId)
  if (edit.kind === 'create') {
    if (existing) return document
    const title = edit.title.trim()
    if (!title) throw new Error('Enter a workspace name.')
    const workspace: SharedWorkspace = {
      id: edit.workspaceId, title, paneCount: 1, threePaneLayout: 'split',
      panes: { primary: edit.sessionId ?? null, secondary: null, tertiary: null, quaternary: null },
    }
    return { ...document, workspaces: [...document.workspaces, workspace] }
  }
  if (!existing) throw new Error('This workspace is no longer available.')
  if (!edit.sessionId) throw new Error('Choose a chat to add.')
  if (workspaceChatIds(existing).includes(edit.sessionId)) return document
  const index = workspacePanes.findIndex(pane => !existing.panes[pane])
  if (index < 0) throw new Error('This workspace already has four chats.')
  const changed: SharedWorkspace = {
    ...existing,
    panes: { ...existing.panes, [workspacePanes[index]]: edit.sessionId },
    paneCount: Math.max(existing.paneCount, index + 1) as PaneCount,
  }
  return { ...document, workspaces: document.workspaces.map(workspace => workspace === existing ? changed : workspace) }
}
