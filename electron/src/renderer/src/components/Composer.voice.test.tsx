import { StrictMode } from 'react'
import userEvent from '@testing-library/user-event'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentsDockAPI } from '@shared/ipc'
import type { Session } from '@shared/types'
import type { VoiceEvent, VoiceMessage } from '@shared/voice'
import { transcribeDictation } from '../lib/local-dictation'
import { useAppStore } from '../store/app-store'
import { Composer } from './Composer'
import { voiceProvider } from './ComposerVoice'

vi.mock('../lib/local-dictation', () => ({ transcribeDictation: vi.fn() }))

const current: Session = { id: 'first', title: 'First', backend: 'codex' }
const other: Session = { id: 'second', title: 'Second', backend: 'claude' }
const health = { ok: true, capabilities: { codex_voice_v1: { available: true }, gemini_voice_v1: { available: true } } }
const connect = vi.fn().mockResolvedValue(undefined)
const disconnect = vi.fn().mockResolvedValue(undefined)
const unsubscribe = vi.fn()
const writeClipboard = vi.fn().mockResolvedValue(undefined)
const getUserMedia = vi.fn()
const pcm = new Float32Array(1600).fill(0.5)
const stopTrack = vi.fn()
let receive: (event: VoiceEvent) => void
let peer: TestPeer
let track: { enabled: boolean; readyState: string; stop: () => void }

class TestPeer {
  constructor() { peer = this }
  localDescription = { sdp: 'local audio' }
  connectionState = 'new'
  channel = { readyState: 'open', send: vi.fn(), onmessage: (_: { data: string }) => {} }
  createDataChannel = vi.fn(() => this.channel)
  addTrack = vi.fn()
  createOffer = vi.fn().mockResolvedValue(this.localDescription)
  setLocalDescription = vi.fn().mockResolvedValue(undefined)
  setRemoteDescription = vi.fn().mockResolvedValue(undefined)
  onconnectionstatechange = () => {}
  close = vi.fn()
}

class TestRecorder {
  state = 'inactive'
  onstop = () => {}
  ondataavailable = (_: { data: Blob }) => {}
  start() { this.state = 'recording' }
  stop() {
    this.state = 'inactive'
    this.ondataavailable({ data: new Blob(['opus']) })
    this.onstop()
  }
}

function emit(message: VoiceMessage, sessionId = 'first', connectionId = connect.mock.calls[0][2]) {
  receive({ sessionId, connectionId, message })
}

function button(name: string) { return screen.getByRole('button', { name }) }
function mount() { return render(<StrictMode><Composer /></StrictMode>) }

