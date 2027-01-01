import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { AgentServerClient, AgentServerClientDisposedError, AgentServerClientUnvalidatedError } from './AgentServerClient'
import { liveVoiceProfile, type Caption } from '../lib/chat-voice'
import { startVoiceCall, type CallUpdate } from './voice-call'
import type { VoiceSocket } from './voice-socket'
import { voiceStartup, type VoiceTiming } from '../lib/voice-timing'

const token = 'fixture-🎙/录音'
const profile = liveVoiceProfile({
  backend: 'gemini', provider_connection: 'custom', provider_account_id: 'test-account',
  provider_connection_catalog: { configured: true, available: true, base_url: 'https://generativelanguage.googleapis.com/v1beta' },
}, { ok: true, capabilities: { gemini_voice_v1: { available: true, version: 1 } } })!

class Socket implements VoiceSocket {
  protocol = 'agentsdock.voice.v1'
  readyState = 0
  connectedCalls = 0
  callConnected() { this.connectedCalls++ }
  sent: unknown[] = []
  onopen?: () => void
  onerror?: () => void
  onclose?: () => void
  onmessage?: (event: { data: string }) => void
  unregister?: () => void
  constructor(public url: string, public protocols: string[]) {}
  onClosed(callback: () => void) { this.unregister = callback }
  open() { this.readyState = 1; this.onopen?.() }
  acknowledge = true
  send(data: string) {
    const packet = JSON.parse(data)
    this.sent.push(packet)
    if (this.acknowledge && packet.type === 'stop') this.receive({ type: 'closed' })
  }
  receive(packet: unknown) { this.onmessage?.({ data: JSON.stringify(packet) }) }
  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.unregister?.()
    this.onclose?.()
  }
}

function transport(t: TestContext) {
  const sockets: Socket[] = []
  const open = (url: string, protocols: string[]) => {
    const socket = new Socket(url, protocols)
    sockets.push(socket)
    return socket
  }
  const client = new AgentServerClient('https://example.invalid', token, { requireValidation: true })
  t.after(() => client.dispose())
  return { client, sockets, voiceSocket: (id: string) => client.voiceSocket(id, open) }
}

test('the validated client scopes voice to its lifetime and sends UTF-8 credentials only as a subprotocol', t => {
  const { client, sockets, voiceSocket } = transport(t)
  assert.throws(() => voiceSocket('one'), AgentServerClientUnvalidatedError)
  assert.equal(sockets.length, 0)
  client.markValidated()
  const lifetime = client.lifetimeSignal
  voiceSocket('room/one ?')
  assert.equal(sockets[0].url, 'wss://example.invalid/api/sessions/room%2Fone%20%3F/voice/ws')
  assert.deepEqual(sockets[0].protocols, ['agentsdock.voice.v1', 'agentsdock-token.' + Buffer.from(token).toString('base64url')])
  client.revokeValidation()
  assert.ok(lifetime.aborted)
  assert.equal(sockets[0].readyState, 3)
  assert.throws(() => voiceSocket('two'), AgentServerClientUnvalidatedError)
  client.configure('http://example.invalid:7852', '')
  client.markValidated()
  assert.throws(() => voiceSocket('two'), /authenticated connection/)
  assert.equal(sockets.length, 1)
  client.configure('http://example.invalid:7852', 'next')
  client.markValidated()
  voiceSocket('two')
  assert.equal(sockets[1].url, 'ws://example.invalid:7852/api/sessions/two/voice/ws')
  assert.deepEqual(sockets[1].protocols, ['agentsdock.voice.v1', 'agentsdock-token.bmV4dA'])
  client.disposeForNavigation()
  assert.equal(sockets[1].readyState, 3)
  assert.throws(() => voiceSocket('three'), AgentServerClientDisposedError)
})

