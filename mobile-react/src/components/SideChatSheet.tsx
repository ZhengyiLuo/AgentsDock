import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type ComponentProps, type ReactNode, type Ref } from 'react'
import { ActivityIndicator, Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { KeyboardAvoidingView } from 'react-native-keyboard-controller'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { Check, ChevronDown, ChevronRight, Eraser, Plus, RefreshCw, Send, Square, Trash2 } from 'lucide-react-native'
import { useSideChat } from '../hooks/useSideChat'
import { t } from '../i18n'
import { dismissAppKeyboard } from '../lib/app-keyboard'
import { COMPOSER_INPUT_MIN_HEIGHT, composerInputHeight, measuredComposerInputHeight } from '../lib/composer-input-size'
import { COMPOSER_SEND_FACE_SIZE, COMPOSER_SHELL_PADDING, COMPOSER_TOOLBAR_TOUCH_SIZE } from '../lib/composer-toolbar-layout'
import { sideQuestionLimit, type SyncedSideChat } from '../lib/side-chat'
import { useAppStore } from '../store/useAppStore'
import { fontWeight, radius, spacing, typography, usePalette } from '../theme'
import { Text, TextInput } from './AppText'
import { chatComposerStyles } from './chat-composer-styles'
import { MarkdownContent } from './MarkdownContent'
import { IconButton, SheetCloseButton } from './ui'
import { WorkspaceDivider } from './WorkspaceDivider'

interface SideChatPane {
  width: number
  minWidth: number
  maxWidth: number
  bottomInset: number
  compactToolbar: boolean
  inputMaxHeight: number
  onWidthChange: (width: number) => void
}

type SideChatState = ReturnType<typeof useSideChat>
type Exchange = SyncedSideChat['exchanges'][number]
type Activity = NonNullable<Exchange['activity']>[number]

/** Mounted only while open: closing releases the subscription, not the reply. */
export function SideChatSheet({ sessionId, onClose, pane }: { sessionId: string; onClose: () => void; pane?: SideChatPane }) {
  const state = useSideChat(sessionId, true)
  const title = useAppStore(store => store.sessions.find(session => session.id === sessionId)?.title ?? '')
  const fontScale = useAppStore(store => store.fontScale)
  const health = useAppStore(store => store.health)
  return <SideChatSheetView state={state} title={title} fontScale={fontScale} questionLimit={sideQuestionLimit(health)} pane={pane} onClose={onClose} />
}

/** Presentation boundary; the hook owns all authenticated requests and scope checks. */
export function SideChatSheetView({ state, title, fontScale, questionLimit, onClose, pane }: {
  pane?: SideChatPane
  state: SideChatState
  title: string
  fontScale: number
  questionLimit: number
  onClose: () => void
}) {
  const colors = usePalette()
  const { drafts } = state
  const [, refreshDraft] = useReducer((revision: number) => revision + 1, 0)
  const [submittingIds, setSubmittingIds] = useState<ReadonlySet<string>>(() => new Set())
  const sending = useRef(new Set<string>())
  const input = useRef<TextInput>(null)
  const inputFocused = useRef(false)
  const historyPositions = useRef(new Map<string, HistoryPosition>())
  const mounted = useRef(true)
  // A transient reconnect clears the server snapshot. Keep the unsent text
  // linked to its last known tab until the server reports its selection again.
  const selectedId = state.selectedId ?? state.snapshot?.side_chat_id ?? null
  const lastSelection = useRef({ drafts, id: selectedId })
  if (selectedId || drafts !== lastSelection.current.drafts) lastSelection.current = { drafts, id: selectedId }
  const tabId = selectedId ?? lastSelection.current.id
  const draft = tabId ? drafts.get(tabId) ?? '' : ''
  const submitting = tabId != null && submittingIds.has(tabId)
  const setDraft = (value: string) => {
    if (!tabId) return
    if (value) drafts.set(tabId, value)
    else drafts.delete(tabId)
    refreshDraft()
  }
  const confirmingClear = useRef(false)
  const closing = useRef(false)
  const currentState = useRef(state)
  currentState.current = state
  const exchanges = state.snapshot?.exchanges ?? []
  const running = exchanges.find(exchange => exchange.status === 'running')
  const question = draft.trim()
  const tooLong = Array.from(question).length > questionLimit
  const busy = state.mutating || submitting || (tabId !== null && state.removingId === tabId)
  const canSend = state.supported && state.available && state.snapshot !== null && !state.loading && !busy && !running && Boolean(question) && !tooLong
  const canClear = state.available && !state.loading && !busy && !running && exchanges.length > 0
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const close = () => {
    if (!mounted.current || closing.current) return
    closing.current = true
    // A main-composer draft can stay focused beside an inline side chat.
    input.current?.blur()
    if (!pane) dismissAppKeyboard()
    onClose()
  }
  const send = async () => {
    if (!canSend || !tabId || sending.current.has(tabId) || currentState.current.snapshot?.side_chat_id !== tabId) return
    sending.current.add(tabId)
    setSubmittingIds(new Set(sending.current))
    try {
      const accepted = await state.submit(question)
      if (accepted) {
        // The result belongs to the tab that submitted, even if another tab
        // is open or the sheet closed before the server acknowledged it.
        if (drafts.get(tabId) === draft) drafts.delete(tabId)
        historyPositions.current.set(tabId, { atBottom: true, offset: 0 })
      }
    } finally {
      sending.current.delete(tabId)
      if (mounted.current) setSubmittingIds(new Set(sending.current))
    }
  }
  const confirmClear = () => {
    if (!canClear || confirmingClear.current) return
    confirmingClear.current = true
    const sideChatId = state.snapshot?.side_chat_id
    const revision = state.snapshot?.revision
    const dismiss = () => { confirmingClear.current = false }
    Alert.alert(t('Clear side chat?'), t('Clear the messages in this side chat on all connected devices?'), [
      { text: t('Cancel'), style: 'cancel', onPress: dismiss },
      { text: t('Clear side chat'), style: 'destructive', onPress: () => {
        if (!confirmingClear.current) return
        dismiss()
        const latest = currentState.current
        if (!mounted.current || !latest.available || latest.loading || latest.mutating || !latest.snapshot
          || latest.snapshot?.side_chat_id !== sideChatId
          || latest.snapshot?.exchanges.some(exchange => exchange.status === 'running')) return
        if (latest.snapshot.revision !== revision) {
          Alert.alert(t('Side chat changed'), t('Review the latest replies before clearing this side chat.'))
          return
        }
        void latest.clear()
      } },
    ], { cancelable: true, onDismiss: dismiss })
  }

  const clearButton = <IconButton icon={Eraser} label="Clear side chat" testID="side-chat-clear" disabled={!canClear} onPress={confirmClear} />
  const sendColor = pane && !canSend ? colors.muted : colors.onAccent
  const sendIcon = submitting ? <ActivityIndicator size="small" color={sendColor} /> : <Send size={pane ? 17 : 16} color={sendColor} />
  const sendButton = (
    <Pressable testID="side-chat-send" accessibilityRole="button" accessibilityLabel={t('Send side question')}
      accessibilityState={{ disabled: !canSend, busy: submitting }} disabled={!canSend} onPress={() => { void send() }}
      style={({ pressed }) => [pane ? styles.paneSend : [styles.send, { backgroundColor: colors.blue }], { opacity: !pane && !canSend ? 0.35 : pressed ? 0.65 : 1 }]}>
      {pane ? <View style={[styles.paneSendFace, { backgroundColor: canSend ? colors.blue : colors.raised }]}>{sendIcon}</View> : sendIcon}
      {!pane && <Text style={[styles.actionText, { color: colors.onAccent }]} localize>Send</Text>}
    </Pressable>
  )
  const heading = <>
      <View style={[styles.header, pane && styles.paneHeader, { borderBottomColor: colors.border }]}>
        <View style={styles.headerCopy}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]} localize>Side chat</Text>
          <Text numberOfLines={pane ? 1 : 2} style={[styles.caption, { color: colors.muted }]}>{title}</Text>
        </View>
        <IconButton icon={RefreshCw} label="Refresh side chat" testID="side-chat-refresh" disabled={!state.available || state.loading || busy} onPress={() => { void state.refresh() }} />
        <SheetCloseButton label="Close side chat" testID="side-chat-close" onPress={close} />
      </View>
      {state.multiple && <SideChatTabs state={state} />}
    </>
  const questionInput = <SideChatQuestionInput key={tabId ?? 'loading'} input={input} value={draft} onChangeText={setDraft}
    autoFocus={inputFocused.current} onFocus={() => { inputFocused.current = true }} onBlur={() => { inputFocused.current = false }}
    placeholder={exchanges.length ? 'Ask a follow-up…' : 'Ask about this chat…'} editable={Boolean(tabId) && state.supported && state.available}
    inputMaxHeight={pane?.inputMaxHeight} />
  const limitNotice = tooLong ? <Text testID="side-chat-limit" style={[styles.caption, { color: colors.red }]}>{t('Side questions are limited to {limit} characters.', { limit: questionLimit })}</Text> : null
  const body = <>
        <SideChatHistory key={tabId ?? 'loading'} tabId={tabId} positions={historyPositions.current}>
          {(!pane || !exchanges.length) && <Text style={[styles.bodyText, { color: colors.muted }]} localize>Ask using this chat's native context without interrupting the main reply.</Text>}
          {(!pane || !exchanges.length) && <Text style={[styles.caption, { color: colors.muted }]} localize>Side replies may use tools in the same workspace.</Text>}
          {state.offline ? <Text testID="side-chat-offline" accessibilityLiveRegion="polite" style={[styles.bodyText, { color: colors.orange }]} localize>Reconnect to this server to use side chat. Saved replies reload when connected.</Text>
            : !state.supported ? <Text testID="side-chat-unsupported" style={[styles.bodyText, { color: colors.orange }]} localize>Side chat requires a supported Codex or Claude chat and an updated AgentsServer.</Text> : null}
          {state.loading ? <View testID="side-chat-loading" style={styles.status}><ActivityIndicator color={colors.blue} /><Text style={[styles.bodyText, { color: colors.muted }]} localize>Loading side chat…</Text></View> : null}
          {state.snapshot?.model ? <Text style={[styles.caption, { color: colors.muted }]}>{state.snapshot.model}{state.snapshot.effort ? ` · ${state.snapshot.effort}` : ''}</Text> : null}
          {!pane && !exchanges.length && !state.loading && state.available && state.snapshot ? <Text testID="side-chat-empty" style={[styles.bodyText, { color: colors.muted }]} localize>Ask a question, then continue with follow-ups here. Your main chat stays separate.</Text> : null}
          {exchanges.map(exchange => <View key={exchange.request_id} testID={`side-chat-exchange-${exchange.request_id}`} style={styles.exchange}>
            <View style={[styles.question, { backgroundColor: colors.user }]}><Text selectable style={[styles.bodyText, { color: colors.text }]}>{exchange.question}</Text></View>
            <SideChatResponse exchange={exchange} fontScale={fontScale} />
            {exchange.context_note ? <Text style={[styles.caption, { color: colors.muted }]}>{exchange.context_note}</Text> : null}
            {exchange.status === 'failed' ? <Text accessibilityLiveRegion="polite" style={[styles.bodyText, { color: colors.red }]}>{exchange.error || t('Side reply failed. You can send the question again.')}</Text> : null}
            {exchange.status === 'cancelled' || exchange.status === 'interrupted' ? <Text style={[styles.caption, { color: colors.muted }]}>{t(exchange.status === 'cancelled' ? 'Side reply stopped' : 'Side reply interrupted')}</Text> : null}
            {(exchange.status === 'failed' || exchange.status === 'interrupted') && !question ? <Pressable testID={`side-chat-reuse-${exchange.request_id}`} accessibilityRole="button" accessibilityState={{ disabled: !state.available || busy }} disabled={!state.available || busy} onPress={() => setDraft(exchange.question)} style={styles.retry}>
              <Text style={[styles.actionText, { color: colors.blue }]} localize>Use question again</Text>
            </Pressable> : null}
          </View>)}
          {state.error ? <View testID="side-chat-error" accessibilityLiveRegion="polite" style={[styles.notice, { borderColor: colors.border }]}>
            <Text style={[styles.bodyText, { color: colors.red }]}>{t(state.error)}</Text>
            <Pressable testID="side-chat-retry" accessibilityRole="button" accessibilityState={{ disabled: !state.available || state.loading || busy }} disabled={!state.available || state.loading || busy} onPress={() => { void state.refresh() }} style={styles.retry}>
              <Text style={[styles.actionText, { color: colors.blue }]} localize>Reload side chat</Text>
            </Pressable>
            <Text style={[styles.caption, { color: colors.muted }]} localize>Reload checks the server; it does not resend your question.</Text>
          </View> : null}
        </SideChatHistory>
        <View style={pane ? [styles.paneComposer, { paddingBottom: COMPOSER_SHELL_PADDING + pane.bottomInset }] : [styles.composer, { backgroundColor: colors.surface, borderTopColor: colors.border }]}>
          {running ? <View style={styles.runningRow}>
            {!pane && <Text style={[styles.caption, styles.flexible, { color: colors.muted }]} localize>The main chat keeps running. Closing this sheet does not stop the side reply.</Text>}
            <Pressable testID="side-chat-stop" accessibilityRole="button" accessibilityLabel={t('Stop side reply')} accessibilityState={{ disabled: !state.available || busy }} disabled={!state.available || busy} onPress={() => { void state.stop(running.request_id) }} style={({ pressed }) => [styles.stop, { borderColor: colors.controlBorder, opacity: !state.available || busy ? 0.35 : pressed ? 0.65 : 1 }]}>
              <Square size={14} color={colors.text} /><Text style={[styles.actionText, { color: colors.text }]} localize>Stop side reply</Text>
            </Pressable>
          </View> : null}
          {pane ? <>
            {limitNotice}
            <View testID="side-chat-pane-composer-card" style={[chatComposerStyles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              {questionInput}
              <View testID="side-chat-pane-toolbar" style={[chatComposerStyles.toolbar, pane.compactToolbar && chatComposerStyles.toolbarCompact, styles.paneActions]}>
                {clearButton}
                {sendButton}
              </View>
            </View>
          </> : <>
            {questionInput}
            {limitNotice}
            <View style={styles.sendRow}>
              <Text style={[styles.caption, styles.flexible, { color: colors.muted }]} localize>Replies are saved with this chat on the server.</Text>
              {clearButton}
              {sendButton}
            </View>
          </>}
        </View>
    </>
  if (pane) return <View testID="side-chat-pane" onAccessibilityEscape={close}
    style={[styles.pane, { width: pane.width, backgroundColor: colors.background, borderLeftColor: colors.border }]}>
    {heading}
    <View style={styles.body}>{body}</View>
    <WorkspaceDivider testID="workspace-side-chat-divider" label="Resize side chat" edge="left"
      width={pane.width} minWidth={pane.minWidth} maxWidth={pane.maxWidth} onWidthChange={pane.onWidthChange} />
  </View>
  return <Modal visible animationType="slide" presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen'} allowSwipeDismissal onRequestClose={close}>
    <SafeAreaProvider>
      <SafeAreaView testID="side-chat-sheet" accessibilityViewIsModal onAccessibilityEscape={close} style={[styles.sheet, { backgroundColor: colors.background }]} edges={['top', 'bottom', 'left', 'right']}>
        {heading}
        <KeyboardAvoidingView style={styles.body} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} automaticOffset>{body}</KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  </Modal>
}

function SideChatQuestionInput({ input, inputMaxHeight, value, ...props }: Pick<ComponentProps<typeof TextInput>,
  'autoFocus' | 'onFocus' | 'onBlur' | 'onChangeText' | 'placeholder' | 'editable'> & {
  input: Ref<TextInput>; inputMaxHeight?: number; value: string
}) {
  const colors = usePalette()
  const [height, setHeight] = useState(COMPOSER_INPUT_MIN_HEIGHT)
  const inline = inputMaxHeight !== undefined
  const intrinsicDraft = Platform.OS === 'ios' && value.length > 0
  return <TextInput ref={input} testID="side-chat-question" {...props} value={value}
    accessibilityLabel="Side chat question" multiline scrollEnabled textAlignVertical="top" placeholderTextColor={colors.muted}
    onContentSizeChange={inline && Platform.OS !== 'ios' ? event => setHeight(measuredComposerInputHeight(event.nativeEvent.contentSize.height)) : undefined}
    style={[inline ? [chatComposerStyles.input, { height: intrinsicDraft ? undefined : Math.min(composerInputHeight(value, height), inputMaxHeight), maxHeight: inputMaxHeight }]
      : [styles.input, { backgroundColor: colors.background, borderColor: colors.border }], { color: colors.text }]} />
}

function SideChatTabs({ state }: { state: SideChatState }) {
  const colors = usePalette()
  const [removeTarget, setRemoveTarget] = useState<string | null>(null)
  const [includeProvider, setIncludeProvider] = useState(false)
  useLayoutEffect(() => { setRemoveTarget(null); setIncludeProvider(false) }, [state.selectedId])
  const index = state.chats.findIndex(chat => chat.side_chat_id === state.selectedId)
  const selectedChat = state.chats[index]
  const name = t('Chat {number}', { number: index + 1 })
  const running = selectedChat?.exchanges.some(exchange => exchange.status === 'running')
  const offersProvider = state.scopedRemove && state.removesCodexHistory
  const deletesProvider = state.removesCodexHistory && (state.scopedRemove ? offersProvider && includeProvider : true)
  const confirmation = deletesProvider
    ? (running ? 'Stop the reply and delete {name} from AgentsDock and Codex, including its Codex subagents?' : 'Delete {name} from AgentsDock and Codex, including its Codex subagents?')
    : (running ? 'Stop the reply and remove {name} from AgentsDock?' : 'Remove {name} from AgentsDock?')
  const deleting = state.removingId !== null
  const confirmRemove = async () => {
    if (!removeTarget || removeTarget !== state.selectedId || !state.available || !state.canRemove || deleting) return
    const scope = state.scopedRemove ? (deletesProvider ? 'provider' : 'local') : undefined
    if (await state.remove(removeTarget, scope)) setRemoveTarget(current => current === removeTarget ? null : current)
  }
  const list = useRef<ScrollView>(null)
  const frames = useRef(new Map<string, { x: number; width: number }>())
  const viewport = useRef({ width: 0, x: 0 })
  const revealSelection = useCallback(() => {
    const frame = state.selectedId ? frames.current.get(state.selectedId) : undefined
    const { width, x } = viewport.current
    if (!frame || !width) return
    if (frame.x < x || frame.x + frame.width > x + width) {
      list.current?.scrollTo({ x: frame.x < x ? frame.x : frame.x + frame.width - width, animated: false })
    }
  }, [state.selectedId])
  useLayoutEffect(revealSelection, [revealSelection])
  const canCreate = state.available && !state.creating && !deleting && state.chats.length > 0
  return <><View style={[styles.tabsRow, { borderBottomColor: colors.border }]}>
    <ScrollView ref={list} horizontal accessibilityRole="tablist" accessibilityLabel={t('Side chats')} testID="side-chat-tabs"
      style={styles.tabs} contentContainerStyle={styles.tabsContent} showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always" keyboardDismissMode="none" scrollEventThrottle={16}
      onLayout={event => { viewport.current.width = event.nativeEvent.layout.width; revealSelection() }}
      onScroll={event => { viewport.current.x = event.nativeEvent.contentOffset.x }}>
      {state.chats.map((chat, index) => {
        const id = chat.side_chat_id
        const selected = id === state.selectedId
        const running = chat.exchanges.some(exchange => exchange.status === 'running')
        const label = t('Chat {number}', { number: index + 1 })
        return <View key={chat.conversation_id ?? id} style={styles.tabGroup}
          onLayout={event => { frames.current.set(id, event.nativeEvent.layout); if (selected) revealSelection() }}>
          <Pressable testID={`side-chat-tab-${id}`} accessibilityRole="tab" accessibilityLabel={label}
          accessibilityValue={running ? { text: t('Working') } : undefined}
          accessibilityState={{ selected, disabled: !state.available }} disabled={!state.available}
          onPress={() => { if (!selected) state.select(id) }}
          style={({ pressed }) => [styles.tabHit, { opacity: pressed ? 0.65 : 1 }]}>
          <View style={[styles.tabFace, { backgroundColor: selected ? colors.raised : 'transparent', borderColor: selected ? colors.border : 'transparent' }]}>
            <Text numberOfLines={1} style={[styles.tabText, { color: selected ? colors.text : colors.muted }]}>{label}</Text>
            {running ? <ActivityIndicator testID={`side-chat-tab-running-${id}`} size="small" color={colors.blue} /> : null}
          </View>
          </Pressable>
          {selected && <IconButton icon={Trash2} size={16} testID="side-chat-remove" label={t('Remove {name}', { name: label })}
            disabled={!state.available || state.creating || deleting || state.mutating}
            onPress={() => { setIncludeProvider(false); setRemoveTarget(current => current === id ? null : id) }} />}
        </View>
      })}
    </ScrollView>
    <Pressable testID="side-chat-new" accessibilityRole="button" accessibilityLabel={t('New side chat')}
      accessibilityState={{ disabled: !canCreate, busy: state.creating }} disabled={!canCreate} onPress={() => { void state.create() }}
      style={({ pressed }) => [styles.newTab, { opacity: pressed || !canCreate ? 0.45 : 1 }]}>
      {state.creating ? <ActivityIndicator size="small" color={colors.blue} /> : <Plus size={18} color={colors.text} />}
    </Pressable>
  </View>
    {removeTarget !== null && removeTarget === state.selectedId && <View testID="side-chat-remove-notice" style={[styles.removeNotice, { borderBottomColor: colors.border, backgroundColor: colors.surface }]}>
      <Text accessibilityLiveRegion="polite" style={[styles.bodyText, { color: colors.text }]}>{state.canRemove
        ? t(confirmation, { name }) : t('Update AgentsServer to remove side chats. You can still clear their messages.')}</Text>
      {state.canRemove && <>
        {offersProvider && <Pressable testID="side-chat-remove-provider" accessibilityRole="checkbox" accessibilityState={{ checked: includeProvider, disabled: deleting }}
          disabled={deleting} onPress={() => setIncludeProvider(value => !value)} style={styles.providerChoice}>
          {includeProvider ? <Check size={16} color={colors.blue} /> : <Square size={16} color={colors.muted} />}
          <Text style={[styles.bodyText, { color: colors.text }]} localize>Also delete from Codex</Text>
        </Pressable>}
        <View style={styles.removeActions}>
          <Pressable accessibilityRole="button" testID="side-chat-remove-cancel" disabled={deleting} onPress={() => setRemoveTarget(null)} style={styles.retry}>
            <Text style={[styles.actionText, { color: colors.text }]} localize>Cancel</Text>
          </Pressable>
          <Pressable accessibilityRole="button" testID="side-chat-remove-confirm" accessibilityState={{ busy: deleting, disabled: deleting || !state.available }}
            disabled={deleting || !state.available} onPress={() => { void confirmRemove() }} style={styles.retry}>
            {deleting ? <ActivityIndicator color={colors.red} /> : <Text style={[styles.actionText, { color: colors.red }]} localize>Remove</Text>}
          </Pressable>
        </View>
      </>}
    </View>}
  </>
}

type HistoryPosition = { atBottom: boolean; offset: number }

function SideChatHistory({ tabId, positions, children }: {
  tabId: string | null; positions: Map<string, HistoryPosition>; children: ReactNode
}) {
  const scroll = useRef<ScrollView>(null)
  const restored = useRef(false)
  return <ScrollView ref={scroll} testID="side-chat-scroll" style={styles.scroll} contentContainerStyle={styles.content}
    keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" scrollEventThrottle={100}
    onScroll={event => {
      if (!tabId || !restored.current) return
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
      positions.set(tabId, { atBottom: contentSize.height - contentOffset.y - layoutMeasurement.height < 80, offset: contentOffset.y })
    }}
    onContentSizeChange={() => {
      const position = tabId ? positions.get(tabId) : undefined
      if (!position || position.atBottom) scroll.current?.scrollToEnd({ animated: false })
      else if (!restored.current) scroll.current?.scrollTo({ y: position.offset, animated: false })
      restored.current = true
    }}>
    {children}
  </ScrollView>
}

function ActivityGroup({ items, live, fontScale }: { items: Activity[]; live: boolean; fontScale: number }) {
  const colors = usePalette()
  const [expanded, setExpanded] = useState(false)
  const latest = items.at(-1)
  const label = live && latest?.kind === 'tool' ? 'Using tools' : live ? 'Thinking' : 'Activity details'
  return <View>
    <Pressable testID={`side-chat-activity-${items[0].id}`} accessibilityRole="button" accessibilityLabel={t('Side reply activity')} accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)} style={styles.activityToggle}>
      {live ? <ActivityIndicator size="small" color={colors.muted} /> : expanded ? <ChevronDown size={16} color={colors.muted} /> : <ChevronRight size={16} color={colors.muted} />}
      <Text style={[styles.caption, { color: colors.muted }]}>{t(label)}</Text>
    </Pressable>
    {expanded ? items.map(item => <View key={item.id} style={[styles.activity, { borderLeftColor: colors.border }]}>
      <Text style={[styles.caption, { color: colors.muted }]}>{t(item.kind === 'tool' ? 'Tool activity' : item.kind === 'reasoning' ? 'Reasoning trace' : 'Thinking summary')}</Text>
      {item.kind === 'tool' ? <Text selectable style={[styles.bodyText, { color: colors.text }]}>{item.text}</Text> : <MarkdownContent value={item.text} fontScale={fontScale} />}
    </View>) : null}
  </View>
}

