import { createContext, useContext, useLayoutEffect, type ReactNode } from 'react'

type SideChatRail = {
  inlinePaneAvailable: boolean
  showComposerButton: boolean
  open: boolean
  toggle: () => void
  close: () => void
  preferredWidth: number | null
  setPreferredWidth: (width: number) => void
}

export const WorkspaceSideChatRailContext = createContext<SideChatRail | null>(null)
export const WorkspacePaneLayoutContext = createContext({
  resizable: false,
  sideChatOpen: false,
  closeSideChat: () => {},
})
export type WorkspaceRailSurface = 'chat' | 'list' | 'covered'
export const WorkspaceRailSurfaceContext = createContext((_surface: WorkspaceRailSurface) => {})
export const useSideChatRail = () => useContext(WorkspaceSideChatRailContext)
export const useSetWorkspaceRailSurface = () => useContext(WorkspaceRailSurfaceContext)
export const useWorkspacePaneLayout = () => useContext(WorkspacePaneLayoutContext)

export const workspaceRailSlots = ['list', 'tools', 'codex-context', 'claude-context', 'runtime', 'sync'] as const
type Slot = typeof workspaceRailSlots[number]
type SlotContents = Partial<Record<Slot, ReactNode>>

// Keep presenters and their state under the owning chat's providers. Only
// their native buttons mount outside the safe-area container, in the strip.
export function createWorkspaceRailRegistry() {
  let items: SlotContents = {}
  const listeners = new Set<() => void>()
  const publish = () => { for (const listener of listeners) listener() }
  return {
    snapshot: () => items,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    mount(slot: Slot, content: ReactNode) {
      items = { ...items, [slot]: content }
      publish()
      return () => {
        if (items[slot] !== content) return
        const next = { ...items }
        delete next[slot]
        items = next
        publish()
      }
    },
  }
}

export const WorkspaceChatActionsContext = createContext<ReturnType<typeof createWorkspaceRailRegistry> | null>(null)
export const WorkspaceListActionsContext = createContext<ReturnType<typeof createWorkspaceRailRegistry> | null>(null)
export const useWorkspaceListActions = () => useContext(WorkspaceListActionsContext)
export const useWorkspaceChatActions = () => useContext(WorkspaceChatActionsContext)

export function WorkspaceChatActionSlot({ slot, children }: { slot: Slot; children: ReactNode }) {
  const registry = useContext(slot === 'list' ? WorkspaceListActionsContext : WorkspaceChatActionsContext)
  useLayoutEffect(() => registry?.mount(slot, children), [registry, slot, children])
  return registry ? null : children
}
