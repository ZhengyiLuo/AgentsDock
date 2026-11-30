import assert from 'node:assert/strict'
import { mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import React from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { build } from 'esbuild'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const mocks = {
  'react-native': `export const View='View',Text='Text',ScrollView='ScrollView',TouchableWithoutFeedback='TouchableWithoutFeedback'; export const Platform={OS:'ios',select:x=>x.ios??x.default}; export const UIManager={hasViewManagerConfig:()=>true}; export const Linking={openURL:async()=>{}}; export const StyleSheet={create:x=>x,flatten:x=>Array.isArray(x)?Object.assign({},...x.filter(Boolean)):x};`,
  '@bsky.app/react-native-uitextview': `export const UITextView='SelectableText';`,
  'react-native-fit-image': `export default 'Image';`,
  'react-native-svg': `export const SvgXml='SvgXml';`,
  '../lib/tex-svg': `export const texToSvg=()=>null;`,
  '../theme': `const colors={text:'#eee',blue:'#28f',muted:'#999',raised:'#222',border:'#333',surface:'#111'}; export const usePalette=()=>colors; export const radius={sm:6};`,
}
const outfile = path.resolve('build/tmp', `markdown-reconciliation-${process.pid}.mjs`)
await mkdir(path.dirname(outfile), { recursive: true })
await build({
  stdin: { contents: `export { MarkdownContent } from './src/components/MarkdownContent'; export { SelectableText } from './src/components/SelectableText';`, resolveDir: process.cwd(), loader: 'tsx' },
  outfile, bundle: true, format: 'esm',
  platform: 'node', jsx: 'automatic', loader: { '.js': 'jsx' }, logLevel: 'silent',
  external: ['react', 'react/jsx-runtime'],
  banner: { js: `import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);` },
  plugins: [{ name: 'native-hosts-only', setup(context) {
    context.onResolve({ filter: /.*/ }, args => mocks[args.path] ? { path: args.path, namespace: 'native-mock' } : undefined)
    context.onLoad({ filter: /.*/, namespace: 'native-mock' }, args => ({ contents: mocks[args.path], loader: 'js' }))
  } }],
})
after(async () => { await unlink(outfile) })
const { MarkdownContent, SelectableText } = await import(pathToFileURL(outfile).href)
const text = 'First **stable** paragraph.\n\nSecond paragraph.\n\nReply in progress'
const paragraphs = renderer => renderer.root.findAll(node => node.type === 'SelectableText' && node.props.uiTextView === true)

test('streaming appends retain existing native paragraphs, including the growing paragraph', async () => {
  let renderer
  await act(async () => { renderer = TestRenderer.create(React.createElement(MarkdownContent, { value: text })) })
  try {
    const before = paragraphs(renderer)
    assert.equal(before.length, 3)
    for (const suffix of [' one', ' one two', ' one two three']) {
      await act(async () => renderer.update(React.createElement(MarkdownContent, { value: text + suffix })))
      assert.ok(paragraphs(renderer).every((node, index) => node === before[index]), 'text updates must not unmount all UITextViews')
    }
    await act(async () => renderer.update(React.createElement(MarkdownContent, { value: text + ' done.\n\nNew paragraph.' })))
    assert.equal(paragraphs(renderer).length, 4)
    assert.ok(paragraphs(renderer).slice(0, 3).every((node, index) => node === before[index]))
    await act(async () => renderer.update(React.createElement(MarkdownContent, { value: text + ' done.\n\nNew paragraph.', fontScale: 1.2, color: '#abcdef' })))
    assert.ok(paragraphs(renderer).slice(0, 3).every((node, index) => node === before[index]), 'appearance changes update styles without replacing text views')
  } finally { await act(async () => renderer.unmount()) }
})

test('measured width changes refresh only native paragraphs and retain the chat draft', async () => {
  let renderer, chatMounts = 0, chatUnmounts = 0
  const layout = (node, width, height = 46) => node.props.onLayout({ nativeEvent: { layout: { width, height, x: 0, y: 0 } } })
  function RetainedChat({ value }) {
    const [draft, setDraft] = React.useState('Unsent 👋 中文')
    React.useEffect(() => { chatMounts++; return () => { chatUnmounts++ } }, [])
    return React.createElement(React.Fragment, null,
      React.createElement('Input', { value: draft, onChangeText: setDraft }),
      React.createElement(MarkdownContent, { value }))
  }
  await act(async () => { renderer = TestRenderer.create(React.createElement(RetainedChat, { value: text })) })
  try {
    const draft = renderer.root.findByType('Input')
    const body = renderer.root.findByType(MarkdownContent).findAllByType('View')[0]
    const initial = paragraphs(renderer)
    await act(async () => {
      for (const node of initial) {
        layout(node, 0); layout(node, Number.NaN); layout(node, Number.POSITIVE_INFINITY)
        layout(node, 511); layout(node, 511, 92)
      }
    })
    assert.ok(paragraphs(renderer).every((node, index) => node === initial[index]), 'first measurement and height changes keep native text mounted')

    const staleLayouts = initial.map(node => node.props.onLayout)
    await act(async () => { for (const node of initial) layout(node, 550) })
    const expanded = paragraphs(renderer)
    assert.ok(expanded.every((node, index) => node !== initial[index]), '511→550pt refreshes the stale native paint surfaces')
    await act(async () => {
      for (const callback of staleLayouts) callback({ nativeEvent: { layout: { width: 511, height: 46, x: 0, y: 0 } } })
      for (const node of expanded) { layout(node, 0); layout(node, 550); layout(node, 550, 138) }
    })
    assert.ok(paragraphs(renderer).every((node, index) => node === expanded[index]), 'old native events and settled duplicate measurements cannot remount again')
    await act(async () => renderer.update(React.createElement(RetainedChat, { value: text + ' still streaming' })))
    assert.ok(paragraphs(renderer).every((node, index) => node === expanded[index]), 'streaming at the new width retains the refreshed views')

    await act(async () => { for (const node of expanded) layout(node, 511) })
    const contracted = paragraphs(renderer)
    assert.ok(contracted.every((node, index) => node !== expanded[index]), '550→511pt refreshes native text without replacing Markdown')
    await act(async () => { for (const node of contracted) layout(node, 511) })
    assert.ok(paragraphs(renderer).every((node, index) => node === contracted[index]))
    assert.equal(renderer.root.findByType(MarkdownContent).findAllByType('View')[0], body)
    assert.equal(renderer.root.findByType('Input'), draft)
    assert.equal(draft.props.value, 'Unsent 👋 中文')
    assert.equal(chatMounts, 1)
    assert.equal(chatUnmounts, 0)
  } finally { await act(async () => renderer.unmount()) }
})

test('width-aware text preserves current consumer layout and selection callbacks', async () => {
  let renderer
  const layouts = [], selections = []
  const onLayout = event => layouts.push(event.nativeEvent.layout.width)
  const onSelectionChange = event => selections.push(event.nativeEvent)
  await act(async () => { renderer = TestRenderer.create(React.createElement(SelectableText, { uiTextView: true, onLayout, onSelectionChange }, 'Selectable paragraph')) })
  try {
    const initial = paragraphs(renderer)[0]
    const staleLayout = initial.props.onLayout
    await act(async () => {
      staleLayout({ nativeEvent: { layout: { width: 511, height: 46, x: 0, y: 0 } } })
      staleLayout({ nativeEvent: { layout: { width: 550, height: 46, x: 0, y: 0 } } })
    })
    const current = paragraphs(renderer)[0]
    assert.notEqual(current, initial)
    await act(async () => current.props.onLayout({ nativeEvent: { layout: { width: 550, height: 46, x: 0, y: 0 } } }))
    current.props.onSelectionChange({ nativeEvent: { start: 0, end: 10 } })
    assert.deepEqual(layouts, [511, 550, 550])
    assert.deepEqual(selections, [{ start: 0, end: 10 }])
    await act(async () => staleLayout({ nativeEvent: { layout: { width: 511, height: 46, x: 0, y: 0 } } }))
    assert.equal(paragraphs(renderer)[0], current)
    assert.deepEqual(layouts, [511, 550, 550], 'events from the discarded text surface are ignored')
  } finally { await act(async () => renderer.unmount()) }
})

test('Markdown edits still change structure, links, code and math without stale content', async () => {
  let renderer
  await act(async () => { renderer = TestRenderer.create(React.createElement(MarkdownContent, { value: 'Before' })) })
  try {
    const value = '# Heading\n\n[Link](https://example.com) and $x^2$.\n\n```ts\nconst changed = true\n```\n\n- First\n- Second'
    await act(async () => renderer.update(React.createElement(MarkdownContent, { value })))
    const output = JSON.stringify(renderer.toJSON())
    assert.match(output, /Heading/)
    assert.match(output, /Link/)
    assert.match(output, /x\^2/)
    assert.match(output, /const changed = true/)
    assert.match(output, /Second/)
    assert.doesNotMatch(output, /Before/)
  } finally { await act(async () => renderer.unmount()) }
})

test('long Markdown retains all 160 native paragraphs through 300 streaming and appearance updates', async () => {
  const prefix = Array.from({ length: 159 }, (_, index) => `Paragraph ${index}. **Stable** text with [a link](https://example.com/${index}).`).join('\n\n')
  let value = `${prefix}\n\nGrowing reply:`
  let renderer
  await act(async () => { renderer = TestRenderer.create(React.createElement(MarkdownContent, { value })) })
  try {
    const before = paragraphs(renderer)
    assert.equal(before.length, 160)
    for (let index = 0; index < 300; index += 1) {
      value += ` word${index}`
      await act(async () => renderer.update(React.createElement(MarkdownContent, {
        value, fontScale: index % 2 ? 1 : 1.2, color: index % 2 ? '#eeeeee' : '#111111',
      })))
      const current = paragraphs(renderer)
      assert.equal(current.length, before.length)
      assert.ok(current.every((node, position) => node === before[position]), `native paragraph remount at update ${index}`)
    }
    assert.match(JSON.stringify(renderer.toJSON()), /word299/)
  } finally { await act(async () => renderer.unmount()) }
})

test('short conversation paragraphs measure their text while lists keep wrapping at the available width', async () => {
  let renderer
  const display = value => React.createElement(MarkdownContent, { value, compact: true, fitContent: true })
  const styleOf = node => Object.assign({}, ...[node.props.style].flat(Infinity).filter(Boolean))
  await act(async () => { renderer = TestRenderer.create(display('Short **message**.')) })
  try {
    assert.equal(styleOf(paragraphs(renderer)[0]).width, 'auto')
    assert.ok(renderer.root.findAllByType('View').some(node => styleOf(node).width === 'auto' && styleOf(node).alignSelf === 'flex-start'))
    await act(async () => renderer.update(display('- A list item\n- A second item')))
    assert.ok(paragraphs(renderer).length >= 2)
    assert.ok(paragraphs(renderer).every(node => styleOf(node).width === '100%'))
    await act(async () => renderer.update(React.createElement(MarkdownContent, { value: 'Ordinary message.' })))
    assert.equal(styleOf(paragraphs(renderer)[0]).width, '100%')
  } finally { await act(async () => renderer.unmount()) }
})
