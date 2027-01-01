// Localized display strings use semantic catalog keys.
import { t, getLocale } from '@shared/i18n'
import { useLocale } from '../lib/i18n'
import { AlertTriangle, CheckCircle2, CircleHelp, RefreshCw, XCircle } from 'lucide-react'
import type { Backend, CodexProvider, Event, RuntimeCatalog, RuntimeDiagnostic } from '@shared/types'
import { isImportedHistoryRecord, isImportedProviderControlMetadata } from '@shared/provider-origin'
import { isNativeGoalSteerEvent, SEMANTIC_HIDDEN_EVENT_TYPES } from '@shared/semantic-timeline'
import {
  opencodeBackendAvailable,
  opencodeBackendUnavailableReason,
  cursorBackendAvailable,
  cursorBackendUnavailableReason,
  runtimeDiagnosticCurrentError,
  runtimeDiagnosticFor,
  runtimeDiagnosticLabel,
  runtimeDiagnosticNeedsAttention,
  runtimeDiagnosticTone,
  sessionRuntimeForNextTurn,
} from '@shared/runtime-catalog'
import { memo, useEffect, useRef, useState } from 'react'
import { useAppStore } from '../store/app-store'
import { eventErrorText, isTimelineError } from '../lib/timeline'
import { NativeProviderSignIn } from './NativeProviderSignIn'
import { openAIProviderSettings } from '../lib/provider-settings'
import { useAccountCatalog } from '../lib/account-catalog'
import { isCodexLoginHandoffMessage } from '@shared/codex-auth'
import { CopyErrorButton } from './CopyErrorButton'
import { TURN_SEND_UNAVAILABLE } from '@shared/server-errors'
import { isServerConnectionError } from '@shared/connection-error'

export const RuntimeHealthNotice = memo(function RuntimeHealthNotice({ backend, sessionId, codexProvider, admissionError, onConnectionRecovered }: { backend: Backend; sessionId: string; codexProvider?: CodexProvider; admissionError?: string; onConnectionRecovered?: () => void }) {
  useLocale()
  const { refreshing, recheck } = useRuntimeRecheck()
  if (admissionError === TURN_SEND_UNAVAILABLE) return <SendUnavailableNotice />
  return <RuntimeStatus backend={backend} codexProvider={codexProvider} admissionError={admissionError} onConnectionRecovered={onConnectionRecovered} compact sessionId={sessionId} refreshing={refreshing} onRecheck={recheck} />
})

function SendUnavailableNotice() {
  const label = t('connections.sendUnavailable')
  const detail = t('connections.sendUnconfirmed')
  return <div className="runtime-health-row warning compact" role="status">
    <AlertTriangle size={15} />
    <div>
      <strong>AgentsServer <span>{label}</span></strong>
      <small className="runtime-detail">{detail}</small>
    </div>
    <div className="runtime-health-actions"><CopyErrorButton text={`AgentsServer — ${label}\n${detail}`} /></div>
  </div>
}

export function RuntimeHealthPanel() {
  useLocale()
  const { refreshing, recheck } = useRuntimeRecheck()
  const cursorAdvertised = useAppStore(state => Boolean(
    state.health?.capabilities?.cursor_backend
  ))
  return <section className="runtime-health-panel">
    <header>
      <div><strong>{t('connections.nativeTitle')}</strong><small>{t('connections.nativeHelp')}</small></div>
      <button type="button" className="quiet-button" disabled={refreshing} onClick={() => void recheck()}>
        <RefreshCw className={refreshing ? 'spin' : ''} size={13} />{" "}{t("ui.RuntimeHealth.RuntimeHealthPanel.recheck_clis_a388594")}</button>
    </header>
    <div className="runtime-health-list">
      <TmuxStatus />
      <RuntimeStatus backend="claude" />
      <RuntimeStatus backend="codex" />
      {cursorAdvertised && <RuntimeStatus backend="cursor" />}
      <RuntimeStatus backend="opencode" />
    </div>
  </section>
}

