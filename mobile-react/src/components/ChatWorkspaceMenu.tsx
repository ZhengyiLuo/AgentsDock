import { createContext, useContext, useLayoutEffect, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react-native'
import { useAppStore } from '../store/useAppStore'

export type WorkspaceMenuItem = { id: string; title: string; icon: LucideIcon; disabled?: boolean; run?: () => void }
export type ProviderMenuTrigger = (open?: () => void, status?: string) => ReactNode

// The header owns the provider presenters. The open dropdown subscribes to their
// current actions, including changes when the phone folds or another chat opens.
export function createWorkspaceDropdown() {
  const empty: WorkspaceMenuItem[] = []
  let source: { owner: string; items: WorkspaceMenuItem[]; isCurrent: () => boolean } | undefined
  const listeners = new Set<() => void>()
  function notify() { for (const listener of listeners) listener() }
  return {
    snapshot: () => source?.items ?? empty,
    owner: () => source?.owner,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    publish(owner: string, items: WorkspaceMenuItem[], isCurrent: () => boolean) {
      const next = { owner, items, isCurrent }
      source = next
      notify()
      return () => { if (source === next) { source = undefined; notify() } }
    },
    run(id: string, owner = source?.owner) {
      if (!source || source.owner !== owner || !source.isCurrent()) return
      const item = source.items.find(action => action.id === id)
      if (item && !item.disabled) item.run?.()
    },
  }
}

const emptyDropdown = createWorkspaceDropdown()
export const WorkspaceDropdownContext = createContext<ReturnType<typeof createWorkspaceDropdown> | null>(null)
export function useWorkspaceDropdown() { return useContext(WorkspaceDropdownContext) ?? emptyDropdown }

export function WorkspaceDropdownPublisher({ items, sessionId, workspaceId }: {
  items: WorkspaceMenuItem[]; sessionId: string; workspaceId: string
}) {
  const dropdown = useContext(WorkspaceDropdownContext)
  const profile = useAppStore(state => state.activeProfileId)
  const generation = useAppStore(state => state.profileGeneration)
  useLayoutEffect(() => dropdown?.publish(JSON.stringify([profile, generation, sessionId, workspaceId]), items, () => {
    const state = useAppStore.getState()
    return state.activeProfileId === profile && state.profileGeneration === generation && state.selectedSessionId === sessionId
      && !state.switchingProfileId && !state.workspaceAdopting
  }), [dropdown, generation, items, profile, sessionId, workspaceId])
  return null
}
