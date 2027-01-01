import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { VOICE_PROTOCOL, type VoiceEvent } from '../shared/voice'
import { AgentServerClient } from './server-client'
import { VoiceConnections } from './voice-connections'

const scope = { profileId: 'work', profileGeneration: 2, serverIdentity: 'first' }
const start = { type: 'start', sdp: 'synthetic offer', voice: 'Kore' } as const

describe('voice transport', () => {
  it('uses native authority for settings and signaling, then retires the call with its profile', async () => {
    const token = 'test-credential'
    const settings = { selected: 'test', voices: [{ id: 'test', name: 'Test' }] }
    const http: unknown[] = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      http.push([req.method, req.url, req.headers['x-agentsdock-token'], req.headers.origin, body])
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(settings))
    })
    const frames: unknown[] = []
    const sockets = new WebSocketServer({ server, handleProtocols: () => VOICE_PROTOCOL })
    sockets.on('connection', (peer, req) => {
      frames.push([req.url, req.headers.origin, req.headers['sec-websocket-protocol']?.split(',').map(value => value.trim())])
      peer.on('message', data => {
        frames.push(JSON.parse(data.toString()))
        peer.send(JSON.stringify({ type: 'answer', sdp: 'remote' }))
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const client = new AgentServerClient('http://127.0.0.1:' + (server.address() as AddressInfo).port + '/mount', token)
    const calls = new VoiceConnections()
    const events: VoiceEvent[] = []
    try {
      expect(await client.voiceSettings('chat')).toEqual(settings)
      expect(await client.voiceSettings('chat', 'test')).toEqual(settings)
      const url = '/mount/api/sessions/chat/voice/settings'
      expect(http).toEqual([['GET', url, token, undefined, ''], ['POST', url, token, undefined, '{"voice":"test"}']])
      await calls.connect(1, scope, 'chat', 'a', start, async () => client.voiceSocket('chat'), event => events.push(event))
      await vi.waitFor(() => expect(events).toEqual([{ sessionId: 'chat', connectionId: 'a', message: { type: 'answer', sdp: 'remote' } }]))
      expect(frames).toEqual([
        ['/mount/api/sessions/chat/voice/ws', undefined, [VOICE_PROTOCOL, 'agentsdock-token.' + Buffer.from(token).toString('base64url')]],
        start
      ])
      client.dispose()
      await vi.waitFor(() => expect(events[1]?.message).toEqual({ type: 'closed' }))
    } finally {
      calls.closeOwner(1)
      client.dispose()
      for (const socket of sockets.clients) socket.terminate()
      sockets.close()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('rejects late disconnects from other chats or owners and delivers no stale captions', async () => {
    const calls = new VoiceConnections()
    const socket = Object.assign(new EventTarget(), { readyState: 1, protocol: VOICE_PROTOCOL, send: vi.fn(), close: vi.fn() })
    const notify = vi.fn()
    const open = async () => socket as unknown as WebSocket
    await calls.connect(1, scope, 'chat', 'id', start, open, notify)
    await expect(calls.connect(1, scope, 'chat', 'id', start, open, notify)).rejects.toThrow()
    calls.disconnect(1, { ...scope, profileGeneration: 1 }, 'chat', 'id')
    calls.disconnect(1, { ...scope, serverIdentity: 'second' }, 'chat', 'id')
    calls.disconnect(1, scope, 'other', 'id')
    calls.disconnect(2, scope, 'chat', 'id')
    expect(socket.close).not.toHaveBeenCalled()
    const item = { type: 'transcript', item_id: 'item', text: 'Hi', role: 'assistant', final: true }
    const packet = () => new MessageEvent('message', { data: JSON.stringify(item) })
    socket.dispatchEvent(packet())
    expect(notify).toHaveBeenCalledWith({ sessionId: 'chat', connectionId: 'id', message: item })
    calls.disconnect(1, scope, 'chat', 'id')
    calls.closeOwner(1)
    expect(socket.close).toHaveBeenCalledTimes(1)
    expect(socket.send.mock.calls).toEqual([[JSON.stringify(start)], ['{"type":"stop"}']])
    socket.dispatchEvent(packet())
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('handles navigation before the handshake finishes', async () => {
    const calls = new VoiceConnections()
    const socket = { close: vi.fn(), send: vi.fn() }
    const notify = vi.fn()
    const result = calls.connect(3, scope, 'chat', 'id', start, async () => socket as unknown as WebSocket, notify)
    calls.closeOwner(3)
    await result
    expect(socket.close).toHaveBeenCalledOnce()
    expect(socket.send).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })
})
