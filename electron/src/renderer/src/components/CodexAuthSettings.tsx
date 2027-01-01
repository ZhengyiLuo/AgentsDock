import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { CheckCircle2, KeyRound, LoaderCircle, RefreshCw } from 'lucide-react'
import { t } from '@shared/i18n'
import type { CodexAuthStatus, CodexProviderConfiguration, CodexProviderTestResult, CodexServerSettingsScope } from '@shared/types'
import { useLocale } from '../lib/i18n'
import { trackOperation } from '../lib/analytics'
import { flushEndpointDraft, queueEndpointDraft, readEndpointDraft } from '../lib/endpoint-draft'
import { CustomModelSettings } from './CustomModelSettings'
import { EndpointMenu } from './EndpointMenu'
import { CodexModelCompatibilityCheck } from './CodexModelCompatibilityCheck'
import './CodexAuthSettings.css'
import './ProviderConnectionSettings.css'
import { NativeProviderSignIn } from './NativeProviderSignIn'

type AuthFailure = 'admin' | 'update' | 'connection' | 'readFailed' | 'reloadUnavailable'
type ProviderFailure = 'providerAdmin' | 'providerUpdate' | 'providerBusy' | 'providerInvalid' | 'providerConnection' | 'providerFailed'

function providerFailure(reason: unknown): ProviderFailure {
  const message = reason instanceof Error ? reason.message : String(reason)
  if (/CODEX_PROVIDER_ADMIN/.test(message)) return 'providerAdmin'
  if (/CODEX_PROVIDER_UPDATE/.test(message)) return 'providerUpdate'
  if (/CODEX_PROVIDER_BUSY/.test(message)) return 'providerBusy'
  if (/CODEX_PROVIDER_INVALID/.test(message)) return 'providerInvalid'
  if (/CODEX_PROVIDER_CONNECTION/.test(message)) return 'providerConnection'
  return 'providerFailed'
}

function authFailure(reason: unknown): AuthFailure {
  const message = reason instanceof Error ? reason.message : String(reason)
  if (/CODEX_AUTH_ADMIN|\b(?:401|403)\b|unauthori[sz]ed|forbidden/i.test(message)) return 'admin'
  if (/CODEX_AUTH_UPDATE|\b(?:404|405|501)\b|not found|not implemented|method not allowed/i.test(message)) return 'update'
  if (/CODEX_AUTH_CONNECTION/i.test(message)) return 'connection'
  if (/CODEX_AUTH_BUSY/i.test(message)) return 'reloadUnavailable'
  return 'readFailed'
}

