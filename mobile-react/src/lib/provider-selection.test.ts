import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Health, RuntimeCatalog, Session } from '../types'
import { providerAccountSelection, sameModelBinding, sessionModelChoices, chatBackendChoice, chatBackendLabel, chatBackendSelection, customProviderAvailable, nativeProviderAvailable, providerRuntimeCatalog, providerSelectionError, selectableChatBackendChoices, sessionEffortChoices } from './provider-selection'
import { normalizeWorkspacePreferences } from './server-profiles'

const health: Health = { ok: true, capabilities: {
  codex_provider_v1: { per_chat: true, per_chat_models: true },
  provider_connections_v1: { per_chat: true, backends: ['claude', 'opencode'] },
} }
const custom = { configured: true, available: true, model: 'api-model', models: [{ value: 'api-model', label: 'API model' }], efforts: [] }
const runtime: RuntimeCatalog = { backends: {
  codex: { native_credentials_present: false, available: true, models: [{ value: 'native-model', label: 'Native model' }], efforts: [], custom_provider: custom },
  claude: { native_credentials_present: true, available: true, models: [], efforts: [], custom_provider: custom },
} }

test('unsupported API models stay disabled in their own binding without affecting native choices', () => {
  const bound = { ...custom, model_capabilities: { 'api-model': { compatibility: 'unsupported' as const } } }
  const selection = { ...chatBackendSelection('codex-custom'), codex_provider_catalog: bound, model: 'api-model' }
  assert.equal(providerRuntimeCatalog(runtime, selection)?.backends.codex.models[0].locked, true)
  assert.match(providerSelectionError(health, runtime, selection)!, /not compatible/)
  assert.deepEqual(sessionEffortChoices(health, runtime, { ...selection, codex_provider_catalog: { ...bound, model_efforts: { 'api-model': [{ value: 'low', label: 'Low' }] } } }), [])
  assert.equal(providerRuntimeCatalog(runtime, { backend: 'codex' })?.backends.codex.models[0].locked, undefined)
  assert.equal(custom.models[0].value, 'api-model')
})

test('quick effort choices use the effective model, never a stale saved level or an unavailable backend', () => {
  const model = { value: 'opus', label: 'Opus', efforts: [{ value: 'max', label: 'Max' }] }
  const entry = { available: true, models: [model], default_model: 'opus', efforts: [{ value: 'low', label: 'Low' }] }
  const catalog = { backends: { claude: entry, opencode: entry, cursor: entry } }
  const selection = { backend: 'claude' as const, effort: 'retired' }
  assert.deepEqual(sessionEffortChoices(health, catalog, selection).map(option => option.value), ['', 'max'])
  assert.deepEqual(sessionEffortChoices(health, { backends: { claude: { ...entry, model_efforts: { opus: [] } } } }, selection), [])
  assert.deepEqual(sessionEffortChoices(health, { backends: { claude: { ...entry, models: [{ ...model, efforts: [] }] } } }, selection), [])
  assert.deepEqual(sessionEffortChoices(health, runtime, selection), [])
  assert.deepEqual(sessionEffortChoices(health, { backends: { claude: { ...entry, available: false } } }, selection), [])
  assert.deepEqual(sessionEffortChoices(health, catalog, { backend: 'cursor' }), [])
  assert.deepEqual(sessionEffortChoices(health, catalog, { backend: 'opencode' }), [])
})

test('custom Codex only offers levels explicitly indexed for the selected endpoint and model', () => {
  const generic = [{ value: 'low', label: 'Low' }]
  const selection = { ...chatBackendSelection('codex-custom'), codex_provider_catalog: { ...custom, efforts: generic } }
  assert.deepEqual(sessionEffortChoices(health, runtime, selection), [])
  const indexed = { ...selection.codex_provider_catalog, model_efforts: { 'api-model': [{ value: 'high', label: 'High' }] } }
  assert.deepEqual(sessionEffortChoices(health, runtime, { ...selection, codex_provider_catalog: indexed }).map(option => option.value), ['', 'high'])
})

test('API-only agents are not labeled native; both modes remain independent when configured', () => {
  assert.equal(nativeProviderAvailable(health, runtime, 'codex'), false)
  assert.equal(customProviderAvailable(health, runtime, 'codex'), true)
  assert.deepEqual(selectableChatBackendChoices(health, runtime), ['claude', 'claude-custom', 'codex-custom'])
  assert.equal(chatBackendLabel('codex-custom'), 'Codex - Custom API')
  assert.equal(chatBackendLabel('codex'), 'Codex')
  assert.equal(chatBackendLabel('claude'), 'Claude Code')
  assert.equal(chatBackendLabel('cursor'), 'Cursor')
  for (const choice of ['codex', 'codex-custom', 'claude', 'claude-custom', 'cursor', 'cursor-custom'] as const) {
    assert.equal(chatBackendChoice(chatBackendSelection(choice)), choice)
  }
})

