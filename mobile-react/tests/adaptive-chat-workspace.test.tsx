import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useEffect, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { AdaptiveChatWorkspace } from '../src/components/AdaptiveChatWorkspace'
import { chatWorkspaceLayout } from '../src/lib/chat-layout'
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
