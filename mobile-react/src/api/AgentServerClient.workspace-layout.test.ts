import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { AgentServerClient } from './AgentServerClient'

const snapshot = { revision: 8, document: { workspaces: [] }, updated_at: null }

test('workspace reads, compare-and-swap conflicts and older servers use the authenticated layout endpoint', async () => {
  const server = createServer(async (request, response) => {
    assert.equal(request.url, '/api/workspace-layout')
    assert.equal(request.headers['x-agentsdock-token'], 'fixture')
    response.setHeader('content-type', 'application/json')
    if (request.method === 'GET') {
      response.end(JSON.stringify(snapshot))
    } else {
      const body = []
      for await (const chunk of request) body.push(chunk)
      const payload = JSON.parse(Buffer.concat(body).toString())
      assert.deepEqual(payload.document, { workspaces: [] })
      if (payload.expected_revision === 7) {
        response.writeHead(409)
        response.end(JSON.stringify({ detail: snapshot }))
      } else {
        assert.equal(payload.expected_revision, 8)
        response.end(JSON.stringify(snapshot))
      }
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const client = new AgentServerClient(`http://127.0.0.1:${address.port}`, 'fixture')
  try {
    const state = await client.workspaceLayout()
    assert.equal(state?.revision, 8)
    assert.deepEqual(await client.saveWorkspaceLayout(7, snapshot.document), { conflict: true, snapshot: state })
    assert.deepEqual(await client.saveWorkspaceLayout(8, snapshot.document), { conflict: false, snapshot: state })
    server.removeAllListeners('request')
    server.on('request', (_req, res) => { res.writeHead(404); res.end() })
    assert.equal(await client.workspaceLayout(), null)
  } finally {
    client.dispose()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('workspace socket uses the negotiated protocol, never places credentials in the URL, and stops on profile disposal', () => {
  const previous = globalThis.WebSocket
  let socket: Socket | undefined
  class Socket {
    onmessage?: (event: { data: string }) => void
    closed = false
    constructor(readonly url: string, readonly protocols: string[], readonly options: { headers: Record<string, string> }) { socket = this }
    close() { this.closed = true }
  }
  globalThis.WebSocket = Socket as unknown as typeof WebSocket
  const client = new AgentServerClient('https://fixture.invalid:443', 'private/fixture')
  try {
    const revisions: number[] = []
    client.watchWorkspaceLayout(next => revisions.push(next.revision))
    assert.ok(socket)
    assert.deepEqual(socket.protocols, ['agentsdock.workspace-layout.v1'])
    assert.equal(socket.url, 'wss://fixture.invalid/api/workspace-layout/events')
    assert.equal(socket.options.headers['X-AgentsDock-Token'], 'private/fixture')
    const send = () => socket?.onmessage?.({ data: JSON.stringify({ type: 'workspace_layout_changed', ...snapshot }) })
    send()
    client.dispose()
    send()
    assert.deepEqual(revisions, [8])
    assert.equal(socket.closed, true)
  } finally { client.dispose(); globalThis.WebSocket = previous }
})