test('old servers retain native choices but cannot admit a custom selection', () => {
  assert.deepEqual(selectableChatBackendChoices({ ok: true }, null), ['claude', 'codex'])
  assert.equal(customProviderAvailable({ ok: true }, runtime, 'claude'), false)
  assert.match(providerSelectionError({ ok: true }, runtime, chatBackendSelection('claude-custom'), true)!, /Update AgentsServer/)
  assert.equal(customProviderAvailable(health, runtime, 'cursor'), false)
})

test('stale native credentials do not override a confirmed unavailable CLI; API availability stays independent', () => {
  const current: Health = { ...health, capabilities: { ...health.capabilities, cursor_backend: { version: 2, available: true } } }
  for (const backend of ['claude', 'codex', 'cursor']) {
    for (const status of ['missing', 'unauthenticated', 'error'] as const) {
      const catalog: RuntimeCatalog = { backends: { [backend]: { models: [], efforts: [], available: true,
        native_credentials_present: true, diagnostic: { backend, status, available: false }, custom_provider: custom } } }
      assert.equal(nativeProviderAvailable(current, catalog, backend), false)
      assert.equal(selectableChatBackendChoices(current, catalog).includes(backend as 'claude'), false)
      if (backend !== 'cursor') assert.equal(customProviderAvailable(current, catalog, backend), true)
    }
  }
  const failedTurn: RuntimeCatalog = { backends: { claude: { models: [], efforts: [], available: true,
    native_credentials_present: true, diagnostic: { backend: 'claude', status: 'ready', available: true,
      authenticated: true, last_error: 'An individual task failed' } } } }
  assert.equal(nativeProviderAvailable(current, failedTurn, 'claude'), true)
})

test('Cursor-issued API credentials are selectable independently of native Cursor login', () => {
  const cursorHealth: Health = { ...health, capabilities: { ...health.capabilities, provider_connections_v1: { per_chat: true, backends: ['claude', 'opencode', 'cursor'] }, cursor_backend: { available: true, version: 2 } } }
  const cursorRuntime: RuntimeCatalog = { backends: { ...runtime.backends, cursor: { native_credentials_present: false, models: [], efforts: [], custom_provider: { ...custom, model: 'auto' } } } }
  assert.equal(nativeProviderAvailable(cursorHealth, cursorRuntime, 'cursor'), false)
  assert.equal(customProviderAvailable(cursorHealth, cursorRuntime, 'cursor'), true)
  assert.ok(selectableChatBackendChoices(cursorHealth, cursorRuntime).includes('cursor-custom'))
  assert.equal(selectableChatBackendChoices(cursorHealth, cursorRuntime).includes('cursor'), false)
  assert.equal(providerSelectionError(cursorHealth, cursorRuntime, chatBackendSelection('cursor-custom'), true), null)
})

test('custom model lists and immutable chat bindings never fall back to native or replacement API models', () => {
  const selection = chatBackendSelection('codex-custom')
  assert.deepEqual(providerRuntimeCatalog(runtime, selection)?.backends.codex.models, custom.models)
  const bound: Session = { ...selection, id: 'test', title: 'Test', backend_locked: true, codex_provider_catalog: { ...custom, models: [{ value: 'bound-model', label: 'Bound model' }] } }
  assert.equal(providerRuntimeCatalog(runtime, bound)?.backends.codex.models[0].value, 'bound-model')
  assert.deepEqual(providerRuntimeCatalog(runtime, { ...bound, codex_provider_catalog: undefined })?.backends.codex.models, [])
  assert.equal(providerRuntimeCatalog(runtime, chatBackendSelection('codex')), runtime)
})

test('existing API chats can ask the server to run after removal; new API choices cannot silently use native', () => {
  const removed: RuntimeCatalog = { backends: { codex: { ...runtime.backends.codex, custom_provider: { ...custom, configured: false, available: false } } } }
  const selection = { ...chatBackendSelection('codex-custom'), model: 'exact-api-model' }
  assert.match(providerSelectionError(health, removed, selection, true)!, /unavailable/)
  assert.equal(providerSelectionError(health, removed, selection), null)
  assert.equal(providerSelectionError(health, runtime, { ...selection, model: 'native-model' }), null, 'an exact API model ID is not constrained by the native catalog')
})

