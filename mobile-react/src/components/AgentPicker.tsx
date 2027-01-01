import { useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, Modal, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Layers, Phone, RefreshCw } from 'lucide-react-native'
import { t } from '../i18n'
import { runtimeOptionLabel } from '../lib/runtime-catalog'
import type { RuntimeOption } from '../types'
import { dismissAppKeyboard } from '../lib/app-keyboard'
import { chatBackendLabel, chatBackendSelection, type ChatBackendChoice } from '../lib/provider-selection'
import { useAppStore } from '../store/useAppStore'
import { radius, spacing, typography, usePalette } from '../theme'
import { Text } from './AppText'
import { BackendMark } from './BackendMark'
import { SheetCloseButton } from './ui'

type RuntimePicker = {
  value: string
  choices: RuntimeOption[]
  onChange: (value: string) => void
}

type ModelPicker = RuntimePicker & {
  loading: boolean
  error: string | null
  notice: string | null
  onRefresh: (force: boolean) => void
}

const sheetWidth = 480
const inset = 20

function EffortControl({ effort, onSelect }: { effort: RuntimePicker; onSelect: (value: string) => void }) {
  const colors = usePalette()
  const { width, fontScale } = useWindowDimensions()
  const appScale = useAppStore(state => state.fontScale)
  const inherited = effort.choices.find(option => !option.value)
  const levels = effort.choices.filter(option => option.value).map(option => ({ value: option.value, label: runtimeOptionLabel(option, t) }))
  // Balance five or six levels across two rows. Large text and long labels
  // can use fewer columns without truncating an option.
  const available = Math.min(sheetWidth, width) - inset * 2
  const scale = (fontScale || 1) * (appScale || 1)
  const minWidth = Math.max(64, ...levels.map(level => level.label.length * 9 * scale + 18))
  const columns = Math.max(1, Math.min(4, Math.floor(available / minWidth)))
  const rowCount = Math.ceil(levels.length / columns)
  const rows = Array.from({ length: rowCount }, (_, i) =>
    levels.slice(Math.ceil(i * levels.length / rowCount), Math.ceil((i + 1) * levels.length / rowCount)))
  const defaultSelected = effort.value === ''
  return <View style={styles.effort}>
    <View style={styles.effortHeader}>
      <Text accessibilityRole="header" style={[styles.label, { color: colors.text }]} localize>Reasoning effort</Text>
      {inherited ? <Pressable testID="agent-effort-choice-default" accessibilityRole="button"
        accessibilityLabel={runtimeOptionLabel(inherited, t)} accessibilityState={{ selected: defaultSelected }}
        onPress={() => onSelect('')} style={({ pressed }) => [styles.defaultEffort, pressed && styles.pressed]}>
        {defaultSelected ? <Check size={16} color={colors.blue} /> : null}
        <Text style={[styles.defaultLabel, { color: colors.blue }]}>{runtimeOptionLabel(inherited, t)}</Text>
      </Pressable> : null}
    </View>
    <View style={[styles.segments, { borderColor: colors.controlBorder }]}>
      {rows.map((row, i) => <View key={row[0].value} style={[styles.horizontal, i > 0 && styles.topRule, { borderColor: colors.controlBorder }]}>
        {row.map(({ value, label }, index) => {
          const selected = effort.value === value
          return <Pressable key={value} testID={`agent-effort-choice-${value}`}
            accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }}
            onPress={() => onSelect(value)}
            style={({ pressed }) => [styles.level, row.length === 1 ? styles.stackedLevel : styles.segment,
              index > 0 && styles.leftRule,
              { borderColor: colors.controlBorder, backgroundColor: selected ? colors.blue + '20' : pressed ? colors.raised : 'transparent' }]}>
            <Text style={[styles.levelLabel, { color: selected ? colors.blue : colors.text }, selected && styles.selected]}>{label}</Text>
            {selected && (row.length === 1 || label.length * 9 * scale + 30 <= available / row.length) ? <Check size={15} strokeWidth={2.6} color={colors.blue} /> : null}
          </Pressable>
        })}
      </View>)}
    </View>
  </View>
}

