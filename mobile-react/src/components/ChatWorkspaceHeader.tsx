import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { ChevronDown, ChevronLeft, ChevronRight, Layers } from 'lucide-react-native'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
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
  const [fades, setFades] = useState({ left: false, right: false })
  const lastFades = useRef(fades)
  const offset = useRef(0)
  const frames = useRef(new Map<string, { x: number; width: number }>())
  const selected = workspace.tabs[workspace.index]
  const { previous, next, canPage, compact } = workspacePager(workspace, width)
  const iconOnly = width != null && width < 280
  const position = t('{current} of {count}', { current: workspace.index + 1, count: workspace.count })

  // A neighbor may be only partly visible in a continuously scrollable strip.
  // Soften that label at the clipped edge while keeping the active title clear.
  function updateFades() {
    const left = offset.current
    const right = left + viewport.current
    let clippedLeft = false
    let clippedRight = false
    for (const tab of workspace.tabs) {
      if (tab.id === selected?.id) continue
      const frame = frames.current.get(tab.id)
      if (!frame) continue
      const end = frame.x + frame.width
      if (frame.x < left - 1 && end > left + 1) clippedLeft = true
      if (frame.x < right - 1 && end > right + 1) clippedRight = true
    }
    if (clippedLeft !== lastFades.current.left || clippedRight !== lastFades.current.right) {
      lastFades.current = { left: clippedLeft, right: clippedRight }
      setFades(lastFades.current)
    }
  }

  function revealSelected() {
    const frame = selected && frames.current.get(selected.id)
    if (!frame || !viewport.current) { updateFades(); return }
    const right = frame.x + frame.width
    const target = frame.x < offset.current ? frame.x : right > offset.current + viewport.current ? right - viewport.current : offset.current
    if (Math.abs(target - offset.current) > 1) {
      list.current?.scrollTo({ x: target, animated: false })
      offset.current = target
    }
    updateFades()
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
    <View style={styles.tabViewport}>
      <ScrollView ref={list} horizontal accessibilityRole="tablist" testID="workspace-tabs" showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always" automaticallyAdjustContentInsets={false} style={styles.list} contentContainerStyle={styles.tabList}
        onLayout={event => {
          const width = event.nativeEvent.layout.width
          if (width <= 0) return
          viewport.current = width
          setTabMaxWidth(Math.max(1, Math.floor(width - 2 * spacing.xs)))
          revealSelected()
        }}
        onScroll={event => { offset.current = event.nativeEvent.contentOffset.x; updateFades() }} scrollEventThrottle={16}>
        {workspace.tabs.map((tab, index) => {
          const current = index === workspace.index
          return <Pressable key={tab.id} testID={'workspace-tab-' + tab.id} accessibilityRole="tab"
            accessibilityState={{ selected: current, disabled: !tab.available }} accessibilityLabel={tab.title}
            accessibilityValue={current ? { text: position } : undefined}
            accessibilityHint={current && canPage ? t('Swipe across messages to switch chats') : undefined}
            disabled={!tab.available} onPress={() => { if (!current) workspace.onSelect(tab.id) }}
            onLayout={event => { frames.current.set(tab.id, event.nativeEvent.layout); if (current) revealSelected(); else updateFades() }}
            style={({ pressed }) => [styles.tab, { minWidth: 44, maxWidth: tabMaxWidth, borderBottomColor: current ? colors.blue : 'transparent', opacity: !tab.available ? 0.45 : pressed ? 0.65 : 1 }]}>
            <Text numberOfLines={1} style={[styles.label, { color: current ? colors.blue : colors.muted, fontWeight: current ? '700' : '500' }]}>{tab.title}</Text>
          </Pressable>
        })}
      </ScrollView>
      {fades.left ? <TabEdgeFade side="left" color={colors.background} /> : null}
      {fades.right ? <TabEdgeFade side="right" color={colors.background} /> : null}
    </View>
    {!compact && canPage ? <WorkspacePageButton direction={1} target={next} onStep={workspace.onStep} /> : null}
    {menu}
  </View>
}

function TabEdgeFade({ side, color }: { side: 'left' | 'right'; color: string }) {
  const left = side === 'left'
  const id = 'workspace-tab-fade-' + side
  return <View testID={id} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={[styles.fade, left ? { left: 0 } : { right: 0 }]}>
    <Svg width="100%" height="100%">
      <Defs><LinearGradient id={id} x1="0%" y1="0%" x2="100%" y2="0%">
        <Stop offset="0%" stopColor={color} stopOpacity={left ? 1 : 0} />
        <Stop offset="100%" stopColor={color} stopOpacity={left ? 0 : 1} />
      </LinearGradient></Defs>
      <Rect width="100%" height="100%" fill={'url(#' + id + ')'} />
    </Svg>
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
  tabViewport: { flex: 1, minWidth: 0, alignSelf: 'stretch' },
  list: { flex: 1 },
  tabList: { alignItems: 'stretch', paddingHorizontal: spacing.xs },
  fade: { position: 'absolute', width: 16, top: spacing.xs, bottom: spacing.xs },
  pagerButton: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  tab: { minHeight: 44, paddingHorizontal: 10, paddingVertical: spacing.xs, justifyContent: 'center', alignItems: 'center', borderBottomWidth: 2 },
  label: { fontSize: 14, lineHeight: 20 },
})