async function fixture(t: TestContext, permission: () => Promise<void> = async () => {}, voice = profile, timing?: ReturnType<typeof voiceStartup>) {
  const { client, sockets, voiceSocket } = transport(t)
  client.markValidated()
  let current = true
  const updates: CallUpdate[] = []
  const requests: unknown[] = []
  const track = Object.assign(new EventTarget(), {
    enabled: true, stops: 0, stop() { this.stops++ },
  })
  const media = {
    getTracks: () => [track], getAudioTracks: () => [track], releases: 0,
    release() { this.releases++ },
  }
  const channel = {
    readyState: 'connecting', sent: [] as string[],
    send(data: string) { this.sent.push(data) },
    label: '', closes: 0, close() { this.closes++; this.onclose?.() },
    onclose: undefined as undefined | (() => void),
    onmessage: undefined as undefined | ((event: { data: string }) => void),
    receive(packet: unknown) { this.onmessage?.({ data: JSON.stringify(packet) }) },
  }
  const peer = {
    getReceivers: () => [],
    connectionState: 'new', iceGatheringState: 'gathering', closes: 0,
    remote: [] as unknown[], localDescription: undefined as undefined | { sdp: string },
    onconnectionstatechange: undefined as undefined | (() => void),
    onicegatheringstatechange: undefined as undefined | (() => void),
    addTrack(audio: unknown, stream: unknown) { assert.equal(audio, track); assert.equal(stream, media) },
    createDataChannel(label: string) { channel.label = label; return channel },
    async createOffer() { return { type: 'offer', sdp: 'offer' } },
    async setLocalDescription(offer: { sdp: string }) { this.localDescription = offer },
    async setRemoteDescription(answer: unknown) { this.remote.push(answer) },
    close() { this.closes++ },
  }
  const loadRTC = async () => ({
    mediaDevices: { async getUserMedia(request: unknown) { requests.push(request); await permission(); return media } },
    RTCPeerConnection: function () { return peer },
  } as unknown as typeof import('react-native-webrtc'))
  const call = startVoiceCall({ voiceLifetimeSignal: client.voiceLifetimeSignal, voiceSocket }, 'voice-chat', voice, () => current, event => updates.push(event), loadRTC, timing)
  t.after(() => call.end())
  await flush()
  assert.deepEqual(requests, [{ audio: true, video: false }])
  async function offer() {
    const socket = sockets[0]
    socket.open()
    await flush()
    assert.deepEqual(socket.sent, [])
    peer.localDescription = { sdp: 'offer with candidates' }
    peer.iceGatheringState = 'complete'
    peer.onicegatheringstatechange?.()
    peer.onicegatheringstatechange?.()
    assert.deepEqual(socket.sent, [{ type: 'start', sdp: 'offer with candidates' }])
    return socket
  }
  function released() {
    assert.equal(track.stops, 1)
    assert.equal(media.releases, 1)
    assert.equal(channel.closes, 1)
    assert.equal(peer.closes, 1)
    assert.equal(sockets[0].readyState, 3)
  }
  return { client, sockets, updates, track, media, peer, channel, call, offer, released, changeAccount: () => { current = false } }
}

test('startup timing counts parallel work once and announces audio only on the first connection', async t => {
  let ms = 0
  const reports: VoiceTiming[] = []
  const clock = voiceStartup(event => reports.push(event), () => ms)
  ms = 15
  const { peer, sockets, call, updates } = await fixture(t, async () => { ms += 50 }, profile, clock)
  ms += 40
  sockets[0].open()
  assert.equal(reports.at(-1)?.waiting, 'offer')
  ms += 60
  peer.iceGatheringState = 'complete'
  peer.onicegatheringstatechange?.()
  assert.equal(reports.at(-1)?.waiting, 'answer')
  ms += 820
  sockets[0].receive({ type: 'answer', sdp: 'remote' })
  assert.equal(reports.at(-1)?.waiting, 'media')
  ms += 70
  peer.connectionState = 'connected'
  peer.onconnectionstatechange?.()
  const last = reports.at(-1)
  assert.deepEqual(last, {
    total: 1055, slowest: 'answer', waiting: undefined,
    durations: { setup: 15, microphone: 50, server: 40, offer: 100, answer: 820, media: 70 },
  })
  ms += 9000
  peer.onconnectionstatechange?.()
  assert.equal(sockets[0].connectedCalls, 1)
  assert.deepEqual(updates, [{ state: 'connected' }])
  call.end()
  assert.equal(reports.at(-1), last)
})

