import AsyncStorage from '@react-native-async-storage/async-storage'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import type { Backend, Health, TurnDeliveryMode } from '../types'

function fingerprint(input: unknown): string {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(input))))
}

export function turnReceipt(origin: string, health: Health | null, backend: Backend, action: 'send' | 'queue' | 'send-now') {
  const capabilities = health?.capabilities
  if (capabilities?.codex_turn_steer_v1?.available !== true && capabilities?.claude_turn_followup_v1?.available !== true) return undefined
  const key = `agentsdock.react.turn-receipt.${fingerprint([origin, health?.server_identity, backend, action])}`
  return {
    async reserve(input: readonly unknown[], deliveryMode?: TurnDeliveryMode): Promise<{ id: string; deliveryMode?: TurnDeliveryMode }> {
      const digest = fingerprint(input)
      const saved = await AsyncStorage.getItem(key)
      if (saved) {
        const previous = JSON.parse(saved)
        if (previous?.digest === digest && typeof previous.id === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(previous.id)
          && (previous.deliveryMode === undefined || (action === 'send' && (
            (previous.deliveryMode === 'steer' && backend === 'codex') || (previous.deliveryMode === 'followup' && backend === 'claude')
          )))) {
          return { id: previous.id, deliveryMode: previous.deliveryMode }
        }
      }
      const id = globalThis.crypto?.randomUUID?.() ?? `mobile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
      await AsyncStorage.setItem(key, JSON.stringify({ digest, id, deliveryMode }))
      return { id, deliveryMode }
    },
    async complete(): Promise<void> {
      await AsyncStorage.removeItem(key)
    },
  }
}
