import { describe, expect, it, vi } from 'vitest'
import { bindGeminiEvents } from './gemini-voice'

function conversation() {
  const controller = new AbortController()
  const channel = { readyState: 'open', send: vi.fn() } as unknown as RTCDataChannel
  const onCaption = vi.fn(), onSpeaking = vi.fn(), onEnd = vi.fn()
  bindGeminiEvents(channel, {
    sessionId: 'chat', scope: { profileId: 'p', profileGeneration: 1 },
    stream: {} as MediaStream, signal: controller.signal, onCaption, onSpeaking, onEnd, onConnected: vi.fn()
  })
  function receive(event_type: string, data: object = {}) {
    const buffer = new TextEncoder().encode(JSON.stringify({ event_type, ...data }))
    channel.onmessage?.(new MessageEvent('message', { data: buffer.buffer }))
  }
  return { receive, onCaption, onSpeaking, onEnd, channel, controller }
}

describe('Gemini Live', () => {
  it('streams over the events channel without committing tentative words or repeating a final line', () => {
    const { receive, onCaption, onSpeaking } = conversation()
    receive('output.transcript.start', { transcript_id: 'a', source: 'user' })
    receive('output.transcript.delta', { transcript_id: 'a', transcription_type: 'interim', text: 'Hey' })
    receive('output.transcript.delta', { transcript_id: 'a', text: 'Hello' })
    receive('output.transcript.start', { transcript_id: 'b', source: 'model' })
    receive('output.transcript.delta', { transcript_id: 'a', text: '!' })
    receive('output.transcript.stop', { transcript_id: 'a' })
    receive('output.transcript.stop', { transcript_id: 'a' })
    receive('output.transcript.delta', { transcript_id: 'b', text: 'Hi!' })
    receive('output.transcript.stop', { transcript_id: 'b' })
    expect(onCaption.mock.calls.map(([caption]) => [caption.role, caption.text, caption.final])).toEqual([
      ['user', 'Hello', false], ['user', '!', false], ['user', 'Hello!', true],
      ['assistant', 'Hi!', false], ['assistant', 'Hi!', true]
    ])
    expect(onSpeaking).toHaveBeenLastCalledWith(false)
  })

  it('stops speaking when interrupted and drops late events after hangup', () => {
    const { receive, onSpeaking, controller, channel, onEnd } = conversation()
    receive('output.interrupted')
    expect(onSpeaking).toHaveBeenLastCalledWith(false)
    controller.abort()
    expect(channel.send).toHaveBeenCalledWith('{"event_type":"interaction.complete"}')
    expect(channel.onmessage).toBeNull()
    receive('error')
    expect(onEnd).not.toHaveBeenCalled()
  })
})
