import { t } from '@shared/i18n'
import type { VoiceCallOptions, VoiceCaption } from './voice-session'

export const GEMINI_VOICES = ['Fola', 'Kore', 'Puck', 'Aoede', 'Charon', 'Fenrir', 'Leda', 'Orus', 'Zephyr'] as const

/** Gemini Live delivers captions directly on its negotiated events channel. */
export function bindGeminiEvents(channel: RTCDataChannel, options: VoiceCallOptions): void {
  const pending = new Map<string, VoiceCaption>()
  const { signal, onCaption, onSpeaking, onEnd } = options
  channel.binaryType = 'arraybuffer'
  channel.onmessage = event => {
    if (signal.aborted) return
    let data
    try {
      const json = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data)
      data = JSON.parse(json)
    } catch { return }
    const itemId = data?.transcript_id
    switch (data?.event_type) {
      case 'output.transcript.start': {
        if (typeof itemId !== 'string') return
        const role = data.source === 'user' ? 'user' : 'assistant'
        pending.set(itemId, { type: 'transcript', item_id: itemId, role, text: '', final: false })
        onSpeaking(role === 'assistant')
        break
      }
      case 'output.transcript.delta': {
        const item = pending.get(itemId)
        if (!item || data.transcription_type === 'interim' || typeof data.text !== 'string') return
        item.text += data.text
        onCaption({ ...item, text: data.text })
        break
      }
      case 'output.transcript.stop': {
        const item = pending.get(itemId)
        if (!item) return
        pending.delete(itemId)
        if (item.text) onCaption({ ...item, final: true })
        if (item.role === 'assistant') onSpeaking(false)
        break
      }
      case 'output.interrupted': onSpeaking(false); break
      case 'interaction.completed': onEnd(); break
      case 'error':
      case 'interaction.failed': onEnd(new Error(t('voice.connectionLost'))); break
    }
  }
  // Complete the interaction before the shared cleanup closes the peer.
  signal.addEventListener('abort', () => {
    if (channel.readyState === 'open') channel.send(JSON.stringify({ event_type: 'interaction.complete' }))
    channel.onmessage = null
    pending.clear()
  }, { once: true, capture: true })
}
