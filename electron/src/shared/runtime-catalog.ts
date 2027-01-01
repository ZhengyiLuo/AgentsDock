import type { Backend, CodexProvider, Health, RuntimeBackendCatalog, RuntimeCatalog, RuntimeDiagnostic, RuntimeOption, Session } from './types'
import { namedAccounts, type NamedProviderAccount, type ProviderAccountMode } from './named-provider-accounts'
import { t } from './i18n'

/** UI identity only: the native runtime remains Codex for both choices. */
export type ChatBackendChoice = Backend | `${Backend}-custom` | `${Backend}@${ProviderAccountMode}@${string}`

export function namedAccountChoice(account: NamedProviderAccount): ChatBackendChoice {
  return `${account.backend}@${account.mode}@${account.id}`
}

export function chatBackendChoice(session: { backend: Backend; codex_provider?: CodexProvider; provider_connection?: CodexProvider; provider_account_id?: string | null }): ChatBackendChoice {
  const custom = (session.backend === 'codex' ? session.codex_provider : session.provider_connection) === 'custom'
  if (session.provider_account_id) return `${session.backend}@${custom ? 'custom' : 'native'}@${session.provider_account_id}`
  return custom ? `${session.backend}-custom` : session.backend
}

export function chatBackendSelection(choice: ChatBackendChoice): { backend: Backend; codex_provider: CodexProvider; provider_connection: CodexProvider; provider_account_id?: string } {
  const [agent, mode, id] = choice.split('@')
  const backend = agent.replace(/-custom$/, '') as Backend
  const custom = mode ? mode === 'custom' : choice.endsWith('-custom')
  return { backend, codex_provider: backend === 'codex' && custom ? 'custom' : 'default',
    provider_connection: backend !== 'codex' && custom ? 'custom' : 'default', ...(id ? { provider_account_id: id } : {}) }
}

export function customProviderAvailable(health: Health | null | undefined, catalog: RuntimeCatalog | null | undefined, backend: Backend, customCatalog?: RuntimeBackendCatalog['custom_provider']): boolean {
  if (catalog?.backends?.[backend]?.custom_provider?.configured === false) return false
  if (backend === 'codex') return codexCustomProviderAvailable(health, catalog, customCatalog)
  const custom = customCatalog ?? catalog?.backends?.[backend]?.custom_provider
  return health?.capabilities?.provider_connections_v1?.per_chat === true && ['claude', 'opencode', 'cursor', 'gemini'].includes(backend) && custom?.configured === true && custom.available === true
}

/** Credential discovery is a retry/selection hint, not proof of a valid login. */
export function nativeProviderConnected(health: Health | null | undefined, catalog: RuntimeCatalog | null | undefined, backend: Backend): boolean {
  // Gemini CLI remains the runtime, but AgentsDock exposes API credentials only.
  // Also hide cached native-login availability from older preview servers.
  if (backend === 'gemini') return false
  return catalog?.backends?.[backend]?.native_credentials_present ?? runtimeDiagnosticFor(health, catalog, backend)?.authenticated === true
}

export type NativeProviderSignInStatus = 'signed-in' | 'unverified' | 'signed-out'

/** My Agents must not let a leftover credential file override a failed login. */
export function nativeProviderSignInStatus(health: Health | null | undefined, catalog: RuntimeCatalog | null | undefined, backend: Backend): NativeProviderSignInStatus {
  if (backend === 'gemini') return 'signed-out'
  const diagnostic = runtimeDiagnosticFor(health, catalog, backend)
  if (diagnostic?.installed === false || diagnostic?.status === 'missing'
    || diagnostic?.authenticated === false || diagnostic?.status === 'unauthenticated') return 'signed-out'
  if (diagnostic?.authenticated === true) return 'signed-in'
  return nativeProviderConnected(health, catalog, backend) ? 'unverified' : 'signed-out'
}

export function codexCustomProviderSupported(health: Health | null | undefined): boolean {
  const capability = health?.capabilities?.codex_provider_v1
  return capability?.per_chat === true && capability.per_chat_models === true
}