test('failed connection retains the measured wait without sounding the connected cue', async t => {
  let ms = 0
  const reports: VoiceTiming[] = []
  const { offer } = await fixture(t, undefined, profile, voiceStartup(r => reports.push(r), () => ms))
  const socket = await offer()
  ms += 4800
  socket.onerror?.()
  assert.equal(socket.connectedCalls, 0)
  assert.equal(reports.at(-1)?.slowest, 'answer')
  assert.equal(reports.at(-1)?.durations.answer, 4800)
  assert.equal(reports.at(-1)?.waiting, undefined)
})

test('ICE gathering overlaps signaling without sending before the socket is authenticated', async t => {
  const { sockets, peer } = await fixture(t)
  const socket = sockets[0]
  assert.equal(peer.localDescription?.sdp, 'offer')
  peer.localDescription = { sdp: 'gathered' }
  peer.iceGatheringState = 'complete'
  peer.onicegatheringstatechange?.()
  assert.deepEqual(socket.sent, [])
  socket.open()
  peer.onicegatheringstatechange?.()
  assert.deepEqual(socket.sent, [{ type: 'start', sdp: 'gathered' }])
})

test('a 1s signaling handshake overlaps the 1.5s ICE fallback instead of adding to it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { sockets } = await fixture(t)
  const socket = sockets[0]
  t.mock.timers.tick(1000)
  socket.open()
  await flush()
  t.mock.timers.tick(499)
  assert.deepEqual(socket.sent, [])
  t.mock.timers.tick(1)
  assert.deepEqual(socket.sent, [{ type: 'start', sdp: 'offer' }])
})

test('Gemini includes the chosen voice once in the initial offer', async t => {
  const { peer, sockets } = await fixture(t, undefined, { ...profile, voice: 'Kore' })
  const socket = sockets[0]
  socket.open()
  peer.iceGatheringState = 'complete'
  peer.onicegatheringstatechange?.()
  peer.onicegatheringstatechange?.()
  assert.deepEqual(socket.sent, [{ type: 'start', sdp: 'offer', voice: 'Kore' }])
})

test('unrecognized preferences and Codex calls omit the optional voice field', async t => {
  const codex = liveVoiceProfile({ backend: 'codex' },
    { ok: true, capabilities: { codex_voice_v1: { available: true } } })!
  for (const option of [{ ...profile, voice: 'Unknown' }, { ...codex, voice: 'Kore' }]) {
    const { offer, call } = await fixture(t, undefined, option)
    const socket = await offer()
    assert.equal('voice' in (socket.sent[0] as object), false)
    call.end()
  }
})

test('a premature or late connection event cannot start system call controls', async t => {
  const { peer, offer, call, updates } = await fixture(t)
  const socket = await offer()
  peer.connectionState = 'connected'
  peer.onconnectionstatechange?.()
  assert.equal(socket.connectedCalls, 0)
  assert.deepEqual(updates, [])
  socket.receive({ type: 'answer', sdp: 'answer' })
  await flush()
  call.end()
  peer.onconnectionstatechange?.()
  assert.equal(socket.connectedCalls, 0)
  assert.deepEqual(updates.map(event => event.state), ['ended'])
})

