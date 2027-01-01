import { useEffect, useState } from 'react'
import type { RuntimeCatalog } from '@shared/types'
import { useAppStore } from '../store/app-store'

const pending = new Map<string, Promise<RuntimeCatalog>>()

/** A named chat must never display the server default account's models while loading. */
export function useAccountCatalog(id?: string | null) {
  const profileId = useAppStore(state => state.activeProfileId)
  const generation = useAppStore(state => state.profileGeneration)
  const connected = useAppStore(state => state.connected)
  const catalog = useAppStore(state => state.runtimeCatalog)
  const [result, setResult] = useState<{ key: string; value: RuntimeCatalog | null } | null>(null)
  const key = JSON.stringify([profileId, generation, id])
  useEffect(() => {
    if (!id || !connected || !profileId || !window.agentsDock.namedProviderAccounts) return
    let current = true
    setResult(null)
    let request = pending.get(key)
    if (!request) {
      request = window.agentsDock.namedProviderAccounts.catalog({ profileId, profileGeneration: generation }, id)
      pending.set(key, request)
      void request.finally(() => { if (pending.get(key) === request) pending.delete(key) }).catch(() => {})
    }
    void request.then(value => { if (current) setResult({ key, value: { ...value, provider_account_id: id } }) })
      .catch(() => { if (current) setResult({ key, value: null }) })
    return () => { current = false }
  }, [key, id, profileId, generation, connected, catalog])
  return !id ? catalog : connected && result?.key === key ? result.value : null
}
