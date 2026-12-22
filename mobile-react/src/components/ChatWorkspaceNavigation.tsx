import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useChatWorkspaces } from '../hooks/useChatWorkspaces'
import { workspaceChatIds } from '../lib/chat-workspaces'
import { profileNamespace } from '../lib/server-profiles'
import { useAppStore } from '../store/useAppStore'
import { t } from '../i18n'

type Workspace = ReturnType<typeof useChatWorkspaces>['workspaces'][number]
export type WorkspacePage =
  | { kind: 'list' }
  | { kind: 'switcher'; sessionId?: string; fromChat?: string }
  | { kind: 'for-chat'; sessionId: string }
  | { kind: 'create'; sessionId?: string }
  | { kind: 'members' | 'add'; id: string; fromChat?: string }
  | { kind: 'rename'; id: string; initialTitle: string; fromChat?: string }

export function workspaceDisplayName(workspace: Workspace, primaryChatTitle?: string) {
  if (workspace.title?.trim()) return workspace.title.trim()
  if (workspace.id === 'workspace-main' || workspace.id.startsWith('workspace-main:')) return t('Default workspace')
  return primaryChatTitle?.trim() || t('Workspace')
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
  const [focus, setFocus] = useState<{ scope: string; id: string } | null>(null)
  const intent = useRef(0)
  const originChat = sheet && ('fromChat' in sheet.page ? sheet.page.fromChat : undefined)
    || (sheet && 'sessionId' in sheet.page ? sheet.page.sessionId : undefined)
  const page = sheet?.scope === scope && (!originChat || originChat === selectedId) ? sheet.page : null
  useLayoutEffect(() => {
    // A notification can change the selected chat while its workspace sheet is open.
    // Discard that navigation so returning to the chat cannot reopen an old form.
    if (sheet && !page) {
      intent.current++
      setSheet(null)
    }
  }, [sheet, page])
  // The chat is authoritative. Resolving its workspace only changes which
  // tabs surround it; it must never select another session or seek its timeline.
  const memberships = useMemo(() => selectedId
    ? catalog.workspaces.filter(item => workspaceChatIds(item).includes(selectedId))
    : [], [catalog.workspaces, selectedId])
  const current = focus?.scope === scope ? memberships.find(item => item.id === focus.id) : undefined
  const rememberedWorkspaces = useMemo(() => new Map<string, string>(), [scope])
  const remembered = selectedId ? rememberedWorkspaces.get(selectedId) : undefined
  // Keep the tabs visible on a cold ambiguous selection, while its device
  // preference loads. Only commit this fallback after the read resolves.
  const resolvingChoice = memberships.length > 1 && !current && remembered === undefined
  const active = current ?? memberships.find(item => item.id === remembered) ?? memberships[0]
  const activeId = active?.id
  const choiceKey = selectedId ? storageKey('for-chat', selectedId) : null
  const lastChatKey = activeId ? storageKey('last-chat', activeId) : null
  const sharedChat = memberships.length > 1

  useLayoutEffect(() => {
    if (!resolvingChoice && activeId && (focus?.scope !== scope || focus.id !== activeId)) {
      setFocus({ scope, id: activeId })
    } else if (!memberships.length && focus) {
      setFocus(null)
    }
  }, [activeId, focus, memberships.length, resolvingChoice, scope])

  useEffect(() => {
    if (!resolvingChoice || !choiceKey) return
    let cancelled = false
    void AsyncStorage.getItem(choiceKey).catch(() => null).then(id => {
      if (cancelled || !isCurrent() || useAppStore.getState().selectedSessionId !== selectedId) return
      const workspace = memberships.find(item => item.id === id) ?? memberships[0]
      if (workspace) setFocus(previous => previous?.scope === scope && memberships.some(item => item.id === previous.id)
        ? previous : { scope, id: workspace.id })
    })
    return () => { cancelled = true }
  }, [choiceKey, memberships, resolvingChoice, scope, selectedId])

  useEffect(() => {
    if (resolvingChoice || !selectedId || !activeId || !lastChatKey) return
    void AsyncStorage.setItem(lastChatKey, selectedId).catch(() => undefined)
    if (sharedChat && choiceKey) {
      rememberedWorkspaces.set(selectedId, activeId)
      void AsyncStorage.setItem(choiceKey, activeId).catch(() => undefined)
    }
  }, [activeId, choiceKey, lastChatKey, rememberedWorkspaces, resolvingChoice, selectedId, sharedChat])
  const members = active ? workspaceChatIds(active) : []
  const titles = useAppStore(useShallow(state => members.map(id => state.sessions.find(session => session.id === id)?.title)))
  const activeName = active ? workspaceDisplayName(active, titles[members.indexOf(active.panes.primary ?? '')]) : ''
  const tabs = members.map((id, slot) => ({ id, title: titles[slot] || t('Unavailable chat'), available: titles[slot] !== undefined }))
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

  function storageKey(kind: 'last-chat' | 'for-chat', id: string) {
    const state = useAppStore.getState()
    const profile = state.profiles.find(item => item.id === profileId)
    return 'agentsdock:workspace-' + kind + ':' + JSON.stringify([profileId, profile && profileNamespace(profile), id])
  }

  function openChat(sessionId: string, onOpen = onOpenChat, workspace?: Workspace) {
    const state = useAppStore.getState()
    if (!isCurrent() || !state.sessions.some(item => item.id === sessionId)) return
    if (workspace && !workspaceChatIds(workspace).includes(sessionId)) return
    // selectSession publishes the selected chat synchronously, before its
    // timeline hydration completes. Go through the same path as Chats.
    if (state.selectedSessionId !== sessionId) void state.selectSession(sessionId, generation)
    if (useAppStore.getState().selectedSessionId !== sessionId) return
    if (workspace) setFocus({ scope, id: workspace.id })
    setPage(null)
    onOpen()
  }

  function openMember(workspace: Workspace, sessionId: string) {
    openChat(sessionId, onOpenChat, workspace)
  }

  async function openWorkspace(workspace: Workspace, onOpen = onOpenChat) {
    if (!isCurrent()) return
    if (workspace.id === active?.id) {
      setPage(null)
      return
    }
    const request = ++intent.current
    const originalChat = useAppStore.getState().selectedSessionId
    const lastChat = await AsyncStorage.getItem(storageKey('last-chat', workspace.id)).catch(() => null)
    if (!isCurrent() || request !== intent.current || originalChat !== useAppStore.getState().selectedSessionId) return
    const current = latest.current.find(item => item.id === workspace.id)
    if (!current) return
    const ids = workspaceChatIds(current)
    const sessions = useAppStore.getState().sessions
    const visible = ids.filter(id => sessions.some(session => session.id === id))
    const sessionId = lastChat && visible.includes(lastChat) ? lastChat : visible[0]
    if (sessionId) openChat(sessionId, onOpen, current)
  }

  function step(direction: number, onOpen = onOpenChat) {
    const { sessions, selectedSessionId } = useAppStore.getState()
    const start = selectedSessionId ? members.indexOf(selectedSessionId) : -1
    if (!active || start < 0 || !direction) return
    for (let i = start + direction; i >= 0 && i < members.length; i += direction) {
      if (sessions.some(session => session.id === members[i])) {
        openChat(members[i], onOpen, active)
        return
      }
    }
  }

  function cycleWorkspace(direction: -1 | 1, onOpen = onOpenChat) {
    const groups = latest.current
    const start = groups.findIndex(item => item.id === activeId)
    if (start < 0 || groups.length < 2 || !isCurrent()) return
    const available = new Set(useAppStore.getState().sessions.map(session => session.id))
    for (let offset = 1; offset < groups.length; offset++) {
      const next = groups[(start + direction * offset + groups.length) % groups.length]
      if (workspaceChatIds(next).some(id => available.has(id))) return openWorkspace(next, onOpen)
    }
  }

  return { catalog, active, activeName, members, tabs, index, page, setPage, openWorkspace, openMember, openChat, step, cycleWorkspace }
}

export type ChatWorkspaceNavigation = ReturnType<typeof useChatWorkspaceNavigation>