export function codexCustomProviderAvailable(health: Health | null | undefined, catalog: RuntimeCatalog | null | undefined, customCatalog?: RuntimeBackendCatalog['custom_provider']): boolean {
  if (catalog?.backends?.codex?.custom_provider?.configured === false) return false
  const custom = customCatalog ?? catalog?.backends?.codex?.custom_provider
  return codexCustomProviderSupported(health) && custom?.configured === true && custom.available === true
}

/** Composer selection and new turns use saved settings, not the owner of running work. */
export function sessionRuntimeForNextTurn(session: Session): Session {
  const control = session.codex_provider_control
  if (session.backend !== 'codex' || !control?.pending) return session
  const provider = control.requested_provider
  const providerChanged = provider !== (session.codex_provider ?? 'default')
  return {
    ...session,
    codex_provider: provider,
    // Older servers do not expose pending runtime choices. Leave them unknown
    // so the transport inherits the server's saved choice rather than clearing
    // it or resubmitting the previous endpoint's active model/effort.
    model: control.requested_model,
    effort: control.requested_effort,
    codex_provider_catalog: provider === 'custom'
      ? control.requested_catalog ?? (providerChanged ? undefined : session.codex_provider_catalog)
      : undefined
  }
}

/** Keep endpoint discovery separate from the normal Codex account's catalog. */
export function runtimeBackendCatalogFor(catalog: RuntimeCatalog | null | undefined, backend: string, codexProvider?: CodexProvider, customCatalog?: RuntimeBackendCatalog['custom_provider']): RuntimeBackendCatalog | undefined {
  const standard = catalog?.backends[backend]
  if (codexProvider !== 'custom') return standard
  const custom = customCatalog ?? standard?.custom_provider
  if (!custom) return undefined
  return {
    ...custom,
    models: custom.models ?? [],
    efforts: custom.efforts ?? [],
    default_model: custom.default_model ?? custom.model
  }
}

export function selectableChatBackendChoices(health: Health | null | undefined, catalog: RuntimeCatalog | null | undefined): ChatBackendChoice[] {
  const supported = selectableChatBackends(health, catalog)
  // Native first. Settings, not the composer, lists disconnected providers.
  return supported.flatMap(backend => [
    ...(nativeProviderConnected(health, catalog, backend) ? [backend] : []),
    ...(customProviderAvailable(health, catalog, backend) ? [`${backend}-custom` as ChatBackendChoice] : []),
    ...namedAccounts(health, catalog).filter(account => account.backend === backend).map(namedAccountChoice)
  ])
}

// Claude and Codex are always expected on every server; Cursor is optional
// (many servers won't have it configured/authenticated yet). Keeping it out
// of this "is the catalog trustworthy" sanity gate means a server without
// Cursor still loads normally - runtimeCatalogOptions() itself already
// surfaces Cursor's models generically wherever the server does have them.
const REQUIRED_BACKENDS = ['claude', 'codex'] as const
const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const

export function runtimeCatalogHasSelectableModels(catalog: RuntimeCatalog | null | undefined): catalog is RuntimeCatalog {
  if (!catalog?.backends) return false
  // An authoritative empty account/policy list must replace the previous
  // account's choices, not cause the entire refresh to keep stale data.
  return REQUIRED_BACKENDS.every(backend => Array.isArray(catalog.backends[backend]?.models))
}

/** True when this server understands the Cursor backend contract.
 *
 * Support and readiness are deliberately separate. A current server should
 * keep Cursor discoverable while its CLI is missing, outdated, or signed out;
 * the runtime catalog remains the admission gate for actually running work.
 */
export function cursorBackendSupported(
  health: Health | null | undefined
): boolean {
  const capability = health?.capabilities?.cursor_backend
  return capability?.available === true
    && Number.isInteger(capability.version)
    && capability.version >= 2
}

