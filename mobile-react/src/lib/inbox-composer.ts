import { useAppStore } from '../store/useAppStore'
import { timelineWorkspaceScopeCurrent, type TimelineWorkspaceScope } from './timeline-workspace-scope'

export function appendInboxToComposer(scope: TimelineWorkspaceScope, body: string): boolean {
  if (!body.trim() || !timelineWorkspaceScopeCurrent(scope)) return false
  const state = useAppStore.getState()
  const { sessionId } = scope
  if (state.turnAdmissionTokens[sessionId] && !state.sendingSessionIds.has(sessionId)) return false
  // Appending preserves every existing reference offset. Received prose carries no grants.
  const draft = state.drafts[sessionId] || ''
  const next = draft ? draft + '\n\n' + body : body
  state.setSessionDraft(sessionId, next, scope.profileGeneration)
  return useAppStore.getState().drafts[sessionId] === next
}
