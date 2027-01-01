import type { Backend, Health, NamedProviderAccount, RuntimeCatalog, Session } from '../types'
import { runtimeDiagnosticFor } from './runtime'
import { isBackendLocked, runtimeCatalogOptions, runtimeEffortOptions, runtimeModelLockReason, runtimeSelectionError, selectableChatBackends } from './runtime-catalog'

export type ChatBackendChoice = Backend | `${Backend}-custom`
type ProviderSelection = Pick<Session, 'backend' | 'codex_provider' | 'provider_connection' | 'provider_account_id'>
type CatalogSelection = ProviderSelection & Partial<Session>

/** A pending Codex endpoint owns the next turn's model and reasoning settings. */
export function requestedSessionRuntime(session: Session): Session {
  const control = session.codex_provider_control
  if (session.backend !== 'codex' || !control?.pending) return session
  return {
    ...session,
    codex_provider: control.requested_provider,
    model: control.requested_model,
    effort: control.requested_effort,
    codex_provider_catalog: control.requested_provider === 'custom'
      ? control.requested_catalog ?? undefined
      : undefined,
  }
}

export function isCustomProvider(selection: ProviderSelection): boolean {
  return (selection.backend === 'codex' ? selection.codex_provider : selection.provider_connection) === 'custom'
}

export function chatBackendChoice(selection: ProviderSelection): ChatBackendChoice {
  return isCustomProvider(selection) ? `${selection.backend}-custom` as ChatBackendChoice : selection.backend
}

export function chatBackendSelection(choice: ChatBackendChoice): Required<Omit<ProviderSelection, 'provider_account_id'>> {
  return {
    backend: choice.replace(/-custom$/, '') as Backend,
    codex_provider: choice === 'codex-custom' ? 'custom' : 'default',
    provider_connection: choice !== 'codex-custom' && choice.endsWith('-custom') ? 'custom' : 'default',
  }
}

export function providerAccountSelection(account: NamedProviderAccount) {
  return {
    ...chatBackendSelection(account.mode === 'custom' ? `${account.backend}-custom` : account.backend),
    provider_account_id: account.id,
  }
}

function accountCatalog(catalog: RuntimeCatalog | null, selection: ProviderSelection): RuntimeCatalog | null {
  return selection.provider_account_id ? catalog?.account_catalogs?.[selection.provider_account_id] ?? null : catalog
}

export function chatBackendLabel(choice: ChatBackendChoice): string {
  const backend = choice.replace(/-custom$/, '')
  const name = { codex: 'Codex', claude: 'Claude Code', cursor: 'Cursor', opencode: 'OpenCode', gemini: 'Gemini' }[backend] ?? backend
  return choice.endsWith('-custom') ? `${name} - Custom API` : name
}

export function nativeProviderAvailable(health: Health | null, catalog: RuntimeCatalog | null, backend: string): boolean {
  // OpenCode's free models work without account credentials; Gemini is API-only.
  if (backend === 'opencode') return health?.capabilities?.opencode_backend?.available === true && catalog?.backends.opencode?.available === true
  if (backend === 'gemini') return false
  const diagnostic = runtimeDiagnosticFor(health, catalog, backend)
  if (diagnostic && (diagnostic.installed === false || diagnostic.authenticated === false
    || ['missing', 'unauthenticated', 'error'].includes(diagnostic.status))) return false
  const native = catalog?.backends[backend]?.native_credentials_present
  if (native !== undefined) return native && catalog?.backends[backend]?.available !== false
  if (diagnostic?.authenticated != null) return diagnostic.authenticated && diagnostic.available
  // Older servers do not distinguish credential sources. Keep their native UI usable.
  return diagnostic ? diagnostic.status === 'ready' && diagnostic.available : catalog?.backends[backend]?.available === true
}

export function customProviderSupported(health: Health | null | undefined, backend: string): boolean {
  if (backend === 'codex') return health?.capabilities?.codex_provider_v1?.per_chat === true
    && health.capabilities.codex_provider_v1.per_chat_models === true
  const capability = health?.capabilities?.provider_connections_v1
  return ['claude', 'opencode', 'cursor', 'gemini'].includes(backend) && capability?.per_chat === true
    && (!capability.backends || capability.backends.includes(backend))
}

export function customProviderAvailable(health: Health | null, catalog: RuntimeCatalog | null, backend: string): boolean {
  const custom = catalog?.backends[backend]?.custom_provider
  return customProviderSupported(health, backend) && custom?.configured === true && custom.available === true
}

export function selectableChatBackendChoices(health: Health | null, catalog: RuntimeCatalog | null): ChatBackendChoice[] {
  return selectableChatBackends(health).flatMap(backend => {
    const legacyUnknown = (backend === 'claude' || backend === 'codex') && catalog?.backends[backend]?.native_credentials_present === undefined
      && catalog?.backends[backend]?.available === undefined && !runtimeDiagnosticFor(health, catalog, backend)
    return [
      ...(nativeProviderAvailable(health, catalog, backend) || legacyUnknown ? [backend] : []),
      ...(customProviderAvailable(health, catalog, backend) ? [`${backend}-custom` as ChatBackendChoice] : []),
    ]
  }).filter(choice => !providerSelectionError(health, catalog, chatBackendSelection(choice), true))
}

/** Once a chat has started, only Codex can change the connection within its native thread. */
export function sessionAgentChoices(health: Health | null, catalog: RuntimeCatalog | null, session: CatalogSelection, busy: boolean): ChatBackendChoice[] {
  if (session.provider_account_id) return []
  const choices = selectableChatBackendChoices(health, catalog)
  if (!busy && !isBackendLocked(session)) return choices
  if (session.backend !== 'codex' || !customProviderSupported(health, 'codex') || health?.capabilities?.codex_provider_v1?.available === false) return []
  return choices.filter(choice => choice === 'codex' || choice === 'codex-custom')
}