/** True only when a supported Cursor backend is ready to accept work. */
export function cursorBackendAvailable(
  health: Health | null | undefined,
  catalog: RuntimeCatalog | null | undefined
): boolean {
  const backend = catalog?.backends?.cursor
  if (!cursorBackendSupported(health) || !backend) return false
  const diagnostic = runtimeDiagnosticFor(health, catalog, 'cursor')
  return diagnostic
    ? diagnostic.status === 'ready' && diagnostic.available === true
    : backend.available === true
}

export function selectableChatBackends(
  health: Health | null | undefined,
  _catalog: RuntimeCatalog | null | undefined
): Backend[] {
  return ['claude', 'codex', ...(cursorBackendSupported(health) ? ['cursor' as const] : []),
    ...(opencodeBackendSupported(health) ? ['opencode' as const] : []),
    ...(health?.capabilities?.gemini_backend?.available === true && (health.capabilities.gemini_backend.version ?? 0) >= 1 ? ['gemini' as const] : [])]
}

/** Server contract support is independent of the optional CLI's readiness. */
export function opencodeBackendSupported(health: Health | null | undefined): boolean {
  const capability = health?.capabilities?.opencode_backend
  return capability?.available === true && Number.isInteger(capability.version) && capability.version >= 1
}

export function opencodeBackendAvailable(health: Health | null | undefined, catalog: RuntimeCatalog | null | undefined): boolean {
  const backend = catalog?.backends?.opencode
  if (!opencodeBackendSupported(health) || !backend) return false
  const diagnostic = runtimeDiagnosticFor(health, catalog, 'opencode')
  return diagnostic ? diagnostic.status === 'ready' && diagnostic.available === true : backend.available === true
}

export function opencodeBackendUnavailableReason(health: Health | null | undefined, catalog: RuntimeCatalog | null | undefined): string | null {
  if (opencodeBackendAvailable(health, catalog)) return null
  if (!opencodeBackendSupported(health)) return t('opencode.unsupportedServer')
  const diagnostic = runtimeDiagnosticFor(health, catalog, 'opencode')
  if (!catalog?.backends?.opencode && diagnostic?.status === 'ready') return t('opencode.modelsLoading')
  if (diagnostic?.message?.trim() || diagnostic?.action?.trim()) return [t('opencode.unavailable'), diagnostic.message?.trim(), diagnostic.action?.trim()].filter(Boolean).join(' ')
  if (!catalog?.backends?.opencode) return t('opencode.statusLoading')
  return t('opencode.setupRequired')
}

export function cursorBackendUnavailableReason(
  health: Health | null | undefined,
  catalog: RuntimeCatalog | null | undefined
): string | null {
  if (cursorBackendAvailable(health, catalog)) return null
  if (!cursorBackendSupported(health)) {
    return 'Cursor is unavailable because this AgentsServer does not support it yet. Update the server, then reconnect.'
  }
  const diagnostic = runtimeDiagnosticFor(health, catalog, 'cursor')
  if (!catalog?.backends?.cursor && diagnostic?.status === 'ready') {
    return 'Cursor is unavailable while model choices are still loading. Recheck CLIs if this does not clear.'
  }
  const message = diagnostic?.message?.trim()
  const action = diagnostic?.action?.trim()
  if (message || action) return ['Cursor is unavailable.', message, action].filter(Boolean).join(' ')
  if (!catalog?.backends?.cursor) {
    return 'Cursor is unavailable while status is still loading. Recheck CLIs if this does not clear.'
  }
  return 'Cursor is unavailable. It is supported, but its CLI is not ready. Install or update Cursor, sign in, then recheck CLIs.'
}

