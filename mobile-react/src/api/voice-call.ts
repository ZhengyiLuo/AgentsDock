import type { MediaStream, RTCPeerConnection } from 'react-native-webrtc'
import type { AgentServerClient } from './AgentServerClient'
import type { VoiceSocket } from './voice-socket'
import { mergeCaption, type Caption, type LiveVoiceProfile, type VoicePacket } from '../lib/chat-voice'

export type CallUpdate = { state: 'connected' } | { state: 'captions'; captions: Caption[] }
  | { state: 'ended'; error?: 'permission' | 'connection' }

function packet(data: unknown): VoicePacket | null {
  if (data instanceof ArrayBuffer && data.byteLength <= 256_000) data = new TextDecoder().decode(data)
  if (typeof data !== 'string' || data.length > 256_000) return null
  try {
    const parsed = JSON.parse(data)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch { return null }
}

export function startVoiceCall(
  client: Pick<AgentServerClient, 'voiceSocket' | 'lifetimeSignal'>,
  sessionId: string,
  profile: LiveVoiceProfile,
  isCurrent: () => boolean,
  update: (event: CallUpdate) => void,
  loadRTC = () => import('react-native-webrtc'),
) {
  let peer: RTCPeerConnection | undefined
  let channel: ReturnType<RTCPeerConnection['createDataChannel']> | undefined
  let stream: MediaStream | undefined
  let socket: VoiceSocket | undefined
  let closed = false
  let offered = false
  let answered = false
  let completed = false
  let captions: Caption[] = []
  let timeout: ReturnType<typeof setTimeout> | undefined
  let iceTimeout: ReturnType<typeof setTimeout> | undefined
  const signal = client.lifetimeSignal
  const current = () => !closed && !signal.aborted && isCurrent()
  function releaseMedia(media?: MediaStream) {
    if (!media) return
    for (const track of media.getTracks()) track.stop()
    media.release()
  }
  function finish(error?: 'permission' | 'connection') {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    clearTimeout(iceTimeout)
    signal.removeEventListener('abort', abort)
    captions = []
    // Release the microphone even if signaling is already disconnected.
    releaseMedia(stream)
    if (profile.channel === 'events' && channel?.readyState === 'open' && !completed) {
      // Stop live media immediately. Let the provider acknowledge completion
      // before dropping the data channel so this interaction can't linger.
      const data = channel
      const connection = peer
      for (const receiver of connection?.getReceivers() ?? []) {
        if (receiver.track) receiver.track.enabled = false
      }
      const closePeer = () => {
        clearTimeout(drain)
        data.onmessage = null
        data.onclose = null
        data.close()
        connection?.close()
      }
      const drain = setTimeout(closePeer, 1500)
      data.onmessage = event => {
        const type = packet('data' in event ? event.data : null)?.event_type
        if (type === 'interaction.completed' || type === 'interaction.failed' || type === 'error') closePeer()
      }
      data.onclose = closePeer
      try { data.send(JSON.stringify({ event_type: 'interaction.complete' })) } catch { closePeer() }
    } else {
      channel?.close()
      peer?.close()
    }
    if (offered && socket?.readyState === 1) {
      // URLSession cancels queued writes on immediate close. Media has
      // stopped above. Wait only for the server's acknowledgement.
      const signaling = socket
      const deadline = setTimeout(() => signaling.close(), 1500)
      signaling.onclose = () => clearTimeout(deadline)
      signaling.onerror = () => signaling.close()
      signaling.onmessage = event => {
        const type = packet(event.data)?.type
        if (type === 'closed' || type === 'error') signaling.close()
      }
      try { signaling.send(JSON.stringify({ type: 'stop' })) } catch { signaling.close() }
    } else socket?.close()
    if (isCurrent()) update({ state: 'ended', error })
  }
  const abort = () => finish()
  const failed = () => finish('connection')
  function receive(event: VoicePacket) {
    if (!current()) return
    if (event.event_type === 'interaction.completed' || event.event_type === 'interaction.failed') {
      completed = true
      finish(event.event_type === 'interaction.failed' ? 'connection' : undefined)
      return
    }
    if (event.event_type === 'error' || event.type === 'error') { failed(); return }
    if (event.type === 'closed') { finish(); return }
    const change = profile.parse(event)
    if (!change) return
    captions = mergeCaption(captions, change)
    update({ state: 'captions', captions })
  }
  function sendOffer() {
    if (offered || !current() || !peer?.localDescription?.sdp || socket?.readyState !== 1) return
    offered = true
    clearTimeout(iceTimeout)
    try { socket.send(JSON.stringify({ type: 'start', sdp: peer.localDescription.sdp })) } catch { failed() }
  }
  async function connect() {
    const rtc = await loadRTC()
    if (!current()) return
    let media: MediaStream
    try {
      media = await rtc.mediaDevices.getUserMedia({ audio: true, video: false })
    } catch (error) {
      const name = (error as { name?: string })?.name
      finish(name === 'NotAllowedError' || name === 'SecurityError' ? 'permission' : 'connection')
      return
    }
    if (!current()) { releaseMedia(media); return }
    stream = media
    const track = media.getAudioTracks()[0]
    if (!track) { failed(); return }
    track.addEventListener('ended', failed)
    timeout = setTimeout(failed, 30_000)
    const connection = peer = new rtc.RTCPeerConnection({ iceServers: [] })
    connection.addTrack(track, media)
    channel = connection.createDataChannel(profile.channel)
    channel.onmessage = event => { const parsed = packet('data' in event ? event.data : null); if (parsed) receive(parsed) }
    channel.onerror = failed
    channel.onclose = abort
    connection.onconnectionstatechange = () => {
      if (!current()) return
      switch (connection.connectionState) {
        case 'connected':
          clearTimeout(timeout)
          update({ state: 'connected' })
          break
        case 'failed': case 'closed': case 'disconnected': failed()
      }
    }
    socket = client.voiceSocket(sessionId)
    socket.onerror = failed
    socket.onclose = failed
    socket.onmessage = event => {
      if (!current()) return
      const parsed = packet(event.data)
      if (!parsed) { failed(); return }
      if (parsed.type !== 'answer') { receive(parsed); return }
      if (answered || !offered || typeof parsed.sdp !== 'string' || !parsed.sdp) { failed(); return }
      answered = true
      void connection.setRemoteDescription({ type: 'answer', sdp: parsed.sdp }).catch(failed)
    }
    socket.onopen = () => {
      if (!current()) { finish(); return }
      if (socket?.protocol !== 'agentsdock.voice.v1') { failed(); return }
      void connection.createOffer().then(async offer => {
        if (!current()) return
        await connection.setLocalDescription(offer)
        if (!current()) return
        connection.onicegatheringstatechange = () => {
          if (connection.iceGatheringState === 'complete') sendOffer()
        }
        if (connection.iceGatheringState === 'complete') sendOffer()
        else iceTimeout = setTimeout(sendOffer, 1500)
      }).catch(failed)
    }
  }
  signal.addEventListener('abort', abort)
  void connect().catch(failed)
  return {
    end: abort,
    mute(muted: boolean) {
      if (current()) for (const track of stream?.getAudioTracks() ?? []) track.enabled = !muted
    },
  }
}
