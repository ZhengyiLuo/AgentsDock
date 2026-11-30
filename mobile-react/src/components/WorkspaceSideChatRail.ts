import { createContext, useContext } from 'react'

type SideChatRail = {
  available: boolean
  open: boolean
  toggle: () => void
  close: () => void
  preferredWidth: number | null
  setPreferredWidth: (width: number) => void
}

export const WorkspaceSideChatRailContext = createContext<SideChatRail | null>(null)
export const WorkspaceRailSpaceContext = createContext(false)
export const WorkspaceRailCoveredContext = createContext((_covered: boolean) => {})
export const useSideChatRail = () => useContext(WorkspaceSideChatRailContext)
export const useSetWorkspaceRailCovered = () => useContext(WorkspaceRailCoveredContext)
export const useWorkspaceRailSpace = () => useContext(WorkspaceRailSpaceContext)
