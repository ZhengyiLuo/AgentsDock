import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { AppTypographyProvider } from '../src/components/AppText'
import { SideChatSheetView } from '../src/components/SideChatSheet'
import type { useSideChat } from '../src/hooks/useSideChat'
import { COMPOSER_INPUT_MIN_HEIGHT } from '../src/lib/composer-input-size'
import { COMPOSER_COMPACT_TOOLBAR_HEIGHT, COMPOSER_EMPTY_CARD_MIN_HEIGHT, COMPOSER_SHELL_PADDING, COMPOSER_TOOLBAR_TOUCH_SIZE } from '../src/lib/composer-toolbar-layout'
import type { SyncedSideChat } from '../src/lib/side-chat'
import { useAppearanceStore } from '../src/store/useAppearanceStore'
import { useLanguageStore } from '../src/store/useLanguageStore'
import { dark, light, spacing } from '../src/theme'
import { resetComponentStore } from './component-mocks/app-store'
import { Alert, Keyboard, Platform, StyleSheet } from './component-mocks/react-native'
import { KeyboardController } from './component-mocks/native-wrappers'

type State = ReturnType<typeof useSideChat>
type Exchange = SyncedSideChat['exchanges'][number]
const snapshot: SyncedSideChat = { session_id: 'chat-a', side_chat_id: 'side-a', revision: 0, last_request_id: null, exchanges: [] }
const completed: Exchange = { request_id: 'request-a', question: 'What did the tool return?', answer: 'The tool returned a result.', status: 'completed', created_at: '', updated_at: '' }
const running: Exchange = { ...completed, answer: undefined, status: 'running' }
const pane = { width: 290, minWidth: 252, maxWidth: 390, bottomInset: 34, compactToolbar: true, inputMaxHeight: 120, onWidthChange: () => {} }
let state: State
let refreshes = 0
let clears = 0
let closes = 0
let questions: string[] = []
let stops: string[] = []
let fontScale = 1
let questionLimit = 512 * 1024
const mounted: ReactTestRenderer[] = []
function content(onClose = () => { closes++ }, pane?: React.ComponentProps<typeof SideChatSheetView>['pane']) { return <AppTypographyProvider><SideChatSheetView state={state} title="Disposable chat" fontScale={fontScale} questionLimit={questionLimit} pane={pane} onClose={onClose} /></AppTypographyProvider> }
async function mount(options: { onClose?: () => void; onBlur?: () => void } = {}) {
  let tree!: ReactTestRenderer
  await act(async () => {
    tree = create(content(options.onClose), { createNodeMock: element => element.type === 'TextInput' ? { blur: () => options.onBlur?.() } : null })
  })
  mounted.push(tree)
  return tree
}
async function update(tree: ReactTestRenderer, changes: Partial<State>) { state = { ...state, ...changes }; await act(async () => { tree.update(content()) }) }
function nodes(tree: ReactTestRenderer, id: string) { return tree.root.findAll(node => typeof node.type === 'string' && node.props.testID === id) }
function node(tree: ReactTestRenderer, id: string) { const found = nodes(tree, id); assert.equal(found.length, 1, `Expected one ${id}`); return found[0] }
async function press(tree: ReactTestRenderer, id: string) { const target = node(tree, id); assert.notEqual(target.props.disabled, true, `${id} is disabled`); await act(async () => { target.props.onPress() }) }
async function type(tree: ReactTestRenderer, value: string) { await act(async () => { node(tree, 'side-chat-question').props.onChangeText(value) }) }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes }); return { promise, resolve } }

beforeEach(() => {
  refreshes = 0; clears = 0; closes = 0; questions = []; stops = []; fontScale = 1; questionLimit = 512 * 1024
  Alert.__reset()
  resetComponentStore({ fontScale: 1 })
  useLanguageStore.setState({ locale: 'en' })
  useAppearanceStore.setState({ preference: 'dark' })
  state = { supported: true, available: true, offline: false, loading: false, mutating: false, error: null, snapshot,
    multiple: false, chats: [snapshot], selectedId: null, creating: false, drafts: new Map(), select: () => {}, create: async () => {},
    canRemove: false, scopedRemove: false, removesCodexHistory: false, removingId: null, remove: async () => false,
    refresh: async () => { refreshes++ }, submit: async question => { questions.push(question); return true }, stop: async id => { stops.push(id) }, clear: async () => { clears++ } }
})
afterEach(async () => { for (const tree of mounted.splice(0)) await act(async () => { tree.unmount() }) })