export function useRuntimeRecheck() {
  const [refreshing, setRefreshing] = useState(false)
  const recheck = async () => {
    const { activeProfileId, profileGeneration } = useAppStore.getState()
    const current = () => useAppStore.getState().activeProfileId === activeProfileId && useAppStore.getState().profileGeneration === profileGeneration
    setRefreshing(true)
    try {
      const runtimeCatalog = runtimeCatalogAfterExplicitRecheck(
        await window.agentsDock.runtime.catalog(true)
      )
      if (!current()) return
      const refreshedDiagnostics = Object.fromEntries(
        Object.entries(runtimeCatalog.backends).flatMap(([backend, value]) => (
          value.diagnostic ? [[backend, value.diagnostic] as const] : []
        ))
      ) as Record<string, RuntimeDiagnostic>
      useAppStore.setState(state => ({
        runtimeCatalog,
        health: state.health && Object.keys(refreshedDiagnostics).length > 0
          ? { ...state.health, runtimes: { ...state.health.runtimes, ...refreshedDiagnostics } }
          : state.health,
        error: null,
      }))
    } catch (error) {
      if (current()) useAppStore.getState().setError(error instanceof Error ? error.message : String(error))
    } finally {
      setRefreshing(false)
    }
  }
  return { refreshing, recheck }
}

function runtimeCatalogAfterExplicitRecheck(catalog: RuntimeCatalog): RuntimeCatalog {
  let changed = false
  const backends = { ...catalog.backends }
  for (const [backend, value] of Object.entries(catalog.backends)) {
    const diagnostic = value.diagnostic
    if (diagnostic?.status !== 'ready' || !diagnostic.last_error) continue
    changed = true
    backends[backend] = {
      ...value,
      // The explicit refresh just proved the CLI is ready. Treat a preserved
      // provider failure as older than this causal observation even when the
      // server's second-resolution timestamps happen to be equal.
      diagnostic: { ...diagnostic, last_error: null, last_error_at: null },
    }
  }
  return changed ? { ...catalog, backends } : catalog
}

function TmuxStatus() {
  useLocale()
  const capability = useAppStore(state => state.health?.capabilities?.tmux)
  const tone = capability ? capability.available ? 'ready' : 'warning' : 'unknown'
  const Icon = tone === 'ready' ? CheckCircle2 : tone === 'warning' ? AlertTriangle : CircleHelp
  const label = capability ? capability.available ? 'Ready' : 'Missing' : 'Not reported'
  const detail = capability?.message || 'This AgentsServer version has not reported tmux readiness.'
  return <div className={`runtime-health-row ${tone}`} role="status">
    <Icon size={17} />
    <div>
      <strong>tmux <span>{label}</span></strong>
      <small className="runtime-detail">{detail}</small>
      {capability?.action ? <small className="runtime-action">{capability.action}</small> : null}
    </div>
  </div>
}

