import { LoaderCircle } from 'lucide-react'
import type { CoordinatedServerUpdate } from '@shared/types'
import { t } from '../lib/i18n'

export function updateDescription(server: CoordinatedServerUpdate): string {
  if (server.phase === 'pending' && server.continuationAvailable === false && server.operationTargetVersion === server.targetVersion) {
    return t('coordinatedUpdate.legacyIdleHelp')
  }
  const raw = server.message.trim()
  if (server.phase === 'pending' && server.preparationPhase === 'ready' && server.blockerCounts) {
    const counts = server.blockerCounts
    const parts = ([['active_runs', 'runs'], ['queued_turns', 'queued'],
      ['provider_background_tasks', 'background'], ['in_flight_server_changes', 'changes']] as const)
      .flatMap(([field, label]) => {
        const count = counts[field]
        return Number.isSafeInteger(count) && count > 0
          ? [t(`coordinatedUpdate.wait.${label}.${count === 1 ? 'one' : 'many'}`, { count })] : []
      })
    if (parts.length) return t('coordinatedUpdate.wait.work', { work: parts.join(t('coordinatedUpdate.wait.separator')) })
  }
  if (/\b429\b|too many requests|temporarily limited update requests/i.test(raw)) {
    if (/temporarily limited update requests/i.test(raw) && /try again in \d+ seconds/i.test(raw)) return raw
    return t('coordinatedUpdate.busyHelp')
  }
  if (/channel.*(?:differs|preserv|conflict)|cannot change.*channel/i.test(raw)) return t('coordinatedUpdate.channelHelp')
  if (/signed server release descriptor is invalid|paired server release signature is invalid/i.test(raw)) return t('coordinatedUpdate.verificationHelp')
  if (/\b(?:401|403)\b|unauthori[sz]ed|authentication|sign in|access token/i.test(raw)) return t('coordinatedUpdate.authHelp', { name: server.name })
  if (/previous server update could not be safely finalized/i.test(raw)) return t('coordinatedUpdate.previousUpdateHelp', { name: server.name })
  if (/\bENOSPC\b|no space left on device/i.test(raw)) return t('coordinatedUpdate.diskHelp')
  if (/\b(?:EACCES|EPERM)\b|permission denied/i.test(raw)) return t('coordinatedUpdate.permissionHelp')
  if (server.phase === 'offline') return t('coordinatedUpdate.offlineHelp', { name: server.name })
  // Keep concrete server explanations visible. Only protocol wrappers and a
  // multiline stack trace belong in the optional diagnostic disclosure.
  const lines = raw.split('\n').map(line => line.trim()).filter(Boolean)
  const explanation = raw.startsWith('Traceback')
    ? [...lines].reverse().find(line => /^(?:\w*Error|\w*Exception):/.test(line)) || lines[0]
    : lines[0]
  return explanation?.replace(/^(?:Error:\s*|HTTP(?: Error)? \d{3}:\s*)/, '')
    || t('coordinatedUpdate.missingStatus', { name: server.name })
}

export function CoordinatedServerUpdateRow({ name, url, version, server }: {
  name: string
  url?: string
  version?: string
  server?: CoordinatedServerUpdate
}) {
  const needsRetry = server && (server.paused || ['failed', 'blocked', 'offline'].includes(server.phase))
  const busy = server && !server.paused && ['checking', 'updating'].includes(server.phase)
  const description = server && updateDescription(server)

  return <div className="app-settings-row coordinated-server-update-row">
    <div className="app-settings-row-copy">
      <strong>{name} <small>{version ? `AgentsServer ${version}` : t('settings.versionUnavailable')}</small></strong>
      {url && <span>{url}</span>}
      {server && server.phase !== 'current' && <span role="status" aria-live="polite">{description}</span>}
      {needsRetry && server.message && server.message !== description && <details className="coordinated-update-details">
        <summary>{t('coordinatedUpdate.details')}</summary>
        <p>{server.message}</p>
      </details>}
    </div>
    {server && <div className="app-settings-actions">
      <span className="app-settings-value">{busy && <LoaderCircle className="spin" size={13} />}{t(`coordinatedUpdate.${server.phase}`)}</span>
    </div>}
  </div>
}