test('hardware Enter sends the latest side draft once and ignores stale tabs and running replies', async () => {
  const tree = await mount()
  const submit = tree.root.findByType('ChatKeyboardShortcuts').props.onSubmit
  await act(async () => {
    node(tree, 'side-chat-question').props.onChangeText('One\nTwo')
    void submit()
    void submit()
  })
  assert.deepEqual(questions, ['One\nTwo'])
  assert.equal(node(tree, 'side-chat-question').props.value, '')
  await type(tree, 'Keep this question')
  await update(tree, { snapshot: { ...snapshot, side_chat_id: 'other', exchanges: [running] } })
  await type(tree, 'Next draft')
  await act(async () => {
    await submit()
    await tree.root.findByType('ChatKeyboardShortcuts').props.onSubmit()
  })
  assert.deepEqual(questions, ['One\nTwo'])
  assert.deepEqual(stops, [])
  assert.equal(node(tree, 'side-chat-question').props.value, 'Next draft')
})

test('only the active tab offers Remove; cancelling keeps its draft and changing tabs dismisses confirmation', async () => {
  const second = { ...snapshot, side_chat_id: 'second' }
  const removed: unknown[] = []
  state = { ...state, multiple: true, chats: [snapshot, second], selectedId: 'side-a', canRemove: true, scopedRemove: true,
    remove: async (id, scope) => { removed.push([id, scope]); return true } }
  const tree = await mount()
  await type(tree, 'keep this draft')
  assert.equal(node(tree, 'side-chat-remove').props.accessibilityLabel, 'Remove Chat 1')
  await press(tree, 'side-chat-remove')
  await press(tree, 'side-chat-remove-cancel')
  assert.equal(node(tree, 'side-chat-question').props.value, 'keep this draft')
  assert.deepEqual(removed, [])
  await press(tree, 'side-chat-remove')
  await update(tree, { selectedId: 'second', snapshot: second })
  assert.equal(nodes(tree, 'side-chat-remove-confirm').length, 0)
  assert.equal(node(tree, 'side-chat-remove').props.accessibilityLabel, 'Remove Chat 2')
  await press(tree, 'side-chat-remove')
  assert.equal(nodes(tree, 'side-chat-remove-provider').length, 0)
  await press(tree, 'side-chat-remove-confirm')
  assert.deepEqual(removed, [['second', 'local']])
  assert.equal(clears, 0)
})

test('running Codex side chat defaults to local removal and provider history requires opt-in', async () => {
  const live = { ...snapshot, exchanges: [running] }
  const scopes: unknown[] = []
  state = { ...state, multiple: true, chats: [live], snapshot: live, selectedId: live.side_chat_id, canRemove: true,
    scopedRemove: true, removesCodexHistory: true, remove: async (_id, scope) => { scopes.push(scope); return true } }
  const tree = await mount()
  await press(tree, 'side-chat-remove')
  assert.match(JSON.stringify(node(tree, 'side-chat-remove-notice').props.children[0].props.children), /Stop the reply and remove Chat 1/)
  assert.equal(node(tree, 'side-chat-remove-provider').props.accessibilityState.checked, false)
  await press(tree, 'side-chat-remove-confirm')
  await press(tree, 'side-chat-remove')
  await press(tree, 'side-chat-remove-provider')
  assert.match(JSON.stringify(tree.toJSON()), /including its Codex subagents/)
  await press(tree, 'side-chat-remove-confirm')
  assert.deepEqual(scopes, ['local', 'provider'])
  await update(tree, { canRemove: false })
  await press(tree, 'side-chat-remove')
  assert.equal(nodes(tree, 'side-chat-remove-confirm').length, 0)
  assert.match(JSON.stringify(tree.toJSON()), /Update AgentsServer to remove side chats/)
})