function RuntimeStatus({
  backend,
  codexProvider,
  admissionError,
  compact = false,
  sessionId,
  refreshing = false,
  onRecheck,
  onConnectionRecovered,
}: {
  backend: Backend
  codexProvider?: CodexProvider
  admissionError?: string
  compact?: boolean
  sessionId?: string
  refreshing?: boolean
  onRecheck?: () => Promise<void>
  onConnectionRecovered?: () => void
}) {
  useLocale()
  const providerAccountId = useAppStore(state => state.sessions.find(candidate => candidate.id === sessionId)?.provider_account_id)
  const serverHealth = useAppStore(state => state.health)
  const health = providerAccountId && serverHealth ? { ...serverHealth, runtimes: undefined } : serverHealth
  const catalog = useAccountCatalog(providerAccountId)
  const connected = useAppStore(state => state.connected)
  const profileId = useAppStore(state => state.activeProfileId)
  const profileGeneration = useAppStore(state => state.profileGeneration)
  const serverVersion = useAppStore(state => state.profiles.find(profile => profile.id === state.activeProfileId)?.serverVersion)
  const [reconnecting, setReconnecting] = useState(false)
  const noticeContext = `${profileId}:${profileGeneration}:${sessionId}:${admissionError}`
  const noticeContextRef = useRef<string | null>(noticeContext)
  noticeContextRef.current = noticeContext
  useEffect(() => {
    noticeContextRef.current = noticeContext
    return () => { noticeContextRef.current = null }
  }, [noticeContext])
  // The shared browser owns its stream recovery and has no native server
  // management bridge. Keep its existing Retry flow instead.
  const connectionFailure = compact && !window.agentsDock.sharedChat && isServerConnectionError(admissionError)
  const reconnect = async () => {
    if (!profileId || reconnecting) return
    const previousError = useAppStore.getState().error
    const current = () => {
      const state = useAppStore.getState()
      return noticeContextRef.current === noticeContext && state.activeProfileId === profileId && state.profileGeneration === profileGeneration
    }
    setReconnecting(true)
    try {
      const result = await window.agentsDock.servers.refresh(profileId, profileGeneration)
      if (!current()) return
      if (result.health?.ok === true) {
        if (useAppStore.getState().error === previousError) useAppStore.getState().setError(null)
        onConnectionRecovered?.()
      } else {
        useAppStore.getState().setError(result.profiles.find(profile => profile.id === profileId)?.lastConnectionError || t('connections.serverRetryFailed'))
      }
    } catch (error) {
      if (current()) useAppStore.getState().setError(error instanceof Error ? error.message : String(error))
    } finally { setReconnecting(false) }
  }
  const cursorCapability = backend === 'opencode' ? health?.capabilities?.opencode_backend : health?.capabilities?.cursor_backend
  // Keep compact notices independent from ordinary live timeline growth. The
  // selector still observes a newly relevant run error, but its stable string
  // prevents every event append from rerendering this subtree.
  const chatError = useAppStore(state => (
    compact && sessionId ? latestChatRunError(state.snapshots[sessionId]?.events, backend) : ''
  ))
  const customCatalog = useAppStore(state => {
    const session = state.sessions.find(candidate => candidate.id === sessionId)
    return session ? session.provider_connection_catalog ?? sessionRuntimeForNextTurn(session).codex_provider_catalog : undefined
  })
  const diagnostic = runtimeDiagnosticFor(health, catalog, backend, codexProvider, customCatalog)
  const cursorUnavailable = codexProvider !== 'custom' && (backend === 'cursor' && !cursorBackendAvailable(health, catalog) || backend === 'opencode' && !opencodeBackendAvailable(health, catalog))
  // Provider last_error is backend-wide, not session-scoped. Keep it in the
  // full Settings panel so a failure from one chat cannot leak into another
  // chat's compact composer notice.
  // Claude checks authentication during a real send. Unknown readiness, or
  // another chat's cached login failure, is not a reason to warn up front.
  // Keep installation failures visible; only show passive auth diagnostics
  // alongside an actual error from this chat's latest run.
  const passiveClaudeAuth = backend === 'claude'
    && (diagnostic?.status === 'unknown' || diagnostic?.status === 'unauthenticated')
  const providerNeedsAttention = compact
    ? cursorUnavailable || Boolean(diagnostic && diagnostic.status !== 'ready' && (!passiveClaudeAuth || chatError))
    : cursorUnavailable || runtimeDiagnosticNeedsAttention(diagnostic)
  // Only an actual failed send/run belongs above the composer. Cached login
  // status can outlive reconnection and must never demand configuration here.
  if (compact && !chatError && !admissionError) return null
  const handoffWait = backend === 'codex' && codexProvider !== 'custom'
    && isCodexLoginHandoffMessage(admissionError || chatError)
  const tone = handoffWait && !connectionFailure ? 'unknown' : connectionFailure || chatError ? 'warning' : compact && cursorUnavailable ? 'error' : admissionError ? 'warning' : !compact && diagnostic?.installed !== false
    ? connected && diagnostic?.authenticated === true && diagnostic.status === 'ready' ? 'ready' : 'unknown'
    : cursorUnavailable ? 'error' : runtimeDiagnosticTone(diagnostic)
  const Icon = tone === 'ready' ? CheckCircle2 : tone === 'error' ? XCircle : tone === 'warning' ? AlertTriangle : CircleHelp
  const provider = backend === 'claude' ? 'Claude Code' : backend === 'cursor' ? 'Cursor' : backend === 'opencode' ? 'OpenCode' : backend === 'gemini' ? 'Gemini' : codexProvider === 'custom' ? t('codexProvider.label') : 'Codex'
  const cursorUnavailableDetail = cursorUnavailable
    ? (backend === 'opencode' ? opencodeBackendUnavailableReason(health, catalog) : cursorBackendUnavailableReason(health, catalog)) || ''
    : ''
  const detail = admissionError
    || chatError
    || cursorUnavailableDetail
    || (!compact ? runtimeDiagnosticCurrentError(diagnostic) : '')
    || diagnostic?.message
    || `${provider} has not been checked yet.`
  const label = connectionFailure ? t('connections.serverCheckFailed') : handoffWait ? t('codexAuth.handoffWaiting') : !compact && !connected ? t('connections.unavailable')
    : !compact && diagnostic?.installed !== false
      ? tone === 'ready' ? t('connections.signedIn') : diagnostic?.authenticated === false ? t('codexAuth.signedOut') : t('connections.loginUnknown')
      : compact && admissionError ? t('connections.checkFailed') : compact && chatError ? 'Latest chat error' : cursorUnavailable ? 'Unavailable' : runtimeDiagnosticLabel(diagnostic)
  const cursorAction = diagnostic?.action?.trim() || cursorCapability?.action?.trim()
  const action = (connectionFailure || handoffWait) ? undefined : cursorUnavailable
    ? cursorAction && !cursorUnavailableDetail.includes(cursorAction) ? cursorAction : undefined
    : diagnostic?.action
  return <div className={`runtime-health-row ${tone} ${compact ? 'compact' : ''}`} role={tone === 'error' ? 'alert' : 'status'}>
    <Icon size={compact ? 15 : 17} />
    <div>
      <strong>{connectionFailure ? 'AgentsServer' : provider} <span>{label}</span></strong>
      {connectionFailure && <small className="runtime-detail">{t('connections.serverRetryHelp')}</small>}
      <small className="runtime-detail">{detail}</small>
      {connectionFailure && (serverVersion || health?.server_version) && <small>{t('connections.serverReportedVersion', { version: serverVersion || health!.server_version! })}</small>}
      {action ? <small className="runtime-action">{action}</small> : null}
      {!compact && !handoffWait && tone !== 'ready' && <NativeProviderSignIn key={`${backend}:${profileId}:${profileGeneration}`} backend={backend} disabled={!connected} />}
    </div>
    {compact && <div className="runtime-health-actions">
    <CopyErrorButton key={`${detail}:${action}`} text={[detail, action && !detail.includes(action) ? action : null].filter(Boolean).join('\n')} />
    {connectionFailure && <button type="button" className="quiet-button runtime-recheck-button" disabled={reconnecting || !profileId} onClick={() => void reconnect()}><RefreshCw className={reconnecting ? 'spin' : ''} size={12} />{t('connections.reconnectServer')}</button>}
    {!connectionFailure && (codexProvider === 'custom' || backend === 'gemini') && <button type="button" className="quiet-button runtime-recheck-button" onClick={() => openAIProviderSettings(backend)}>{t('connections.configure')}</button>}
    {!connectionFailure && !handoffWait && codexProvider !== 'custom' && backend !== 'gemini' && providerNeedsAttention && onRecheck
      ? <button
          type="button"
          className="quiet-button runtime-recheck-button"
          aria-label={t("ui.RuntimeHealth.RuntimeStatus.recheck_cli_status_a9bc7f2", { "provider": String(provider) })}
          disabled={refreshing}
          onClick={() => void onRecheck()}
        >
          <RefreshCw className={refreshing ? 'spin' : ''} size={12} />{" "}{t("ui.RuntimeHealth.RuntimeStatus.recheck_1f47d83")}</button>
      : null}
    </div>}
    {!compact && diagnostic?.version ? <code>{diagnostic.version}</code> : null}
  </div>
}

