import type { WorkspaceProfileScope } from './types'
export interface SharedWorkspace {
  id: string
  title: string | null
  paneCount: 1 | 2 | 3 | 4
  panes: Record<string, string | null>
  threePaneLayout: 'split' | 'columns'
}
export interface WorkspaceDocument { workspaces: SharedWorkspace[] }
export interface WorkspaceSnapshot { revision: number; document: WorkspaceDocument; updated_at: string | null }
export interface WorkspaceNotice extends WorkspaceProfileScope { snapshot: WorkspaceSnapshot }
export function parseWorkspaceSnapshot(value: unknown): WorkspaceSnapshot {
  const s = value as WorkspaceSnapshot
  if (!s || !Number.isSafeInteger(s.revision) || s.revision < 0 || !Array.isArray(s.document?.workspaces)) throw Error('Invalid workspace layout response')
  const ids = new Set<string>()
  for (const w of s.document.workspaces) {
    if (!w || typeof w.id !== 'string' || !w.id || ids.has(w.id) || ![1,2,3,4].includes(w.paneCount)
      || !w.panes || Array.isArray(w.panes) || typeof w.panes !== 'object'
      || Object.entries(w.panes).some(([key,id]) => !['primary','secondary','tertiary','quaternary'].includes(key) || id !== null && typeof id !== 'string')
      || w.title !== null && typeof w.title !== 'string'
      || !['split','columns'].includes(w.threePaneLayout)) throw Error('Invalid workspace layout response')
    ids.add(w.id)
  }
  return s
}
