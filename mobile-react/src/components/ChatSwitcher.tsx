import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { KeyboardAvoidingView } from 'react-native-keyboard-controller'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { ChevronRight, Search, X } from 'lucide-react-native'
import { ChatSwitcherKeys } from '../../modules/agentsdock-layout-geometry/src'
import { t } from '../i18n'
import { backendLabel } from '../lib/format'
import { isWelcomeSession } from '../lib/welcome-session'
import { useAppStore } from '../store/useAppStore'
import { fontWeight, radius, spacing, typography, usePalette } from '../theme'
import type { Session } from '../types'
import { Text, TextInput } from './AppText'
import { IconButton } from './ui'

function normalize(text: string) {
  return text.trim().replace(/\s+/g, ' ').toLocaleLowerCase()
}

function matchingChats(sessions: Session[], query: string) {
  const needle = normalize(query)
  const ranked: Session[][] = [[], [], [], [], []]
  for (const session of sessions) {
    if (isWelcomeSession(session.id) || (session.archived && !needle)) continue
    const title = normalize(session.title)
    if (!needle || title === needle) ranked[0].push(session)
    else if (title.startsWith(needle)) ranked[1].push(session)
    else if (title.split(/[\s._/–—:()-]+/).some(word => word.startsWith(needle))) ranked[2].push(session)
    else if (title.includes(needle)) ranked[3].push(session)
    else if (!session.archived && [session.folder || t('General'), session.cwd, session.backend, session.model, session.effort, session.id]
      .some(field => field && normalize(field).includes(needle))) ranked[4].push(session)
  }
  return ranked.flat().slice(0, 18)
}

export function ChatSwitcher({ onChoose, onClose }: { onChoose: (sessionId: string) => void; onClose: () => void }) {
  const colors = usePalette()
  const sessions = useAppStore(state => state.sessions)
  const fontScale = useAppStore(state => state.fontScale)
  const input = useRef<TextInput>(null)
  const scroll = useRef<ScrollView>(null)
  const offset = useRef(0)
  const [height, setHeight] = useState(0)
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const results = useMemo(() => matchingChats(sessions, query), [sessions, query])
  const index = Math.max(0, results.findIndex(session => session.id === selectedId))
  const rowHeight = Math.max(52, Math.ceil((typography.body.lineHeight + typography.caption.lineHeight) * fontScale) + spacing.lg)

  useLayoutEffect(() => {
    if (!height) return
    const top = index * rowHeight
    const next = Math.min(top, Math.max(offset.current, top + rowHeight - height))
    if (next === offset.current) return
    offset.current = next
    scroll.current?.scrollTo({ y: next, animated: false })
  }, [index, rowHeight, height, query])

  function choose(session?: Session) {
    if (!session) return
    const current = useAppStore.getState()
    if (current.switchingProfileId || current.workspaceAdopting) return
    if (current.sessions.some(item => item.id === session.id && Boolean(item.archived) === Boolean(session.archived))) onChoose(session.id)
  }

  function command(action: 'up' | 'down' | 'escape' | 'focus') {
    if (action === 'escape') return onClose()
    if (action === 'focus') return input.current?.focus()
    if (!results.length) return
    const direction = action === 'up' ? -1 : 1
    setSelectedId(previous => {
      const from = Math.max(0, results.findIndex(item => item.id === previous))
      return results[(from + direction + results.length) % results.length].id
    })
  }

  return <Modal visible transparent presentationStyle="overFullScreen" animationType="none"
    supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}
    onShow={() => input.current?.focus()} onRequestClose={onClose}>
    <SafeAreaProvider>
      <Pressable testID="chat-switcher-backdrop" accessible={false} style={styles.backdrop} onPress={onClose} />
      <KeyboardAvoidingView behavior="padding" style={styles.fill} pointerEvents="box-none">
        <SafeAreaView style={styles.anchor} pointerEvents="box-none">
          <View testID="chat-switcher" accessibilityViewIsModal onAccessibilityEscape={onClose}
            style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.controlBorder }]}>
            <View style={[styles.search, { borderBottomColor: colors.border }]}>
              <Search size={18} color={colors.muted} />
              <ChatSwitcherKeys style={styles.field} onCommand={command}>
                <TextInput ref={input} testID="chat-switcher-input" value={query} accessibilityLabel="Search chats" placeholder="Search chats"
                  autoFocus autoCorrect={false} autoCapitalize="none" placeholderTextColor={colors.muted} style={[styles.input, { color: colors.text }]}
                  returnKeyType="go" submitBehavior="submit" onChangeText={text => { setQuery(text); setSelectedId(null) }}
                  onSubmitEditing={({ nativeEvent }) => choose(nativeEvent.text === query ? results[index] : matchingChats(sessions, nativeEvent.text)[0])} />
              </ChatSwitcherKeys>
              <IconButton icon={X} label="Close search" testID="chat-switcher-close" onPress={onClose} />
            </View>
            <ScrollView testID="chat-switcher-results" ref={scroll} style={styles.results} keyboardShouldPersistTaps="handled"
              onLayout={event => setHeight(event.nativeEvent.layout.height)}
              onScroll={event => { offset.current = event.nativeEvent.contentOffset.y }} scrollEventThrottle={16}>
              {results.map((session, position) => {
                const selected = position === index
                const project = session.cwd?.split(/[\\/]/).filter(Boolean).at(-1)
                const folder = session.archived ? t('Archived') : session.folder?.trim() || t('General')
                const detail = [folder, backendLabel(session.backend), project !== folder && project].filter(Boolean).join(' · ')
                return <Pressable key={session.id} testID={`chat-switcher-row-${session.id}`} accessibilityRole="button"
                  accessibilityLabel={`${session.title}, ${detail}`} accessibilityState={{ selected }} onPress={() => choose(session)}
                  style={({ pressed }) => [styles.row, { height: rowHeight, backgroundColor: pressed ? colors.raised : selected ? `${colors.blue}1c` : 'transparent' }]}>
                  <View style={styles.field}>
                    <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>{session.title}</Text>
                    <Text numberOfLines={1} ellipsizeMode="middle" style={[typography.caption, { color: colors.muted }]}>{detail}</Text>
                  </View>
                  {selected && <ChevronRight size={18} color={colors.blue} />}
                </Pressable>
              })}
              {!results.length && <Text testID="chat-switcher-empty" accessibilityLiveRegion="polite" style={[styles.empty, { color: colors.muted }]} localize>No matching chats</Text>}
            </ScrollView>
          </View>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </SafeAreaProvider>
  </Modal>
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.42)' },
  anchor: { flex: 1, alignItems: 'center', padding: spacing.lg },
  card: { flexShrink: 1, width: '100%', maxWidth: 560, maxHeight: 420, borderRadius: radius.sheet, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  search: { flexDirection: 'row', alignItems: 'center', paddingLeft: spacing.lg, paddingRight: spacing.xs, minHeight: 54, gap: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  input: { ...typography.title, minHeight: 44 },
  field: { flex: 1, minWidth: 0 },
  results: { flexGrow: 0, flexShrink: 1, margin: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radius.md },
  title: { ...typography.body, fontWeight: fontWeight.semibold },
  empty: { ...typography.body, padding: spacing.xl, textAlign: 'center' },
})
