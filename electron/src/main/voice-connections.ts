import type { WorkspaceProfileScope } from '../shared/types'
import { VOICE_PROTOCOL, type VoiceEvent, type VoiceMessage, type VoiceStart } from '../shared/voice'

interface Call {
  owner: number
  scope: WorkspaceProfileScope
  sessionId: string
  socket?: WebSocket
}

function readMessage(data: unknown): VoiceMessage {
  if (typeof data !== 'string') throw new Error('Invalid voice event')
  const packet = JSON.parse(data)
  switch (packet?.type) {
    case 'answer':
      if (typeof packet.sdp === 'string' && packet.sdp) return packet
      break
    case 'transcript':
      if ((packet.role === 'user' || packet.role === 'assistant') && typeof packet.item_id === 'string'
        && typeof packet.text === 'string' && typeof packet.final === 'boolean') return packet
      break
    case 'error':
      if (typeof packet.message === 'string') return packet
      break
    case 'closed': return { type: 'closed' }
  }
  throw new Error('Invalid voice event')
}

// The socket owns signaling only. Audio flows over the WebRTC connection.
export class VoiceConnections {
  private readonly calls = new Map<string, Call>()

  async connect(owner: number, scope: WorkspaceProfileScope, sessionId: string, connectionId: string,
    start: VoiceStart, open: () => Promise<WebSocket>, notify: (event: VoiceEvent) => void): Promise<void> {
    if (!scope?.profileId || !sessionId || typeof connectionId !== 'string' || !connectionId
      || start?.type !== 'start' || !start.sdp || typeof start.sdp !== 'string') {
      throw new Error('Missing voice call information.')
    }
    const key = `${owner}:${connectionId}`
    if (this.calls.has(key)) throw new Error('This call is already connected.')
    const call: Call = { owner, scope, sessionId }
    this.calls.set(key, call)
    const current = () => this.calls.get(key) === call
    const emit = (message: VoiceMessage) => {
      if (!current()) return
      if (message.type === 'closed' || message.type === 'error') this.close(key, call)
      notify({ sessionId, connectionId, message })
    }
    try {
      const socket = await open()
      if (!current()) {
        socket.close()
        return
      }
      call.socket = socket
      const startCall = () => {
        if (!current()) return
        if (socket.protocol !== VOICE_PROTOCOL) {
          emit({ type: 'error', message: 'This server does not support voice calls.' })
          return
        }
        socket.send(JSON.stringify({ type: 'start', sdp: start.sdp, voice: start.voice }))
      }
      socket.addEventListener('open', startCall, { once: true })
      socket.addEventListener('message', event => {
        if (!current()) return
        try { emit(readMessage(event.data)) }
        catch { emit({ type: 'error', message: 'The server sent an invalid voice response.' }) }
      })
      socket.addEventListener('error', () => emit({ type: 'error', message: 'Could not connect to voice on this server.' }))
      socket.addEventListener('close', event => emit(event.code === 1000
        ? { type: 'closed' }
        : { type: 'error', message: event.reason || 'The voice connection was lost.' }))
      if (socket.readyState === 1) startCall()
      else if (socket.readyState >= 2) emit({ type: 'error', message: 'Voice disconnected before the call started.' })
    } catch (error) {
      if (!current()) return
      this.close(key, call)
      throw error
    }
  }

  disconnect(owner: number, scope: WorkspaceProfileScope, sessionId: string, connectionId: string): void {
    const key = `${owner}:${connectionId}`
    const call = this.calls.get(key)
    if (call && call.sessionId === sessionId && call.scope.profileId === scope?.profileId
      && call.scope.profileGeneration === scope.profileGeneration
      && (call.scope.serverIdentity ?? null) === (scope.serverIdentity ?? null)) this.close(key, call)
  }

  closeOwner(owner: number): void {
    for (const [key, call] of this.calls) if (call.owner === owner) this.close(key, call)
  }

  private close(key: string, call: Call): void {
    this.calls.delete(key)
    const socket = call.socket
    if (!socket || socket.readyState >= 2) return
    if (socket.readyState === 1) socket.send(JSON.stringify({ type: 'stop' }))
    socket.close(1000, 'Voice call ended')
  }
}