test('empty panel is explicit about native context; typing invokes no network action', async () => {
  const tree = await mount()
  assert.equal(nodes(tree, 'side-chat-empty').length, 1)
  assert.equal(node(tree, 'side-chat-send').props.disabled, true)
  assert.equal(node(tree, 'side-chat-clear').props.disabled, true)
  await type(tree, 'A side question')
  assert.equal(node(tree, 'side-chat-send').props.disabled, false)
  assert.equal(refreshes, 0); assert.deepEqual(questions, []); assert.deepEqual(stops, []); assert.equal(clears, 0)
  assert.equal(tree.root.findAllByType('KeyboardAvoidingView')[0].props.automaticOffset, true)
  assert.equal(node(tree, 'side-chat-scroll').props.keyboardShouldPersistTaps, 'handled')
  assert.match(JSON.stringify(tree.toJSON()), /Side replies may use tools in the same workspace/)
})

test('failed acceptance retains the draft, accepted submission clears it and double taps are single-flight', async () => {
  state.submit = async question => { questions.push(question); return false }
  const tree = await mount()
  await type(tree, '  retained question  ')
  await press(tree, 'side-chat-send')
  assert.equal(node(tree, 'side-chat-question').props.value, '  retained question  ')
  const accepted = deferred<boolean>()
  await update(tree, { submit: async question => { questions.push(question); return accepted.promise } })
  const tap = node(tree, 'side-chat-send').props.onPress
  await act(async () => { tap(); tap() })
  assert.deepEqual(questions, ['retained question', 'retained question'])
  assert.equal(node(tree, 'side-chat-send').props.disabled, true)
  await act(async () => accepted.resolve(true))
  assert.equal(node(tree, 'side-chat-question').props.value, '')
})

test('a newer draft survives accepting an earlier request', async () => {
  const accepted = deferred<boolean>()
  state.submit = async () => accepted.promise
  const tree = await mount()
  await type(tree, 'First question')
  await press(tree, 'side-chat-send')
  await type(tree, 'Next question')
  await act(async () => accepted.resolve(true))
  assert.equal(node(tree, 'side-chat-question').props.value, 'Next question')
})

test('running reply exposes request-specific Stop, blocks Clear/Send, and close never cancels', async () => {
  state.snapshot = { ...snapshot, exchanges: [running] }
  const tree = await mount()
  await type(tree, 'Ready for a follow-up')
  assert.equal(nodes(tree, 'side-chat-send').length, 0)
  assert.equal(node(tree, 'side-chat-clear').props.disabled, true)
  await press(tree, 'side-chat-stop')
  assert.deepEqual(stops, ['request-a'])
  await press(tree, 'side-chat-close')
  assert.equal(closes, 1)
  assert.deepEqual(stops, ['request-a'])
  assert.equal(clears, 0)
  await act(async () => tree.root.findByType('Modal').props.onRequestClose())
  assert.equal(closes, 1)
  assert.deepEqual(stops, ['request-a'])
})

for (const layout of ['pane', 'sheet'] as const) {
  test(`${layout} swaps Send for Stop in place and keeps the next draft`, async () => {
    state.snapshot = { ...snapshot, exchanges: [running] }
    const tree = await mount()
    const activePane = layout === 'pane' ? pane : undefined
    await act(async () => tree.update(content(undefined, activePane)))
    await type(tree, 'Next side question')
    const toolbar = node(tree, `side-chat-${layout}-toolbar`)
    const card = node(tree, `side-chat-${layout}-composer-card`)
    assert.ok(card.findAll(child => child === toolbar).length)
    assert.ok(card.findAll(child => child.props.testID === 'side-chat-question').length)
    assert.doesNotMatch(JSON.stringify(tree.toJSON()), /The main chat keeps running|Replies are saved with this chat/)
    const stop = node(tree, 'side-chat-stop')
    assert.ok(toolbar.findAll(child => child === stop).length)
    assert.equal(nodes(tree, 'side-chat-send').length, 0)
    assert.equal(stop.props.accessibilityLabel, 'Stop side reply')
    const stopStyle = StyleSheet.flatten(stop.props.style({ pressed: false }))
    assert.ok(Number(stopStyle?.width ?? stopStyle?.minWidth) >= COMPOSER_TOOLBAR_TOUCH_SIZE)
    assert.ok(Number(stopStyle?.height ?? stopStyle?.minHeight) >= COMPOSER_TOOLBAR_TOUCH_SIZE)
    await press(tree, 'side-chat-stop')
    assert.deepEqual(stops, [running.request_id])
    assert.deepEqual(questions, [])
    state.snapshot = { ...snapshot, exchanges: [{ ...running, status: 'cancelled' }] }
    await act(async () => tree.update(content(undefined, activePane)))
    assert.equal(nodes(tree, 'side-chat-stop').length, 0)
    const send = node(tree, 'side-chat-send')
    assert.ok(toolbar.findAll(child => child === send).length)
    const sendStyle = StyleSheet.flatten(send.props.style({ pressed: false }))
    assert.equal(sendStyle?.width ?? sendStyle?.minWidth, stopStyle?.width ?? stopStyle?.minWidth)
    assert.equal(sendStyle?.height ?? sendStyle?.minHeight, stopStyle?.height ?? stopStyle?.minHeight)
    assert.equal(node(tree, 'side-chat-question').props.value, 'Next side question')
    await press(tree, 'side-chat-send')
    assert.deepEqual(questions, ['Next side question'])
  })
}