const chatRunEventTypes = new Set([
  'turn_started', 'turn_finished', 'turn_stopped', 'error',
  'codex_review_started', 'codex_review_finished', 'codex_shell_started', 'codex_shell_finished',
])
const backgroundEventTypes = new Set<string>(SEMANTIC_HIDDEN_EVENT_TYPES)

function isChatRunEvent(event: Event, backend: Backend): boolean {
  // A background snapshot's run_id attributes its original parent; it does
  // not make that parent the latest chat turn. Imported history is likewise
  // independent of the live turn lifecycle.
  return (!event.backend || event.backend === backend)
    && !event.subagent_id && !event.subagent_tool_id
    // Compaction publishes a separate timeline result. A failed chat turn
    // also publishes its own ordinary error, including automatic compaction failures.
    && event.purpose !== 'codex_compaction' && !event.type.startsWith('codex_compaction_')
    && !isImportedHistoryRecord(event) && !isImportedProviderControlMetadata(event)
    && !backgroundEventTypes.has(event.type)
}

function latestChatRunError(events: Event[] | undefined, backend: Backend): string {
  if (!events?.length) return ''
  let latestRunId = ''
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!isChatRunEvent(event, backend)) continue
    if (!chatRunEventTypes.has(event.type) && !isNativeGoalSteerEvent(event)) continue
    if (event.run_id) {
      latestRunId = event.run_id
      break
    }
    if (isTimelineError(event)) {
      const detail = compactError(event)
      if (detail) return detail
    }
  }
  if (!latestRunId) return ''
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event.run_id !== latestRunId || !isChatRunEvent(event, backend) || !isTimelineError(event)) continue
    const detail = compactError(event)
    if (detail) return detail
  }
  return ''
}

function compactError(event: Event): string {
  // Preserve complete commands; constrain long notices visually, not in data.
  return eventErrorText(event).trim()
}