export function boundModelCatalog(session: CatalogSelection) {
  return session.backend === 'codex' ? session.codex_provider_catalog : session.provider_connection_catalog
}

export function sameModelBinding(left: CatalogSelection, right: CatalogSelection): boolean {
  const a = boundModelCatalog(left)
  const b = boundModelCatalog(right)
  return (left.provider_account_id ?? null) === (right.provider_account_id ?? null) && chatBackendChoice(left) === chatBackendChoice(right) && a?.credential_id === b?.credential_id && a?.base_url === b?.base_url
}

function customCatalogForSelection(catalog: RuntimeCatalog | null, selection: CatalogSelection) {
  const bound = boundModelCatalog(selection)
  return bound ?? (!isBackendLocked(selection) ? accountCatalog(catalog, selection)?.backends[selection.backend]?.custom_provider : undefined)
}

/** Custom chats never inherit a native account's model catalog or a different saved binding. */
export function providerRuntimeCatalog(catalog: RuntimeCatalog | null, selection: CatalogSelection): RuntimeCatalog | null {
  if (!isCustomProvider(selection)) return accountCatalog(catalog, selection)
  const custom = customCatalogForSelection(catalog, selection)
  return { backends: { [selection.backend]: {
    models: (custom?.models ?? []).map(option => custom?.model_capabilities?.[option.value]?.compatibility === 'unsupported'
      ? { ...option, locked: true, locked_reason: 'This model is not compatible with this Custom API connection.' }
      : option),
    efforts: custom?.efforts ?? [],
    model_efforts: custom?.model_efforts,
    default_model: custom?.default_model ?? custom?.model,
    default_effort: custom?.default_effort,
    discovery_status: custom?.discovery_status,
  } } }
}

export function sessionModelChoices(health: Health | null, catalog: RuntimeCatalog | null, session: CatalogSelection) {
  const custom = isCustomProvider(session)
  const inventory = custom ? customCatalogForSelection(catalog, session) : accountCatalog(catalog, session)?.backends[session.backend]
  // Summary-only custom catalogs omit models. A synthesized default or an old
  // saved model cannot stand in for the missing, endpoint-specific inventory.
  if (!inventory || inventory.available === false || !inventory.models?.length || providerSelectionError(health, catalog, { ...session, model: null })) return []
  return runtimeCatalogOptions(providerRuntimeCatalog(catalog, session), session.backend, 'models', session.model, custom)
    .filter(option => !option.locked)
}

export function sessionEffortChoices(health: Health | null, catalog: RuntimeCatalog | null, session: CatalogSelection) {
  const { backend } = session
  if (backend === 'cursor' || backend === 'opencode') return []
  const custom = isCustomProvider(session)
  const inventory = custom ? customCatalogForSelection(catalog, session) : accountCatalog(catalog, session)?.backends[backend]
  if (!inventory || inventory.available === false) return []
  const scoped = providerRuntimeCatalog(catalog, session)
  const model = session.model?.trim() || scoped?.backends[backend]?.default_model?.trim()
  if (providerSelectionError(health, catalog, { ...session, model })) return []
  // As on desktop, an explicit empty list means no effort control. Custom
  // Codex only accepts levels indexed for this model on its own endpoint.
  const indexed = model ? inventory.model_efforts?.[model] : undefined
  if (custom && backend === 'codex' && !indexed?.length) return []
  const levels = indexed ?? inventory.models?.find(option => option.value === model)?.efforts
  if (levels?.length === 0) return []
  // Never synthesize a selectable level from a saved effort on another model.
  const choices = runtimeEffortOptions(scoped, backend, model)
    .filter(option => !option.locked && !option.not_listed)
  return choices.some(option => option.value) ? choices : []
}

export function providerSelectionError(health: Health | null, catalog: RuntimeCatalog | null, selection: CatalogSelection, changingProvider = false): string | null {
  if ((selection.backend === 'opencode' || selection.backend === 'gemini') && !selectableChatBackends(health).includes(selection.backend)) return 'Update AgentsServer to use this agent.'
  if (selection.provider_account_id) {
    const account = catalog?.provider_accounts?.find(item => item.id === selection.provider_account_id)
    if (changingProvider && (!account || health?.capabilities?.provider_accounts_v1?.available === false)) {
      return 'The selected account is unavailable on this server.'
    }
    if (account && (account.backend !== selection.backend || (account.mode === 'custom') !== isCustomProvider(selection))) {
      return 'The selected account does not match this agent and connection.'
    }
    const scoped = accountCatalog(catalog, selection)
    if (changingProvider && scoped && isCustomProvider(selection) && !customProviderAvailable(health, scoped, selection.backend)) {
      return 'This Custom API is unavailable. Check its configuration on the server machine.'
    }
    return runtimeModelLockReason(providerRuntimeCatalog(catalog, selection), selection.backend, selection.model)
  }
  if (!isCustomProvider(selection)) return runtimeSelectionError(health, catalog, selection.backend, selection.model)
  if (changingProvider) {
    if (!customProviderSupported(health, selection.backend)) return 'Update AgentsServer to select Custom API chats.'
    if (!customProviderAvailable(health, catalog, selection.backend)) return 'This Custom API is unavailable. Check its configuration on the server machine.'
  }
  // Existing bindings are admitted by the server, even when the current global API was removed.
  return runtimeModelLockReason(providerRuntimeCatalog(catalog, selection), selection.backend, selection.model)
}
