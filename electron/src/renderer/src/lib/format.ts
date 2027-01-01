import type { Backend, CodexProvider, RuntimeCatalog, Session } from '@shared/types'
import { getLocale, t, type Locale } from '@shared/i18n'
import { runtimeBackendCatalogFor, runtimeEffortOptions } from '@shared/runtime-catalog'

export function backendLabel(backend: Backend, codexProvider?: CodexProvider): string {
  if (backend === 'cursor' && codexProvider === 'custom') return t('connections.cursorKey')
  if (backend === 'codex' && codexProvider === 'custom') return t('codexProvider.label')
  if (codexProvider === 'custom') return t('connections.chatLabel', { provider: backend === 'gemini' ? 'Gemini' : backend === 'opencode' ? 'OpenCode' : 'Claude' })
  if (backend === 'gemini') return 'Gemini'
  if (backend === 'codex') return 'Codex'
  if (backend === 'cursor') return 'Cursor'
  if (backend === 'opencode') return 'OpenCode'
  return 'Claude'
}

export function formatTime(value?: string | null, locale: Locale = getLocale()): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const now = new Date()
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date)
  if (date.toDateString() === now.toDateString()) return t('editor.timeToday', { time }, locale)
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return t('editor.timeYesterday', { time }, locale)
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date)
}

export function formatBytes(bytes?: number | null): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes; let index = 0
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1 }
  return `${index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`
}

export function formatDuration(seconds?: number | null): string {
  if (!seconds || seconds < 0) return t('editor.durationSeconds', { seconds: 0 })
  if (seconds < 60) return t('editor.durationSeconds', { seconds: Math.floor(seconds) })
  if (seconds < 3600) return t('editor.durationMinutes', { minutes: Math.floor(seconds / 60), seconds: Math.floor(seconds % 60) })
  return t('editor.durationHours', { hours: Math.floor(seconds / 3600), minutes: Math.floor((seconds % 3600) / 60) })
}

export function runtimeLabel(session: Session, catalog?: RuntimeCatalog | null): string {
  const scoped = session.provider_account_id && catalog?.provider_account_id !== session.provider_account_id ? null : catalog
  const backend = runtimeBackendCatalogFor(scoped, session.backend, (session.provider_connection === 'custom' ? 'custom' : session.codex_provider), (session.provider_connection_catalog ?? session.codex_provider_catalog))
  const custom = session.backend === 'codex' && (session.provider_connection === 'custom' ? 'custom' : session.codex_provider) === 'custom'
  const model = session.model?.trim()
  const effort = session.backend === 'cursor' || session.backend === 'opencode' ? '' : session.effort?.trim()
  const modelLabel = model
    ? backend?.models.find(option => option.value === model)?.label ?? model
    : backend?.models.find(option => option.value === (backend.default_model ?? ''))?.label ?? (backend?.default_model?.trim() || (custom ? t('codexProvider.chooseModel') : session.backend === 'claude' ? 'Sonnet' : session.backend === 'codex' ? 'GPT' : session.backend === 'opencode' ? t('opencode.defaultModel') : 'Auto'))
  const supportedEfforts = custom ? runtimeEffortOptions(scoped, session.backend, session.model, null, (session.provider_connection === 'custom' ? 'custom' : session.codex_provider), (session.provider_connection_catalog ?? session.codex_provider_catalog)) : null
  const effortLabel = session.backend === 'cursor' || session.backend === 'opencode'
    ? null
    : effort
      ? supportedEfforts ? supportedEfforts.find(option => option.value === effort)?.label : backend?.efforts.find(option => option.value === effort)?.label ?? effort
      : custom ? null : backend?.default_effort
  const accountName = session.provider_account_id ? catalog?.provider_accounts?.find(account => account.id === session.provider_account_id)?.name : null
  return [accountName, modelLabel, effortLabel].filter(Boolean).join(' · ')
}

export function shortId(value?: string | null): string {
  return value?.trim() ? value.slice(0, 10) : '–'
}

export function titleCase(value: string): string {
  return value.replace(/_/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase())
}