function SideChatResponse({ exchange, fontScale }: { exchange: Exchange; fontScale: number }) {
  const colors = usePalette()
  const live = exchange.status === 'running'
  const activity = exchange.activity ?? []
  const streamedAnswer = activity.filter(item => item.kind === 'answer').map(item => item.text).join('\n\n').trim()
  const finalOverride = exchange.status === 'completed' && exchange.answer && exchange.answer.trim() !== streamedAnswer
  const items = finalOverride ? activity.filter(item => item.kind !== 'answer') : activity
  const groups: Array<{ id: string; activity: Activity[] } | { id: string; message: Activity }> = []
  for (const item of items) {
    if (item.kind === 'answer' || item.kind === 'commentary') {
      if (item.text) groups.push({ id: item.id, message: item })
    } else {
      const tail = groups.at(-1)
      if (tail && 'activity' in tail) tail.activity.push(item)
      else groups.push({ id: item.id, activity: [item] })
    }
  }
  const hasStreamedAnswer = items.some(item => item.kind === 'answer' && item.text)
  return <View style={styles.response}>
    {groups.map((group, index) => 'message' in group
      ? <MarkdownContent key={group.id} value={group.message.text} fontScale={fontScale} />
      : <ActivityGroup key={group.id} items={group.activity} live={live && index === groups.length - 1} fontScale={fontScale} />)}
    {exchange.answer && !hasStreamedAnswer ? <MarkdownContent value={exchange.answer} fontScale={fontScale} /> : null}
    {live ? <View style={styles.status} accessibilityLiveRegion="polite"><ActivityIndicator size="small" color={colors.blue} /><Text style={[styles.caption, { color: colors.muted }]} localize>Side reply running…</Text></View> : null}
  </View>
}

