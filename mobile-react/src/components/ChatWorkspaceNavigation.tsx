import { useRef, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useChatWorkspaces } from '../hooks/useChatWorkspaces'
import { workspaceChatIds } from '../lib/chat-workspaces'
import { profileNamespace } from '../lib/server-profiles'
import { useAppStore } from '../store/useAppStore'
import { t } from '../i18n'

type Workspace = ReturnType<typeof useChatWorkspaces>['workspaces'][number]
export type WorkspacePage = { kind: 'list' | 'create' } | { kind: 'members' | 'add'; id: string }

export function workspaceDisplayName(workspace: Workspace, sessions: readonly { id: string; title: string }[]) {
  if (workspace.title?.trim()) return workspace.title.trim()
  if (workspace.id === 'workspace-main' || workspace.id.startsWith('workspace-main:')) return t('Default workspace')
  return sessions.find(session => session.id === workspace.panes.primary)?.title || t('Untitled workspace')
}

export function useChatWorkspaceNavigation(onOpenChat: () => void) {
  const catalog = useChatWorkspaces()
  const profileId = useAppStore(state => state.activeProfileId)
  const generation = useAppStore(state => state.profileGeneration)
  const selectedId = useAppStore(state => state.selectedSessionId)
  const identity = useAppStore(state => state.profiles.find(profile => profile.id === state.activeProfileId)?.serverIdentity)
  const scope = JSON.stringify([profileId, identity, generation])
  const latest = useRef(catalog.workspaces)
  latest.current = catalog.workspaces
  const [sheet, setSheet] = useState<{ scope: string; page: WorkspacePage } | null>(null)
  const [focus, setFocus] = useState<{ scope: string; id: string; sessionId: string } | null>(null)
  const intent = useRef(0)
  const page = sheet?.scope === scope ? sheet.page : null
  const active = focus?.scope === scope && focus.sessionId === selectedId
    ? catalog.workspaces.find(item => item.id === focus.id && workspaceChatIds(item).includes(focus.sessionId))
    : undefined
  const members = active ? workspaceChatIds(active) : []
  const index = selectedId ? members.indexOf(selectedId) : -1

  function setPage(next: WorkspacePage | null) {
    intent.current++
    setSheet(next ? { scope, page: next } : null)
  }

  function isCurrent() {
    const state = useAppStore.getState()
    return state.activeProfileId === profileId && state.profileGeneration === generation && !state.switchingProfileId && !state.workspaceAdopting
      && state.profiles.find(profile => profile.id === profileId)?.serverIdentity === identity
  }

  function lastChatKey(id: string) {
    const state = useAppStore.getState()
    const profile = state.profiles.find(item => item.id === profileId)
    return 'agentsdock:workspace-last-chat:' + JSON.stringify([profileId, profile && profileNamespace(profile), id])
  }

  function openMember(workspace: Workspace, sessionId: string) {
    const state = useAppStore.getState()
    if (!isCurrent() || !workspaceChatIds(workspace).includes(sessionId) || !state.sessions.some(item => item.id === sessionId)) return
    // selectSession publishes the selected chat synchronously, before its
    // timeline hydration completes. Go through the same path as Chats.
    void state.selectSession(sessionId, generation)
    if (useAppStore.getState().selectedSessionId !== sessionId) return
    setFocus({ scope, id: workspace.id, sessionId })
    setPage(null)
    void AsyncStorage.setItem(lastChatKey(workspace.id), sessionId).catch(() => undefined)
    onOpenChat()
  }

  async function openWorkspace(workspace: Workspace) {
    if (!isCurrent()) return
    const request = ++intent.current
    const lastChat = await AsyncStorage.getItem(lastChatKey(workspace.id)).catch(() => null)
    if (!isCurrent() || request !== intent.current) return
    const current = latest.current.find(item => item.id === workspace.id)
    if (!current) return
    const ids = workspaceChatIds(current)
    const sessions = useAppStore.getState().sessions
    const visible = ids.filter(id => sessions.some(session => session.id === id))
    const sessionId = lastChat && visible.includes(lastChat) ? lastChat : visible[0]
    if (sessionId) openMember(current, sessionId)
    else setPage({ kind: 'members', id: workspace.id })
  }

  function leaveWorkspace() {
    intent.current++
    setFocus(null)
  }

  function step(direction: number) {
    if (!active || index < 0) return
    const sessions = useAppStore.getState().sessions
    for (let i = index + direction; i >= 0 && i < members.length; i += direction) {
      if (sessions.some(session => session.id === members[i])) {
        openMember(active, members[i])
        return
      }
    }
  }

  return { catalog, active, members, index, page, setPage, openWorkspace, openMember, leaveWorkspace, step }
}

export type ChatWorkspaceNavigation = ReturnType<typeof useChatWorkspaceNavigation>
