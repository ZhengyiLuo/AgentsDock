import assert from 'node:assert/strict'
import { mkdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import React from 'react'
import { act, create } from 'react-test-renderer'
import { build } from 'esbuild'

test('the Codex status sheet and server updates preserve the current reading position', async t => {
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
  const props = { sessionId: session.id, holdPosition: { current: false }, scrollRequest: 0, keyboardVisible: true, keyboardSettleRequest: 0, bottomInset: 0, onReview() {} }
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
  props.scrollRequest++
  addEvent('turn_started', { run_id: 'two', prompt: 'The sent message' })
  await update()
  await drain()
  assert.deepEqual(calls.splice(0), [{ animated: true }], 'the send is consumed once')

  addEvent('codex_thread_status', { status: { type: 'active' } })
  await update()
  await drain()
  assert.deepEqual(calls, [], 'status packets have no visible transcript delta even at the live edge')

  await scroll(60)
  addEvent('assistant_text', { run_id: 'two', text: 'A new answer while reading just above the bottom' })
  await update()
  await drain()
  assert.deepEqual(calls, [], 'a new row cannot replay the send or pull a reader to the bottom')

  await scroll(0)
  addEvent('assistant_text', { run_id: 'three', text: 'This visible output schedules live follow' })
  await update()
  props.holdPosition.current = true
  props.keyboardVisible = false
  props.keyboardSettleRequest++
  await update()
  await drain()
  props.scrollRequest++ // A send that started before the sheet opened finishes now.
  addEvent('assistant_text', { run_id: 'four', text: 'New output while inspecting the thread' })
  await update()
  await drain()
  assert.deepEqual(calls, [], 'opening Running cancels queued live follow and keyboard anchoring')
  await scroll(230)
  const latest = tree.root.findByProps({ accessibilityLabel: 'Scroll to latest message' })
  await act(async () => latest.props.onPress())
  assert.deepEqual(calls.splice(0), [{ animated: true }], 'Latest remains an explicit navigation action')
  addEvent('assistant_text', { run_id: 'five', text: 'Answer at the live edge' })
  await update()
  addEvent('codex_thread_status', { status: { type: 'idle' } })
  await update()
  await drain()
  assert.deepEqual(calls, [{ animated: false }], 'visible output follows again after Latest')

  measured = true
  await scroll(415)
  props.holdPosition.current = true
  await scroll(600) // Native list reported the first message while the sheet was presented.
  assert.deepEqual(corrections.splice(0), [{ offset: 185, animated: false }])
  await act(async () => tree.root.findByType('List').props.onCommitLayoutEffect())
  assert.deepEqual(corrections, [], 'a correctly positioned viewport needs no correction')
  await scroll(600)
  assert.deepEqual(corrections, [{ offset: 185, animated: false }], 'a second native reset restores the same message and Y')

  props.holdPosition.current = false
  const layout = async width => {
    viewportWidth = width
    await act(async () => tree.root.findByProps({ testID: 'chat-timeline' }).props.onLayout({ nativeEvent: { layout: { width, height: 400 } } }))
  }
  await layout(500)
  await scroll(415) // 85 points into the second message.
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

})