export function runtimeCatalogOptions(
  catalog: RuntimeCatalog | null | undefined,
  backend: string,
  type: 'models' | 'efforts',
  current?: string | null,
  codexProvider?: CodexProvider,
  customCatalog?: RuntimeBackendCatalog['custom_provider']
): RuntimeOption[] {
  const backendCatalog = runtimeBackendCatalogFor(catalog, backend, codexProvider, customCatalog)
  const replacements = type === 'models' ? backendCatalog?.model_replacements : undefined
  const available = (backendCatalog?.[type] ?? []).filter(option => !replacements?.[option.value])
  const configuredDefault = type === 'models' ? backendCatalog?.default_model : backendCatalog?.default_effort
  const advertisedDefault = available.find(option => option.value === '')
  const defaultModel = type === 'models' && configuredDefault
    ? available.find(option => option.value === configuredDefault) : undefined
  const defaultUnavailable = type === 'models' && codexProvider === 'custom'
    && (!configuredDefault?.trim() || defaultModel?.locked === true
      || (['ready', 'empty'].includes(backendCatalog?.discovery_status ?? '') && !defaultModel))
  const defaultLabel = (codexProvider === 'custom' && type === 'models' && !configuredDefault?.trim() ? t('customModels.choose') : '') || (backend === 'opencode' && type === 'models'
    ? configuredDefault?.trim() ? `${t('opencode.defaultModel')} (${configuredDefault.trim()})` : t('opencode.defaultModel') : '')
    || advertisedDefault?.label?.trim()
    || (configuredDefault?.trim() ? `Server default (${configuredDefault.trim()})` : '')
    || (catalog ? 'Server default' : type === 'models' ? 'Loading model choices…' : 'Loading reasoning choices…')
  const options: RuntimeOption[] = [
    { value: '', label: defaultLabel, ...(defaultUnavailable ? { locked: true,
      locked_reason: defaultModel?.locked_reason || t('customModels.notListedHelp') } : {}) },
    ...available.filter(option => option.value !== '')
  ]
  const selected = current?.trim()
  if (selected && !replacements?.[selected] && !options.some(option => option.value === selected)) {
    options.push(type === 'models'
      ? { value: selected, label: `${selected} · ${t('customModels.notListed')}`, locked: true,
        locked_reason: t('customModels.notListedHelp') }
      : { value: selected, label: selected })
  }
  if (backend === 'codex' && codexProvider === 'custom' && type === 'models') {
    return options.map(option => {
      const model = option.value || backendCatalog?.default_model
      if (!model) return option
      const compatibility = backendCatalog?.model_capabilities?.[model]?.compatibility ?? 'unverified'
      return { ...option, label: `${option.label} · ${t(`codexProvider.compatibility.${compatibility}`)}`,
        ...(compatibility === 'unsupported' ? { locked: true, locked_reason: t('codexProvider.modelUnsupported') } : {}) }
    })
  }
  return options
}

/**
 * Return a human-readable failure when an explicit model is advertised but
 * unavailable to the current account. Unknown custom values remain a server
 * concern for providers that support them; Cursor's UI does not expose its
 * custom-model escape hatch.
 */
export function runtimeModelLockReason(
  catalog: RuntimeCatalog | null | undefined,
  backend: string,
  model?: string | null
): string | null {
  const selected = model?.trim()
  if (!selected) return null
  const option = catalog?.backends?.[backend]?.models?.find(candidate => candidate.value === selected)
  if (option?.locked !== true) return null
  return option.locked_reason?.trim()
    || `${option.label?.trim() || selected} is unavailable for this account.`
}

/**
 * Reject unsupported backend contracts, not stale cached account/model status.
 */
export function runtimeSendAdmissionError(
  health: Health | null | undefined, backend: Backend, connection?: CodexProvider
): string | null {
  if (backend === 'gemini' && connection !== 'custom') return t('gemini.apiOnlyError')
  // Capability mismatches are structural. Cached auth/model readiness is not:
  // the server and real provider request decide that on every send.
  if (connection === 'custom') {
    if (backend === 'codex' && !codexCustomProviderSupported(health)) return t('codexProvider.update')
    if (backend !== 'codex' && health?.capabilities?.provider_connections_v1?.per_chat !== true) return t('codexProvider.update')
  }
  if (backend === 'cursor' && !cursorBackendSupported(health)) return cursorBackendUnavailableReason(health, null)
  if (backend === 'opencode' && !opencodeBackendSupported(health)) return opencodeBackendUnavailableReason(health, null)
  if (backend === 'gemini' && health?.capabilities?.gemini_backend?.available !== true) return t('codexProvider.update')
  return null
}

