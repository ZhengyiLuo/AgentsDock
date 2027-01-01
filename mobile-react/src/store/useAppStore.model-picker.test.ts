import assert from 'node:assert/strict'
import test from 'node:test'
import { createStoredServerProfile } from '../lib/server-profiles'
import type { CustomProviderCatalog, Session, TimelinePage } from '../types'
import { client, useAppStore } from './useAppStore'

test('the picker reads the bound custom model inventory and keeps it across summary refreshes', async () => {
  const profile = createStoredServerProfile({ serverURL: 'https://fixture.invalid', serverIdentity: 'fixture' }, 'uninitialized')
  const original = { health: client.health, sessions: client.sessions, page: client.sessionPage, runtime: client.runtimeCatalog }
  const summary: CustomProviderCatalog = { configured: true, available: true, base_url: 'https://fixture.invalid/v1', credential_id: 'revision-1' }
  const full = { ...summary, models: [{ value: 'bound-model', label: 'Bound model' }] }
  let row: Session = { id: 'started', title: 'Existing Codex chat', backend: 'codex', codex_provider: 'custom', backend_locked: true, codex_provider_catalog: summary }
  let finish!: (page: TimelinePage) => void
  const page = () => ({ session: { ...row, codex_provider_catalog: full }, events: [], queued_turns: [], has_more: false })
  client.health = async () => ({ ok: true, server_identity: 'fixture', api_contract_version: 9 })
  client.sessions = async () => [row]
  client.sessionPage = async () => page()
  let nativeReads = 0
  client.runtimeCatalog = async () => { nativeReads++; throw new Error('Model catalog unavailable') }
  client.markValidated()
  useAppStore.setState({
    connected: true, initialized: true, profileGeneration: 0, activeProfileId: profile.id,
    profiles: [{ ...profile, cachedUnreadCount: 0, connectionState: 'online' }], sessions: [row], selectedSessionId: row.id,
  })
  const models = () => useAppStore.getState().sessions[0]?.codex_provider_catalog?.models
  try {
    assert.equal(await useAppStore.getState().refreshSessionModels(row.id, 0), true)
    assert.deepEqual(models(), full.models)
    assert.equal(nativeReads, 0)
    useAppStore.setState({ selectedSessionId: null })
    await useAppStore.getState().refreshSessions()
    assert.deepEqual(models(), full.models, 'summary intentionally omits the model list')
    useAppStore.setState({ selectedSessionId: row.id })
    client.sessionPage = () => new Promise(resolve => { finish = resolve })
    const pending = useAppStore.getState().refreshSessionModels(row.id, 0, true)
    const oldPage = page()
    row = { ...row, codex_provider_catalog: { ...summary, credential_id: 'revision-2' } }
    useAppStore.setState({ sessions: [row] })
    finish(oldPage)
    assert.equal(await pending, false)
    assert.equal(models(), undefined, 'stale request cannot populate a different binding at the same URL')
    row = { ...row, codex_provider: 'default', codex_provider_catalog: undefined }
    useAppStore.setState({ sessions: [row] })
    assert.equal(await useAppStore.getState().refreshSessionModels(row.id, 0), false)
    assert.match(useAppStore.getState().runtimeCatalogError ?? '', /Model catalog unavailable/)
    const catalog = { backends: { codex: { models: [{ value: 'native', label: 'Native' }], efforts: [] } } }
    client.runtimeCatalog = async force => { assert.equal(force, true); return catalog }
    assert.equal(await useAppStore.getState().refreshSessionModels(row.id, 0, true), true)
    assert.deepEqual(useAppStore.getState().runtime, catalog)
    assert.equal(useAppStore.getState().runtimeCatalogError, null)
    assert.equal(useAppStore.getState().runtimeCatalogLoading, false)
    const account = { id: 'a'.repeat(32), name: 'Work', backend: 'codex' as const, mode: 'native' as const }
    row = { ...row, provider_account_id: account.id }
    useAppStore.setState({ sessions: [row], runtime: { ...catalog, provider_accounts: [account] } })
    const previous = client.providerAccountCatalog
    try {
      client.providerAccountCatalog = async id => {
        assert.equal(id, account.id)
        return { backends: { codex: { models: [{ value: 'scoped', label: 'Scoped' }], efforts: [] } } }
      }
      assert.equal(await useAppStore.getState().refreshSessionModels(row.id, 0), true)
      assert.equal(useAppStore.getState().runtime?.account_catalogs?.[account.id]?.backends.codex.models[0].value, 'scoped')
      assert.equal(useAppStore.getState().runtime?.backends.codex.models[0].value, 'native')
    } finally {
      client.providerAccountCatalog = previous
    }
  } finally {
    client.health = original.health
    client.sessions = original.sessions
    client.sessionPage = original.page
    client.runtimeCatalog = original.runtime
  }
})