export function AgentPicker({ value, choices, onChange, onReload, models, effort, voice, timing, children, label, testID, style }: {
  value: ChatBackendChoice
  choices: ChatBackendChoice[]
  onChange: (value: ChatBackendChoice) => void
  onReload?: () => void
  models?: ModelPicker
  effort?: RuntimePicker
  voice?: ReactNode
  timing?: { label: string; details: ReactNode } | null
  children: ReactNode
  label: string
  testID: string
  style?: StyleProp<ViewStyle>
}) {
  const colors = usePalette()
  const { width, height } = useWindowDimensions()
  const [requestedPage, setPage] = useState<'summary' | 'models' | 'agents' | 'voice' | 'timing'>(models ? 'summary' : 'agents')
  const page = (requestedPage === 'voice' && !voice) || (requestedPage === 'timing' && !timing)
    || (requestedPage === 'agents' && models && !choices.length) ? 'summary' : requestedPage
  const [open, setOpen] = useState(false)
  const afterDismiss = useRef<(() => void) | null>(null)
  const close = () => { afterDismiss.current = null; setOpen(false) }
  const finishDismiss = () => {
    const action = afterDismiss.current
    afterDismiss.current = null
    action?.()
  }
  const choose = (action: () => void) => {
    // Wait for the iOS modal to leave before an action can present an alert.
    afterDismiss.current = action
    setOpen(false)
    if (Platform.OS !== 'ios') finishDismiss()
  }
  const show = () => {
    dismissAppKeyboard()
    setPage(models ? 'summary' : 'agents')
    setOpen(true)
    if (models && !models.choices.length) models.onRefresh(false)
  }
  const agent = chatBackendLabel(value)
  const header = { summary: agent, models: t('{agent} models', { agent }), agents: t('Choose agent'),
    voice: t('Voice'), timing: t('Live connection time') }[page]
  const canChangeAgent = models && page === 'summary' && choices.some(choice => choice !== value)
  const back = () => setPage('summary')
  const hasBack = !!models && page !== 'summary'
  const selectedModel = models?.choices.find(option => option.value === models.value)
  const modelLabel = selectedModel ? runtimeOptionLabel(selectedModel, t) : models?.value || t('Server default')
  const notice = models?.error || (models?.notice && t(models.notice))
    || (models && !models.choices.length && t(models.loading ? 'Loading model choices…' : 'No selectable models.'))
  const message = notice ? <Text accessibilityLiveRegion="polite" style={[styles.notice, { color: colors.muted }]}>{notice}</Text> : null
  const refresh = models ? <Pressable testID="agent-model-refresh" accessibilityRole="button" accessibilityLabel={t('Refresh models')}
    accessibilityState={{ disabled: models.loading, busy: models.loading }} disabled={models.loading}
    onPress={() => models.onRefresh(true)} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>
    {models.loading ? <ActivityIndicator size="small" color={colors.muted} /> : <RefreshCw size={19} color={colors.blue} />}
  </Pressable> : null
  const reload = onReload ? <Pressable testID="agent-reload" accessibilityRole="button" accessibilityLabel={`Reload ${agent}`}
    onPress={() => choose(onReload)} style={({ pressed }) => [styles.row, styles.topRule, { borderColor: colors.border }, pressed && styles.pressed]}>
    <RefreshCw size={20} color={colors.muted} />
    <Text style={[styles.name, { color: colors.text }]} localize>Reload {agent}</Text>
  </Pressable> : null
  const compact = width < 600
  return <>
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={show} style={style}>
      {children}
    </Pressable>
    <Modal visible={open} transparent animationType="fade" statusBarTranslucent={Platform.OS === 'android'}
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}
      onRequestClose={hasBack ? back : close} onDismiss={finishDismiss}>
      <SafeAreaView style={[styles.backdrop, compact && styles.compactBackdrop]} edges={compact ? ['top', 'left', 'right'] : ['top', 'bottom', 'left', 'right']}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('Close')} style={StyleSheet.absoluteFill} onPress={close} />
        <SafeAreaView accessibilityViewIsModal edges={compact ? ['bottom'] : []}
          style={[styles.sheet, compact && styles.compactSheet, { maxHeight: height * 0.86, backgroundColor: colors.surface }]}>
          <View style={styles.header}>
            {hasBack ? <Pressable testID="agent-picker-back" accessibilityRole="button" accessibilityLabel={t('Back')} onPress={back}
              style={({ pressed }) => [styles.iconButton, styles.back, pressed && styles.pressed]}>
              <ChevronLeft size={23} color={colors.blue} />
            </Pressable> : null}
            {canChangeAgent ? <Pressable testID="agent-picker-agents" accessibilityRole="button" accessibilityLabel={t('Choose agent')}
              accessibilityValue={{ text: agent }} onPress={() => setPage('agents')} style={({ pressed }) => [styles.agentTitle, pressed && styles.pressed]}>
              <Text style={[styles.title, { color: colors.text }]}>{agent}</Text>
              <ChevronDown size={20} color={colors.muted} />
            </Pressable> : <Text accessibilityRole="header" style={[styles.title, hasBack && styles.subTitle, { color: colors.text }]}>{header}</Text>}
            <View style={styles.spacer} />
            {page === 'models' ? refresh : null}
            <SheetCloseButton onPress={close} label="Close" testID="agent-picker-close" />
          </View>
          {models && page === 'models' ? open && <FlatList
            data={models.choices}
            keyExtractor={option => option.value}
            style={styles.body}
            contentContainerStyle={styles.options}
            keyboardShouldPersistTaps="always"
            ListHeaderComponent={<>
              {models.value && !selectedModel ? <Text style={[styles.notice, { color: colors.text }]}>{t('Current model: {model}', { model: models.value })}</Text> : null}
              {message}
            </>}
            renderItem={({ item }) => {
              const selected = models.value === item.value
              const name = runtimeOptionLabel(item, t)
              return <Pressable testID={`agent-model-choice-${item.value || 'default'}`}
                accessibilityRole="button" accessibilityLabel={name} accessibilityState={{ selected }}
                onPress={() => choose(() => models.onChange(item.value))}
                style={({ pressed }) => [styles.row, styles.topRule, { borderColor: colors.border }, pressed && styles.pressed]}>
                <Text style={[styles.name, { color: selected ? colors.blue : colors.text }, selected && styles.selected]}>{name}</Text>
                {selected ? <Check size={20} color={colors.blue} /> : null}
              </Pressable>
            }}
          /> : <ScrollView key={page} style={styles.body} keyboardShouldPersistTaps="always" contentContainerStyle={styles.options}>
            {page === 'voice' ? open && voice : page === 'timing' ? timing?.details : models && page === 'summary' ? <>
              <Pressable testID="agent-picker-models" accessibilityRole="button" accessibilityLabel={t('Model')}
                accessibilityValue={{ text: modelLabel }} onPress={() => setPage('models')}
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
                <Layers size={21} color={colors.muted} />
                <Text style={[styles.label, { color: colors.text }]} localize>Model</Text>
                <Text style={[styles.name, styles.modelValue, { color: colors.muted }]}>{modelLabel}</Text>
                <ChevronRight size={18} color={colors.subtle} />
              </Pressable>
              {message ? <View style={styles.retry}>{message}{refresh}</View> : null}
              {effort ? <View style={[styles.topRule, { borderColor: colors.border }]}>
                <EffortControl effort={effort} onSelect={next => choose(() => effort.onChange(next))} />
              </View> : null}
              {voice ? <Pressable testID="agent-picker-voice" accessibilityRole="button" accessibilityLabel={t('Voice')}
                onPress={() => setPage('voice')} style={({ pressed }) => [styles.row, styles.topRule, { borderColor: colors.border }, pressed && styles.pressed]}>
                <Phone size={20} color={colors.muted} />
                <Text style={[styles.name, { color: colors.text }]} localize>Voice</Text>
                <ChevronRight size={18} color={colors.subtle} />
              </Pressable> : null}
              {timing ? <Pressable testID="agent-picker-timing" accessibilityRole="button"
                onPress={() => setPage('timing')} style={({ pressed }) => [styles.row, styles.topRule, { borderColor: colors.border }, pressed && styles.pressed]}>
                <Text style={[styles.name, { color: colors.text }]} localize>Live connection time</Text>
                <Text style={[typography.body, { color: colors.muted }]}>{timing.label}</Text>
                <ChevronRight size={18} color={colors.subtle} />
              </Pressable> : null}
            </> : choices.map(choice => {
              const selected = value === choice
              return <Pressable key={choice} testID={`agent-choice-${choice}`} accessibilityRole="button"
                accessibilityLabel={chatBackendLabel(choice)} accessibilityState={{ selected }}
                onPress={() => choose(() => onChange(choice))}
                style={({ pressed }) => [styles.row, styles.topRule, { borderColor: colors.border }, pressed && styles.pressed]}>
                <BackendMark backend={chatBackendSelection(choice).backend} size={22} />
                <Text style={[styles.name, { color: colors.text }]}>{chatBackendLabel(choice)}</Text>
                {selected ? <Check size={18} color={colors.blue} /> : null}
              </Pressable>
            })}
            {page === 'summary' || !models ? reload : null}
          </ScrollView>}
        </SafeAreaView>
      </SafeAreaView>
    </Modal>
  </>
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#00000066' },
  compactBackdrop: { justifyContent: 'flex-end' },
  sheet: { width: '100%', maxWidth: sheetWidth, borderRadius: radius.sheet, overflow: 'hidden' },
  compactSheet: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  header: { flexDirection: 'row', alignItems: 'center', paddingTop: spacing.md, paddingLeft: inset, paddingRight: spacing.md, paddingBottom: spacing.xs },
  title: { flexShrink: 1, fontSize: 26, fontWeight: '700', letterSpacing: -0.4 },
  subTitle: { fontSize: 20, letterSpacing: 0 },
  agentTitle: { minHeight: 44, flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  spacer: { flex: 1 },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  back: { marginLeft: -spacing.md },
  body: { flexGrow: 0, flexShrink: 1 },
  options: { paddingHorizontal: inset, paddingBottom: spacing.lg },
  row: { minHeight: 54, paddingVertical: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  topRule: { borderTopWidth: StyleSheet.hairlineWidth },
  leftRule: { borderLeftWidth: StyleSheet.hairlineWidth },
  label: { ...typography.title, fontWeight: '500', flexShrink: 1 },
  name: { ...typography.title, flex: 1 },
  modelValue: { textAlign: 'right' },
  notice: { ...typography.label, flexShrink: 1, paddingVertical: spacing.sm },
  retry: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  effort: { paddingTop: spacing.sm, paddingBottom: spacing.md, gap: spacing.sm },
  effortHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: spacing.sm, minHeight: 44 },
  defaultEffort: { minHeight: 44, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  defaultLabel: { ...typography.label, flexShrink: 1, fontWeight: '500' },
  segments: { borderRadius: radius.message, borderWidth: 1, overflow: 'hidden' },
  horizontal: { flexDirection: 'row' },
  level: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.sm },
  segment: { flex: 1, justifyContent: 'center', paddingHorizontal: spacing.xs },
  stackedLevel: { flex: 1, justifyContent: 'space-between', paddingHorizontal: spacing.md },
  levelLabel: { ...typography.body, flexShrink: 1 },
  selected: { fontWeight: '600' },
  pressed: { opacity: 0.55 },
})
