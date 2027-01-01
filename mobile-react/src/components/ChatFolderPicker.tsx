import { useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { Check, ChevronDown, ChevronUp, Plus, X } from 'lucide-react-native'
import { t } from '../i18n'
import { dismissAppKeyboard } from '../lib/app-keyboard'
import { chatFolders } from '../lib/chat-folders'
import { useAppStore } from '../store/useAppStore'
import { radius, spacing, typography, usePalette } from '../theme'
import { Text, TextInput } from './AppText'
import { IconButton } from './ui'

export function ChatFolderPicker({ sessionId, value, enabled, isCurrent }: {
  sessionId: string
  value: string
  enabled: boolean
  isCurrent: () => boolean
}) {
  const colors = usePalette()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const sessions = useAppStore(state => open ? state.sessions : null)
  const order = useAppStore(state => open ? state.folderOrder : null)
  const folders = open ? chatFolders(order ?? [], sessions ?? []) : []
  const clean = name?.trim() ?? ''
  const invalid = ['Pinned', 'Archived'].includes(clean)
  const creating = name != null
  const disabled = saving || !enabled
  const selected = value.trim() || 'General'
  const close = () => {
    setOpen(false)
    setName(null)
    setError('')
  }
  async function choose(folder: string) {
    const state = useAppStore.getState()
    if (!folder || disabled || busy.current || !isCurrent() || state.switchingProfileId || !state.connected) return
    const chat = state.sessions.find(item => item.id === sessionId)
    if (!chat || (chat.folder?.trim() || 'General') !== selected) return
    if (folder === selected && !chat.pinned) { close(); return }
    const newFolder = creating && !chatFolders(state.folderOrder, state.sessions).includes(folder)
    busy.current = true
    setSaving(true)
    setError('')
    try {
      const moved = await state.updateSession(sessionId, { folder, pinned: false }, state.profileGeneration)
      if (!isCurrent()) return
      if (!moved) { setError('Could not move chat. Try again.'); return }
      const current = useAppStore.getState()
      if (newFolder && !current.switchingProfileId && !current.folderOrder.includes(folder)) {
        current.setFolderOrder([...current.folderOrder, folder], state.profileGeneration)
      }
      close()
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  const border = { borderColor: colors.border }
  return <View style={styles.root}>
    <Pressable testID="chat-folder-picker" accessibilityRole="button" accessibilityLabel={t('Folder') + ', ' + selected}
      accessibilityState={{ expanded: open, disabled, busy: saving }} disabled={disabled}
      style={[styles.row, styles.box, border]} onPress={() => {
        dismissAppKeyboard()
        if (open) close()
        else setOpen(true)
      }}>
      <Text style={[styles.label, { color: colors.text }]} numberOfLines={1}>{selected}</Text>
      {open ? <ChevronUp size={16} color={colors.muted} /> : <ChevronDown size={16} color={colors.muted} />}
    </Pressable>
    {open ? <View style={[styles.box, border]}>
      {creating ? <>
        <View style={styles.entry}>
          <TextInput autoFocus editable={!disabled} testID="chat-folder-name" value={name} autoCorrect={false}
            style={[styles.name, { color: colors.text }]} placeholder={t('Folder name')} placeholderTextColor={colors.muted}
            onChangeText={text => { setName(text); setError('') }} returnKeyType="done"
            onSubmitEditing={() => { if (!invalid) void choose(clean) }} />
          <IconButton testID="chat-folder-cancel" icon={X} disabled={saving} label="Cancel" onPress={() => { setName(null); setError('') }} />
        </View>
        {invalid ? <Text style={[styles.message, { color: colors.red }]} localize>Choose a different folder name.</Text> : null}
        <Pressable testID="chat-folder-create" accessibilityRole="button" disabled={disabled || !clean || invalid}
          style={styles.row} onPress={() => void choose(clean)}>
          <Text style={[typography.label, { color: disabled || !clean || invalid ? colors.muted : colors.blue }]} localize>
            {folders.includes(clean) ? 'Move to Folder' : 'Create and move'}
          </Text>
        </Pressable>
      </> : <>
        <Pressable testID="chat-folder-new" accessibilityRole="button" disabled={disabled} style={styles.row}
          onPress={() => { setError(''); setName('') }}>
          <Plus size={17} color={colors.blue} />
          <Text style={[typography.label, { color: colors.blue }]} localize>New folder</Text>
        </Pressable>
        <ScrollView style={styles.choices} nestedScrollEnabled keyboardShouldPersistTaps="handled">
          {folders.map(folder => <Pressable key={folder} testID={'chat-folder-option-' + folder}
            accessibilityRole="button" accessibilityState={{ selected: folder === selected }} disabled={disabled}
            style={styles.row} onPress={() => void choose(folder)}>
            <Text style={[styles.label, { color: colors.text }]} numberOfLines={2}>{folder}</Text>
            {folder === selected ? <Check size={17} color={colors.blue} /> : null}
          </Pressable>)}
        </ScrollView>
      </>}
      {error ? <Text accessibilityRole="alert" style={[styles.message, { color: colors.red }]} localize>{error}</Text> : null}
    </View> : null}
  </View>
}

const styles = StyleSheet.create({
  root: { gap: spacing.xs },
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, overflow: 'hidden' },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.sm, gap: spacing.sm },
  label: { ...typography.body, minWidth: 0, flex: 1 },
  entry: { flexDirection: 'row', alignItems: 'center' },
  name: { ...typography.body, minHeight: 44, flex: 1, paddingHorizontal: spacing.sm },
  choices: { maxHeight: 220 },
  message: { ...typography.label, padding: spacing.sm },
})
