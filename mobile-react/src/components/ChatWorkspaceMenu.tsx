import { useRef, type ReactNode } from 'react'
import { ActionSheetIOS, findNodeHandle, Platform, Pressable, StyleSheet, View } from 'react-native'
import { MenuView, type MenuAction } from '@expo/ui/community/menu'
import { Ellipsis } from 'lucide-react-native'
import { t } from '../i18n'
import { useAppStore } from '../store/useAppStore'
import { useAppearanceScheme, usePalette } from '../theme'

export type WorkspaceMenuItem = MenuAction & { id: string; run?: () => void }
export type ProviderMenuTrigger = (open?: () => void, status?: string) => ReactNode

export function ChatWorkspaceMenu({ items, sessionId, detail, status, dot }: {
  items: WorkspaceMenuItem[]; sessionId: string; detail: string; status: string; dot?: string
}) {
  const colors = usePalette()
  const scheme = useAppearanceScheme()
  const trigger = useRef<View>(null)
  const generation = useAppStore(state => state.profileGeneration)
  const label = t('Chat actions')
  function choose(item: WorkspaceMenuItem | undefined) {
    const state = useAppStore.getState()
    if (state.selectedSessionId !== sessionId || state.profileGeneration !== generation || state.switchingProfileId || item?.attributes?.disabled) return
    item?.run?.()
  }
  const icon = <>
    <Ellipsis size={21} color={colors.text} />
    {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
  </>
  // Keep a folding iPhone's idle toolbar free of a SwiftUI hosting controller.
  // UIKit can be traversing its child controllers for safe-area updates as the rail moves.
  if (Platform.OS === 'ios') return <Pressable ref={trigger} collapsable={false} testID="workspace-header-actions"
    accessibilityRole="button" accessibilityLabel={label} accessibilityHint={status}
    style={({ pressed }) => [styles.trigger, { opacity: pressed ? 0.65 : 1 }]}
    onPress={() => ActionSheetIOS.showActionSheetWithOptions({
      title: label, message: detail, options: [...items.map(item => item.title), t('Cancel')], cancelButtonIndex: items.length,
      disabledButtonIndices: items.flatMap((item, index) => item.attributes?.disabled ? [index] : []),
      anchor: findNodeHandle(trigger.current) ?? undefined, userInterfaceStyle: scheme, tintColor: colors.blue,
    }, index => choose(items[index]))}>{icon}</Pressable>
  return <MenuView title={detail} style={styles.trigger} actions={items.map(({ run, ...action }) => action)}
    onPressAction={({ nativeEvent: { event } }) => choose(items.find(item => item.id === event))}>
    <View testID="workspace-header-actions" accessible accessibilityRole="button" accessibilityLabel={label}
      accessibilityHint={status} style={styles.trigger}>{icon}</View>
  </MenuView>
}

const styles = StyleSheet.create({
  trigger: { width: 44, height: 44, flexShrink: 0, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', top: 9, right: 8, width: 6, height: 6, borderRadius: 3 },
})
