import assert from 'node:assert/strict'
import { test } from 'node:test'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { GEMINI_VOICES, geminiVoiceKey, readGeminiVoice, saveGeminiVoice } from './gemini-voice'

test('Gemini Live defaults to Fola and persists only the desktop voice choices', async () => {
  const key = geminiVoiceKey('profile-a', {})
  assert.deepEqual(GEMINI_VOICES, ['Fola', 'Kore', 'Puck', 'Aoede', 'Charon', 'Fenrir', 'Leda', 'Orus', 'Zephyr'])
  assert.equal(await readGeminiVoice(key), 'Fola')
  for (const voice of GEMINI_VOICES) {
    await saveGeminiVoice(key, voice)
    assert.equal(await readGeminiVoice(key), voice)
  }
  await assert.rejects(saveGeminiVoice(key, 'Unknown'))
  assert.equal(await readGeminiVoice(key), 'Zephyr')
  await AsyncStorage.setItem(key, 'not-a-voice')
  assert.equal(await readGeminiVoice(key), 'Fola')
})

test('named accounts share a voice across their chats and stay separate from other accounts and profiles', async () => {
  const session = { provider_account_id: 'account-a' }
  const key = geminiVoiceKey('profile-b', session)
  assert.match(key, /^agentsdock\.react\.gemini-voice\.[a-f0-9]{64}$/)
  await saveGeminiVoice(key, 'Orus')
  const changed = { ...session, provider_connection_catalog: { configured: true, available: true, credential_id: 'rotated' } }
  assert.equal(await readGeminiVoice(geminiVoiceKey('profile-b', changed)), 'Orus')
  assert.equal(await readGeminiVoice(geminiVoiceKey('profile-c', session)), 'Fola')
  assert.equal(await readGeminiVoice(geminiVoiceKey('profile-b', { provider_account_id: 'account-b' })), 'Fola')
  assert.equal(await readGeminiVoice(geminiVoiceKey('profile-b', {})), 'Fola')
})

test('an unnamed connection uses the session credential before the account catalog fallback', () => {
  const catalog = { configured: true, available: true, credential_id: 'credential-1' }
  const runtime = { backends: { gemini: { models: [], efforts: [], custom_provider: catalog } } }
  const key = geminiVoiceKey('profile', {}, runtime)
  assert.equal(key, geminiVoiceKey('profile', { provider_connection_catalog: catalog }))
  assert.doesNotMatch(key, /credential-1|profile/)
  const changed = { provider_connection_catalog: { ...catalog, credential_id: 'credential-2' } }
  assert.notEqual(key, geminiVoiceKey('profile', changed, runtime))
  assert.notEqual(key, geminiVoiceKey('profile', { provider_account_id: 'credential-1' }))
})

test('unavailable storage falls back for calls but reports a failed save to the picker', async t => {
  const key = geminiVoiceKey('profile-d', {})
  t.mock.method(AsyncStorage, 'getItem', async () => { throw new Error('read failed') })
  t.mock.method(AsyncStorage, 'setItem', async () => { throw new Error('write failed') })
  assert.equal(await readGeminiVoice(key), 'Fola')
  await assert.rejects(saveGeminiVoice(key, 'Kore'), /write failed/)
})
