import { useMemo, useRef } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { ChevronDown } from 'lucide-react-native'
import { t } from '../i18n'
import { spacing, typography, usePalette } from '../theme'
import { Text } from './AppText'

export interface WorkspaceHeaderActions {
  name: string
  index: number
  count: number
  onOpen: () => void
  onStep: (direction: number) => void
}

export function ChatWorkspaceHeader({ workspace, title, warning }: {
  workspace: WorkspaceHeaderActions
  title: string
  warning?: string | null
}) {
  const colors = usePalette()
  const position = t('{current} of {count}', { current: workspace.index + 1, count: workspace.count })
  const step = useRef(workspace.onStep)
  step.current = workspace.onStep
  const canSwipe = workspace.count > 1
  const pan = useMemo(() => Gesture.Pan().enabled(canSwipe).runOnJS(true)
    .activeOffsetX([-14, 14]).failOffsetY([-14, 14])
    .onEnd(event => {
      if (Math.abs(event.translationX) >= 32) step.current(event.translationX < 0 ? 1 : -1)
    }), [canSwipe])
  return <GestureDetector gesture={pan}>
    <Pressable testID="workspace-header" accessibilityRole="button"
      accessibilityLabel={t('{workspace}, {chat}, {position}', { workspace: workspace.name, chat: title, position })}
      accessibilityHint={t('Choose a workspace chat')} onPress={workspace.onOpen}
      style={({ pressed }) => [styles.header, { opacity: pressed ? 0.72 : 1 }]}>
      <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>{title}</Text>
      <View style={styles.detail}>
        <Text numberOfLines={1} style={[styles.name, { color: colors.blue }]}>{workspace.name}</Text>
        <ChevronDown size={12} color={colors.blue} />
        <Text testID="workspace-position" style={[styles.position, { color: colors.muted }]}>{position}</Text>
      </View>
      {warning ? <Text numberOfLines={1} style={[styles.name, { color: colors.orange }]}>{warning}</Text> : null}
    </Pressable>
  </GestureDetector>
}

const styles = StyleSheet.create({
  header: { flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center', paddingLeft: spacing.xs },
  title: { ...typography.title, fontWeight: '600' },
  detail: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  name: { ...typography.caption, flexShrink: 1 },
  position: { ...typography.caption, fontVariant: ['tabular-nums'] },
})