for (const action of ['button', 'native-request', 'accessibility-escape'] as const) {
  test(`${action} close blurs and dismisses before unmount, with no late dismissal or cancellation`, async context => {
    state.snapshot = { ...snapshot, exchanges: [running] }
    const events: string[] = []
    context.mock.method(Keyboard, 'dismiss', () => { events.push('rn-dismiss') })
    context.mock.method(KeyboardController, 'dismiss', async () => { events.push('controller-dismiss') })
    context.mock.method(globalThis, 'requestAnimationFrame', () => { events.push('animation-frame'); return 0 })
    const tree = await mount({ onBlur: () => { events.push('input-blur') }, onClose: () => { events.push('close') } })
    await type(tree, 'Unsent side draft')
    const close = action === 'button' ? node(tree, 'side-chat-close').props.onPress
      : action === 'native-request' ? tree.root.findByType('Modal').props.onRequestClose
        : node(tree, 'side-chat-sheet').props.onAccessibilityEscape
    await act(async () => { close(); close() })
    assert.deepEqual(events, ['input-blur', 'rn-dismiss', 'controller-dismiss', 'close'])
    assert.deepEqual(questions, [])
    assert.deepEqual(stops, [])
    assert.equal(clears, 0)
  })
}

test('clearing requires explicit confirmation and ignores duplicate/stale confirmation callbacks', async () => {
  state.snapshot = { ...snapshot, exchanges: [completed] }
  const tree = await mount()
  await press(tree, 'side-chat-clear')
  await press(tree, 'side-chat-clear')
  assert.equal(Alert.__calls.length, 1); assert.equal(clears, 0)
  assert.match(Alert.__calls[0].message ?? '', /all connected devices/)
  await act(async () => Alert.__calls[0].buttons?.find(button => button.style === 'cancel')?.onPress?.())
  assert.equal(clears, 0)
  await press(tree, 'side-chat-clear')
  const confirm = Alert.__calls[1].buttons?.find(button => button.style === 'destructive')?.onPress
  await act(async () => { confirm?.(); confirm?.() })
  assert.equal(clears, 1)
  await press(tree, 'side-chat-clear')
  await update(tree, { snapshot: { ...snapshot, side_chat_id: 'side-new', exchanges: [completed] } })
  await act(async () => Alert.__calls[2].buttons?.find(button => button.style === 'destructive')?.onPress?.())
  assert.equal(clears, 1)
})

test('a clear confirmation cannot mutate after the sheet unmounts', async () => {
  state.snapshot = { ...snapshot, exchanges: [completed] }
  const tree = await mount()
  await press(tree, 'side-chat-clear')
  await act(async () => tree.unmount())
  await act(async () => Alert.__calls[0].buttons?.find(button => button.style === 'destructive')?.onPress?.())
  assert.equal(clears, 0)
})

test('new replies arriving after Clear confirmation require a fresh review', async () => {
  state.snapshot = { ...snapshot, exchanges: [completed] }
  const tree = await mount()
  await press(tree, 'side-chat-clear')
  await update(tree, { snapshot: { ...snapshot, revision: 1, exchanges: [completed, { ...completed, request_id: 'new-reply' }] } })
  await act(async () => Alert.__calls[0].buttons?.find(button => button.style === 'destructive')?.onPress?.())
  assert.equal(clears, 0)
  assert.equal(Alert.__calls[1].title, 'Side chat changed')
})