export function runtimeSelectionError(
  health: Health | null | undefined,
  catalog: RuntimeCatalog | null | undefined,
  backend: Backend,
  model?: string | null,
  codexProvider?: CodexProvider,
  customCatalog?: RuntimeBackendCatalog['custom_provider']
): string | null {
  if (backend !== 'codex' && codexProvider === 'custom') {
    if (!customProviderAvailable(health, catalog, backend, customCatalog)) return t('connections.unavailable')
    const custom = runtimeBackendCatalogFor(catalog, backend, codexProvider, customCatalog)
    return model?.trim() || custom?.default_model?.trim() ? null : t('connections.chooseModel')
  }
  if (backend === 'codex' && codexProvider === 'custom') {
    if (!codexCustomProviderSupported(health)) return t('codexProvider.update')
    if (!codexCustomProviderAvailable(health, catalog, customCatalog)) return t('codexProvider.unavailable')
    const custom = runtimeBackendCatalogFor(catalog, backend, codexProvider, customCatalog)
    const selected = model?.trim() || custom?.default_model?.trim()
    if (selected && custom?.model_capabilities?.[selected]?.compatibility === 'unsupported') return t('codexProvider.modelUnsupported')
    return selected ? null : t('connections.chooseModel')
  }
  if (backend === 'cursor' && !cursorBackendAvailable(health, catalog)) {
    return cursorBackendUnavailableReason(health, catalog)
  }
  if (backend === 'opencode' && !opencodeBackendAvailable(health, catalog)) return opencodeBackendUnavailableReason(health, catalog)
  const selected = model?.trim()
  if (backend === 'cursor' && selected && !catalog?.backends.cursor?.models.some(option => option.value === selected)) {
    return `${selected} is not offered by Cursor on this AgentsServer. Choose an available model before running Cursor work.`
  }
  if (backend === 'opencode' && selected && !catalog?.backends.opencode?.models.some(option => option.value === selected)) {
    return t('opencode.modelUnavailable', { model: selected })
  }
  return runtimeModelLockReason(catalog, backend, model)
}

function modelEfforts(
  catalog: RuntimeCatalog | null | undefined,
  backend: string,
  model?: string | null,
  codexProvider?: CodexProvider,
  customCatalog?: RuntimeBackendCatalog['custom_provider']
): RuntimeOption[] | null {
  const backendCatalog = runtimeBackendCatalogFor(catalog, backend, codexProvider, customCatalog)
  const selectedModel = model?.trim() || backendCatalog?.default_model?.trim()
  const custom = backend === 'codex' && codexProvider === 'custom'
  if (!backendCatalog || !selectedModel) return custom ? [] : null
  const indexed = backendCatalog.model_efforts?.[selectedModel]
  if (indexed !== undefined) return indexed
  if (custom) return []
  const embedded = backendCatalog.models.find(option => option.value === selectedModel)?.efforts
  return embedded ?? null
}

export function runtimeEffortOptions(
  catalog: RuntimeCatalog | null | undefined,
  backend: string,
  model?: string | null,
  current?: string | null,
  codexProvider?: CodexProvider,
  customCatalog?: RuntimeBackendCatalog['custom_provider']
): RuntimeOption[] {
  const scoped = modelEfforts(catalog, backend, model, codexProvider, customCatalog)
  if (!scoped) return runtimeCatalogOptions(catalog, backend, 'efforts', current, codexProvider, customCatalog)
  const backendCatalog = runtimeBackendCatalogFor(catalog, backend, codexProvider, customCatalog)
  const configuredDefault = backendCatalog?.default_effort?.trim()
  const defaultLabel = configuredDefault && scoped.some(option => option.value === configuredDefault)
    ? `Server default (${configuredDefault})`
    : 'Server default'
  return [
    { value: '', label: defaultLabel },
    ...scoped.filter(option => option.value !== '')
  ]
}