test('Codex joins the selected chat, consumes each caption once and releases the mic on disconnect', async t => {
  const voice = liveVoiceProfile({ backend: 'codex', provider_account_id: 'research' },
    { ok: true, capabilities: { codex_voice_v1: { available: true, version: 1 } } })!
  const { channel, offer, updates, released, call } = await fixture(t, undefined, voice)
  const socket = await offer()
  assert.equal(channel.label, 'oai-events')
  socket.receive({ type: 'answer', sdp: 'accepted' })
  channel.receive({ type: 'response.output_audio_transcript.delta', delta: 'ignored' })
  socket.receive({ type: 'transcript', role: 'system', item_id: 'a', text: 'ignored', final: true })
  assert.equal(updates.length, 0)
  const line = { type: 'transcript', role: 'assistant', item_id: 'a' }
  socket.receive({ ...line, role: 'user', item_id: 'u', text: 'Hi', final: true })
  socket.receive({ ...line, text: 'Hey', final: false })
  socket.receive({ ...line, text: 'Hey there!', final: true })
  socket.receive({ ...line, text: 'late', final: false })
  assert.deepEqual(updates.at(-1), { state: 'captions', captions: [
    { id: 'u', role: 'user', text: 'Hi', preview: '', final: true },
    { id: 'a', role: 'assistant', text: 'Hey there!', preview: '', final: true },
  ] })
  call.end()
  released()
  assert.deepEqual(socket.sent.slice(1), [{ type: 'stop' }])
})

test('Gemini negotiates audio only, applies the answer, toggles the mic and sends one stop', async t => {
  const { call, peer, channel, track, updates, offer, released } = await fixture(t)
  const socket = await offer()
  assert.equal(channel.label, 'events')
  socket.receive({ type: 'answer', sdp: 'accepted' })
  await flush()
  assert.deepEqual(peer.remote, [{ type: 'answer', sdp: 'accepted' }])
  assert.equal(socket.connectedCalls, 0)
  peer.connectionState = 'connected'
  peer.onconnectionstatechange?.()
  assert.equal(socket.connectedCalls, 1)
  assert.deepEqual(updates, [{ state: 'connected' }])
  call.mute(true)
  assert.equal(track.enabled, false)
  call.mute(false)
  assert.equal(track.enabled, true)
  call.end()
  call.end()
  socket.onerror?.()
  released()
  assert.deepEqual(socket.sent.slice(1), [{ type: 'stop' }])
  assert.deepEqual(updates.map(event => event.state), ['connected', 'ended'])
})

test('overlapping Gemini transcripts replace interim text by ID and keep finalized text stable', async t => {
  const { channel, updates, offer } = await fixture(t)
  const socket = await offer()
  socket.receive({ type: 'answer', sdp: 'accepted' })
  const captions = (): Caption[] => {
    const event = updates.at(-1)
    assert.ok(event?.state === 'captions')
    return event.captions
  }
  const send = (transcript_id: string, phase: string, extra = {}) =>
    channel.receive({ event_type: 'output.transcript.' + phase, transcript_id, ...extra })
  send('u', 'start', { source: 'user' })
  send('a', 'start', { source: 'model' })
  send('u', 'delta', { transcription_type: 'interim', text: 'sea' })
  send('a', 'delta', { text: 'Good ' })
  send('u', 'delta', { transcription_type: 'interim', text: 'see you' })
  assert.deepEqual(captions().map(c => [c.role, c.text, c.preview]), [['user', '', 'see you'], ['assistant', 'Good ', '']])
  send('a', 'delta', { text: 'bye' })
  send('u', 'delta', { text: 'See you.' })
  send('a', 'stop')
  send('u', 'stop')
  send('u', 'delta', { text: 'late duplicate' })
  assert.deepEqual(captions(), [
    { id: 'u', role: 'user', text: 'See you.', preview: '', final: true },
    { id: 'a', role: 'assistant', text: 'Good bye', preview: '', final: true },
  ])
  assert.equal(socket.sent.length, 1)
})

