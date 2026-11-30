import type { AgentServerClient } from '../api/AgentServerClient'
import { client, useAppStore } from '../store/useAppStore'

export interface TimelineWorkspaceScope {
  profileId: string | null
  profileGeneration: number
  serverIdentity: string | null
  connected: boolean
  sessionId: string
  connection: AgentServerClient
  validationRevision: number
  serverInstanceId: string | null
}

export function captureTimelineWorkspaceScope(sessionId: string): TimelineWorkspaceScope {
  const state = useAppStore.getState()
  return {
    profileId: state.activeProfileId,
    profileGeneration: state.profileGeneration,
    serverIdentity: state.profiles.find(profile => profile.id === state.activeProfileId)?.serverIdentity ?? null,
    connected: state.connected,
    sessionId,
    connection: client,
    validationRevision: client.validationRevision,
    serverInstanceId: state.health?.server_instance_id?.trim() || null,
  }
}

export function timelineWorkspaceScopeCurrent(scope: TimelineWorkspaceScope): boolean {
  const state = useAppStore.getState()
  return client === scope.connection
    && scope.connection.validationRevision === scope.validationRevision
    && state.connected === scope.connected
    && state.activeProfileId === scope.profileId
    && state.profileGeneration === scope.profileGeneration
    && (state.profiles.find(profile => profile.id === state.activeProfileId)?.serverIdentity ?? null) === scope.serverIdentity
    && (state.health?.server_instance_id?.trim() || null) === scope.serverInstanceId
    && state.selectedSessionId === scope.sessionId
    && !state.switchingProfileId
    && !state.workspaceAdopting
}

export function timelineWorkspaceProfileCurrent(scope: TimelineWorkspaceScope): boolean {
  const state = useAppStore.getState()
  return client === scope.connection
    && scope.connection.validationRevision === scope.validationRevision
    && state.connected === scope.connected
    && state.activeProfileId === scope.profileId
    && state.profileGeneration === scope.profileGeneration
    && (state.profiles.find(profile => profile.id === state.activeProfileId)?.serverIdentity ?? null) === scope.serverIdentity
    && (state.health?.server_instance_id?.trim() || null) === scope.serverInstanceId
    && !state.switchingProfileId
    && !state.workspaceAdopting
}
