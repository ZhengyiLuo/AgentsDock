import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openVoiceSocket, type SocketModule } from './voice-socket'

const protocols = ['agentsdock.voice.v1', 'agentsdock-token.Zml4dHVyZQ']
for (const protocol of [protocols[0], '', 'unrelated']) {
  test('native voice signaling checks negotiated protocol ' + JSON.stringify(protocol), async () => {
    const actions: string[] = []
    let id = ''
    let notify!: Parameters<SocketModule['addListener']>[1]
    const socket = openVoiceSocket('wss://server/api/sessions/example/voice/ws', protocols, {
      async open(owner, _, offered) { id = owner; assert.deepEqual(offered, protocols) },
      async callConnected(owner) { assert.equal(owner, id); actions.push('cue'); throw new Error('audio unavailable') },
      async setMuted(owner, muted) { assert.equal(owner, id); actions.push(muted ? 'muted' : 'unmuted') },
      async send(owner, text) { assert.equal(owner, id); actions.push(text) },
      async close(owner) { assert.equal(owner, id); actions.push('closed') },
      addListener(_, callback) { notify = callback; return { remove() { actions.push('released') } } },
    })
    socket.onopen = () => actions.push('open')
    socket.onmessage = event => actions.push(event.data)
    socket.onerror = () => actions.push('error')
    socket.onClosed(() => actions.push('unregistered'))
    socket.onEndRequested = () => actions.push('end')
    notify({ id: 'other', state: 'open', protocol })
    socket.callConnected?.()
    socket.setMuted?.(true)
    assert.deepEqual(actions, [])
    notify({ id, state: 'open', protocol })
    if (protocol === protocols[0]) {
      socket.send('start')
      notify({ id, state: 'message', data: 'answer' })
      assert.deepEqual(actions, ['open', 'start', 'answer'])
      socket.callConnected?.()
      socket.callConnected?.()
      socket.setMuted?.(true)
      notify({ id: 'other', state: 'endRequested' })
      socket.setMuted?.(false)
      notify({ id, state: 'endRequested' })
      socket.send('stop')
      socket.close()
      assert.deepEqual(actions, ['open', 'start', 'answer', 'cue', 'muted', 'unmuted', 'end', 'stop', 'released', 'unregistered', 'closed'])
    } else assert.deepEqual(actions, ['released', 'unregistered', 'closed', 'error'])
    socket.close()
    const closed = [...actions]
    socket.callConnected?.()
    notify({ id, state: 'endRequested' })
    socket.setMuted?.(true)
    assert.deepEqual(actions, closed)
    notify({ id, state: 'message', data: 'stale' })
    assert.equal(socket.readyState, 3)
    assert.equal(actions.filter(tag => tag === 'closed').length, 1)
    assert.ok(!actions.includes('stale'))
  })
}