test('Gemini sends final lines in start order before hanging up and never sends tentative text or duplicates', async t => {
  const { channel, offer, call } = await fixture(t)
  const socket = await offer()
  socket.receive({ type: 'answer', sdp: 'accepted', transcript_history: true })
  const send = (transcript_id: string, phase: string, extra = {}) =>
    channel.receive({ event_type: 'output.transcript.' + phase, transcript_id, ...extra })
  send('u', 'start', { source: 'user' })
  send('u', 'delta', { text: 'tentative', transcription_type: 'interim' })
  send('a', 'start', { source: 'model' })
  send('a', 'delta', { text: 'Hello.' })
  send('a', 'stop')
  assert.equal(socket.sent.length, 1)
  send('u', 'delta', { text: 'Hi' })
  send('u', 'delta', { text: '!' })
  send('u', 'stop')
  send('u', 'stop')
  send('a', 'start', { source: 'model' })
  send('a', 'delta', { text: 'duplicate' })
  send('a', 'stop')
  send('open', 'start', { source: 'user' })
  send('open', 'delta', { text: 'maybe', transcription_type: 'interim' })
  send('last', 'start', { source: 'model' })
  send('last', 'delta', { text: 'Bye.' })
  send('last', 'stop')
  assert.equal(socket.sent.length, 3)
  call.end()
  assert.deepEqual(socket.sent.slice(1), [
    { type: 'transcript', item_id: 'u', role: 'user', text: 'Hi!', final: true },
    { type: 'transcript', item_id: 'a', role: 'assistant', text: 'Hello.', final: true },
    { type: 'transcript', item_id: 'last', role: 'assistant', text: 'Bye.', final: true },
    { type: 'stop' },
  ])
})

test('Gemini forwards full Unicode transcripts beyond the display buffer within the native frame budget', async t => {
  const { channel, offer, changeAccount } = await fixture(t)
  const socket = await offer()
  socket.receive({ type: 'answer', sdp: 'accepted', transcript_history: true })
  const send = (transcript_id: string, text: string) => {
    for (const phase of ['start', 'delta', 'stop']) {
      channel.receive({ event_type: 'output.transcript.' + phase, transcript_id, text, source: 'model' })
    }
  }
  const text = 'Hi 🎙 \n学习'.repeat(7000)
  send('a', text)
  changeAccount()
  send('b', 'stale')
  const lines = socket.sent.slice(1) as { item_id: string; text: string }[]
  assert.ok(lines.length > 1)
  assert.equal(new Set(lines.map(line => line.item_id)).size, lines.length)
  for (const line of lines) {
    assert.ok(Buffer.byteLength(JSON.stringify(line)) <= 65536)
    assert.equal(Buffer.from(line.text).toString(), line.text)
  }
  assert.equal(lines.map(line => line.text).join(''), text)
})

test('HTTP revalidation stops ordinary reads but keeps the active call until actual revocation', async t => {
  const { client, sockets, offer, updates, released } = await fixture(t)
  const socket = await offer()
  const reads = client.lifetimeSignal
  const call = client.voiceLifetimeSignal
  client.beginRevalidation()
  assert.ok(reads.aborted)
  assert.equal(client.isValidated, false)
  assert.equal(call.aborted, false)
  assert.throws(() => client.voiceSocket('another'), AgentServerClientUnvalidatedError)
  assert.equal(socket.readyState, 1)
  assert.equal(sockets.length, 1)
  client.markValidated()
  assert.equal(client.voiceLifetimeSignal, call)
  assert.deepEqual(updates, [])
  client.beginRevalidation()
  client.revokeValidation()
  assert.ok(call.aborted)
  released()
})

test('revoking server validation ends the call and ignores late signaling on the retired socket', async t => {
  const { client, updates, channel, peer, offer, released } = await fixture(t)
  const socket = await offer()
  client.revokeValidation()
  released()
  client.markValidated()
  socket.receive({ type: 'answer', sdp: 'late' })
  channel.receive({ event_type: 'output.transcript.start', transcript_id: 'late' })
  assert.deepEqual(peer.remote, [])
  assert.deepEqual(updates.map(event => event.state), ['ended'])
})

