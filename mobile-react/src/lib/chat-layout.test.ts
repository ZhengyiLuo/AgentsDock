import assert from 'node:assert/strict'
import { CHAT_MIN_CONTENT_WIDTH, chatWorkspaceLayout } from './chat-layout'

function assertLayout(width: number, height: number, compact: boolean, inlineInspectorAvailable: boolean, message: string): void {
  const layout = chatWorkspaceLayout(width, height)
  if (layout.compact !== compact || layout.inlineInspectorAvailable !== inlineInspectorAvailable) {
    throw new Error(`${message}: expected ${JSON.stringify({ compact, inlineInspectorAvailable })}, received ${JSON.stringify(layout)}`)
  }
}

assertLayout(466, 678, true, false, 'Duo outer display remains stacked')
assertLayout(659, 951, true, false, 'below minimum two-column width remains stacked')
assertLayout(660, 951, false, false, 'minimum two-column width preserves 440pt chat')
assertLayout(669, 951, false, false, 'Duo inner portrait display shows a sidebar')
assertLayout(951, 669, false, false, 'Duo inner landscape display shows a sidebar')
assertLayout(719, 1024, false, false, 'small expanded displays use available width')
assertLayout(720, 1024, false, false, '720pt iPad portrait uses the chat/details sheet path')
assertLayout(1079, 1366, false, false, '1079pt cannot mount the inline inspector')
assertLayout(1080, 1366, false, true, '1080pt can mount the inline inspector')
assertLayout(1180, 590, false, true, 'short landscape windows still use their usable width')
assertLayout(874 - 62 - 62, 402, false, false, 'landscape phone uses width inside both safe-area insets')
assertLayout(780 - 62 - 62, 360, true, false, 'landscape safe-area space cannot squeeze chat below its minimum')
assertLayout(390, 844, true, false, 'ordinary portrait phone stays stacked')
for (const width of [660, 669, 720, 750, 834, 951, 1024, 1080, 1180, 1366]) {
  const layout = chatWorkspaceLayout(width, 951)
  assert.ok(width - layout.sidebarWidth - layout.inspectorWidth >= CHAT_MIN_CONTENT_WIDTH, `chat has room at ${width}`)
  assert.deepEqual(chatWorkspaceLayout(width, 280), layout, `IME height change preserves layout at ${width}`)
}
assert.equal(chatWorkspaceLayout(Number.NaN).compact, true)
assert.equal(chatWorkspaceLayout(-1).sidebarWidth, 0)

console.log('chat layout breakpoint regressions passed')