export function CodexAuthSettings({ connected, profileId, profileGeneration, serverTitle, providerAccountId, onAPIStatus, onNativeStatus, expanded }: {
  connected: boolean
  profileId: string | null
  profileGeneration: number
  providerAccountId?: string
  serverTitle?: string
  onAPIStatus?: (value: boolean) => void
  onNativeStatus?: (value: boolean) => void
  expanded?: boolean
}) {
  useLocale()
  const fieldId = useId()
  const draftProfile = providerAccountId ? JSON.stringify([profileId, providerAccountId]) : profileId
  const [status, setStatus] = useState<CodexAuthStatus | null>(null)
  const [statusScope, setStatusScope] = useState<CodexServerSettingsScope | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [hasKey, setHasKey] = useState(false)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<AuthFailure | null>(null)
  const [reload, setReload] = useState(0)
  const [provider, setProvider] = useState<CodexProviderConfiguration | null>(null)
  const [providerScope, setProviderScope] = useState<CodexServerSettingsScope | null>(null)
  const [providerLoading, setProviderLoading] = useState(false)
  const [providerReadFailed, setProviderReadFailed] = useState(false)
  const [providerError, setProviderError] = useState<ProviderFailure | null>(null)
  const [providerNotice, setProviderNotice] = useState<'providerSaved' | 'providerReset' | null>(null)
  const [baseURL, setBaseURL] = useState('https://api.openai.com/v1')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; status: CodexProviderTestResult['status']; revision: number } | null>(null)
  const providerRequestRef = useRef(0)
  const testRequestRef = useRef(0)
  const draftRevisionRef = useRef(0)
  const requestRef = useRef(0)
  const scopeRef = useRef({ connected, profileId, profileGeneration })
  scopeRef.current = { connected, profileId, profileGeneration }
  const keyInputRef = useRef<HTMLInputElement | null>(null)
  const endpointInputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    const flush = () => flushEndpointDraft(draftProfile, 'codex')
    window.addEventListener('pagehide', flush)
    return () => { window.removeEventListener('pagehide', flush); flush() }
  }, [draftProfile])

  // Keep credentials out of React state and clear even a detached input when the
  // form, selected server, or settings dialog closes.
  const attachKeyInput = useCallback((input: HTMLInputElement | null) => {
    if (keyInputRef.current && keyInputRef.current !== input) keyInputRef.current.value = ''
    keyInputRef.current = input
  }, [])

  function clearKey() {
    if (keyInputRef.current) keyInputRef.current.value = ''
    setHasKey(false)
  }

  function ownsRequest(request: number, scope: CodexServerSettingsScope) {
    return request === requestRef.current && ownsScope(scope)
  }

  function ownsScope(scope: CodexServerSettingsScope) {
    return scopeRef.current.connected
      && scopeRef.current.profileId === scope.profileId
      && scopeRef.current.profileGeneration === scope.profileGeneration
  }

  function invalidateTest() {
    testRequestRef.current += 1
    draftRevisionRef.current += 1
    setTesting(false)
    setTestResult(null)
    setProviderError(null)
    setProviderNotice(null)
  }

  useEffect(() => {
    const request = ++requestRef.current
    clearKey()
    setStatus(null)
    setStatusScope(null)
    setFormOpen(false)
    setError(null)
    setSaving(false)
    setProvider(null)
    setProviderScope(null)
    setProviderLoading(false)
    setProviderReadFailed(false)
    setProviderNotice(null)
    providerRequestRef.current += 1
    invalidateTest()
    const read = window.agentsDock.codex?.auth
    setLoading(!providerAccountId && connected && Boolean(profileId) && typeof read === 'function')
    if (connected && profileId) {
      const scope = { profileId, profileGeneration, providerAccountId }
      if (!providerAccountId && typeof read !== 'function') setError('update')
      else if (!providerAccountId && read) void read(scope).then(next => {
        if (!ownsRequest(request, scope)) return
        setStatus(next)
        setStatusScope(scope)
      }).catch(reason => {
        if (ownsRequest(request, scope)) {
          const failure = authFailure(reason)
          setError(failure)
          setStatusScope(scope)
        }
      }).finally(() => {
        if (ownsRequest(request, scope)) setLoading(false)
      })
      void loadProviderConfiguration(true)
    }
    return () => {
      requestRef.current += 1
      providerRequestRef.current += 1
      testRequestRef.current += 1
    }
  }, [connected, profileId, profileGeneration, providerAccountId, reload])

  useEffect(() => {
    if (formOpen && !providerLoading) endpointInputRef.current?.focus()
  }, [formOpen, providerLoading])

  const scopeMatches = statusScope?.profileId === profileId && statusScope?.profileGeneration === profileGeneration
  const currentStatus = connected && scopeMatches ? status : null
  async function reloadNativeLogin() {
    if (!connected || !profileId || loading || saving) return
    if (!currentStatus?.login_reload_available || typeof window.agentsDock.codex?.reloadAuth !== 'function') {
      // Older servers retain a read-only account recheck. Never emulate a
      // missing reload API with the catalog's legacy side-effectful GET.
      setReload(value => value + 1)
      return
    }
    const scope = { profileId, profileGeneration, providerAccountId }
    const request = ++requestRef.current
    setLoading(true)
    setError(null)
    try {
      const next = await window.agentsDock.codex.reloadAuth(scope)
      if (!ownsRequest(request, scope)) return
      setStatus(next)
      setStatusScope(scope)
    } catch (reason) {
      if (ownsRequest(request, scope)) setError(authFailure(reason))
    } finally {
      if (ownsRequest(request, scope)) setLoading(false)
    }
  }
  // Endpoint configuration has its own authorization and readiness checks.
  // A failed normal-account read must not strand the endpoint recovery flow.
  const canOpenSettings = connected && profileId != null && !saving
  const showForm = formOpen && connected && profileId != null
  const providerScopeMatches = providerScope?.profileId === profileId && providerScope?.profileGeneration === profileGeneration
  const currentProvider = connected && providerScopeMatches ? provider : null
  const providerEditable = connected && profileId != null && providerScopeMatches && currentProvider?.available === true
    && !saving && !providerLoading && !providerReadFailed
    && providerError !== 'providerAdmin' && providerError !== 'providerUpdate'
  const canResetProvider = providerEditable && currentProvider?.configured || canOpenSettings && !providerLoading && providerReadFailed
  const providerDraftComplete = Boolean(baseURL.trim() && hasKey)
  const tested = testResult?.ok === true && testResult.status === 'ready' && testResult.revision === draftRevisionRef.current

  async function loadProviderConfiguration(initial = false) {
    if (!connected || !profileId || !initial && !canOpenSettings) return
    clearKey()
    invalidateTest()
    setProviderLoading(true)
    setProviderReadFailed(false)
    const scope = { profileId, profileGeneration, providerAccountId }
    const request = ++providerRequestRef.current
    try {
      const read = window.agentsDock.codex?.provider
      if (typeof read !== 'function') { setProviderError('providerUpdate'); return }
      const next = await read(scope)
      if (request !== providerRequestRef.current || !ownsScope(scope)) return
      setProvider(next)
      setProviderScope(scope)
      setBaseURL(readEndpointDraft(draftProfile, 'codex')?.baseURL ?? next.base_url ?? 'https://api.openai.com/v1')
    } catch (reason) {
      if (request === providerRequestRef.current && ownsScope(scope)) {
        const failure = providerFailure(reason)
        setProviderError(failure)
        setProviderReadFailed(failure === 'providerFailed')
      }
    } finally {
      if (request === providerRequestRef.current && ownsScope(scope)) setProviderLoading(false)
    }
  }

  async function testConnection() {
    if (!providerEditable || !providerDraftComplete || testing || !profileId || !keyInputRef.current) return
    const scope = { profileId, profileGeneration, providerAccountId }
    const request = ++testRequestRef.current
    const revision = draftRevisionRef.current
    let apiKey = keyInputRef.current.value.trim()
    setTesting(true)
    setTestResult(null)
    setProviderError(null)
    try {
      const test = window.agentsDock.codex?.testProvider
      if (typeof test !== 'function') { setProviderError('providerUpdate'); return }
      const pending = trackOperation('provider_connection_tested', () => test(scope, { base_url: baseURL.trim(), api_key: apiKey }), value => value.ok, { backend: 'codex' })
      apiKey = ''
      const next = await pending
      if (request !== testRequestRef.current || !ownsScope(scope) || revision !== draftRevisionRef.current) return
      // Provider messages may echo credentials. Render only our fixed catalog.
      setTestResult({ ok: next.ok, status: next.status, revision })
    } catch (reason) {
      if (request === testRequestRef.current && ownsScope(scope)) setProviderError(providerFailure(reason))
    } finally {
      apiKey = ''
      if (request === testRequestRef.current && ownsScope(scope)) setTesting(false)
    }
  }

  async function saveProvider() {
    if (!providerEditable || !currentProvider?.connection_check_available || !providerDraftComplete || !profileId || !keyInputRef.current) return
    const scope = { profileId, profileGeneration, providerAccountId }
    const request = ++providerRequestRef.current
    let apiKey = keyInputRef.current.value.trim()
    invalidateTest()
    setSaving(true)
    try {
      const save = window.agentsDock.codex?.setProvider
      if (typeof save !== 'function') { setProviderError('providerUpdate'); return }
      const pending = trackOperation('provider_connection_saved', () => save(scope, { base_url: baseURL.trim(), api_key: apiKey, verify_connection: true }), value => value.configured, { backend: 'codex' })
      apiKey = ''
      const next = await pending
      if (request !== providerRequestRef.current || !ownsScope(scope)) return
      setProvider(next)
      setProviderScope(scope)
      if (!next.configured) { setProviderError('providerFailed'); return }
      clearKey()
      setProviderNotice('providerSaved')
      setFormOpen(false)
    } catch (reason) {
      if (request === providerRequestRef.current && ownsScope(scope)) setProviderError(providerFailure(reason))
    } finally {
      apiKey = ''
      if (request === providerRequestRef.current && ownsScope(scope)) { clearKey(); setSaving(false) }
    }
  }

  async function resetProvider() {
    if (!canResetProvider || !profileId) return
    const scope = { profileId, profileGeneration, providerAccountId }
    const request = ++providerRequestRef.current
    clearKey()
    invalidateTest()
    setSaving(true)
    try {
      const reset = window.agentsDock.codex?.resetProvider
      if (typeof reset !== 'function') { setProviderError('providerUpdate'); return }
      const next = await trackOperation('provider_connection_forgotten', () => reset(scope), value => !value.configured, { backend: 'codex' })
      if (request !== providerRequestRef.current || !ownsScope(scope)) return
      setProvider(next)
      setProviderScope(scope)
      if (next.configured) { setProviderError('providerFailed'); return }
      setProviderReadFailed(false)
      setProviderNotice('providerReset')
      setFormOpen(false)
    } catch (reason) {
      if (request === providerRequestRef.current && ownsScope(scope)) setProviderError(providerFailure(reason))
    } finally {
      if (request === providerRequestRef.current && ownsScope(scope)) setSaving(false)
    }
  }

  function cancelForm() {
    flushEndpointDraft(draftProfile, 'codex')
    clearKey()
    invalidateTest()
    providerRequestRef.current += 1
    setProviderLoading(false)
    setProviderReadFailed(false)
    setFormOpen(false)
  }

  const account = currentStatus?.auth_mode === 'apiKey' ? t('codexAuth.apiKey')
    : currentStatus?.auth_mode === 'chatgpt' ? [t('codexAuth.chatgpt'), currentStatus.email, currentStatus.plan_type].filter(Boolean).join(' · ')
      : currentStatus?.auth_mode === 'other' ? t('codexAuth.other')
        : currentStatus?.requires_openai_auth === false ? t('codexAuth.notRequired') : t('codexAuth.signedOut')

  const nativeSignedIn = !loading && !error && currentStatus?.available === true
    && (currentStatus.auth_mode === 'chatgpt' || currentStatus.auth_mode === 'apiKey')
  const apiVerified = !providerLoading && !saving && !testing && !showForm && !providerError && !providerReadFailed
    && currentProvider?.configured === true && currentProvider.connection_verified === true
  useEffect(() => { onAPIStatus?.(apiVerified); onNativeStatus?.(nativeSignedIn) }, [apiVerified, nativeSignedIn, onAPIStatus, onNativeStatus])
  return <>{!providerAccountId && <section className={`codex-auth-settings ${nativeSignedIn ? 'connection-connected' : 'connection-unconfirmed'}`} aria-label={t('codexAuth.title')} aria-busy={loading}>
    <span className="codex-auth-settings-icon">{nativeSignedIn ? <CheckCircle2 size={18} /> : <KeyRound size={17} />}</span>
    <div className="codex-auth-settings-copy">
      <div className="codex-auth-settings-heading">
        <div><strong>{t('codexAuth.title')}</strong>{serverTitle && <small>{serverTitle}</small>}</div>
        <div className="codex-auth-settings-actions">
          <button type="button" className="quiet-button" disabled={!connected || !profileId || loading || saving}
            onClick={() => { void reloadNativeLogin() }}>
            {loading ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}{t(currentStatus?.login_reload_available ? 'codexAuth.reloadLogin' : 'codexAuth.recheck')}
          </button>
        </div>
      </div>
      <small>{!connected || !profileId ? t('codexAuth.connect') : loading ? t('codexAuth.loading')
        : currentStatus?.available === false ? t('codexAuth.nativeRequired') : currentStatus ? account : t('codexAuth.unknown')}</small>
      {!nativeSignedIn && !loading && <NativeProviderSignIn backend="codex" disabled={!connected} />}
      {currentStatus?.login_reload_available && <small>{t(currentStatus.login_reload_pending ? 'codexAuth.reloadPending' : 'codexAuth.reloadHelp')}</small>}
      {error && <small className="codex-auth-settings-error" role="alert">{t(`codexAuth.${error}`)}</small>}
    </div>
  </section>}
  <section className={`codex-auth-settings provider-connection ${apiVerified ? 'connection-connected' : 'connection-unconfirmed'}`} aria-label={t('connections.title', { provider: 'Codex' })} aria-busy={saving || providerLoading || testing}>
    <span className="codex-auth-settings-icon">{apiVerified ? <CheckCircle2 size={18} /> : <KeyRound size={17} />}</span>
    <div className="codex-auth-settings-copy">
      <div className="codex-auth-settings-heading">
        <div><strong>{t('connections.customAPI')}</strong></div>
        {!showForm && (currentProvider?.configured || providerReadFailed
          ? <EndpointMenu disabled={!canResetProvider} scopeKey={`${profileId}:${profileGeneration}:${currentProvider?.credential_id}`} onForget={() => void resetProvider()} />
          : <button type="button" className="primary-button" disabled={!canOpenSettings} onClick={() => {
          clearKey(); invalidateTest(); setFormOpen(true)
          if (!currentProvider && !providerReadFailed && !providerLoading) void loadProviderConfiguration()
        }}>{t('connections.configure')}</button>)}
      </div>
      <small role="status" className={apiVerified ? 'provider-connection-verified' : ''}>
        {apiVerified && <CheckCircle2 size={14} aria-hidden="true" />}
        {providerLoading || saving ? t('connections.working') : showForm ? t('connections.draft')
          : providerError || providerReadFailed || !currentProvider ? t('connections.unavailable') : apiVerified ? t('connections.verified')
            : currentProvider?.configured ? t('connections.saved') : t('connections.empty')}
      </small>
      {currentProvider?.configured && !showForm && <small>{currentProvider.base_url}</small>}
      {currentProvider?.configured && !showForm && !apiVerified && <button type="button" className="quiet-button" disabled={!canOpenSettings} onClick={() => { clearKey(); invalidateTest(); setFormOpen(true) }}>{t('connections.configure')}</button>}
      <CustomModelSettings providerAccountId={providerAccountId} backend="codex" active={expanded === true && apiVerified} onSaved={() => setReload(value => value + 1)} />
      {showForm && <form className="codex-auth-settings-form" onSubmit={event => { event.preventDefault(); void saveProvider() }}>
        {providerLoading && <small>{t('codexAuth.providerLoading')}</small>}
        <small>{t('connections.draftHelp')}</small>
        <div className="codex-auth-endpoint-fields">
          {currentProvider?.available === false && <small>{t('codexAuth.nativeRequired')}</small>}
          <label htmlFor={`${fieldId}-endpoint`}>{t('codexAuth.baseURL')} <span aria-hidden="true" className="provider-field-requirement">{t('connections.required')}</span></label>
          <input ref={endpointInputRef} id={`${fieldId}-endpoint`} aria-label={t('codexAuth.baseURL')} required type="url" value={baseURL} disabled={!providerEditable} autoComplete="off" spellCheck={false}
            onChange={event => {
              setBaseURL(event.currentTarget.value); invalidateTest()
              queueEndpointDraft(draftProfile, 'codex', { baseURL: event.currentTarget.value, model: '', protocol: 'responses', authHeader: 'bearer' })
            }} />
        </div>
        <div className="provider-connection-field"><label htmlFor={`${fieldId}-protocol`}>{t('connections.protocol')}</label>
          <select id={`${fieldId}-protocol`} disabled value="responses"><option value="responses">OpenAI Responses</option></select></div>
        <div className="provider-connection-field"><label htmlFor={`${fieldId}-auth`}>{t('connections.authHeader')}</label>
          <select id={`${fieldId}-auth`} disabled value="bearer"><option value="bearer">Bearer</option></select></div>
        <label htmlFor={fieldId}>{t('codexAuth.providerKey')} <span aria-hidden="true" className="provider-field-requirement">{t('connections.required')}</span></label>
        <input ref={attachKeyInput} id={fieldId} aria-label={t('codexAuth.providerKey')} required type="password" autoComplete="off" autoCapitalize="none" autoCorrect="off"
          spellCheck={false} maxLength={4096} disabled={!providerEditable} data-1p-ignore data-lpignore="true"
          onChange={event => { setHasKey(Boolean(event.currentTarget.value.trim())); invalidateTest() }} />
        <div className="codex-auth-settings-actions">
          <button type="submit" className="primary-button" disabled={!providerEditable || !currentProvider?.connection_check_available || !providerDraftComplete}>
            {saving && <LoaderCircle className="spin" size={14} />}{t(saving ? 'codexAuth.providerSaving' : 'codexAuth.providerSave')}
          </button>
          <button type="button" className="quiet-button" disabled={saving} onClick={cancelForm}>{t('codexAuth.cancel')}</button>
        </div>
        {currentProvider && !currentProvider.connection_check_available && <small role="alert">{t('codexAuth.providerUpdate')}</small>}
        <details className="provider-connection-advanced"><summary>{t('connections.advanced')}</summary>
          <small>{t('codexAuth.testHelp')}</small>
          <button type="button" className="quiet-button" disabled={!providerEditable || !providerDraftComplete || testing}
            onClick={() => { void testConnection() }}>{testing && <LoaderCircle className="spin" size={14} />}{t(testing ? 'codexAuth.testing' : 'codexAuth.test')}</button>
        {testResult && <small role={tested ? 'status' : 'alert'} className={tested ? undefined : 'codex-auth-settings-error'}>
          {t(`codexAuth.testResult.${testResult.ok && testResult.status === 'ready' ? 'ready' : testResult.status === 'ready' ? 'failed' : testResult.status}`)}
        </small>}
        </details>
      </form>}
      {showForm && providerEditable && currentProvider?.configured && !hasKey && baseURL === currentProvider.base_url && profileId && <details className="provider-connection-advanced"><summary>{t('codexProvider.check')}</summary><CodexModelCompatibilityCheck
        key={`${profileId}:${profileGeneration}:${currentProvider.credential_id ?? currentProvider.base_url}`}
        scope={{ profileId, profileGeneration, providerAccountId }} credentialId={currentProvider.credential_id} /></details>}
      {providerError && <small className="codex-auth-settings-error" role="alert">{t(`codexAuth.${providerError}`)}</small>}
      {providerNotice && providerScopeMatches && <small role="status">{t(`codexAuth.${providerNotice}`)}</small>}
    </div>
  </section></>
}