test('switching accounts rejects old captions and signaling even before the old call is torn down', async t => {
  const { changeAccount, channel, updates, offer, peer, call, released } = await fixture(t)
  const socket = await offer()
  changeAccount()
  socket.receive({ type: 'answer', sdp: 'retired' })
  channel.receive({ event_type: 'output.transcript.start', transcript_id: 'stale', source: 'user' })
  call.end()
  assert.deepEqual(updates, [])
  assert.deepEqual(peer.remote, [])
  released()
})

test('provider close is a normal end, and a second terminal event is ignored', async t => {
  const { updates, offer, released } = await fixture(t)
  const socket = await offer()
  socket.receive({ type: 'closed' })
  socket.onerror?.()
  assert.deepEqual(updates, [{ state: 'ended', error: undefined }])
  released()
})

test('a late permission grant after switching accounts never starts signaling or leaves the mic live', async t => {
  const permission = Promise.withResolvers<void>()
  const { changeAccount, sockets, updates, track, media, call } = await fixture(t, () => permission.promise)
  changeAccount()
  call.end()
  permission.resolve()
  await flush()
  assert.equal(sockets.length, 0)
  assert.equal(track.stops, 1)
  assert.equal(media.releases, 1)
  assert.deepEqual(updates, [])
})

for (const name of ['SecurityError', 'NotAllowedError', 'NotReadableError']) {
  test(`microphone ${name} is classified without opening a socket`, async t => {
    const { sockets, updates } = await fixture(t, async () => { throw Object.assign(new Error('device detail'), { name }) })
    assert.deepEqual(sockets, [])
    assert.deepEqual(updates, [{ state: 'ended', error: name === 'NotReadableError' ? 'connection' : 'permission' }])
  })
}

for (const failure of ['protocol', 'premature answer', 'repeated answer', 'malformed packet', 'signaling error', 'provider error', 'track ended']) {
  test(`${failure} releases audio once and reports a bounded error`, async t => {
    const { sockets, updates, channel, track, offer, released } = await fixture(t)
    const socket = sockets[0]
    if (failure === 'protocol') { socket.protocol = 'other'; socket.open() }
    if (failure === 'premature answer') socket.receive({ type: 'answer', sdp: 'premature' })
    if (failure === 'repeated answer') {
      await offer()
      socket.receive({ type: 'answer', sdp: 'first' })
      socket.receive({ type: 'answer', sdp: 'duplicate' })
    }
    if (failure === 'malformed packet') socket.onmessage?.({ data: '{' })
    if (failure === 'signaling error') { await offer(); socket.onerror?.() }
    if (failure === 'provider error') channel.receive({ event_type: 'error', message: 'sensitive provider diagnostic' })
    if (failure === 'track ended') track.dispatchEvent(new Event('ended'))
    await flush()
    assert.deepEqual(updates, [{ state: 'ended', error: 'connection' }])
    released()
  })
}

test('ending a Gemini call releases the mic and drains its completion event', async t => {
  const { channel, call, peer, track, offer } = await fixture(t)
  const socket = await offer()
  socket.acknowledge = false
  channel.readyState = 'open'
  call.end()
  assert.equal(track.stops, 1)
  assert.deepEqual(channel.sent.map(value => JSON.parse(value)), [{ event_type: 'interaction.complete' }])
  assert.equal(peer.closes, 0)
  channel.receive({ event_type: 'interaction.completed' })
  assert.equal(peer.closes, 1)
  assert.equal(channel.closes, 1)
  assert.equal(socket.readyState, 1)
  socket.receive({ type: 'closed' })
  assert.equal(socket.readyState, 3)
})

test('provider completion ends an active interaction without sending it twice', async t => {
  const { channel, offer, released } = await fixture(t)
  await offer()
  channel.readyState = 'open'
  channel.receive({ event_type: 'interaction.completed' })
  released()
  assert.equal(channel.sent.length, 0)
})
