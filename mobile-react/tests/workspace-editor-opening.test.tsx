import assert from 'node:assert/strict'
import { act, create } from 'react-test-renderer'
import { FilePreview, type LoadedFileText, type FilePreviewEditController } from '../src/components/file-viewer/FilePreview'
import { CODE_EDITOR_ENGINE_SOURCE, CODE_EDITOR_PROTOCOL_VERSION, type CodeEditorHostMessage, type CodeEditorEngineEvent } from '../src/editor/codeEditorProtocol'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const document: LoadedFileText = { content: '# Café 👍🏽\n', revision: 'a'.repeat(64), writable: true }
const save = async (_content: string, _revision: string) => document

async function open(options: { layout?: 'phone' | 'pad'; name?: string; size?: number } = {}) {
  const request = deferred<LoadedFileText>()
  const sent: CodeEditorHostMessage[] = []
  let reads = 0
  let webViews = 0
  let renderer!: ReturnType<typeof create>
  let controller: FilePreviewEditController | null = null
  const loadText = () => { reads++; return request.promise }
  const setController = (next: FilePreviewEditController | null) => { controller = next }
  const preview = (mediaRevision: number) => <FilePreview name="notes.md" layout="phone" {...options}
    previewURL={`https://example.invalid/preview?revision=${mediaRevision}`}
    loadLocalPreview={async () => 'mock.pdf'} loadText={loadText}
    saveText={save} onDownload={() => {}} onEditControllerChange={setController}
  />
  await act(async () => {
    renderer = create(preview(1), { createNodeMock(element) {
      if (element.type === 'WebView') {
        webViews++
        return { postMessage: (raw: string) => sent.push(JSON.parse(raw)) }
      }
      return {}
    } })
  })
  const hosts = (type: string) => renderer.root.findAll(node => node.type === type)
  const web = () => hosts('WebView')[0]
  let sequence = 0
  const emit = (event: CodeEditorEngineEvent) => web().props.onMessage({ nativeEvent: { data: JSON.stringify({
    source: CODE_EDITOR_ENGINE_SOURCE, version: CODE_EDITOR_PROTOCOL_VERSION, sequence: ++sequence, event,
  }) } })
  const ready = () => emit({ type: 'ready' })
  return { request, sent, web, hosts, reads: () => reads, webViews: () => webViews, ready, emit,
    controller: () => controller,
    updateMediaMetadata: () => act(async () => renderer.update(preview(2))),
    close: () => act(async () => renderer.unmount()) }
}

// Both event orders and the native fallback for a dropped ready message must
// initialize exactly once with the verified document, even for an empty file.
for (const first of ['ready', 'loadEnd', 'document'] as const) {
  const viewer = await open()
  assert.equal(viewer.reads(), 1)
  assert.equal(viewer.webViews(), 1, 'WebKit starts before the deferred file read resolves')
  assert.equal(viewer.hosts('MarkdownContent').length, 0)
  if (first !== 'document') {
    await act(async () => first === 'ready' ? viewer.ready() : viewer.web().props.onLoadEnd())
    assert.deepEqual(viewer.sent, [], 'pending contents never initialize a writable editor')
  }
  const file = first === 'loadEnd' ? { ...document, content: '' } : document
  await act(async () => viewer.request.resolve(file))
  if (first === 'document') {
    assert.deepEqual(viewer.sent, [], 'a document alone cannot initialize an unready WebView')
    await act(async () => viewer.ready())
  }
  await act(async () => viewer.web().props.onLoadEnd())
  const initializations = viewer.sent.filter(message => message.command.type === 'initialize')
  assert.equal(initializations.length, 1)
  assert.equal(initializations[0].command.content, file.content)
  assert.equal(viewer.webViews(), 1, 'the original WebView survives the loading transition')
  assert.equal(viewer.reads(), 1)
  assert.equal(viewer.hosts('MarkdownContent').length, 0, 'source mode must skip Markdown parsing and native layout')
  await viewer.close()
}

const edited = await open()
await act(async () => edited.request.resolve({ ...document, content: 'saved' }))
await act(async () => edited.ready())
const viewState = { anchor: 0, head: 0, scrollTop: 0, scrollLeft: 0 }
await act(async () => edited.emit({ type: 'initialized', snapshot: { content: 'saved', utf8Bytes: 5, lines: 1, viewState } }))
await act(async () => edited.emit({ type: 'changed', changes: [{ from: 5, to: 5, insert: '!' }], utf8Bytes: 6, lines: 1, viewState }))
assert.equal(edited.controller()?.hasUnsavedChanges(), true)
await edited.updateMediaMetadata()
assert.equal(edited.reads(), 1, 'acknowledging a revisioned media preview must not refetch the text')
assert.equal(edited.controller()?.hasUnsavedChanges(), true, 'newer typing must survive a preview metadata refresh')
assert.equal(edited.webViews(), 1)
await edited.close()

const split = await open({ layout: 'pad' })
await act(async () => split.request.resolve(document))
assert.equal(split.hosts('MarkdownContent')[0].props.value, document.content)
await split.close()

for (const result of ['readOnly', 'failure', 'dismissed'] as const) {
  const viewer = await open()
  await act(async () => viewer.ready())
  if (result === 'dismissed') await viewer.close()
  await act(async () => {
    if (result === 'failure') viewer.request.reject(new Error('offline'))
    else viewer.request.resolve({ ...document, writable: result === 'dismissed' })
  })
  assert.deepEqual(viewer.sent, [])
  if (result !== 'dismissed') {
    assert.equal(viewer.hosts('WebView').length, 0)
    if (result === 'readOnly') assert.equal(viewer.hosts('MarkdownContent')[0].props.value, document.content)
    await viewer.close()
  }
}

const large = await open({ size: 9 * 1024 * 1024 })
assert.equal(large.webViews(), 0)
assert.equal(large.reads(), 0)
await large.close()
console.log('Workspace editor fetch/engine ordering, single initialization, Markdown visibility, and access/error guards passed.')
