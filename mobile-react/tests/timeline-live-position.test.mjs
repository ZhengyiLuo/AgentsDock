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
    '@shopify/flash-list': "export function FlashList(props){ globalThis.timelineNativeProps = props; return globalThis.timelineReact.createElement('List', props) }",
    'react-native': "export const Keyboard={},Platform={OS:'ios'},Pressable='Button',View='View',ScrollView='ScrollView',StyleSheet={create:x=>x};",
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
  const timelineRef = React.createRef()
  const props = { ref: timelineRef, sessionId: session.id, holdPosition: { current: false }, scrollRequest: 0, keyboardVisible: true, keyboardSettleRequest: 0, bottomInset: 0, onReview() {} }
  const calls = []
  const frames = new Map()
  let nextFrame = 0
  let tree
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.timelineReact = React
  globalThis.timelineStore = state
  globalThis.requestAnimationFrame = cb => { frames.set(++nextFrame, cb); return nextFrame }
  globalThis.cancelAnimationFrame = id => frames.delete(id)
  t.after(async () => {
    if (tree) await act(async () => tree.unmount())
    delete globalThis.timelineReact
    delete globalThis.timelineNativeProps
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
    get props() { return globalThis.timelineNativeProps },
    scrollToEnd: options => calls.push(options),
    scrollToIndex: options => { nativeOffset = options.index * cellHeight },
    scrollToOffset: options => { corrections.push(options); nativeOffset = options.offset },
    getAbsoluteLastScrollOffset: () => nativeOffset,
    getNativeScrollRef: () => ({ scrollToEnd: () => { nativeBottomRequests++ }, getNativeScrollRef: () => ({ scrollTop: nativeOffset }) }),
    computeVisibleIndices: () => ({ startIndex: Math.floor(nativeOffset / cellHeight), endIndex: Math.floor(nativeOffset / cellHeight) + 4 }),
    getFirstItemOffset: () => 0,
    getWindowSize: () => ({ width: viewportWidth, height: 400 }),
    getLayout: index => measured ? { y: index * cellHeight, height: cellHeight, isHeightMeasured: true } : undefined,
  }
  await act(async () => { tree = create(render(), { createNodeMock: ({ type }) => type === 'List' ? host : null }) })
  assert.equal(host.props.scrollsToTop, false, 'a workspace header tap must not start native status-bar scrolling')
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
  assert.equal(reopened.props.initialScrollIndex, undefined, 'a middle initial index creates overlapping FlashList layout estimates')
  assert.equal(reopened.props.maintainVisibleContentPosition.startRenderingFromBottom, undefined, 'FlashList cannot race the saved position with its initial tail scroll')
  assert.equal(reopened.props.accessibilityElementsHidden, true, 'the wrong initial rows are not presented')
  nativeOffset = 0
  await layout(500)
  await act(async () => reopened.props.onLoad())
  assert.equal(nativeOffset, 185, 'reopening restores the same point in the second message')
  await scroll(0)
  assert.equal(reopened.props.accessibilityElementsHidden, true, 'a transient native tail acknowledgment must stay hidden')
  await scroll(415)
  assert.equal(reopened.props.accessibilityElementsHidden, false, 'present the measured row when native confirms its offset')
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

  // During rotation UIKit can publish a scroll in the new width before its
  // parent receives onLayout. The old cached position still says latest.
  await scroll(0)
  viewportWidth = 402
  await scroll(415)
  nativeOffset += 10 // The recycler model advanced after the last actual native scroll.
  const fullHistory = snapshot.events
  const tailOnly = fullHistory.filter(event => event.run_id === 'five')
  await act(async () => tree.unmount())
  snapshot.events = tailOnly
  nativeOffset = 0
  const mount = async () => act(async () => { tree = create(render(), { createNodeMock: ({ type }) => type === 'List' ? host : null }) })
  await mount()
  await layout(402)
  await act(async () => tree.root.findByType('List').props.onLoad())
  await drain()
  assert.equal(tree.root.findByType('List').props.initialScrollIndex, undefined)
  snapshot.events = fullHistory
  await update()
  await drain()
  assert.equal(nativeOffset, 185, 'a row captured from the live viewport restores after the first native load')
  await scroll(415)
  assert.equal(tree.root.findByType('List').props.accessibilityElementsHidden, false)
  assert.equal(tree.root.findByType('List').props.initialScrollIndex, undefined)

  await act(async () => tree.unmount())
  snapshot.events = tailOnly
  nativeOffset = 0
  await mount()
  await layout(402)
  await act(async () => tree.root.findByType('List').props.onScrollBeginDrag({ nativeEvent: { contentOffset: { y: 0 } } }))
  snapshot.events = fullHistory
  await update()
  await drain()
  assert.equal(nativeOffset, 0, 'an explicit drag cancels delayed bookmark restoration')
  assert.equal(tree.root.findByType('List').props.accessibilityElementsHidden, false)
  assert.equal(tree.root.findByType('List').props.initialScrollIndex, undefined)

  // An evicted row must not leave cached or offline content hidden forever.
  await scroll(415)
  await act(async () => tree.unmount())
  snapshot.events = tailOnly
  await mount()
  await layout(402)
  await act(async () => tree.root.findByType('List').props.onLoad())
  const beforeFallback = nativeBottomRequests
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 950)) })
  assert.equal(tree.root.findByType('List').props.accessibilityElementsHidden, false)
  assert.ok(nativeBottomRequests > beforeFallback, 'when a stalled sync omits the bookmark, open the latest available messages')
  await act(async () => tree.root.findByType('List').props.onTouchStart())
  snapshot.events = fullHistory
  await update()

  // A search may replace the live window before its saved row is restored.
  await scroll(415)
  await act(async () => tree.unmount())
  snapshot.events = tailOnly
  nativeOffset = 0
  await mount()
  await layout(402)
  const target = fullHistory.find(event => event.run_id === 'four')
  state.historyWindow = { profileGeneration: 1, sessionId: session.id, detached: true,
    anchorEventId: target.id, anchorSeq: target.seq, anchorRevision: 1, snapshot: { ...snapshot, events: fullHistory } }
  await update()
  const searchIndex = tree.root.findByType('List').props.initialScrollIndex
  assert.ok(searchIndex > 1, 'the explicit detached search initializes on its own target')
  await act(async () => tree.root.findByType('List').props.onLoad())
  state.historyWindow = null
  snapshot.events = fullHistory
  await update()
  await drain()
  assert.ok([0, searchIndex * cellHeight].includes(nativeOffset), 'only the explicit search may align after canceling the bookmark')
  // A native anchor correction can displace every cell even when the recycler
  // and the last delivered scroll event agree. Preserve the on-screen landmark.
  let nativeCellShift = 10
  const attachNativeCells = () => {
    const listProps = tree.root.findByType('List').props
    tree.root.findByProps({ testID: 'chat-timeline' }).props.ref.current = {
      getBoundingClientRect: () => ({ top: 56, width: viewportWidth, height: 400 }),
    }
    for (let index = 0; index < listProps.data.length; index++) {
      const cell = listProps.CellRendererComponent({ index, ref: { current: null } })
      cell.props.ref({ getBoundingClientRect: () => ({
        top: 56 + index * cellHeight + nativeCellShift - nativeOffset, height: cellHeight, width: viewportWidth,
      }) })
    }
  }
  await layout(867)
  await act(async () => tree.root.findByType('List').props.onTouchStart())
  await scroll(415)
  attachNativeCells()
  await act(async () => tree.unmount())
  nativeCellShift = 0
  nativeOffset = 0
  await mount()
  await layout(867)
  attachNativeCells()
  await act(async () => tree.root.findByType('List').props.onLoad())
  await drain()
  assert.equal(nativeOffset, 175, 'preserve the cell edge actually shown on the unfolded display')
  nativeCellShift = -10
  await act(async () => tree.root.findByType('List').props.onCommitLayoutEffect())
  assert.equal(nativeOffset, 165, 'a later native correction must not displace the restored row')
  // UIKit resets a pageSheet's presenting scroll view without a user drag.
  // Preserve the original row while the chooser opens, streams and closes.
  nativeCellShift = 0
  await act(async () => tree.root.findByType('List').props.onTouchStart())
  await scroll(415)
  await act(async () => timelineRef.current.preserveForWorkspaceSheet())
  props.panelLayout = 'workspace-open'
  await update()
  await scroll(600)
  assert.equal(nativeOffset, 185, 'the background timeline stays on its reading row while the chooser is visible')
  calls.length = 0
  addEvent('assistant_text', { run_id: 'overlay-output', text: 'New output during presentation' })
  await update()
  await drain()
  assert.deepEqual(calls, [], 'new output behind the chooser does not advance a middle bookmark')
  props.panelLayout = 'workspace-closed'
  await update()
  await scroll(600)
  assert.equal(nativeOffset, 185, 'dismissal can reset the native offset a second time')
  // Selecting a different chat may release the old view mid-dismissal.
  nativeOffset = 0
  await act(async () => tree.unmount())
  await mount()
  await layout(867)
  attachNativeCells()
  await act(async () => tree.root.findByType('List').props.onLoad())
  await drain()
  assert.equal(nativeOffset, 185, 'switching in the chooser saves the original chat before the transient reset')
  await act(async () => tree.root.findByType('List').props.onScrollBeginDrag({ nativeEvent: { contentOffset: { y: 185 } } }))
  await scroll(430)
  assert.equal(nativeOffset, 170, 'a new user drag takes control immediately')
  await act(async () => tree.root.findByType('List').props.onScrollEndDrag({ nativeEvent: { velocity: { y: 0 } } }))
  await drain()
  await scroll(0)
  await act(async () => timelineRef.current.preserveForWorkspaceSheet())
  const latestRequests = nativeBottomRequests
  await scroll(600)
  assert.ok(nativeBottomRequests > latestRequests, 'opening at latest corrects presentation resets to the live edge')
  calls.length = 0
  addEvent('assistant_text', { run_id: 'overlay-latest', text: 'A new latest message' })
  await update()
  await drain()
  assert.deepEqual(calls, [{ animated: false }], 'the live edge continues to follow incoming output after presenting the chooser')

})
