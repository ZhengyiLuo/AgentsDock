import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { AppState as NativeAppState } from 'react-native'
import { client, useAppStore } from '../store/useAppStore'
import { sideChatSupported, sideQuestionLimit, type SideChatDeleteScope, type SyncedSideChat } from '../lib/side-chat'
import { SideChatCollectionController, type SideChatSelection } from '../lib/side-chat-collection'

// Keep selection and uncertain request IDs when the sheet closes. Histories
// and provider work stay on the server. Retiring the client retires its keys.
const selections = new WeakMap<typeof client, Map<string, SideChatSelection>>()

export function useSideChat(sessionId: string, visible: boolean) {
  const backend = useAppStore(state => state.sessions.find(session => session.id === sessionId)?.backend)
  const health = useAppStore(state => state.health)
  const profileId = useAppStore(state => state.activeProfileId)
  const generation = useAppStore(state => state.profileGeneration)
  const connected = useAppStore(state => state.connected)
  const connecting = useAppStore(state => state.connecting)
  const switching = useAppStore(state => state.switchingProfileId)
  const adopting = useAppStore(state => state.workspaceAdopting)
  const selected = useAppStore(state => state.selectedSessionId)
  const syncStatus = useAppStore(state => state.syncSessionId === sessionId ? state.syncStatus : null)
  const connection = client
  const validation = connection.validationRevision
  const identity = health?.server_identity
  const instance = health?.server_instance_id
  const owner = `${profileId ?? ''}:${generation}:${sessionId}:${backend ?? ''}`
  const knownServer = useRef({ owner, identity })
  // A transient health failure may clear metadata. Retain only the uncertain
  // mutation receipt through that gap, never render a prior owner's snapshot.
  if (knownServer.current.owner !== owner || (identity && identity !== knownServer.current.identity)) {
    knownServer.current = { owner, identity }
  }
  const ownerKey = JSON.stringify([profileId, generation, sessionId, backend, knownServer.current.identity])
  const memory = useMemo(() => {
    let owners = selections.get(connection)
    if (!owners) { owners = new Map(); selections.set(connection, owners) }
    let selection = owners.get(ownerKey)
    if (!selection) { selection = { receipts: new Map(), drafts: new Map() }; owners.set(ownerKey, selection) }
    return selection
  }, [connection, ownerKey])
  const supported = sideChatSupported(health, backend)
  const multiple = supported && health?.capabilities?.side_questions?.multiple === true
  const capability = health?.capabilities?.side_questions
  const canRemove = multiple && capability?.delete_conversation === true
  const scopedRemove = capability?.delete_scope === true
  const supportsCodexDeletion = capability?.delete_codex_thread === true
  const available = Boolean(visible && supported && profileId && selected === sessionId
    && connected && !connecting && !switching && !adopting && connection.isValidated)
  const limit = sideQuestionLimit(health)

  // Construct a fresh owner synchronously during render so previous-server
  // data cannot flash for one frame before an effect resets it.
  const controller = useMemo(() => new SideChatCollectionController(connection, sessionId, () => {
    const current = useAppStore.getState()
    return available && client === connection && connection.isValidated
      && connection.validationRevision === validation
      && current.activeProfileId === profileId && current.profileGeneration === generation
      && current.selectedSessionId === sessionId && current.connected && !current.connecting
      && !current.switchingProfileId && !current.workspaceAdopting
      && current.health?.server_identity === identity && current.health?.server_instance_id === instance
      && current.sessions.find(session => session.id === sessionId)?.backend === backend
      && sideChatSupported(current.health, backend)
      && (current.health?.capabilities?.side_questions?.multiple === true) === multiple
  }, limit, multiple, memory), [available, connection, sessionId, validation, profileId, generation, identity, instance, backend, limit, multiple, memory])
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  const canDeleteCodexHistory = (chat?: SyncedSideChat | null) => supportsCodexDeletion && Boolean(chat && (
    chat.has_codex_forks || (backend === 'codex' && (!scopedRemove || chat.exchanges.some(exchange => exchange.status === 'running')))
  ))
  const removesCodexHistory = canDeleteCodexHistory(state.snapshot)

  useEffect(() => {
    if (!available) return () => controller.dispose()
    controller.activate()
    const unsubscribe = connection.subscribeSideChatChanges((changedSessionId, revision, id) => {
      if (changedSessionId === sessionId && NativeAppState.currentState === 'active') controller.invalidate(revision, id)
    })
    const foreground = NativeAppState.addEventListener('change', next => {
      if (next === 'active') void controller.refresh()
    })
    if (NativeAppState.currentState === 'active') void controller.refresh()
    return () => { unsubscribe(); foreground.remove(); controller.dispose() }
  }, [available, connection, controller, sessionId])

  useEffect(() => {
    if (available && syncStatus === 'live' && NativeAppState.currentState === 'active') void controller.refresh()
  }, [available, controller, syncStatus])

  return {
    ...state, supported, available, multiple, canRemove, scopedRemove, removesCodexHistory, drafts: memory.drafts,
    offline: !health || !connected || connecting || Boolean(switching) || adopting || !connection.isValidated,
    refresh: controller.refresh, create: controller.create, select: controller.select,
    remove: (id: string, scope?: SideChatDeleteScope) => {
      const live = useAppStore.getState().health?.capabilities?.side_questions
      if (!canRemove || live?.delete_conversation !== true || scopedRemove !== (live.delete_scope === true)
        || supportsCodexDeletion !== (live.delete_codex_thread === true)
        || scopedRemove !== Boolean(scope)) return Promise.resolve(false)
      const current = controller.activeConversation(id)?.getSnapshot().snapshot
      if (!current || (scope === 'provider' && !canDeleteCodexHistory(current))
        || (!scopedRemove && removesCodexHistory !== canDeleteCodexHistory(current))) return Promise.resolve(false)
      return controller.remove(id, scope)
    },
    submit: (question: string) => controller.activeConversation(state.selectedId)?.submit(question) ?? Promise.resolve(false),
    stop: (requestId: string) => controller.activeConversation(state.selectedId)?.stop(requestId) ?? Promise.resolve(),
    clear: () => controller.activeConversation(state.selectedId)?.clear() ?? Promise.resolve(),
  }
}