test('offline/unsupported states disable requests and reconnection can restore controls', async () => {
  state.available = false; state.offline = true; state.snapshot = { ...snapshot, exchanges: [running] }
  const tree = await mount()
  assert.equal(nodes(tree, 'side-chat-offline').length, 1)
  assert.equal(nodes(tree, 'side-chat-send').length, 0)
  for (const id of ['side-chat-clear', 'side-chat-refresh', 'side-chat-stop']) assert.equal(node(tree, id).props.disabled, true)
  assert.equal(node(tree, 'side-chat-question').props.editable, false)
  await update(tree, { supported: false, offline: false })
  assert.equal(nodes(tree, 'side-chat-unsupported').length, 1)
  await update(tree, { supported: true, available: true, offline: false, snapshot })
  assert.equal(node(tree, 'side-chat-question').props.editable, true)
  await type(tree, 'Connected again')
  assert.equal(node(tree, 'side-chat-send').props.disabled, false)
})

test('health loss keeps the draft in the already-open sheet and shows offline, not unsupported', async () => {
  const tree = await mount()
  await type(tree, 'Keep my unsent question')
  await update(tree, { supported: false, available: false, offline: true, snapshot: null })
  assert.equal(nodes(tree, 'side-chat-offline').length, 1)
  assert.equal(nodes(tree, 'side-chat-unsupported').length, 0)
  assert.equal(node(tree, 'side-chat-question').props.value, 'Keep my unsent question')
  assert.equal(node(tree, 'side-chat-send').props.disabled, true)
  await update(tree, { supported: true, available: true, offline: false, snapshot })
  assert.equal(node(tree, 'side-chat-question').props.value, 'Keep my unsent question')
  assert.equal(node(tree, 'side-chat-send').props.disabled, false)
  assert.deepEqual(questions, [])
})

test('error retry only reloads and never silently resends a mutation', async () => {
  state.error = 'Connection interrupted'
  const tree = await mount()
  await type(tree, 'Keep this question')
  await press(tree, 'side-chat-retry')
  assert.equal(refreshes, 1); assert.deepEqual(questions, [])
  assert.equal(node(tree, 'side-chat-question').props.value, 'Keep this question')
  assert.match(JSON.stringify(tree.toJSON()), /does not resend your question/)
})

test('a failed reply can restore its question for explicit review and Send', async () => {
  state.snapshot = { ...snapshot, exchanges: [{ ...completed, status: 'failed', answer: undefined, error: 'Provider disconnected' }] }
  const tree = await mount()
  await press(tree, 'side-chat-reuse-request-a')
  assert.equal(node(tree, 'side-chat-question').props.value, completed.question)
  assert.equal(nodes(tree, 'side-chat-reuse-request-a').length, 0)
  assert.deepEqual(questions, [])
  await press(tree, 'side-chat-send')
  assert.deepEqual(questions, [completed.question])
})

test('native activity preserves chronology, retained details and one final answer', async () => {
  fontScale = 1.4
  state.snapshot = { ...snapshot, exchanges: [{ ...completed, answer: 'Final answer', activity: [
    { id: 'thought-a', kind: 'reasoning_summary', text: 'Inspecting tool context', status: 'completed' },
    { id: 'commentary-a', kind: 'commentary', text: 'I found the tool output.', status: 'completed' },
    { id: 'tool-a', kind: 'tool', text: 'Read canary.txt', status: 'completed' },
    { id: 'answer-a', kind: 'answer', text: 'Final answer', status: 'completed' },
  ] }] }
  const tree = await mount()
  const markdown = () => tree.root.findAllByType('MarkdownContent')
  assert.deepEqual(markdown().map(value => value.props.value), ['I found the tool output.', 'Final answer'])
  await press(tree, 'side-chat-activity-thought-a')
  assert.deepEqual(markdown().map(value => value.props.value), ['Inspecting tool context', 'I found the tool output.', 'Final answer'])
  assert.ok(markdown().every(value => value.props.fontScale === 1.4))
  await press(tree, 'side-chat-activity-tool-a')
  assert.match(JSON.stringify(tree.toJSON()), /Read canary.txt/)
  await update(tree, { snapshot: { ...snapshot, exchanges: [{ ...completed, answer: 'Authoritative final', activity: [{ id: 'partial', kind: 'answer', text: 'Partial', status: 'completed' }] }] } })
  assert.deepEqual(markdown().map(value => value.props.value), ['Authoritative final'])
})

