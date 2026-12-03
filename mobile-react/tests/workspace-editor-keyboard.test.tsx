import assert from 'node:assert/strict'
import { act, create, type ReactTestInstance } from 'react-test-renderer'
import { FilePreview } from '../src/components/file-viewer/FilePreview'
import { CODE_EDITOR_ENGINE_SOURCE, CODE_EDITOR_PROTOCOL_VERSION, type CodeEditorEngineEvent } from '../src/editor/codeEditorProtocol'
import { cachedMobileCodeEditorViewState } from '../src/editor/mobileCodeEditorViewState'
import { KeyboardController, setTestKeyboardVisible } from './component-mocks/native-wrappers'

const file = { content: 'ab', writable: true, revision: 'a'.repeat(64) }
const path = 'file.txt'
let renderer!: ReturnType<typeof create>
const commands: string[] = []
const saved: string[] = []
let webFocuses = 0
let nativeFocuses = 0
let nativeBlurs = 0
let dismissals = 0
KeyboardController.dismiss = async () => { dismissals++; setTestKeyboardVisible(false) }

const host = (type: string, testID: string) => renderer.root.find(node => node.type === type && node.props.testID === testID)
const button = (testID: string) => host('Pressable', testID)
async function click(testID: string) {
  const control = button(testID)
  assert.equal(control.props.disabled, false)
  await act(async () => { control.props.onPress() })
}

await act(async () => {
  renderer = create(<FilePreview
    name={path}
    layout="phone"
    loadText={async () => file}
    saveText={async content => { saved.push(content); return { ...file, content } }}
    onDownload={() => {}}
  />, { createNodeMock(element) {
    if (element.type === 'WebView') return {
      requestFocus() { webFocuses++ },
      postMessage(raw: string) { commands.push(JSON.parse(raw).command.type) },
    }
    if (element.type === 'TextInput') return {
      focus() { nativeFocuses++; element.props.onFocus() },
      blur() { nativeBlurs++; element.props.onBlur() },
    }
    return null
  } })
})

let sequence = 0
async function engine(event: CodeEditorEngineEvent) {
  await act(async () => {
    host('WebView', 'code-editor-webview').props.onMessage({ nativeEvent: { data: JSON.stringify({
      source: CODE_EDITOR_ENGINE_SOURCE, version: CODE_EDITOR_PROTOCOL_VERSION, sequence: ++sequence, event,
    }) } })
  })
}
const selection = { anchor: 1, head: 2, scrollTop: 10, scrollLeft: 0 }
const snapshot = { content: file.content, utf8Bytes: 2, lines: 1, viewState: selection }
await engine({ type: 'ready' })
await engine({ type: 'initialized', snapshot })
const originalEditor = host('WebView', 'code-editor-webview')
await click('code-editor-focus')
assert.equal(webFocuses, 1)
assert.equal(commands.at(-1), 'focus')
await engine({ type: 'focusChanged', focused: true })
await engine({ type: 'changed', changes: [{ from: 2, to: 2, insert: 'c' }], utf8Bytes: 3, lines: 1, viewState: selection })

const hide = button('code-editor-hide-keyboard')
assert.equal(hide.props.accessibilityLabel, 'Hide keyboard')
for (let parent: ReactTestInstance | null = hide.parent; parent; parent = parent.parent) {
  assert.notEqual(parent.type, 'ScrollView', 'Hide keyboard must stay pinned outside the scrolling tool list')
}
await click('code-editor-hide-keyboard')
assert.equal(commands.at(-1), 'blur')
assert.equal(dismissals, 1)
await engine({ type: 'blurred', snapshot: { ...snapshot, content: 'abc', utf8Bytes: 3 } })
await engine({ type: 'focusChanged', focused: false })
assert.equal(button('workspace-file-edit-save').props.disabled, false)
assert.deepEqual(cachedMobileCodeEditorViewState(path), selection)
assert.equal(host('WebView', 'code-editor-webview'), originalEditor)
assert.deepEqual(saved, [])
await click('code-editor-focus')
assert.equal(commands.at(-1), 'focus')

// Find and Replace can own the keyboard while the document itself is blurred.
await act(async () => { setTestKeyboardVisible(true) })
await click('code-editor-hide-keyboard')
assert.equal(commands.at(-1), 'blur')
assert.equal(dismissals, 2)

// Exercise the real recovery route and its plain-text fallback.
for (let failure = 0; failure < 3; failure++) {
  await act(async () => { host('WebView', 'code-editor-webview').props.onContentProcessDidTerminate() })
}
await click('code-editor-focus')
assert.equal(nativeFocuses, 1)
const fallback = host('TextInput', 'workspace-file-editor-fallback')
assert.equal(fallback.props.defaultValue, 'abc')
await act(async () => { fallback.props.onChangeText('native draft') })
await click('code-editor-hide-keyboard')
assert.equal(nativeBlurs, 1)
assert.equal(dismissals, 3)
assert.equal(host('TextInput', 'workspace-file-editor-fallback'), fallback)
assert.deepEqual(saved, [])
await click('code-editor-focus')
assert.equal(nativeFocuses, 2)
await click('workspace-file-edit-save')
assert.deepEqual(saved, ['native draft'])
await act(async () => { renderer.unmount() })
console.log('File editor keyboard controls passed for the WebView, Find/Replace and native fallback.')
