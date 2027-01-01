import type { MediaStream, RTCPeerConnection } from 'react-native-webrtc'
import type { AgentServerClient } from './AgentServerClient'
import type { VoiceSocket } from './voice-socket'
import { geminiHistory, mergeCaption, type Caption, type LiveVoiceProfile, type VoicePacket } from '../lib/chat-voice'
import { isGeminiVoice } from '../lib/gemini-voice'
import type { voiceStartup } from '../lib/voice-timing'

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
  client: Pick<AgentServerClient, 'voiceSocket' | 'voiceLifetimeSignal'>,
  sessionId: string,
  profile: LiveVoiceProfile,
  isCurrent: () => boolean,
  update: (event: CallUpdate) => void,
  loadRTC = () => import('react-native-webrtc'),
  timing?: ReturnType<typeof voiceStartup>,
) {
  let peer: RTCPeerConnection | undefined
  let channel: ReturnType<RTCPeerConnection['createDataChannel']> | undefined
  let stream: MediaStream | undefined
  let socket: VoiceSocket | undefined
  let closed = false
  let offered = false
  let answered = false
  let connected = false
  let completed = false
  let captions: Caption[] = []
  let history: ReturnType<typeof geminiHistory> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let iceTimeout: ReturnType<typeof setTimeout> | undefined
  const signal = client.voiceLifetimeSignal
  const current = () => !closed && !signal.aborted && isCurrent()
  function releaseMedia(media?: MediaStream) {
    if (!media) return
    for (const track of media.getTracks()) track.stop()
    media.release()
  }
  function finish(error?: 'permission' | 'connection') {
    if (closed) return
    closed = true
    timing?.finish()
    clearTimeout(timeout)
    clearTimeout(iceTimeout)
    signal.removeEventListener('abort', abort)
    history?.finish()
    history = undefined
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
  function receive(event: VoicePacket, fromPeer = false) {
    if (!current()) return
    if (event.event_type === 'interaction.completed' || event.event_type === 'interaction.failed') {
      completed = true
      finish(event.event_type === 'interaction.failed' ? 'connection' : undefined)
      return
    }
    if (event.event_type === 'error' || event.type === 'error') { failed(); return }
    if (event.type === 'closed') { finish(); return }
    // Gemini transcripts originate on the WebRTC channel, Codex on the
    // server socket. Never echo a server caption back into history.
    if (fromPeer !== (profile.channel === 'events')) return
    const change = profile.parse(event)
    if (!change) return
    history?.accept(change)
    if (closed) return
    captions = mergeCaption(captions, change)
    update({ state: 'captions', captions })
  }
  async function connect() {
    const rtc = await loadRTC()
    if (!current()) return
    timing?.ready()
    let media: MediaStream
    try {
      media = await rtc.mediaDevices.getUserMedia({ audio: true, video: false })
    } catch (error) {
      const name = (error as { name?: string })?.name
      finish(name === 'NotAllowedError' || name === 'SecurityError' ? 'permission' : 'connection')
      return
    }
    if (!current()) { releaseMedia(media); return }
    timing?.microphone()
    stream = media
    const track = media.getAudioTracks()[0]
    if (!track) { failed(); return }
    track.addEventListener('ended', failed)
    timeout = setTimeout(failed, 30_000)
    const connection = peer = new rtc.RTCPeerConnection({ iceServers: [] })
    connection.addTrack(track, media)
    channel = connection.createDataChannel(profile.channel)
    channel.onmessage = event => { const parsed = packet('data' in event ? event.data : null); if (parsed) receive(parsed, true) }
    channel.onerror = failed
    channel.onclose = abort
    connection.onconnectionstatechange = () => {
      if (!current()) return
      switch (connection.connectionState) {
        case 'connected':
          if (!answered || connected) return
          connected = true
          clearTimeout(timeout)
          timing?.finish()
          socket?.callConnected?.()
          update({ state: 'connected' })
          break
        // A network handover while locking the phone can transiently
        // disconnect ICE. Let WebRTC recover or signal a terminal failure.
        case 'failed': case 'closed': failed()
      }
    }
    socket = client.voiceSocket(sessionId)
    socket.onEndRequested = abort
    socket.onerror = failed
    socket.onclose = failed
    socket.onmessage = event => {
      if (!current()) return
      const parsed = packet(event.data)
      if (!parsed) { failed(); return }
      if (parsed.type !== 'answer') { receive(parsed); return }
      if (answered || !offered || typeof parsed.sdp !== 'string' || !parsed.sdp) { failed(); return }
      answered = true
      timing?.answered()
      if (profile.channel === 'events' && parsed.transcript_history === true) {
        const signaling = socket
        history = geminiHistory(line => {
          if (signal.aborted || signaling?.readyState !== 1) return
          try { signaling.send(JSON.stringify(line)) } catch { failed() }
        })
      }
      void connection.setRemoteDescription({ type: 'answer', sdp: parsed.sdp }).catch(failed)
    }
    // Gather candidates while the authenticated signaling socket connects.
    // Neither half may send before both are ready.
    let signalingReady = false
    let offerReady = false
    const sendOffer = () => {
      if (!signalingReady || !offerReady || offered || !current() || !connection.localDescription?.sdp || socket?.readyState !== 1) return
      offered = true
      clearTimeout(iceTimeout)
      timing?.sent()
      const voice = profile.channel === 'events' && isGeminiVoice(profile.voice) ? profile.voice : undefined
      try { socket.send(JSON.stringify({ type: 'start', sdp: connection.localDescription.sdp, voice })) } catch { failed() }
    }
    socket.onopen = () => {
      if (!current()) { finish(); return }
      if (socket?.protocol !== 'agentsdock.voice.v1') { failed(); return }
      signalingReady = true
      timing?.server()
      sendOffer()
    }
    const offer = await connection.createOffer()
    if (!current()) return
    await connection.setLocalDescription(offer)
    if (!current()) return
    const gathered = () => {
      if (offerReady || !current()) return
      offerReady = true
      timing?.offer()
      sendOffer()
    }
    connection.onicegatheringstatechange = () => {
      if (connection.iceGatheringState === 'complete') gathered()
    }
    if (connection.iceGatheringState === 'complete') gathered()
    else iceTimeout = setTimeout(gathered, 1500)
  }
  signal.addEventListener('abort', abort)
  void connect().catch(failed)
  return {
    end: abort,
    mute(muted: boolean) {
      if (!current()) return
      for (const track of stream?.getAudioTracks() ?? []) track.enabled = !muted
      socket?.setMuted?.(muted)
    },
  }
}