test('question limits count Unicode code points and never truncate surrogate pairs', async () => {
  questionLimit = 2
  const tree = await mount()
  await type(tree, '🧪🧪')
  assert.equal(node(tree, 'side-chat-question').props.maxLength, undefined)
  assert.equal(node(tree, 'side-chat-send').props.disabled, false)
  await type(tree, '🧪🧪🧪')
  assert.equal(node(tree, 'side-chat-send').props.disabled, true)
  assert.equal(nodes(tree, 'side-chat-limit').length, 1)
  assert.equal(node(tree, 'side-chat-question').props.value, '🧪🧪🧪')
})

test('shared typography, palette and Chinese labels remain wired to the production presentation', async () => {
  resetComponentStore({ fontScale: 1.4 })
  useLanguageStore.setState({ locale: 'zh-CN' })
  useAppearanceStore.setState({ preference: 'light' })
  const tree = await mount()
  assert.equal(node(tree, 'side-chat-send').props.accessibilityLabel, '发送侧边问题')
  assert.equal(node(tree, 'side-chat-question').props.accessibilityLabel, '侧边对话问题')
  assert.equal(StyleSheet.flatten(node(tree, 'side-chat-sheet').props.style)?.backgroundColor, light.background)
  assert.equal(StyleSheet.flatten(node(tree, 'side-chat-question').props.style)?.fontSize, 21)
  assert.ok(Number(StyleSheet.flatten(node(tree, 'side-chat-question').props.style)?.minHeight) >= 44)
  await act(async () => useAppearanceStore.setState({ preference: 'dark' }))
  assert.equal(StyleSheet.flatten(node(tree, 'side-chat-sheet').props.style)?.backgroundColor, dark.background)
})


test('inline side chat puts a full-width field above the same toolbar height as the main chat', async () => {
  state.snapshot = { ...snapshot, exchanges: [completed] }
  resetComponentStore({ fontScale: 1.4 })
  const tree = await mount()
  await act(async () => tree.update(content(undefined, pane)))
  const card = node(tree, 'side-chat-pane-composer-card')
  const toolbar = node(tree, 'side-chat-pane-toolbar')
  const input = node(tree, 'side-chat-question')
  assert.equal(tree.root.findAllByType('KeyboardAvoidingView').length, 0, 'inline chat shares the workspace keyboard host')
  const children = card.findAll(child => typeof child.type === 'string' && [input.props.testID, toolbar.props.testID].includes(child.props.testID))
  assert.deepEqual(children.map(child => child.props.testID), ['side-chat-question', 'side-chat-pane-toolbar'])
  assert.equal(toolbar.findAll(child => child === input).length, 0)
  assert.equal(StyleSheet.flatten(card.parent?.props.style)?.paddingBottom, COMPOSER_SHELL_PADDING + pane.bottomInset)
  assert.equal(StyleSheet.flatten(card.props.style)?.flexDirection ?? 'column', 'column')
  assert.equal(StyleSheet.flatten(card.props.style)?.minHeight, COMPOSER_EMPTY_CARD_MIN_HEIGHT)
  assert.equal(StyleSheet.flatten(toolbar.props.style)?.flexDirection, 'row')
  assert.equal(StyleSheet.flatten(toolbar.props.style)?.minHeight, COMPOSER_COMPACT_TOOLBAR_HEIGHT)
  const fieldStyle = StyleSheet.flatten(input.props.style)
  assert.equal(fieldStyle?.height, COMPOSER_INPUT_MIN_HEIGHT)
  assert.equal(fieldStyle?.paddingTop, spacing.md)
  assert.equal(fieldStyle?.paddingHorizontal, spacing.lg)
  assert.equal(fieldStyle?.fontSize, 21)
  for (const [id, label] of [['side-chat-clear', 'Clear side chat'], ['side-chat-send', 'Send side question']]) {
    const button = node(tree, id)
    assert.ok(toolbar.findAll(child => child === button).length > 0)
    assert.equal(button.props.accessibilityRole, 'button')
    assert.equal(button.props.accessibilityLabel, label)
    const style = StyleSheet.flatten(typeof button.props.style === 'function' ? button.props.style({ pressed: false }) : button.props.style)
    assert.ok(Number(style?.height ?? style?.minHeight) >= COMPOSER_TOOLBAR_TOUCH_SIZE)
  }
  await press(tree, 'side-chat-clear')
  assert.equal(Alert.__calls[0].title, 'Clear side chat?')
  await act(async () => Alert.__calls[0].buttons?.find(button => button.style === 'cancel')?.onPress?.())
  await type(tree, 'Still in the same side chat')
  await press(tree, 'side-chat-send')
  assert.deepEqual(questions, ['Still in the same side chat'])
  await act(async () => tree.update(content(undefined, { ...pane, compactToolbar: false })))
  assert.equal(StyleSheet.flatten(node(tree, 'side-chat-pane-toolbar').props.style)?.minHeight, 48)
})

