interface SocketEvent {
  id: string
  state: 'open' | 'message' | 'closed' | 'error' | 'endRequested'
  data?: string
  protocol?: string
}

export interface SocketModule {
  open(id: string, url: string, protocols: string[]): Promise<void>
  callConnected?(id: string): Promise<void>
  setMuted?(id: string, muted: boolean): Promise<void>
  send(id: string, text: string): Promise<void>
  close(id: string): Promise<void>
  addListener(name: 'onVoiceSocket', handle: (event: SocketEvent) => void): { remove(): void }
}

export interface VoiceSocket {
  readyState: number
  protocol: string
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onclose?: () => void
  onEndRequested?: () => void
  onerror?: () => void
  onClosed(callback: () => void): void
  callConnected?(): void
  setMuted?(muted: boolean): void
  send(text: string): void
  close(): void
}

let sequence = 0

// React Native's default WebSocket supplies browser-origin and cookie headers.
// Voice is a native-only endpoint. Keep its socket isolated from browser state.
export function openVoiceSocket(url: string, protocols: string[], native: SocketModule =
  (require('expo-modules-core') as typeof import('expo-modules-core')).requireNativeModule<SocketModule>('AgentsDockVoiceSocket'),
): VoiceSocket {
  const id = 'voice-' + Date.now() + '-' + (++sequence)
  let unregister: (() => void) | undefined
  let announced = false
  const socket: VoiceSocket = {
    readyState: 0,
    protocol: '',
    onClosed(callback) { unregister = callback },
    callConnected() {
      // ICE may reconnect after a network change. Announce only the first
      // successful media connection owned by this socket.
      if (announced || socket.readyState !== 1) return
      announced = true
      void native.callConnected?.(id).catch(() => {})
    },
    setMuted(muted) {
      if (socket.readyState === 1) void native.setMuted?.(id, muted).catch(() => {})
    },
    send(text) {
      if (socket.readyState !== 1) throw new Error('Voice socket is not open.')
      void native.send(id, text).catch(() => finish(true))
    },
    close() { finish(false) },
  }
  function finish(error: boolean) {
    if (socket.readyState === 3) return
    socket.readyState = 3
    subscription.remove()
    unregister?.()
    void native.close(id).catch(() => {})
    if (error) socket.onerror?.()
    socket.onclose?.()
  }
  const subscription = native.addListener('onVoiceSocket', event => {
    if (event.id !== id || socket.readyState === 3) return
    switch (event.state) {
      case 'open':
        if (socket.readyState !== 0 || event.protocol !== protocols[0]) { finish(true); return }
        socket.readyState = 1
        socket.protocol = event.protocol
        socket.onopen?.()
        break
      case 'message':
        if (socket.readyState !== 1 || typeof event.data !== 'string') { finish(true); return }
        socket.onmessage?.({ data: event.data })
        break
      case 'endRequested': socket.onEndRequested?.(); break
      case 'error': finish(true); break
      case 'closed': finish(false); break
    }
  })
  void native.open(id, url, protocols).catch(() => finish(true))
  return socket
}
