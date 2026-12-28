import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { ChatWorkspaceController } from '../lib/chat-workspace-controller'
import { client, useAppStore } from '../store/useAppStore'

export function useChatWorkspaces() {
  const connection = client
  const profileId = useAppStore(state => state.activeProfileId)
  const generation = useAppStore(state => state.profileGeneration)
  const identity = useAppStore(state => state.profiles.find(profile => profile.id === state.activeProfileId)?.serverIdentity)
  const connected = useAppStore(state => state.connected && !state.connecting && !state.switchingProfileId && !state.workspaceAdopting)
  const available = Boolean(profileId && connected && connection.isValidated)
  const controller = useMemo(() => new ChatWorkspaceController(connection, () => {
    const current = useAppStore.getState()
    return client === connection && connection.isValidated && current.activeProfileId === profileId
      && current.profileGeneration === generation && current.connected && !current.connecting
      && !current.switchingProfileId && !current.workspaceAdopting
      && current.profiles.find(profile => profile.id === profileId)?.serverIdentity === identity
  }), [connection, profileId, generation, identity])
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState)
  useEffect(() => {
    if (!available) return
    if (AppState.currentState !== 'background') controller.start()
    const subscription = AppState.addEventListener('change', status => {
      if (status === 'active') controller.start()
      else if (status === 'background') controller.stop()
    })
    return () => { subscription.remove(); controller.stop() }
  }, [available, controller])
  return {
    ...state,
    status: available ? state.status : 'offline' as const,
    refresh: controller.refresh,
    createWorkspace: controller.createWorkspace,
    renameWorkspace: controller.renameWorkspace,
    addChat: controller.addChat,
    removeChat: controller.removeChat,
    moveChatBefore: controller.moveChatBefore,
  }
}
