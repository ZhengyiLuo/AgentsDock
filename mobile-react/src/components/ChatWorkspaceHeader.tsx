import { useLayoutEffect, useRef } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { ChevronDown, Layers } from 'lucide-react-native'
import { t } from '../i18n'
import { spacing, typography, usePalette } from '../theme'
import { Text } from './AppText'

export interface WorkspaceHeaderActions {
  name: string
  index: number
  count: number
  tabs: { id: string; title: string; available: boolean }[]
  onOpen: () => void
  onSelect: (sessionId: string) => void
  onStep: (direction: number) => void
}

export function ChatWorkspaceTabs({ workspace }: { workspace: WorkspaceHeaderActions }) {
  const colors = usePalette()
  const list = useRef<ScrollView>(null)
  const viewport = useRef(0)
  const offset = useRef(0)
  const frames = useRef(new Map<string, { x: number; width: number }>())
  const selected = workspace.tabs[workspace.index]
  const position = t('{current} of {count}', { current: workspace.index + 1, count: workspace.count })

  function revealSelected() {
    const frame = selected && frames.current.get(selected.id)
    if (!frame || !viewport.current) return
    const right = frame.x + frame.width
    const target = frame.x < offset.current ? frame.x : right > offset.current + viewport.current ? right - viewport.current : offset.current
    if (Math.abs(target - offset.current) > 1) {
      list.current?.scrollTo({ x: target, animated: false })
      offset.current = target
    }
  }
  useLayoutEffect(revealSelected, [selected?.id])
  return <View testID="workspace-tab-strip" style={[styles.strip, { borderColor: colors.border, backgroundColor: colors.background }]}>
    <Pressable testID="workspace-header" accessibilityRole="button" onPress={workspace.onOpen}
      accessibilityLabel={t('{workspace}, {chat}, {position}', { workspace: workspace.name, chat: selected?.title || '', position })}
      accessibilityHint={t('Manage workspace chats')}
      style={({ pressed }) => [styles.workspace, { borderColor: colors.border, opacity: pressed ? 0.6 : 1 }]}>
      <Layers size={15} color={colors.muted} />
      <Text numberOfLines={1} style={[styles.workspaceName, { color: colors.text }]}>{workspace.name}</Text>
      <ChevronDown size={12} color={colors.muted} />
    </Pressable>
    <ScrollView ref={list} horizontal testID="workspace-tabs" showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always" automaticallyAdjustContentInsets={false} style={styles.list} contentContainerStyle={styles.tabList}
      onLayout={event => { viewport.current = event.nativeEvent.layout.width; revealSelected() }}
      onScroll={event => { offset.current = event.nativeEvent.contentOffset.x }} scrollEventThrottle={16}>
      {workspace.tabs.map((tab, index) => {
        const current = index === workspace.index
        return <Pressable key={tab.id} testID={'workspace-tab-' + tab.id} accessibilityRole="tab"
          accessibilityState={{ selected: current, disabled: !tab.available }} accessibilityLabel={tab.title}
          disabled={!tab.available} onPress={() => { if (!current) workspace.onSelect(tab.id) }}
          onLayout={event => { frames.current.set(tab.id, event.nativeEvent.layout); if (current) revealSelected() }}
          style={({ pressed }) => [styles.tab, { borderBottomColor: current ? colors.blue : 'transparent', opacity: !tab.available ? 0.45 : pressed ? 0.65 : 1 }]}>
          <Text numberOfLines={1} style={[styles.label, { color: current ? colors.blue : colors.muted, fontWeight: current ? '700' : '500' }]}>{tab.title}</Text>
        </Pressable>
      })}
    </ScrollView>
  </View>
}

const styles = StyleSheet.create({
  strip: { flexDirection: 'row', alignItems: 'stretch', borderBottomWidth: StyleSheet.hairlineWidth },
  workspace: { minWidth: 44, maxWidth: '36%', minHeight: 44, paddingHorizontal: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: 4, borderRightWidth: StyleSheet.hairlineWidth },
  workspaceName: { ...typography.caption, fontWeight: '600', flexShrink: 1 },
  list: { flex: 1, minWidth: 0 },
  tabList: { alignItems: 'stretch', paddingHorizontal: spacing.xs },
  tab: { minWidth: 58, maxWidth: 175, minHeight: 44, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, justifyContent: 'center', alignItems: 'center', borderBottomWidth: 2 },
  label: { ...typography.label },
})
