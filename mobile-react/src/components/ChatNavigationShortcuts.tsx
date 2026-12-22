import { useState } from 'react'
import { TextInput } from 'react-native'
import { ChatNavigationKeys, type ChatNavigationCommand } from '../../modules/agentsdock-layout-geometry/src'
import { translate } from '../i18n'
import { useAppStore } from '../store/useAppStore'
import { useLanguageStore } from '../store/useLanguageStore'
import type { ChatWorkspaceNavigation } from './ChatWorkspaceNavigation'
import { ChatSwitcher } from './ChatSwitcher'

export function ChatNavigationShortcuts({ navigation, onOpen }: {
  navigation: ChatWorkspaceNavigation
  onOpen: () => void
}) {
  const locale = useLanguageStore(state => state.locale)
  const generation = useAppStore(state => state.profileGeneration)
  const sessionId = useAppStore(state => state.selectedSessionId)
  const [picker, setPicker] = useState<{ input?: { focus: () => void } | null } | null>(null)
  const canStep = navigation.tabs.filter(tab => tab.available).length > 1
  const canCycle = Boolean(navigation.active && navigation.catalog.workspaces.length > 1)

  function current() {
    const state = useAppStore.getState()
    return state.profileGeneration === generation && !state.switchingProfileId && !state.workspaceAdopting
      && state.selectedSessionId === sessionId && !navigation.page
  }

  function handleCommand(command: ChatNavigationCommand) {
    if (!current() || picker) return
    switch (command) {
      case 'switchChat':
        navigation.setPage(null)
        setPicker({ input: TextInput.State?.currentlyFocusedInput() })
        break
      case 'previousChat':
      case 'nextChat':
        navigation.step(command === 'nextChat' ? 1 : -1, onOpen)
        break
      case 'previousWorkspace':
      case 'nextWorkspace':
        void navigation.cycleWorkspace(command === 'nextWorkspace' ? 1 : -1, onOpen)
        break
    }
  }

  if (picker) return <ChatSwitcher onClose={() => {
    setPicker(null)
    if (picker.input) requestAnimationFrame(() => { if (current()) picker.input?.focus() })
  }} onChoose={id => {
    if (!current()) return
    setPicker(null)
    navigation.openChat(id, onOpen)
  }} />

  return <ChatNavigationKeys onCommand={handleCommand} labels={{
    switchChat: translate('Switch chat', locale),
    ...(canStep && { previousChat: translate('Previous chat', locale), nextChat: translate('Next chat', locale) }),
    ...(canCycle && { previousWorkspace: translate('Previous workspace', locale), nextWorkspace: translate('Next workspace', locale) }),
  }} />
}
