import type { Session } from '../types'

export function chatFolders(folderOrder: readonly string[], sessions: readonly Pick<Session, 'folder'>[]): string[] {
  const folders = new Set(['General'])
  const include = (value?: string | null) => {
    const name = value?.trim()
    if (name && name !== 'Pinned' && name !== 'Archived') folders.add(name)
  }
  for (const name of folderOrder) include(name)
  for (const session of sessions) include(session.folder)
  return [...folders]
}