export function runtimeEffortAfterModelChange(
  catalog: RuntimeCatalog | null | undefined,
  backend: string,
  model: string | null,
  current?: string | null,
  codexProvider?: CodexProvider,
  customCatalog?: RuntimeBackendCatalog['custom_provider']
): string | null {
  if (backend === 'cursor' || backend === 'opencode' || backend === 'gemini') return null
  const selected = current?.trim() || ''
  const scoped = modelEfforts(catalog, backend, model, codexProvider, customCatalog)
  if (scoped === null || !selected) return selected || null
  if (!scoped.length) return null
  const supported = scoped.map(option => option.value).filter(Boolean)
  if (supported.includes(selected)) return selected

  const selectedRank = EFFORT_ORDER.indexOf(selected as (typeof EFFORT_ORDER)[number])
  if (selectedRank >= 0) {
    const closest = supported
      .map(value => ({ value, rank: EFFORT_ORDER.indexOf(value as (typeof EFFORT_ORDER)[number]) }))
      .filter(candidate => candidate.rank >= 0 && candidate.rank <= selectedRank)
      .sort((left, right) => right.rank - left.rank)[0]
    if (closest) return closest.value
  }

  const configuredDefault = runtimeBackendCatalogFor(catalog, backend, codexProvider, customCatalog)?.default_effort?.trim()
  if (configuredDefault && supported.includes(configuredDefault)) return configuredDefault
  return supported[0] || null
}

export function runtimeDiagnosticFor(
  health: Health | null | undefined,
  catalog: RuntimeCatalog | null | undefined,
  backend: Backend,
  codexProvider?: CodexProvider,
  customCatalog?: RuntimeBackendCatalog['custom_provider']
): RuntimeDiagnostic | null {
  if (codexProvider === 'custom') {
    const available = customProviderAvailable(health, catalog, backend, customCatalog)
    return { backend, available, status: available ? 'ready' : 'error', message: available ? '' : t('codexProvider.unavailable') }
  }
  const fromHealth = health?.runtimes?.[backend] ?? null
  const fromCatalog = catalog?.backends?.[backend]?.diagnostic ?? null
  if (!fromHealth) return fromCatalog
  if (!fromCatalog) return fromHealth
  const healthTime = Date.parse(fromHealth.checked_at ?? '')
  const catalogTime = Date.parse(fromCatalog.checked_at ?? '')
  return Number.isFinite(catalogTime) && (!Number.isFinite(healthTime) || catalogTime > healthTime) ? fromCatalog : fromHealth
}

export function runtimeDiagnosticNeedsAttention(diagnostic: RuntimeDiagnostic | null | undefined): boolean {
  return Boolean(diagnostic && (diagnostic.status !== 'ready' || runtimeDiagnosticCurrentError(diagnostic)))
}

export function runtimeDiagnosticLabel(diagnostic: RuntimeDiagnostic | null | undefined): string {
  if (!diagnostic) return 'Not checked'
  if (diagnostic.status === 'ready' && runtimeDiagnosticCurrentError(diagnostic)) return 'Latest run failed'
  if (diagnostic.status === 'ready') return 'Ready'
  if (diagnostic.status === 'missing') return 'Not installed'
  if (diagnostic.status === 'unauthenticated') return 'Sign-in required'
  if (diagnostic.status === 'error') return 'Check failed'
  return 'Not checked'
}

export function runtimeDiagnosticTone(diagnostic: RuntimeDiagnostic | null | undefined): 'ready' | 'warning' | 'error' | 'unknown' {
  if (!diagnostic || diagnostic.status === 'unknown') return 'unknown'
  if (diagnostic.status === 'ready') return runtimeDiagnosticCurrentError(diagnostic) ? 'warning' : 'ready'
  return diagnostic.status === 'error' ? 'warning' : 'error'
}

export function runtimeDiagnosticCurrentError(diagnostic: RuntimeDiagnostic | null | undefined): string {
  if (!diagnostic?.last_error) return ''
  const failureAt = Date.parse(diagnostic.last_error_at ?? '')
  const checkedAt = Date.parse(diagnostic.checked_at ?? '')
  if (Number.isFinite(failureAt) && Number.isFinite(checkedAt) && failureAt < checkedAt) return ''
  return diagnostic.last_error
}