test('nonempty iOS side drafts use intrinsic text height within the available space', async () => {
  const other = { ...snapshot, side_chat_id: 'side-b' }
  state = { ...state, multiple: true, chats: [snapshot, other], selectedId: snapshot.side_chat_id }
  const tree = await mount()
  await act(async () => tree.update(content(undefined, pane)))
  const field = () => StyleSheet.flatten(node(tree, 'side-chat-question').props.style)
  const draft = 'First line\nSecond line\nThird line'
  await type(tree, draft)
  assert.equal(field()?.height, undefined)
  assert.equal(field()?.minHeight, COMPOSER_INPUT_MIN_HEIGHT)
  assert.equal(field()?.maxHeight, pane.inputMaxHeight)
  const keyboardPane = { ...pane, bottomInset: 0, inputMaxHeight: 58 }
  await act(async () => tree.update(content(undefined, keyboardPane)))
  assert.equal(StyleSheet.flatten(node(tree, 'side-chat-pane-composer-card').parent?.props.style)?.paddingBottom, COMPOSER_SHELL_PADDING)
  assert.equal(field()?.height, undefined)
  assert.equal(field()?.maxHeight, keyboardPane.inputMaxHeight)
  assert.equal(node(tree, 'side-chat-question').props.scrollEnabled, true)
  state = { ...state, selectedId: other.side_chat_id, snapshot: other }
  await act(async () => tree.update(content(undefined, keyboardPane)))
  assert.equal(field()?.height, COMPOSER_INPUT_MIN_HEIGHT)
  assert.equal(node(tree, 'side-chat-question').props.value, '')
  assert.equal(state.drafts.get(snapshot.side_chat_id), draft)
  await type(tree, 'Short')
  assert.equal(field()?.height, undefined)
  await type(tree, '')
  assert.equal(field()?.height, COMPOSER_INPUT_MIN_HEIGHT)
})

test('Android bounds measured side input height and restores the empty field', async () => {
  const previous = Platform.OS
  Platform.OS = 'android'
  try {
    const tree = await mount()
    await act(async () => tree.update(content(undefined, pane)))
    const height = () => StyleSheet.flatten(node(tree, 'side-chat-question').props.style)?.height
    const measure = async (height: number) => {
      await act(async () => node(tree, 'side-chat-question').props.onContentSizeChange({ nativeEvent: { contentSize: { width: 220, height } } }))
    }
    await type(tree, 'First line\nSecond line\nThird line')
    await measure(94.5)
    assert.equal(height(), 95)
    await measure(200)
    assert.equal(height(), pane.inputMaxHeight)
    await type(tree, '')
    assert.equal(height(), COMPOSER_INPUT_MIN_HEIGHT)
  } finally {
    Platform.OS = previous
  }
})

test('resizing and folding an open side chat retain the draft and the same send action', async () => {
  const tree = await mount()
  await type(tree, 'Keep this draft when I fold the phone')
  for (const width of [290, 355]) {
    await act(async () => { tree.update(content(undefined, { ...pane, width })) })
    assert.equal(nodes(tree, 'side-chat-pane').length, 1)
    assert.equal(nodes(tree, 'side-chat-sheet').length, 0)
    assert.equal(node(tree, 'side-chat-question').props.value, 'Keep this draft when I fold the phone')
  }
  await act(async () => { tree.update(content()) })
  assert.deepEqual(node(tree, 'side-chat-sheet').props.edges, ['top', 'bottom', 'left', 'right'])
  await press(tree, 'side-chat-send')
  assert.deepEqual(questions, ['Keep this draft when I fold the phone'])
})


