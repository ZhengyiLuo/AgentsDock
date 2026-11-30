import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useEffect, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { AdaptiveChatWorkspace } from '../src/components/AdaptiveChatWorkspace'
import { chatWorkspaceLayout } from '../src/lib/chat-layout'
import { workspaceRegionFrames } from '../src/lib/workspace-regions'
import type { LayoutGeometrySnapshot } from '../src/lib/layout-geometry'
import { StyleSheet } from './component-mocks/react-native'

test('resize preserves the chat draft; deliberate compact Back releases the chat lifecycle', async () => {
  let mounts = 0
  let unmounts = 0
  function DraftChat() {
    const [draft, setDraft] = useState('')
    useEffect(() => { mounts++; return () => { unmounts++ } }, [])
    return <input data-testid="draft" value={draft} onChange={setDraft} />
  }
  const render = (width: number, height: number, sidebarVisible = true, chatOpen = true) => {
    const layout = chatWorkspaceLayout(width, height)
    return <AdaptiveChatWorkspace {...layout} chatOpen={chatOpen} sidebarVisible={sidebarVisible} sidebar={<span>Chats</span>} chat={<DraftChat />} inspector={layout.inlineInspectorAvailable ? <span>Details</span> : null} />
  }
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(render(466, 678)) })
  await act(async () => { tree.root.findByType('input').props.onChange('Unsent 👋 中文 é') })
  for (const [width, height, sidebarVisible, chatOpen] of [
    [669, 951, true, true], [951, 669, true, true], [951, 280, true, true],
    [951, 669, false, true], [951, 669, true, true], [1180, 820, true, true],
    [466, 678, true, true],
  ] as const) {
    await act(async () => { tree.update(render(width, height, sidebarVisible, chatOpen)) })
    assert.equal(tree.root.findByType('input').props.value, 'Unsent 👋 中文 é')
    assert.equal(mounts, 1)
    assert.equal(unmounts, 0)
    const sidebar = tree.root.findAll(node => node.type === 'View' && node.props.testID === 'workspace-sidebar')[0]
    const chat = tree.root.findAll(node => node.type === 'View' && node.props.testID === 'workspace-chat')[0]
    const compact = chatWorkspaceLayout(width, height).compact
    const workspace = tree.root.findAll(node => node.type === 'View' && node.props.testID === 'adaptive-chat-workspace')[0]!
    assert.equal(workspace.props.collapsable, false)
    assert.equal(workspace.props.collapsableChildren, false)
    assert.equal(StyleSheet.flatten(chat.props.style)?.zIndex, undefined, 'source order keeps the compact chat above its sidebar without moving its native view')
    assert.equal(StyleSheet.flatten(sidebar.props.style)?.display === 'none', !compact && !sidebarVisible)
    assert.equal(chat.props.pointerEvents, compact && !chatOpen ? 'none' : 'auto')
    assert.equal(sidebar.props.accessibilityElementsHidden, (!compact && !sidebarVisible) || (compact && chatOpen))
  }
  await act(async () => { tree.update(render(466, 678, true, false)) })
  assert.equal(tree.root.findAllByType('input').length, 0, 'Back must release hidden runtime providers, not leave polling mounted')
  assert.equal(unmounts, 1)
  const hiddenChat = tree.root.findAll(node => node.type === 'View' && node.props.testID === 'workspace-chat')[0]
  assert.equal(hiddenChat.props.pointerEvents, 'none')
  assert.equal(hiddenChat.props.accessibilityElementsHidden, true)
  await act(async () => { tree.update(render(466, 678, true, true)) })
  assert.equal(mounts, 2, 'explicit reopen resumes the chat lifecycle')
  await act(async () => { tree.unmount() })
  assert.equal(unmounts, 2)
})

test('system region changes retain chat and draft while slots avoid the fold', async () => {
  let mounts = 0, unmounts = 0
  function DraftChat() {
    const [draft, setDraft] = useState('')
    useEffect(() => { mounts++; return () => { unmounts++ } }, [])
    return <input data-testid="draft" value={draft} onChange={setDraft} />
  }
  const book: LayoutGeometrySnapshot = {
    available: true, bounds: { x: 0, y: 0, width: 951, height: 669 },
    divisions: [{ x: 410, y: 0, width: 40, height: 669 }], occlusions: [],
    horizontalSizeClass: 'regular', verticalSizeClass: 'regular',
  }
  const tabletop: LayoutGeometrySnapshot = {
    ...book, bounds: { x: 0, y: 0, width: 669, height: 951 },
    divisions: [{ x: 0, y: 430, width: 669, height: 36 }],
  }
  const render = (width: number, height: number, geometry: LayoutGeometrySnapshot | null, sidebarVisible = true) => {
    const layout = chatWorkspaceLayout(width, height)
    const frames = workspaceRegionFrames(width, height, geometry, sidebarVisible)
    return <AdaptiveChatWorkspace {...layout} compact={frames?.compact ?? layout.compact} chatOpen sidebarVisible={sidebarVisible} regionFrames={frames}
      sidebar={<span>Chats</span>} chat={<DraftChat />} inspector={<span>Details</span>} geometryObserver={<span data-testid="observer" />} />
  }
  let tree!: ReactTestRenderer
  await act(async () => { tree = create(render(951, 669, null)) })
  try {
    await act(async () => tree.root.findByType('input').props.onChange('Unsent across folds 👋'))
    const initialInput = tree.root.findByType('input')
    const observer = tree.root.findByProps({ 'data-testid': 'observer' })
    const slot = (id: string) => tree.root.findAll(node => node.type === 'View' && node.props.testID === id)[0]!
    for (const visible of [true, false, true]) {
      await act(async () => tree.update(render(951, 669, book, visible)))
      const frame = StyleSheet.flatten(slot('workspace-chat').props.style)
      assert.equal(slot('adaptive-chat-workspace').props.collapsableChildren, false)
      assert.equal(frame?.left, 450)
      assert.equal(frame?.width, 501)
      assert.equal(frame?.overflow, 'hidden')
      assert.equal(StyleSheet.flatten(slot('workspace-sidebar').props.style)?.display === 'none', !visible)
      assert.equal(StyleSheet.flatten(slot('workspace-inspector').props.style)?.display, 'none')
    }
    await act(async () => tree.update(render(669, 951, tabletop)))
    assert.equal(StyleSheet.flatten(slot('workspace-chat').props.style)?.height, 430)
    for (const [width, height] of [[330, 669], [951, 300], [669, 951]]) {
      await act(async () => tree.update(render(width!, height!, null)))
      assert.equal(tree.root.findByType('input'), initialInput)
      assert.equal(tree.root.findByType('input').props.value, 'Unsent across folds 👋')
      assert.equal(tree.root.findByProps({ 'data-testid': 'observer' }), observer)
    }
    assert.equal(mounts, 1)
    assert.equal(unmounts, 0)
  } finally { await act(async () => tree.unmount()) }
})
