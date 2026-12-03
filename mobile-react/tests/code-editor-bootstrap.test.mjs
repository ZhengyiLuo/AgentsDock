import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const asset = process.env.AGENTSDOCK_CODE_EDITOR_ASSET
  ? pathToFileURL(path.resolve(process.env.AGENTSDOCK_CODE_EDITOR_ASSET))
  : new URL('../src/editor/codeEditorAssets.ts', import.meta.url)

// This function runs in the headless browser. Only the native message receiver
// is supplied by the host. The iframe parses the shipping HTML, its CSP and
// CodeMirror bundle exactly as generated.
async function exerciseEditor(html) {
  const frame = document.querySelector('iframe').contentWindow
  const result = document.querySelector('output')
  const events = []
  const errors = []
  let sequence = 0
  const send = command => frame.dispatchEvent(new frame.MessageEvent('message', {
    data: JSON.stringify({ source: 'agentsdock-native', version: 1, sequence: ++sequence, command }),
  }))
  try {
    frame.document.open()
    frame.addEventListener('error', event => errors.push(event.message))
    frame.document.addEventListener('securitypolicyviolation', event => errors.push(event.violatedDirective))
    frame.ReactNativeWebView = { postMessage: raw => events.push(JSON.parse(raw).event) }
    const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }))
    frame.document.write(html)
    frame.document.close()
    await loaded
    if (events.some(event => event.type === 'ready')) {
      send({ type: 'initialize', path: 'fixture.js', content: 'first\nsecond', readOnly: false, maxBytes: 1024, theme: 'vscode-dark', fontSize: 13 })
      send({ type: 'execute', action: 'deleteLine' })
      send({ type: 'flush' })
    }
  } catch (error) {
    errors.push(error.message)
  }
  result.textContent = JSON.stringify({
    errors,
    events: events.map(event => event.type),
    initialized: events.find(event => event.type === 'initialized')?.snapshot.content,
    editable: frame.document.querySelector('.cm-content')?.isContentEditable === true,
    edited: events.find(event => event.type === 'snapshot')?.snapshot.content,
  })
}

test('shipping editor boots under its CSP, initializes and edits a document', async () => {
  const tempRoot = process.env.TMPDIR || fileURLToPath(new URL('../build/tmp', import.meta.url))
  await mkdir(tempRoot, { recursive: true })
  const dir = await mkdtemp(path.join(tempRoot, 'editor-bootstrap-'))
  try {
    // Generated asset modules contain only JavaScript string exports.
    const modulePath = path.join(dir, 'asset.mjs')
    await copyFile(asset, modulePath)
    const { CODE_EDITOR_HTML } = await import(pathToFileURL(modulePath).href)
    await writeFile(path.join(dir, 'index.html'), '<!doctype html><meta charset="utf-8"><iframe></iframe><output></output><script src="test.js"></script>')
    await writeFile(path.join(dir, 'test.js'), `(${exerciseEditor})(${JSON.stringify(CODE_EDITOR_HTML)})`)
    const chrome = process.env.CHROME_BIN || (process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : 'chromium')
    const { stdout } = await run(chrome, [
      '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-breakpad',
      `--user-data-dir=${path.join(dir, 'profile')}`, '--virtual-time-budget=2000', '--dump-dom', pathToFileURL(path.join(dir, 'index.html')).href,
    ], { timeout: 30_000 })
    const match = stdout.match(/<output>([^<]+)<\/output>/)
    assert.ok(match, 'Headless Chromium did not return the editor test result.')
    const result = JSON.parse(match[1])
    assert.deepEqual(result.errors, [], 'The bundled editor raised a browser error.')
    assert.ok(result.events.includes('ready'), 'Editor never reached its native ready handshake.')
    assert.equal(result.initialized, 'first\nsecond')
    assert.equal(result.editable, true)
    assert.ok(result.events.includes('changed'), 'The editing command never reported a change.')
    assert.equal(result.edited, 'second')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