const styles = StyleSheet.create({
  sheet: { flex: 1 },
  pane: { minHeight: 0, flexShrink: 0, borderLeftWidth: StyleSheet.hairlineWidth },
  paneHeader: { minHeight: 68, paddingLeft: spacing.lg, paddingRight: spacing.xs, paddingTop: spacing.xs, paddingBottom: spacing.xs },
  paneComposer: { padding: COMPOSER_SHELL_PADDING, gap: spacing.sm, flexShrink: 0 },
  paneActions: { justifyContent: 'flex-end' },
  paneSend: { width: COMPOSER_TOOLBAR_TOUCH_SIZE, height: COMPOSER_TOOLBAR_TOUCH_SIZE, alignItems: 'center', justifyContent: 'center' },
  paneSendFace: { width: COMPOSER_SEND_FACE_SIZE, height: COMPOSER_SEND_FACE_SIZE, borderRadius: COMPOSER_SEND_FACE_SIZE / 2, alignItems: 'center', justifyContent: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.md, paddingTop: spacing.lg, paddingBottom: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  tabsRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  tabs: { flex: 1, minWidth: 0 },
  tabsContent: { alignItems: 'center', gap: spacing.xs },
  tabHit: { minHeight: 44, justifyContent: 'center' },
  tabGroup: { flexDirection: 'row', alignItems: 'center' },
  removeNotice: { borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: spacing.md, paddingTop: spacing.sm, paddingBottom: spacing.xs },
  providerChoice: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  removeActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm },
  tabFace: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.sm, minHeight: 30, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.sm },
  tabText: { fontSize: 13, fontWeight: fontWeight.semibold },
  newTab: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  headerCopy: { flex: 1, minWidth: 0, gap: spacing.xs },
  title: { ...typography.title, fontWeight: fontWeight.semibold },
  body: { flex: 1, minHeight: 0 },
  scroll: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.sm, width: '100%', maxWidth: 760, alignSelf: 'center' },
  bodyText: { ...typography.body },
  caption: { ...typography.caption },
  actionText: { ...typography.label, fontWeight: fontWeight.semibold },
  exchange: { gap: spacing.sm, paddingVertical: spacing.sm },
  question: { borderRadius: radius.md, padding: spacing.md, alignSelf: 'stretch' },
  response: { gap: spacing.sm },
  status: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 32 },
  notice: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
  retry: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center', paddingHorizontal: spacing.sm },
  composer: { flexShrink: 0, padding: spacing.md, gap: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth },
  runningRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  flexible: { flex: 1, minWidth: 120 },
  input: { ...typography.body, minHeight: 48, maxHeight: 144, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  sendRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  send: { minHeight: 44, minWidth: 88, paddingHorizontal: spacing.lg, borderRadius: radius.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  stop: { minHeight: 44, paddingHorizontal: spacing.md, borderWidth: 1, borderRadius: radius.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  activityToggle: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  activity: { paddingLeft: spacing.md, paddingVertical: spacing.xs, borderLeftWidth: 2, gap: spacing.xs },
})