test('API inventory never manufactures a saved model and keeps discovery status scoped to the binding', () => {
  for (const backend of ['claude', 'codex', 'cursor', 'opencode', 'gemini'] as const) {
    const selection = chatBackendSelection(`${backend}-custom`)
    const input: RuntimeCatalog = { backends: { [backend]: { models: [], efforts: [], custom_provider: {
      configured: true, available: true, model: 'saved-only', discovery_status: 'empty',
    } } } }
    assert.deepEqual(providerRuntimeCatalog(input, selection)?.backends[backend].models, [])
    assert.equal(providerRuntimeCatalog(input, selection)?.backends[backend].discovery_status, 'empty')
    const binding = { ...custom, discovery_status: 'unavailable' as const }
    const bound = { ...selection, backend_locked: true,
      ...(backend === 'codex' ? { codex_provider_catalog: binding } : { provider_connection_catalog: binding }) }
    assert.equal(providerRuntimeCatalog(input, bound)?.backends[backend].discovery_status, 'unavailable')
    assert.deepEqual(providerRuntimeCatalog(input, bound)?.backends[backend].models, custom.models)
  }
})

test('workspace preferences retain API selection without storing credentials or leaking modes across agents', () => {
  for (const choice of ['codex-custom', 'claude-custom', 'cursor-custom', 'opencode-custom', 'gemini-custom'] as const) {
    const saved = normalizeWorkspacePreferences({ chatDefaults: { ...chatBackendSelection(choice), model: 'api-model', api_key: 'not-a-real-key' } }).chatDefaults!
    assert.equal(chatBackendChoice(saved), choice)
    assert.equal(saved.model, 'api-model')
    assert.equal('api_key' in saved, false)
  }
  const native = normalizeWorkspacePreferences({ chatDefaults: { backend: 'cursor', codex_provider: 'custom', provider_connection: 'default' } }).chatDefaults!
  assert.equal(chatBackendChoice(native), 'cursor')
})

test('optional agents require server contracts; OpenCode free models do not require a login', () => {
  const current: Health = { ok: true, capabilities: {
    opencode_backend: { available: true, version: 1 },
    gemini_backend: { available: true, version: 1, client_capability: 'gemini_acp_v1' },
    provider_connections_v1: { per_chat: true, backends: ['opencode', 'gemini'] },
  } }
  const catalog: RuntimeCatalog = { backends: {
    opencode: { models: [], efforts: [], available: true, native_credentials_present: false, custom_provider: custom },
    gemini: { models: [], efforts: [], available: false, native_credentials_present: true, custom_provider: custom },
  } }
  assert.deepEqual(selectableChatBackendChoices(current, catalog), ['claude', 'codex', 'opencode', 'opencode-custom', 'gemini-custom'])
  assert.equal(chatBackendLabel('opencode'), 'OpenCode')
  assert.equal(chatBackendLabel('gemini-custom'), 'Gemini - Custom API')
  for (const choice of ['opencode', 'opencode-custom', 'gemini-custom'] as const) assert.equal(chatBackendChoice(chatBackendSelection(choice)), choice)
  assert.equal(nativeProviderAvailable(current, catalog, 'gemini'), false)
  assert.equal(nativeProviderAvailable(current, catalog, 'opencode'), true)
  assert.equal(providerSelectionError(current, catalog, chatBackendSelection('gemini-custom'), true), null)
  assert.match(providerSelectionError({ ok: true }, catalog, chatBackendSelection('gemini-custom'))!, /Update AgentsServer/)
  assert.deepEqual(selectableChatBackendChoices({ ok: true }, catalog), ['claude', 'codex'])
  assert.equal(selectableChatBackendChoices(current, null).includes('opencode'), false)
})

{
  const first = { id: 'a'.repeat(32), backend: 'codex' as const, name: 'Personal', mode: 'native' as const }
  const second = { id: 'b'.repeat(32), backend: 'codex' as const, name: 'Work', mode: 'native' as const }
  const makeCatalog = (model: string) => ({ backends: { codex: { available: true, models: [{ value: model, label: model }], efforts: [] } } })
  const catalog = { ...makeCatalog('global-only'), provider_accounts: [first, second],
    account_catalogs: { [first.id]: makeCatalog('personal-only'), [second.id]: makeCatalog('work-only') } }
  const selection = providerAccountSelection(second)
  assert.equal(selection.codex_provider, 'default')
  assert.equal(providerRuntimeCatalog(catalog, selection)?.backends.codex.models[0].value, 'work-only')
  assert.deepEqual(sessionModelChoices(null, catalog, selection).map(option => option.value), ['', 'work-only'])
  assert.equal(sameModelBinding(selection, providerAccountSelection(first)), false)
  assert.equal(providerRuntimeCatalog({ ...catalog, account_catalogs: undefined }, selection), null)
  assert.equal(providerSelectionError(null, { ...catalog, provider_accounts: [first] }, selection, true),
    'The selected account is unavailable on this server.')
  assert.equal(normalizeWorkspacePreferences({ chatDefaults: selection }).chatDefaults?.provider_account_id, second.id)
}
