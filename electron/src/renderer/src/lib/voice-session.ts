import { t } from '@shared/i18n'
import type { WorkspaceProfileScope } from '@shared/types'
import type { VoiceMessage } from '@shared/voice'
import { bindGeminiEvents } from './gemini-voice'

export type VoiceCaption = Extract<VoiceMessage, { type: 'transcript' }>

export interface VoiceCallOptions {
  scope: WorkspaceProfileScope
  sessionId: string
  stream: MediaStream
  signal: AbortSignal
  voice?: string
  onConnected: () => void
  onRemoteStream?: (stream: MediaStream) => void
  onSpeaking: (speaking: boolean) => void
  onCaption: (message: VoiceCaption) => void
  onEnd: (error?: Error) => void
}

export function voiceErrorMessage(cause: unknown, fallback: string): string {
  const message = cause instanceof Error ? cause.message : ''
  return message.replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:TypeError|Error):\s*/i, '').trim() || fallback
}

/** Native Codex owns the conversation, transcription and speech interruption.
 * Only the SDP handshake and status/caption events go over the desktop bridge. */
export async function startVoiceCall(provider: 'codex' | 'gemini', options: VoiceCallOptions): Promise<void> {
  const { scope, sessionId, stream, signal, onConnected, onSpeaking, onCaption, onEnd } = options
  signal.throwIfAborted()
  const voice = window.agentsDock.voice
  const connectionId = crypto.randomUUID()
  const peer = new RTCPeerConnection()
  const output = new Audio()
  let requested = false
  let unsubscribe: (() => void) | undefined
  const fail = () => {
    if (!signal.aborted) onEnd(new Error(t('voice.connectionLost')))
  }
  let channel: RTCDataChannel
  try {
    peer.addTrack(stream.getAudioTracks()[0], stream)
    channel = peer.createDataChannel(provider === 'gemini' ? 'events' : 'oai-events')
    // Register Gemini's completion handler before tearing down its transport.
    if (provider === 'gemini') bindGeminiEvents(channel, options)
  } catch (error) {
    peer.close()
    throw error
  }
  signal.addEventListener('abort', () => {
    unsubscribe?.()
    channel.onclose = null
    channel.onerror = null
    channel.onmessage = null
    peer.ontrack = null
    peer.onconnectionstatechange = null
    peer.close()
    output.pause()
    output.srcObject = null
    if (requested) void voice.disconnect(scope, sessionId, connectionId).catch(() => undefined)
  }, { once: true })

  peer.ontrack = event => {
    if (signal.aborted || event.track.kind !== 'audio') return
    output.srcObject = event.streams[0] ?? new MediaStream([event.track])
    options.onRemoteStream?.(output.srcObject)
    void output.play().catch(fail)
  }
  peer.onconnectionstatechange = () => {
    if (signal.aborted) return
    if (peer.connectionState === 'connected') onConnected()
    if (['disconnected', 'failed', 'closed'].includes(peer.connectionState)) fail()
  }
  channel.onclose = fail
  channel.onerror = fail
  if (provider === 'codex') channel.onmessage = event => {
    if (signal.aborted || typeof event.data !== 'string') return
    let type: unknown
    try { type = JSON.parse(event.data)?.type } catch { return }
    if (type === 'output_audio_buffer.started') onSpeaking(true)
    if (type === 'output_audio_buffer.stopped' || type === 'output_audio_buffer.cleared'
      || type === 'input_audio_buffer.speech_started') onSpeaking(false)
  }
  const offer = await peer.createOffer()
  signal.throwIfAborted()
  await peer.setLocalDescription(offer)
  signal.throwIfAborted()
  const sdp = peer.localDescription?.sdp
  if (!sdp) throw new Error(t('voice.connectionLost'))
  unsubscribe = voice.onEvent(event => {
    if (signal.aborted || event.sessionId !== sessionId || event.connectionId !== connectionId) return
    const message = event.message
    switch (message.type) {
      case 'answer':
        void peer.setRemoteDescription({ type: 'answer', sdp: message.sdp }).catch(fail)
        break
      case 'transcript': onCaption(message); break
      case 'error': onEnd(new Error(message.message)); break
      case 'closed': onEnd(); break
    }
  })
  requested = true
  await voice.connect(scope, sessionId, connectionId, {
    type: 'start', sdp, ...(provider === 'gemini' && options.voice ? { voice: options.voice } : {})
  })
}
