import { useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, Modal, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Check, RefreshCw } from 'lucide-react-native'
import { t } from '../i18n'
import { runtimeOptionLabel } from '../lib/runtime-catalog'
import type { RuntimeOption } from '../types'
import { dismissAppKeyboard } from '../lib/app-keyboard'
import { chatBackendLabel, chatBackendSelection, type ChatBackendChoice } from '../lib/provider-selection'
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

export function AgentPicker({ value, choices, onChange, onReload, models, effort, children, label, testID, style }: {
  value: ChatBackendChoice
  choices: ChatBackendChoice[]
  onChange: (value: ChatBackendChoice) => void
  onReload?: () => void
  models?: ModelPicker
  effort?: RuntimePicker
  children: ReactNode
  label: string
  testID: string
  style?: StyleProp<ViewStyle>
}) {
  const colors = usePalette()
  const { width, height } = useWindowDimensions()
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
    setOpen(true)
    if (models && !models.choices.length) models.onRefresh(false)
  }
  const agentRows = choices.map(choice => <Pressable key={choice} testID={`agent-choice-${choice}`} accessibilityRole="button" accessibilityLabel={chatBackendLabel(choice)} accessibilityState={{ selected: value === choice }} onPress={() => choose(() => onChange(choice))} style={({ pressed }) => [styles.option, { backgroundColor: pressed || value === choice ? colors.raised : 'transparent' }]}>
    <BackendMark backend={chatBackendSelection(choice).backend} size={22} />
    <Text style={[styles.name, { color: colors.text }]}>{chatBackendLabel(choice)}</Text>
    {value === choice ? <Check size={18} color={colors.blue} /> : <View style={styles.checkSpace} />}
  </Pressable>)
  const notice = models?.error || (models?.notice && t(models.notice))
  const reload = onReload ? <Pressable testID="agent-reload" accessibilityRole="button" accessibilityLabel={`Reload ${chatBackendLabel(value)}`} onPress={() => choose(onReload)} style={({ pressed }) => [styles.option, styles.reload, { borderColor: colors.border, backgroundColor: pressed ? colors.raised : 'transparent' }]}>
    <RefreshCw size={22} color={colors.muted} />
    <Text style={[styles.name, { color: colors.text }]} localize>Reload {chatBackendLabel(value)}</Text>
  </Pressable> : null
  return <>
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={show} style={style}>
      {children}
    </Pressable>
    <Modal visible={open} transparent animationType="fade" statusBarTranslucent={Platform.OS === 'android'} onRequestClose={close} onDismiss={finishDismiss}>
      <SafeAreaView style={styles.safeArea} edges={['top', 'bottom', 'left', 'right']}>
        <View style={[styles.backdrop, width < 600 && styles.compactBackdrop]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss agent choices" style={StyleSheet.absoluteFill} onPress={close} />
          <View accessibilityViewIsModal style={[styles.menu, { maxHeight: Math.min(effort ? 560 : 480, height * 0.7), backgroundColor: colors.surface, borderColor: colors.border }]}>
            <View style={[styles.header, { borderColor: colors.border }]}>
              <Text style={[styles.title, { color: colors.text }]} localize>{models ? 'Agent and model' : 'Choose agent'}</Text>
              <SheetCloseButton onPress={close} label="Close" />
            </View>
            {models ? open && <FlatList
              data={models.choices}
              keyExtractor={option => option.value}
              style={styles.modelList}
              contentContainerStyle={styles.options}
              keyboardShouldPersistTaps="always"
              ListHeaderComponent={<>
                {effort ? <View style={[styles.effortSection, { borderColor: colors.border }]}>
                  <Text accessibilityRole="header" style={[typography.label, { color: colors.muted }]} localize>Reasoning effort</Text>
                  <View style={styles.effortOptions}>
                    {effort.choices.map(option => {
                      const selected = effort.value === option.value
                      const optionLabel = runtimeOptionLabel(option, t)
                      return <Pressable key={option.value} testID={`agent-effort-choice-${option.value || 'default'}`}
                        accessibilityRole="button" accessibilityLabel={optionLabel} accessibilityState={{ selected }}
                        onPress={() => choose(() => effort.onChange(option.value))}
                        style={({ pressed }) => [styles.effortOption, {
                          borderColor: selected ? colors.blue : colors.controlBorder,
                          backgroundColor: pressed || selected ? colors.raised : 'transparent',
                        }]}>
                        {selected ? <Check size={15} color={colors.blue} /> : null}
                        <Text style={[typography.label, { flexShrink: 1, color: colors.text }]}>{optionLabel}</Text>
                      </Pressable>
                    })}
                  </View>
                </View> : null}
                {agentRows}
                <View style={styles.modelHeader}>
                  <Text accessibilityRole="header" style={[typography.label, { flex: 1, color: colors.muted }]}>{t('{agent} models', { agent: chatBackendLabel(value) })}</Text>
                  <Pressable testID="agent-model-refresh" accessibilityRole="button" accessibilityLabel={t('Refresh models')} accessibilityState={{ disabled: models.loading, busy: models.loading }} disabled={models.loading} onPress={() => models.onRefresh(true)} style={styles.refresh}>
                    {models.loading ? <ActivityIndicator size="small" color={colors.muted} /> : <RefreshCw size={18} color={colors.blue} />}
                  </Pressable>
                </View>
                {models.value && !models.choices.some(option => option.value === models.value) ? <Text style={[styles.notice, { color: colors.text }]}>{t('Current model: {model}', { model: models.value })}</Text> : null}
                {notice ? <Text accessibilityLiveRegion="polite" style={[styles.notice, { color: colors.muted }]}>{notice}</Text> : null}
              </>}
              ListEmptyComponent={notice ? null : <Text accessibilityLiveRegion="polite" style={[styles.notice, { color: colors.muted }]} localize>{models.loading ? 'Loading model choices…' : 'No selectable models.'}</Text>}
              renderItem={({ item }) => <Pressable testID={`agent-model-choice-${item.value || 'default'}`} accessibilityRole="button" accessibilityLabel={runtimeOptionLabel(item, t)} accessibilityState={{ selected: models.value === item.value }} onPress={() => choose(() => models.onChange(item.value))} style={({ pressed }) => [styles.option, { backgroundColor: pressed || models.value === item.value ? colors.raised : 'transparent' }]}>
                <Text style={[styles.name, { color: colors.text }]}>{runtimeOptionLabel(item, t)}</Text>
                {models.value === item.value ? <Check size={18} color={colors.blue} /> : <View style={styles.checkSpace} />}
              </Pressable>}
              ListFooterComponent={reload}
            /> : <ScrollView keyboardShouldPersistTaps="always" contentContainerStyle={styles.options}>{agentRows}{reload}</ScrollView>}
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  </>
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#00000088' },
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.md },
  compactBackdrop: { justifyContent: 'flex-end' },
  menu: { width: '100%', maxWidth: 440, borderRadius: radius.sheet, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  header: { minHeight: 52, flexDirection: 'row', alignItems: 'center', paddingLeft: spacing.lg, paddingRight: spacing.xs, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { ...typography.body, flex: 1, fontWeight: '600' },
  modelList: { flexGrow: 0, flexShrink: 1 },
  effortSection: { paddingHorizontal: spacing.sm, paddingTop: spacing.xs, paddingBottom: spacing.md, gap: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth, marginBottom: spacing.xs },
  effortOptions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  effortOption: { minHeight: 44, minWidth: 44, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, borderRadius: radius.md, borderWidth: 1 },
  modelHeader: { flexDirection: 'row', alignItems: 'center', paddingLeft: spacing.sm },
  refresh: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  notice: { ...typography.caption, paddingHorizontal: spacing.sm, paddingBottom: spacing.sm },
  options: { padding: spacing.sm },
  option: { minHeight: 48, paddingHorizontal: spacing.sm, paddingVertical: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderRadius: radius.md },
  name: { ...typography.body, flex: 1 },
  checkSpace: { width: 18 },
  reload: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: spacing.xs },
})
