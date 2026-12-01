import { useState } from 'react'
import { X } from 'lucide-react'
import type { AppUpdateStatus } from '@shared/types'
import { t, useLocale } from '../lib/i18n'
import { updateDescription } from './CoordinatedServerUpdateRow'

/** Hiding progress is presentation only: never cancel or restart server work. */
export function UpdateInstallProgress({ status }: { status: AppUpdateStatus }) {
  useLocale()
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null
  const servers = status.serverUpdates ?? []
  return <aside className="update-toast update-install-progress" aria-label={t('updateProgress.title', { version: status.availableVersion ?? '' })}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setDismissed(true) } }}>
    <div>
      <strong>{t('updateProgress.title', { version: status.availableVersion ?? '' })}</strong>
      <div role="status" aria-live="polite">
        <span>{servers.length ? t('updateProgress.ready', {
          ready: servers.filter(server => server.phase === 'current').length, total: servers.length
        }) : status.message || t('updateProgress.preparing')}</span>
        {servers.length > 0 && <ul>{servers.map(server => <li key={server.profileId}>
          <strong>{server.name}</strong><span>{updateDescription(server)}</span>
        </li>)}</ul>}
      </div>
      <small>{t('updateProgress.background')}</small>
    </div>
    <button type="button" className="icon-button" aria-label={t('updateProgress.dismiss')}
      title={t('updateProgress.dismiss')} onClick={() => setDismissed(true)}><X size={16} /></button>
  </aside>
}
