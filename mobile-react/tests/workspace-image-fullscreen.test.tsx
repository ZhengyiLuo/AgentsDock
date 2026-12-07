import assert from 'node:assert/strict'
import { act, create } from 'react-test-renderer'
import { WorkspaceFileViewerModal } from '../src/components/file-viewer/WorkspaceFileViewerModal'
import { resetComponentStore, setTestClient } from './component-mocks/app-store'
import { setTestWidth } from './file-transfer-mocks'

for (const width of [390, 1024]) {
  setTestWidth(width)
  resetComponentStore({ selectedSessionId: 'alpha', profiles: [], serverURL: 'https://synthetic.invalid' })
  const files = [['photo.png', 40], ['large.png', 500], ['other.jpg', 40], ['notes.txt', 40]] as const
  const entries = files.map(([name, size]) => ({ path: name, name, kind: 'file' as const, size, revision: 'v1' }))
  let directoryLoads = 0
  setTestClient({
    workspaceInfo: async () => ({ root: '/workspace', name: 'Files', read_only: true, capability_version: 6,
      max_text_file_bytes: 100, max_preview_file_bytes: 100, preview_media_types: ['image/png'] }),
    workspaceEntries: async () => {
      directoryLoads++
      return { root: '/workspace', path: '', entries, offset: 0, total: entries.length, has_more: false, limit: 500 }
    },
    workspacePreviewURL: (_session, path) => 'https://synthetic.invalid/' + path,
    authHeaders: () => ({ Authorization: 'Bearer synthetic' }),
  })
  let closed = 0
  const insets = { top: 44, left: 12, right: 12, bottom: 24 }
  let renderer!: ReturnType<typeof create>
  await act(async () => {
    renderer = create(<WorkspaceFileViewerModal request={{ kind: 'workspace', sessionId: 'alpha' }} modalInsets={insets} onClose={() => { closed++ }} />)
  })
  const button = (label: string) => renderer.root.findAll(node => node.type === 'Pressable' && node.props.accessibilityLabel === label)[0]
  const press = async (label: string) => { assert(button(label), label); await act(async () => button(label).props.onPress()) }
  await press('Open file photo.png')
  for (const action of ['close', 'dismiss', 'back']) {
    await press('Open image full screen')
    const modal = renderer.root.findAll(node => node.type === 'Modal').at(-1)!
    assert.equal(modal.props.presentationStyle, 'fullScreen')
    assert.deepEqual(modal.props.supportedOrientations, ['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right'])
    const image = modal.find(node => node.props.imageViewer?.testID === 'workspace-image-fullscreen')
    assert.equal(image.props.previewURL, 'https://synthetic.invalid/photo.png?revision=v1')
    assert.equal(image.props.headers.Authorization, 'Bearer synthetic')
    assert.equal(image.props.imageViewer.controlInsets.paddingTop, insets.top)
    if (action === 'close') await press('Return to workspace file')
    else await act(async () => action === 'dismiss' ? image.props.imageViewer.onDismiss() : modal.props.onRequestClose())
    assert.equal(renderer.root.findAll(node => node.type === 'Modal').length, 1)
    assert(button('Open image full screen'))
    assert.equal(directoryLoads, 1)
    assert.equal(closed, 0)
  }
  for (const name of ['large.png', 'other.jpg', 'notes.txt']) {
    if (width === 390) await press('Back to workspace files')
    await press('Open file ' + name)
    assert.equal(button('Open image full screen'), undefined, name)
  }
  await act(async () => renderer.unmount())
}
console.log('PASS workspace image bounds, authorization, capability limits and return to the selected file on phone and tablet')
