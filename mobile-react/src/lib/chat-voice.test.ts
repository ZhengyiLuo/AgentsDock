import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Health, Session } from '../types'
import { insertDictation, liveVoiceProfile, supportsDictation, voiceBinding } from './chat-voice'

const enabled = { ok: true, capabilities: { gemini_voice_v1: { available: true } } } as Health
const binding = { configured: true, available: true, base_url: 'https://generativelanguage.googleapis.com' }
const session: Session = { id: 'chat', title: 'Gemini', backend: 'gemini', provider_connection: 'custom', provider_connection_catalog: binding }

test('dictation respects a mid-message selection and uses the phone language', () => {
  assert.deepEqual(insertDictation('Hi old friend', { start: 3, end: 6 }, ' new '), { text: 'Hi new friend', caret: 6 })
  assert.deepEqual(insertDictation('Hello', { start: 5, end: 5 }, 'world'), { text: 'Hello world', caret: 11 })
  assert.equal(insertDictation('测试', { start: 1, end: 1 }, '一').text, '测一试')
  assert.equal(insertDictation('Leave this', { start: 0, end: 10 }, '   ').text, 'Leave this')
  assert.equal(supportsDictation('claude'), true)
  assert.equal(supportsDictation('gemini'), true)
  assert.equal(supportsDictation('codex'), true)
  assert.equal(supportsDictation('cursor'), true)
  assert.equal(supportsDictation('opencode'), true)
  assert.equal(supportsDictation(), false)
})

test('successive dictations use one word boundary after punctuation, even mid-draft', () => {
  const append = (draft: string, text: string) =>
    insertDictation(draft, { start: draft.length, end: draft.length }, text)
  for (const ending of ['.', '!', '?', ',', ':', ';', '…', '.”', ')', '5']) {
    const first = append('', 'Review' + ending)
    const next = append(first.text, '  Next step  ')
    assert.deepEqual(next, { text: first.text + ' Next step', caret: first.text.length + 10 })
  }
  assert.equal(append('Done. ', 'Next').text, 'Done. Next')
  assert.equal(append('Done.\n', 'Next').text, 'Done.\nNext')
  assert.equal(append('Done', ', thanks.').text, 'Done, thanks.')
  assert.equal(append('(', 'Next').text, '(Next')
  assert.equal(append('你好。', '再见').text, '你好。再见')
  const middle = insertDictation('Done.Next', { start: 5, end: 5 }, 'Check!')
  assert.deepEqual(middle, { text: 'Done. Check! Next', caret: 12 })
})

test('Codex calls follow native accounts and never activate for a custom endpoint or pending switch', () => {
  const codex: Session = { id: 'native', title: 'Codex', backend: 'codex' }
  const health = { ok: true, capabilities: { codex_voice_v1: { available: true, version: 1 } } }
  assert.equal(liveVoiceProfile(codex, health)?.channel, 'oai-events')
  assert.equal(liveVoiceProfile({ ...codex, provider_account_id: 'other' }, health)?.label, 'Codex')
  assert.equal(liveVoiceProfile(codex, enabled), null)
  assert.equal(liveVoiceProfile({ ...codex, codex_provider: 'custom' }, health), null)
  assert.equal(liveVoiceProfile({ ...codex, provider_connection: 'custom' }, health), null)
  assert.equal(liveVoiceProfile({ ...codex, codex_provider_control: { pending: true, requested_provider: 'default' } }, health), null)
  assert.equal(liveVoiceProfile({ ...codex, backend: 'claude' }, health), null)
})

test('live Gemini requires a verified official connection on this chat and server', () => {
  for (const suffix of ['', '/', '/v1', '/v1beta/', ':443/v1']) {
    const active = { ...session, provider_connection_catalog: { ...binding, base_url: binding.base_url + suffix } }
    assert.equal(liveVoiceProfile(active, enabled)?.channel, 'events')
  }
  for (const url of ['http://generativelanguage.googleapis.com', binding.base_url + '.invalid', binding.base_url + '/other', 'https://gateway.invalid']) {
    assert.equal(liveVoiceProfile({ ...session, provider_connection_catalog: { ...binding, base_url: url } }, enabled), null)
  }
  assert.equal(liveVoiceProfile(session, null), null)
  assert.equal(liveVoiceProfile({ ...session, provider_connection: 'default' }, enabled), null)
  assert.equal(liveVoiceProfile({ ...session, backend: 'claude' }, enabled), null)
  assert.equal(liveVoiceProfile({ ...session, provider_connection_catalog: { ...binding, configured: false } }, enabled), null)
})

test('an account missing its catalog cannot inherit global voice settings', () => {
  const named = { ...session, provider_account_id: 'account', provider_connection_catalog: undefined }
  const catalog = { backends: { gemini: { models: [], efforts: [], custom_provider: binding } } }
  assert.equal(liveVoiceProfile(named, enabled, catalog), null)
  assert.equal(liveVoiceProfile(named, enabled, { ...catalog, account_catalogs: { account: catalog } })?.label, 'Gemini Live')
  assert.notDeepEqual(voiceBinding(session), voiceBinding(named))
})