test('saved tabs show independent histories, running state, drafts and selection after a late send', async () => {
  const second = { ...snapshot, side_chat_id: 'side-b', conversation_id: 'tab-b', exchanges: [running] }
  const first = { ...snapshot, conversation_id: 'tab-a', exchanges: [completed] }
  const accepted = deferred<boolean>()
  const selections: string[] = []
  let creations = 0
  state = { ...state, multiple: true, chats: [first, second], selectedId: first.side_chat_id, snapshot: first,
    select: id => { selections.push(id) }, create: async () => { creations++ },
    submit: async question => { questions.push(question); return accepted.promise } }
  const tree = await mount()
  assert.equal(node(tree, 'side-chat-tab-side-a').props.accessibilityState.selected, true)
  assert.equal(node(tree, 'side-chat-tab-side-b').props.accessibilityValue.text, 'Working')
  await type(tree, 'independent draft')
  await press(tree, 'side-chat-send')
  await press(tree, 'side-chat-tab-side-b')
  await update(tree, { selectedId: second.side_chat_id, snapshot: second })
  assert.equal(node(tree, 'side-chat-question').props.value, '')
  assert.equal(nodes(tree, 'side-chat-stop').length, 1)
  assert.equal(nodes(tree, 'side-chat-tab-running-side-a').length, 0)
  assert.equal(nodes(tree, 'side-chat-tab-running-side-b').length, 1)
  await type(tree, 'independent draft')
  await act(async () => accepted.resolve(true))
  assert.equal(node(tree, 'side-chat-question').props.value, 'independent draft')
  await press(tree, 'side-chat-new')
  await update(tree, { creating: true })
  assert.equal(node(tree, 'side-chat-new').props.disabled, true)
  assert.equal(node(tree, 'side-chat-tab-side-a').props.disabled, false)
  await press(tree, 'side-chat-tab-side-a')
  await update(tree, { creating: false, selectedId: first.side_chat_id, snapshot: first })
  assert.equal(node(tree, 'side-chat-question').props.value, '')
  assert.equal(nodes(tree, 'side-chat-stop').length, 0)
  assert.match(JSON.stringify(tree.toJSON()), /The tool returned a result/)
  assert.deepEqual(selections, ['side-b', 'side-a'])
  assert.equal(creations, 1)
  assert.deepEqual(stops, [])
  assert.equal(clears, 0)
  assert.deepEqual(questions, ['independent draft'])
})

test('tab controls remain reachable in an inline pane and localized drafts survive reopening the sheet', async () => {
  const other = { ...snapshot, side_chat_id: 'side-b' }
  state = { ...state, multiple: true, selectedId: snapshot.side_chat_id, chats: [snapshot, other] }
  useLanguageStore.setState({ locale: 'zh-CN' })
  const tree = await mount()
  await act(async () => tree.update(content(undefined, { ...pane, width: 252 })))
  assert.equal(node(tree, 'side-chat-tabs').props.horizontal, true)
  assert.equal(node(tree, 'side-chat-tab-side-b').props.accessibilityRole, 'tab')
  assert.equal(node(tree, 'side-chat-tab-side-b').props.accessibilityLabel, '对话 2')
  assert.equal(node(tree, 'side-chat-new').props.accessibilityLabel, '新建侧边对话')
  assert.equal(node(tree, 'side-chat-tabs').findAll(n => n.props.testID === 'side-chat-new').length, 0)
  await type(tree, 'Draft before closing')
  await press(tree, 'side-chat-close')
  await act(async () => tree.unmount())
  const reopened = await mount()
  assert.equal(node(reopened, 'side-chat-question').props.value, 'Draft before closing')
  await update(reopened, { selectedId: other.side_chat_id, snapshot: other })
  assert.equal(node(reopened, 'side-chat-question').props.value, '')
  await update(reopened, { multiple: false })
  assert.equal(nodes(reopened, 'side-chat-tabs').length, 0)
  assert.equal(nodes(reopened, 'side-chat-new').length, 0)
})
