import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { MenuView, type MenuAction } from '@expo/ui/community/menu'
import { Ellipsis } from 'lucide-react-native'
import { t } from '../i18n'
import { useAppStore } from '../store/useAppStore'
import { usePalette } from '../theme'

export type WorkspaceMenuItem = MenuAction & { id: string; run?: () => void }
export type ProviderMenuTrigger = (open?: () => void, status?: string) => ReactNode

export function ChatWorkspaceMenu({ items, sessionId, detail, status, dot }: {
  items: WorkspaceMenuItem[]; sessionId: string; detail: string; status: string; dot?: string
}) {
  const colors = usePalette()
  const generation = useAppStore(state => state.profileGeneration)
  return <MenuView title={detail} style={styles.trigger} actions={items.map(({ run, ...action }) => action)}
    onPressAction={({ nativeEvent: { event } }) => {
      const state = useAppStore.getState()
      if (state.selectedSessionId !== sessionId || state.profileGeneration !== generation || state.switchingProfileId) return
      items.find(item => item.id === event)?.run?.()
    }}>
    <View testID="workspace-header-actions" accessible accessibilityRole="button" accessibilityLabel={t('Chat actions')}
      accessibilityHint={status} style={styles.trigger}>
      <Ellipsis size={21} color={colors.text} />
      {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
    </View>
  </MenuView>
}

const styles = StyleSheet.create({
  trigger: { width: 44, height: 44, flexShrink: 0, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', top: 9, right: 8, width: 6, height: 6, borderRadius: 3 },
})