beforeEach(() => {
  vi.clearAllMocks()
  track = { enabled: true, readyState: 'live', stop() { this.readyState = 'ended'; stopTrack() } }
  getUserMedia.mockResolvedValue({ getTracks: () => [track], getAudioTracks: () => [track] })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
  vi.stubGlobal('Audio', class { pause() {} })
  vi.stubGlobal('RTCPeerConnection', TestPeer)
  vi.stubGlobal('MediaRecorder', TestRecorder)
  vi.stubGlobal('OfflineAudioContext', class {
    constructor(channels: number, _: number, rate: number) {
      expect(channels).toBe(1)
      expect(rate).toBe(16_000)
    }
    async decodeAudioData() { return { getChannelData: () => pcm } }
  })
  Object.defineProperty(window, 'agentsDock', {
    configurable: true,
    value: {
      native: { writeClipboard },
      preferences: { get: vi.fn().mockResolvedValue(''), set: vi.fn().mockResolvedValue(undefined) },
      voice: { connect, disconnect, onEvent(callback: typeof receive) { receive = callback; return unsubscribe } }
    } as unknown as AgentsDockAPI
  })
  useAppStore.setState({
    sessions: [current, other], activeSessionIds: new Set(), selectedSessionId: 'first',
    activeProfileId: 'profile', profileGeneration: 2, profiles: [], switchingProfileId: null,
    chatPanes: { primary: 'first', secondary: null }, health, connected: true,
    drafts: {}, chatReferencesBySession: {}, teamReferencesBySession: {}
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'mediaDevices')
})

describe('desktop composer voice', () => {
  it('dictates into a selected range on a non-Codex chat without sending, and keeps the caret editable', async () => {
    useAppStore.setState({ selectedSessionId: 'second' })
    vi.mocked(transcribeDictation).mockResolvedValueOnce(' yellow ')
    mount()
    expect(screen.queryByRole('button', { name: 'Start voice conversation' })).toBeNull()
    const editor = screen.getByPlaceholderText('Message') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'a blue window' } })
    editor.setSelectionRange(2, 6)
    fireEvent.click(button('Dictate'))
    fireEvent.click(await screen.findByRole('button', { name: 'Finish dictation' }))
    await waitFor(() => expect(editor).toHaveValue('a yellow window'))
    expect(editor.selectionStart).toBe(8)
    expect(editor).toHaveFocus()
    expect(stopTrack).toHaveBeenCalledOnce()
    expect(transcribeDictation).toHaveBeenCalledWith(pcm, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(connect).not.toHaveBeenCalled()
    expect(getUserMedia).toHaveBeenCalledWith({ audio: expect.objectContaining({ channelCount: 1 }), video: false })
  })

  it('drops cancelled audio and rejects a late transcript after navigation', async () => {
    let resolve!: (value: string) => void
    vi.mocked(transcribeDictation).mockReturnValueOnce(new Promise(done => { resolve = done }))
    mount()
    fireEvent.click(button('Dictate'))
    await screen.findByText('Recording')
    fireEvent.keyDown(button('Cancel dictation'), { key: 'Escape' })
    expect(stopTrack).toHaveBeenCalledOnce()
    expect(transcribeDictation).not.toHaveBeenCalled()
    track.readyState = 'live'
    fireEvent.click(button('Dictate'))
    fireEvent.click(await screen.findByRole('button', { name: 'Finish dictation' }))
    await waitFor(() => expect(transcribeDictation).toHaveBeenCalledOnce())
    act(() => useAppStore.setState({ selectedSessionId: 'second' }))
    expect(vi.mocked(transcribeDictation).mock.calls[0][1].signal.aborted).toBe(true)
    await act(async () => resolve('late words'))
    expect(screen.getByPlaceholderText('Message')).toHaveValue('')
  })

  it('shows actionable permission errors and drops an unused permission grant', async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
    mount()
    fireEvent.click(button('Dictate'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Allow microphone access')
    let grant!: (value: unknown) => void
    getUserMedia.mockReturnValueOnce(new Promise(resolve => { grant = resolve }))
    fireEvent.click(button('Start voice conversation'))
    fireEvent.click(button('End voice conversation'))
    await act(async () => grant({ getTracks: () => [track] }))
    expect(stopTrack).toHaveBeenCalledOnce()
    expect(connect).not.toHaveBeenCalled()
  })

  it('routes native Codex SDP and captions only to the active chat and closes just the voice session', async () => {
    useAppStore.setState({ activeSessionIds: new Set(['first']) })
    mount()
    fireEvent.click(button('Start voice conversation'))
    await waitFor(() => expect(connect).toHaveBeenCalledOnce())
    expect(peer.createDataChannel).toHaveBeenCalledWith('oai-events')
    expect(connect).toHaveBeenCalledWith({ profileId: 'profile', profileGeneration: 2, serverIdentity: null },
      'first', expect.any(String), { type: 'start', sdp: 'local audio' })
    act(() => {
      emit({ type: 'answer', sdp: 'wrong' }, 'second')
      emit({ type: 'answer', sdp: 'stale' }, 'first', 'wrong')
      emit({ type: 'answer', sdp: 'remote audio' })
      peer.connectionState = 'connected'
      peer.onconnectionstatechange()
      useAppStore.setState({ activeSessionIds: new Set() })
    })
    expect(peer.setRemoteDescription).toHaveBeenCalledExactlyOnceWith({ type: 'answer', sdp: 'remote audio' })
    expect(screen.getByText('Listening')).toBeInTheDocument()
    fireEvent.click(button('Mute microphone'))
    expect(track.enabled).toBe(false)
    fireEvent.click(button('Unmute microphone'))
    expect(track.enabled).toBe(true)
    fireEvent.click(button('Show captions'))
    act(() => {
      const partial = { type: 'transcript', role: 'user', text: 'test', final: false, item_id: '01' } as const
      emit(partial)
      emit({ ...partial, text: 'ing' })
    })
    expect(screen.getByRole('log')).toHaveTextContent('testing')
    act(() => {
      emit({ type: 'transcript', item_id: '01', role: 'user', text: 'Testing.', final: true })
      emit({ type: 'transcript', item_id: '02', role: 'assistant', text: 'Hello.', final: true })
      peer.channel.onmessage({ data: JSON.stringify({ type: 'output_audio_buffer.started' }) })
    })
    expect(screen.getByText('Speaking')).toBeInTheDocument()
    fireEvent.click(button('Copy transcript'))
    expect(writeClipboard).toHaveBeenCalledWith('You\nTesting.\n\nCodex\nHello.')
    fireEvent.click(button('End voice conversation'))
    expect(stopTrack).toHaveBeenCalledOnce()
    expect(peer.close).toHaveBeenCalledOnce()
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(disconnect).toHaveBeenCalledExactlyOnceWith(...connect.mock.calls[0].slice(0, 3))
    expect(screen.queryByRole('log')).toBeNull()
  })

  it('aborts a connected peer as soon as the pane loses focus', async () => {
    render(<Composer sessionId="first" />)
    fireEvent.click(button('Start voice conversation'))
    await waitFor(() => expect(connect).toHaveBeenCalledOnce())
    act(() => useAppStore.setState({ selectedSessionId: 'second' }))
    expect(disconnect).toHaveBeenCalledOnce()
    expect(peer.close).toHaveBeenCalledOnce()
    expect(stopTrack).toHaveBeenCalledOnce()
    act(() => emit({ type: 'answer', sdp: 'closed' }))
    expect(peer.setRemoteDescription).not.toHaveBeenCalled()
  })

  it('reads Codex voices only on demand, saves to that account and leaves the offer unmodified', async () => {
    const user = userEvent.setup()
    window.agentsDock.voice.settings = vi.fn().mockResolvedValue({
      selected: 'alloy', voices: [{ id: 'alloy', name: 'Alloy' }, { id: 'ash', name: 'Ash' }]
    })
    window.agentsDock.voice.select = vi.fn().mockResolvedValue({ selected: 'ash', voices: [] })
    mount()
    expect(window.agentsDock.voice.settings).not.toHaveBeenCalled()
    await user.click(button('Choose voice'))
    expect(await screen.findByRole('menuitemradio', { name: 'Alloy' })).toBeChecked()
    expect(window.agentsDock.voice.settings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ profileId: 'profile' }), 'first')
    expect(window.agentsDock.voice.select).not.toHaveBeenCalled()
    await user.click(screen.getByRole('menuitemradio', { name: 'Ash' }))
    expect(window.agentsDock.voice.select).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ profileId: 'profile' }), 'first', 'ash')
    await user.click(button('Start voice conversation'))
    await waitFor(() => expect(connect).toHaveBeenCalledOnce())
    expect(connect.mock.calls[0][3]).toEqual({ type: 'start', sdp: 'local audio' })
  })

  it('stores Gemini Live voice per profile, negotiates events and renders provider captions', async () => {
    const user = userEvent.setup()
    const endpoint = { base_url: 'https://generativelanguage.googleapis.com', available: true, configured: true, model: null }
    useAppStore.setState({ sessions: [{ ...current, backend: 'gemini', provider_connection: 'custom', provider_connection_catalog: endpoint }] })
    let preference = 'Fola'
    window.agentsDock.preferences.getScoped = vi.fn().mockImplementation(async (_scope, key) => key === 'voice:gemini:default' ? preference : '')
    window.agentsDock.preferences.setScoped = vi.fn().mockImplementation(async (_scope, key, value) => {
      if (key === 'voice:gemini:default') preference = value
    })
    mount()
    await user.click(button('Choose voice'))
    expect(await screen.findByRole('menuitemradio', { name: 'Fola' })).toBeChecked()
    await user.click(screen.getByRole('menuitemradio', { name: 'Kore' }))
    expect(preference).toBe('Kore')
    await user.click(button('Start Gemini Live'))
    await waitFor(() => expect(connect).toHaveBeenCalledOnce())
    expect(connect.mock.calls[0][3]).toEqual({ type: 'start', sdp: 'local audio', voice: 'Kore' })
    expect(peer.createDataChannel).toHaveBeenCalledWith('events')
    act(() => {
      peer.connectionState = 'connected'
      peer.onconnectionstatechange()
      for (const suffix of ['start', 'delta', 'stop']) {
        peer.channel.onmessage({ data: JSON.stringify({
          event_type: 'output.transcript.' + suffix, source: 'assistant', transcript_id: 'gemini', text: 'Hello.'
        }) })
      }
    })
    fireEvent.click(button('Show captions'))
    expect(screen.getByRole('log')).toHaveTextContent('Gemini LiveHello.')
    fireEvent.click(button('End voice conversation'))
    expect(peer.channel.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ event_type: 'interaction.complete' }))
    expect(peer.channel.send).toHaveBeenCalledBefore(peer.close)
    expect(peer.channel.onmessage).toBeNull()
  })

  it('advertises live voice only on native Codex or an official Gemini API endpoint', () => {
    const gemini: Session = { ...current, backend: 'gemini', provider_connection: 'custom' }
    const endpoint = { base_url: 'https://generativelanguage.googleapis.com/v1beta', available: true, configured: true, model: null }
    expect(voiceProvider(current, null, null)).toBeNull()
    expect(voiceProvider({ ...current, codex_provider: 'custom' }, health, null)).toBeNull()
    expect(voiceProvider({ ...gemini, provider_connection_catalog: endpoint }, health, null)).toBe('gemini')
    for (const base_url of ['http://generativelanguage.googleapis.com', 'https://generativelanguage.googleapis.com.example.com', 'https://user@generativelanguage.googleapis.com']) {
      expect(voiceProvider({ ...gemini, provider_connection_catalog: { ...endpoint, base_url } }, health, null)).toBeNull()
    }
  })
})
