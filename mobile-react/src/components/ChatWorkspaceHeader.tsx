import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { ChevronDown, ChevronLeft, ChevronRight, Layers } from 'lucide-react-native'
import { t } from '../i18n'
import { spacing, usePalette } from '../theme'
import { Text } from './AppText'

export interface WorkspaceHeaderActions {
  name: string
  index: number
  count: number
  tabs: { id: string; title: string; available: boolean }[]
  onOpen: () => void
  onManage: () => void
  onSelect: (sessionId: string) => void
  onStep: (direction: number) => void
}

export function workspacePager(workspace: WorkspaceHeaderActions, width?: number) {
  const previous = workspace.tabs.slice(0, workspace.index).reverse().find(tab => tab.available)
  const next = workspace.tabs.slice(workspace.index + 1).find(tab => tab.available)
  const canPage = Boolean(workspace.tabs[workspace.index] && (previous || next))
  return { previous, next, canPage, compact: width != null && width < 520 }
}

export function ChatWorkspaceHeader({ workspace, width, onWidthChange, leading, menu }: {
  workspace: WorkspaceHeaderActions; width?: number; onWidthChange?: (width: number) => void; leading?: ReactNode; menu?: ReactNode
}) {
  const colors = usePalette()
  const list = useRef<ScrollView>(null)
  const viewport = useRef(0)
  const [tabMaxWidth, setTabMaxWidth] = useState<number>()
  const offset = useRef(0)
  const frames = useRef(new Map<string, { x: number; width: number }>())
  const selected = workspace.tabs[workspace.index]
  const { previous, next, canPage, compact } = workspacePager(workspace, width)
  const iconOnly = width != null && width < 280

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
  return <View testID="workspace-tab-strip" onLayout={event => {
    const measured = event.nativeEvent.layout.width
    if (measured > 0) onWidthChange?.(measured)
  }} style={[styles.strip, { borderColor: colors.border, backgroundColor: colors.background }]}>
    {leading}
    <Pressable testID="workspace-header" accessibilityRole="button" onPress={workspace.onOpen}
      accessibilityLabel={workspace.name}
      accessibilityHint={t('Switch workspace')}
      style={({ pressed }) => [styles.workspace, compact && styles.compactWorkspace, iconOnly && styles.workspaceIconOnly, { opacity: pressed ? 0.6 : 1 }]}>
      {iconOnly ? <Layers size={17} color={colors.muted} /> : <Text numberOfLines={1} style={[styles.workspaceName, { color: colors.text }]}>{workspace.name}</Text>}
      <ChevronDown size={12} color={colors.muted} />
    </Pressable>
    {!compact && canPage ? <WorkspacePageButton direction={-1} target={previous} onStep={workspace.onStep} /> : null}
    <ScrollView ref={list} horizontal accessibilityRole={Platform.OS === 'ios' ? 'tabbar' : 'tablist'} testID="workspace-tabs" showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always" automaticallyAdjustContentInsets={false} style={styles.list} contentContainerStyle={styles.tabList}
      onLayout={event => {
        const width = event.nativeEvent.layout.width
        if (width <= 0) return
        viewport.current = width
        setTabMaxWidth(Math.max(1, Math.floor(width - 2 * spacing.xs)))
        revealSelected()
      }}
      onScroll={event => { offset.current = event.nativeEvent.contentOffset.x }} scrollEventThrottle={16}>
      {workspace.tabs.map((tab, index) => {
        const current = index === workspace.index
        return <Pressable key={tab.id} testID={'workspace-tab-' + tab.id} accessibilityRole={Platform.OS === 'ios' ? 'button' : 'tab'}
          accessibilityState={{ selected: current, disabled: !tab.available }} accessibilityLabel={tab.title}
          accessibilityValue={current || !tab.available ? { text: t('{current} of {count}', { current: index + 1, count: workspace.count }) } : undefined}
          accessibilityHint={current && canPage ? t('Swipe across messages to switch chats') : undefined}
          disabled={!tab.available} onPress={() => { if (!current) workspace.onSelect(tab.id) }}
          onLayout={event => { frames.current.set(tab.id, event.nativeEvent.layout); if (current) revealSelected() }}
          style={({ pressed }) => [styles.tab, { minWidth: 44, maxWidth: tabMaxWidth, borderBottomColor: current ? colors.blue : 'transparent', opacity: !tab.available ? 0.45 : pressed ? 0.65 : 1 }]}>
          <Text numberOfLines={1} style={[styles.label, { color: current ? colors.blue : colors.muted, fontWeight: current ? '700' : '500' }]}>{tab.title}</Text>
        </Pressable>
      })}
    </ScrollView>
    {!compact && canPage ? <WorkspacePageButton direction={1} target={next} onStep={workspace.onStep} /> : null}
    {menu}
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
    <Arrow size={19} strokeWidth={2} color={target ? colors.blue : colors.muted} />
  </Pressable>
}

const styles = StyleSheet.create({
  strip: { minHeight: 56, paddingHorizontal: spacing.xs, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  workspace: { minWidth: 44, maxWidth: '26%', minHeight: 44, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs },
  compactWorkspace: { maxWidth: '34%', paddingHorizontal: spacing.sm },
  workspaceIconOnly: { width: 44, gap: 2, paddingHorizontal: 0 },
  workspaceName: { fontSize: 14, lineHeight: 20, fontWeight: '600', flexShrink: 1 },
  list: { flex: 1, minWidth: 0, alignSelf: 'stretch' },
  tabList: { alignItems: 'stretch', paddingHorizontal: spacing.xs },
  pagerButton: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  tab: { minHeight: 44, paddingHorizontal: 10, paddingVertical: spacing.xs, justifyContent: 'center', alignItems: 'center', borderBottomWidth: 2 },
  label: { fontSize: 14, lineHeight: 20 },
})
