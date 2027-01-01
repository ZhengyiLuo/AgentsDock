import AsyncStorage from '@react-native-async-storage/async-storage'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { RuntimeCatalog, Session } from '../types'

// Same options and default as the desktop Gemini Live picker.
export const GEMINI_VOICES = ['Fola', 'Kore', 'Puck', 'Aoede', 'Charon', 'Fenrir', 'Leda', 'Orus', 'Zephyr'] as const

export function isGeminiVoice(voice: unknown): voice is typeof GEMINI_VOICES[number] {
  return GEMINI_VOICES.some(option => option === voice)
}

export function geminiVoiceKey(
  profileId: string,
  session: Pick<Session, 'provider_account_id' | 'provider_connection_catalog'>,
  runtime?: RuntimeCatalog | null,
): string {
  // Named accounts keep their choice across credential refreshes. The default
  // connection has no account ID, so separate its configured credentials.
  const account = session.provider_account_id || null
  const credential = account ? null : session.provider_connection_catalog?.credential_id
    ?? runtime?.backends.gemini?.custom_provider?.credential_id ?? null
  const scope = JSON.stringify([profileId, account, credential])
  return 'agentsdock.react.gemini-voice.' + bytesToHex(sha256(utf8ToBytes(scope)))
}

export async function readGeminiVoice(key: string): Promise<string> {
  const stored = await AsyncStorage.getItem(key).catch(() => null)
  return isGeminiVoice(stored) ? stored : GEMINI_VOICES[0]
}

export async function saveGeminiVoice(key: string, voice: string): Promise<void> {
  if (!isGeminiVoice(voice)) throw new Error('Select a Gemini Live voice.')
  await AsyncStorage.setItem(key, voice)
}
