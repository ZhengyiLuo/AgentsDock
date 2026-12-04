import { useLayoutEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { ChevronDown, ChevronLeft, ChevronRight, Layers } from 'lucide-react-native'
import { t } from '../i18n'
import { radius, spacing, typography, usePalette } from '../theme'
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
  const [tabMaxWidth, setTabMaxWidth] = useState(175)
  const offset = useRef(0)
  const frames = useRef(new Map<string, { x: number; width: number }>())
  const selected = workspace.tabs[workspace.index]
  const previous = workspace.tabs.slice(0, workspace.index).reverse().find(tab => tab.available)
  const next = workspace.tabs.slice(workspace.index + 1).find(tab => tab.available)
  const canPage = Boolean(selected && (previous || next))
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
    {canPage ? <WorkspacePageButton direction={-1} target={previous} onStep={workspace.onStep} /> : null}
    <ScrollView ref={list} horizontal accessibilityRole="tablist" testID="workspace-tabs" showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always" automaticallyAdjustContentInsets={false} style={styles.list} contentContainerStyle={styles.tabList}
      onLayout={event => {
        const width = event.nativeEvent.layout.width
        if (width <= 0) return
        viewport.current = width
        setTabMaxWidth(Math.max(1, Math.min(175, Math.floor(width - 2 * spacing.xs))))
        revealSelected()
      }}
      onScroll={event => { offset.current = event.nativeEvent.contentOffset.x }} scrollEventThrottle={16}>
      {workspace.tabs.map((tab, index) => {
        const current = index === workspace.index
        return <Pressable key={tab.id} testID={'workspace-tab-' + tab.id} accessibilityRole="tab"
          accessibilityState={{ selected: current, disabled: !tab.available }} accessibilityLabel={tab.title}
          accessibilityHint={current && canPage ? t('Swipe across messages to switch chats') : undefined}
          disabled={!tab.available} onPress={() => { if (!current) workspace.onSelect(tab.id) }}
          onLayout={event => { frames.current.set(tab.id, event.nativeEvent.layout); if (current) revealSelected() }}
          style={({ pressed }) => [styles.tab, { minWidth: Math.min(58, tabMaxWidth), maxWidth: tabMaxWidth, borderBottomColor: current ? colors.blue : 'transparent', opacity: !tab.available ? 0.45 : pressed ? 0.65 : 1 }]}>
          <Text numberOfLines={1} style={[styles.label, { color: current ? colors.blue : colors.muted, fontWeight: current ? '700' : '500' }]}>{tab.title}</Text>
          {current && canPage ? <Text testID="workspace-swipe-cue" numberOfLines={1} style={[styles.cue, { color: colors.muted }]}>
            {t('Swipe · {current}/{count}', { current: workspace.index + 1, count: workspace.count })}
          </Text> : null}
        </Pressable>
      })}
    </ScrollView>
    {canPage ? <WorkspacePageButton direction={1} target={next} onStep={workspace.onStep} /> : null}
  </View>
}

function WorkspacePageButton({ direction, target, onStep }: {
  direction: -1 | 1
  target?: WorkspaceHeaderActions['tabs'][number]
  onStep: WorkspaceHeaderActions['onStep']
}) {
  const colors = usePalette()
  const previous = direction === -1
  const Arrow = previous ? ChevronLeft : ChevronRight
  return <Pressable testID={previous ? 'workspace-previous-chat' : 'workspace-next-chat'} accessibilityRole="button"
    accessibilityLabel={previous ? t('Previous chat') : t('Next chat')} accessibilityHint={target?.title}
    disabled={!target} accessibilityState={{ disabled: !target }} onPress={() => onStep(direction)}
    style={({ pressed }) => [styles.pagerButton, { opacity: target ? pressed ? 0.65 : 1 : 0.45 }]}>
    <View style={[styles.pagerIcon, { backgroundColor: colors.raised }]}>
      <Arrow size={18} strokeWidth={2.2} color={target ? colors.blue : colors.muted} />
    </View>
  </Pressable>
}

const styles = StyleSheet.create({
  strip: { flexDirection: 'row', alignItems: 'stretch', borderBottomWidth: StyleSheet.hairlineWidth },
  workspace: { minWidth: 44, maxWidth: '28%', minHeight: 44, paddingHorizontal: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: 4, borderRightWidth: StyleSheet.hairlineWidth },
  workspaceName: { ...typography.caption, fontWeight: '600', flexShrink: 1 },
  list: { flex: 1, minWidth: 0 },
  tabList: { alignItems: 'stretch', paddingHorizontal: spacing.xs },
  pagerButton: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  pagerIcon: { width: 28, height: 28, borderRadius: radius.round, alignItems: 'center', justifyContent: 'center' },
  cue: { ...typography.caption, fontVariant: ['tabular-nums'] },
  tab: { minHeight: 44, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, justifyContent: 'center', alignItems: 'center', borderBottomWidth: 2 },
  label: { ...typography.label },
})
