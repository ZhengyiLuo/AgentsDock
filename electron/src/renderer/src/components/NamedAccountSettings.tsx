import { useEffect, useId, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import type { Backend } from '@shared/types'
import { namedAccounts, type AccountAction, type NamedProviderAccount, type ProviderAccountMode } from '@shared/named-provider-accounts'
import { useAppStore } from '../store/app-store'
import { CodexAuthSettings } from './CodexAuthSettings'
import { ProviderConnectionSettings } from './ProviderConnectionSettings'

export function NamedAccountSettings({ backend }: { backend: Backend }) {
  const health = useAppStore(state => state.health)
  const catalog = useAppStore(state => state.runtimeCatalog)
  const profileId = useAppStore(state => state.activeProfileId)
  const profileGeneration = useAppStore(state => state.profileGeneration)
  const connected = useAppStore(state => state.connected)
  const accounts = namedAccounts(health, catalog).filter(row => row.backend === backend)
  const modes = health?.capabilities?.provider_accounts_v1?.modes?.[backend]
  const methodGroup = useId()
  const [name, setName] = useState('')
  const [preferredMode, setMode] = useState<ProviderAccountMode>('native')
  const mode = modes?.includes(preferredMode) ? preferredMode : modes?.[0]
  const [creating, setCreating] = useState(false)
  const [selected, setSelected] = useState<NamedProviderAccount | null>(null)
  const [command, setCommand] = useState('')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(0)
  useEffect(() => () => { request.current++ }, [profileId, profileGeneration, backend])
  if (!connected || !profileId || !mode || health?.capabilities?.provider_accounts_v1?.available !== true || !modes?.length) return null
  const scope = { profileId, profileGeneration }
  async function copyCommand() {
    const serial = request.current
    try {
      await window.agentsDock.native.writeClipboard(command)
      if (request.current === serial) setCopied(true)
    } catch { if (request.current === serial) setError(t('accounts.copyError')) }
  }
  async function run(action: AccountAction) {
    if (busy || !window.agentsDock.namedProviderAccounts) return
    const serial = ++request.current
    setBusy(true); setError(''); setCommand(''); setCopied(false); setSelected(null)
    try {
      const result = await window.agentsDock.namedProviderAccounts.manage(scope, action)
      if (request.current !== serial) return
      setSelected(result.account ?? null)
      setCommand(result.login_command ?? '')
      if (action.action === 'create') { setCreating(false); setName('') }
    } catch {
      if (request.current === serial) setError(t(action.action === 'delete' ? 'accounts.removeError' : 'accounts.error'))
    } finally { if (request.current === serial) setBusy(false) }
  }
  return <section className="codex-auth-settings"><div className="codex-auth-settings-copy">
    <div className="codex-auth-settings-heading"><strong>{t('accounts.title')}</strong>
      <button type="button" className="quiet-button" disabled={busy} onClick={() => { setCreating(!creating); setSelected(null); setError('') }}>{t('accounts.add')}</button>
    </div>
    {accounts.map(account => <button type="button" key={account.id} className="quiet-button" disabled={busy} onClick={() => { setCreating(false); void run({ action: 'read', id: account.id }) }}>
      {account.name} · {t(account.mode === 'custom' ? 'connections.customAPI' : 'connections.nativeLogin')}
    </button>)}
    {creating && <form className="codex-auth-settings-form" onSubmit={event => { event.preventDefault(); void run({ action: 'create', backend, name, mode }) }}>
      <label>{t('accounts.name')}<input required maxLength={120} value={name} onChange={event => setName(event.target.value)} /></label>
      {modes.length > 1 && <fieldset className="provider-account-methods"><legend>{t('accounts.method')}</legend>
        {modes.map(value => <label key={value}><input type="radio" name={methodGroup} value={value}
          checked={mode === value} onChange={() => setMode(value)} />
          {t(value === 'custom' ? 'connections.customAPI' : 'connections.nativeLogin')}</label>)}
      </fieldset>}
      <button className="primary-button" disabled={!name.trim() || busy}>{t('accounts.add')}</button>
    </form>}
    {selected && <div key={selected.id}><strong>{selected.name}</strong>
      {selected.mode === 'native' ? <div className="native-provider-signin-help"><small>{t('accounts.hostLogin')}</small><code className="selectable">{command}</code>
        <button type="button" className="quiet-button" onClick={() => void copyCommand()}>{t(copied ? 'accounts.copied' : 'accounts.copy')}</button></div>
        : selected.backend === 'codex' ? <CodexAuthSettings {...scope} connected={connected} providerAccountId={selected.id} expanded />
        : <ProviderConnectionSettings {...scope} connected={connected} backend={selected.backend} providerAccountId={selected.id} expanded />}
      <button type="button" className="quiet-button" disabled={busy} onClick={() => { if (window.confirm(t('accounts.confirmRemove', { name: selected.name }))) void run({ action: 'delete', id: selected.id }) }}>{t('accounts.remove')}</button>
    </div>}
    {error && <small role="alert">{error}</small>}
  </div></section>
}
