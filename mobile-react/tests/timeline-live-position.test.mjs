import assert from 'node:assert/strict'
import { mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { build } from 'esbuild'

test('workspace navigation and panel reflow keep the same message and reading offset', async t => {
  const outfile = path.resolve('build/tmp', `timeline-live-position-${process.pid}.mjs`)
  await mkdir(path.dirname(outfile), { recursive: true })
  const mocks = {
    '@shopify/flash-list': "export const FlashList='List';",
    'react-native': "export const Keyboard={},Platform={OS:'ios'},Pressable='Button',View='View',StyleSheet={create:x=>x};",
    'lucide-react-native': "export const ArrowUp='Up',ArrowDown='Down',RefreshCw='Refresh';",
    '../store/useAppStore': 'export const useAppStore=select=>select(globalThis.timelineStore);',
    '../theme': 'export const radius={},spacing={},usePalette=()=>({});',
    './AppText': "export const Text='Text';",
    './ui': "export const Loading='Loading';",
    './TimelineRows': "export const TimelineRowView='Row';",
  }
  await build({ entryPoints: ['src/components/Timeline.tsx'], outfile, bundle: true, format: 'esm', platform: 'node', packages: 'external', jsx: 'automatic',
    plugins: [{ name: 'timeline-native-host', setup(context) {
      context.onResolve({ filter: /.*/ }, args => Object.hasOwn(mocks, args.path) ? { path: args.path, namespace: 'test' } : undefined)
      context.onLoad({ filter: /.*/, namespace: 'test' }, args => ({ contents: mocks[args.path] }))
    } }],
  })
  t.after(() => unlink(outfile))
  const { Timeline } = await import(pathToFileURL(outfile).href)
  const session = { id: 'chat', backend: 'codex' }
  const snapshot = { events: [], files: [], latestSeq: 0, session }
  const state = { sessions: [session], snapshots: { chat: snapshot }, loadingOlder: {}, fontScale: 1, profileGeneration: 1 }
  const props = { sessionId: session.id, scrollRequest: 0, keyboardVisible: true, keyboardSettleRequest: 0, bottomInset: 0, onReview() {} }
  const calls = []
  const frames = new Map()
  let nextFrame = 0
  let tree
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.timelineStore = state
  globalThis.requestAnimationFrame = cb => { frames.set(++nextFrame, cb); return nextFrame }
  globalThis.cancelAnimationFrame = id => frames.delete(id)
  t.after(async () => {
    if (tree) await act(async () => tree.unmount())
    delete globalThis.timelineStore
    delete globalThis.requestAnimationFrame
    delete globalThis.cancelAnimationFrame
  })

  function addEvent(type, fields = {}) {
    const seq = ++snapshot.latestSeq
    snapshot.events = [...snapshot.events, { id: `e${seq}`, session_id: 'chat', seq, type, ts: new Date(seq * 1000).toISOString(), ...fields }]
  }
  addEvent('assistant_text', { text: 'A message to read', run_id: 'one' })
  const render = () => React.createElement(Timeline, props)
  let measured = false
  let nativeOffset = 0
  let cellHeight = 100
  let viewportWidth = 500
  const corrections = []
  let nativeBottomRequests = 0
  const host = {
    get props() { return tree.root.findByType('List').props },
    scrollToEnd: options => calls.push(options),
    scrollToOffset: options => { corrections.push(options); nativeOffset = options.offset },
    getAbsoluteLastScrollOffset: () => nativeOffset,
    getNativeScrollRef: () => ({ scrollToEnd: () => { nativeBottomRequests++ } }),
    computeVisibleIndices: () => ({ startIndex: Math.floor(nativeOffset / cellHeight), endIndex: Math.floor(nativeOffset / cellHeight) + 4 }),
    getFirstItemOffset: () => 0,
    getWindowSize: () => ({ width: viewportWidth, height: 400 }),
    getLayout: index => measured ? { y: index * cellHeight, height: cellHeight } : undefined,
  }
  await act(async () => { tree = create(render(), { createNodeMock: ({ type }) => type === 'List' ? host : null }) })
  const update = () => act(async () => tree.update(render()))
  const drain = async () => {
    while (frames.size) {
      const tasks = [...frames.values()]
      frames.clear()
      await act(async () => tasks.forEach(task => task()))
    }
  }
  const scroll = async distance => {
    nativeOffset = 600 - distance
    await act(async () => tree.root.findByType('List').props.onScroll({ nativeEvent: {
      contentOffset: { y: 600 - distance }, contentSize: { height: 1000 }, layoutMeasurement: { height: 400, width: viewportWidth },
    } }))
  }
  await drain()
  for (let n = 2; n <= 8; n++) addEvent('assistant_text', { run_id: String(n), text: 'Fixture ' + n })
  await update()
  await drain()
  measured = true
  const layout = async width => {
    viewportWidth = width
    await act(async () => tree.root.findByProps({ testID: 'chat-timeline' }).props.onLayout({ nativeEvent: { layout: { width, height: 400 } } }))
  }
  await layout(500)
  await scroll(415) // 85 points into the second message.
  props.panelCovered = true
  await update()
  await drain()
  await scroll(600) // iOS reset the native scroll offset beneath the modal.
  assert.equal(nativeOffset, 185, 'same-width modal presentation preserves the reading row')
  props.panelCovered = false
  await update()
  await drain()
  props.panelLayout = 'sidebar-open'
  await update()
  cellHeight = 160
  await layout(390)
  await drain()
  assert.equal(nativeOffset, 296, 'the same part of the message stays at the top on reflow')
  props.panelLayout = 'sidebar-closed'
  await update()
  cellHeight = 100
  await layout(500)
  await drain()
  assert.equal(nativeOffset, 185, 'opening and closing the sidebar restores the original point')

  // Cold UIKit text measurement can move the real offset again after the first
  // restoration. The old timer silently released the anchor after 350 ms.
  await new Promise(resolve => setTimeout(resolve, 385))
  await scroll(550)
  assert.equal(nativeOffset, 185, 'late layout corrections still preserve the reading row')

  await act(async () => tree.unmount())
  await act(async () => { tree = create(render(), { createNodeMock: ({ type }) => type === 'List' ? host : null }) })
  const reopened = tree.root.findByType('List')
  assert.equal(reopened.props.initialScrollIndex, 1, 'compact Back and switching workspace chats retain the reading row')
  assert.equal(reopened.props.initialScrollIndexParams.viewOffset, 85)
  await layout(500)
  await act(async () => reopened.props.onLoad())
  await act(async () => reopened.props.onTouchStart())
  await scroll(0)
  props.panelLayout = 'sidebar-open'
  await update()
  await layout(390)
  await drain()
  const atEdge = nativeBottomRequests
  await scroll(250)
  assert.ok(nativeBottomRequests > atEdge, 'a late native scroll away from the live edge goes to the actual bottom')
  await act(async () => tree.root.findByType('List').props.onTouchStart())
  const afterTouch = nativeBottomRequests
  await scroll(270)
  assert.equal(nativeBottomRequests, afterTouch, 'a deliberate interaction takes back control immediately')

  await scroll(60) // Public mobile follows live updates within 120 points of the bottom.
  props.panelLayout = 'inspector-open'
  await update()
  await drain()
  await scroll(350)
  assert.equal(nativeBottomRequests, afterTouch, 'reading near the bottom remains a row anchor on panel changes')
  assert.equal(nativeOffset, 540)

})
