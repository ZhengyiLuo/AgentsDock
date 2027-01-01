import { useEffect, useId, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { t } from '@shared/i18n'
import type { CustomModelBackend, CustomModels } from '@shared/custom-models'
import { useAppStore } from '../store/app-store'
import { trackOperation } from '../lib/analytics'
import { endpointModelReference } from '../lib/endpoint-model-reference'

/** Discovery/default changes do not run inference; pending setup adds an explicit check. */
export function CustomModelSettings({ providerAccountId, backend, active, onSaved, verifyOnSelect = false, baseURL }: {
  providerAccountId?: string; backend: CustomModelBackend; active: boolean; onSaved: () => void; verifyOnSelect?: boolean; baseURL?: string | null
}) {
  const profileId = useAppStore(state => state.activeProfileId)
  const profileGeneration = useAppStore(state => state.profileGeneration)
  const connected = useAppStore(state => state.connected)
  const [catalog, setCatalog] = useState<CustomModels | null>(null)
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [manual, setManual] = useState(false)
  const [manualModel, setManualModel] = useState('')
  const [checkResult, setCheckResult] = useState<string | null>(null)
  const serial = useRef(0)
  const id = useId()
  useEffect(() => {
    const request = ++serial.current
    setCatalog(null); setSelected(''); setFailed(false); setLoading(false); setSaving(false); setManual(false); setManualModel(''); setCheckResult(null)
    if (!active || !connected || !profileId) return
    const api = window.agentsDock.customModels
    if (!api) { setFailed(true); return }
    setLoading(true)
    void api.read({ profileId, profileGeneration, providerAccountId }, backend).then(value => {
      if (serial.current !== request) return
      setCatalog(value); setSelected(value.default_model ?? '')
    }).catch(() => { if (serial.current === request) setFailed(true) })
      .finally(() => { if (serial.current === request) setLoading(false) })
    return () => { serial.current++ }
  }, [active, connected, profileId, profileGeneration, backend, providerAccountId, reload])
  async function save(model: string) {
    if (!catalog || !profileId || !connected || loading || saving || !window.agentsDock.customModels || (verifyOnSelect && !model)) return
    const verifier = window.agentsDock.providerConnections
    if (verifyOnSelect && !verifier) { setFailed(true); return }
    const request = ++serial.current
    setSelected(model); setSaving(true); setFailed(false); setCheckResult(null)
    try {
      const result = await trackOperation('provider_default_model_saved', () => window.agentsDock.customModels!.save({ profileId, profileGeneration, providerAccountId }, backend,
        { model: model || null, expected_revision: catalog.revision }), () => true, { backend })
      if (serial.current !== request) return
      setCatalog({ ...catalog, ...result })
      if (verifyOnSelect && verifier && (backend === 'claude' || backend === 'opencode' || backend === 'gemini')) {
        await verifier.request({ profileId, profileGeneration, providerAccountId }, backend, 'check', { expected_revision: Number(result.revision) })
        if (serial.current !== request) return
      }
      onSaved()
    } catch { if (serial.current === request) { setSelected(catalog.default_model ?? ''); setFailed(true) } }
    finally { if (serial.current === request) setSaving(false) }
  }
  async function check() {
    if (!catalog || !profileId || !selected || saving || loading || !window.agentsDock.customModels?.check) return
    const request = ++serial.current
    setSaving(true); setFailed(false); setCheckResult(null)
    try {
      const result = await window.agentsDock.customModels.check({ profileId, profileGeneration, providerAccountId }, backend,
        { model: selected, expected_revision: catalog.revision })
      if (serial.current !== request) return
      setCheckResult(result.status)
      setCatalog({ ...catalog, models: catalog.models?.map(row => row.value === selected
        ? { ...row, locked: ['unsupported', 'model_unavailable'].includes(result.status) } : row) })
    } catch { if (serial.current === request) setFailed(true) }
    finally { if (serial.current === request) setSaving(false) }
  }
  if (!active) return null
  const options = catalog?.models ?? []
  const missing = selected && !options.some(option => option.value === selected)
  const reference = endpointModelReference(baseURL ?? '')
  const manualValid = /^[\x21-\x7e]{1,256}$/.test(manualModel.trim())
  return <div className="custom-model-settings">
    <div className="codex-auth-settings-heading"><label htmlFor={id}>{t('customModels.default')}</label>{saving && <LoaderCircle size={14} className="spin" />}</div>
    {verifyOnSelect && <small>{t('customModels.verifyOnSelect')}</small>}
    {loading ? <small role="status">{t('customModels.loading')}</small> : catalog && <>
      <select id={id} value={selected} disabled={saving || !options.length} onChange={event => void save(event.target.value)}>
          <option value="" disabled={verifyOnSelect}>{t('customModels.choose')}</option>
          {missing && <option value={selected} disabled>{selected} · {t('customModels.notListed')}</option>}
          {options.map(option => <option key={option.value} value={option.value} disabled={option.locked}>{option.label === option.value ? option.label : `${option.label} (${option.value})`}{option.locked ? ` · ${t('customModels.check.unavailable')}` : ''}</option>)}
        </select>
      {missing && <small>{t('customModels.notListedHelp')}</small>}
      {catalog.discovery_status === 'partial' && <small>{t('customModels.partial')}</small>}
      {['unavailable', 'authentication_failed'].includes(catalog.discovery_status ?? '') && <small role="status">{t('customModels.stale')}</small>}
      {!options.length && <small>{t('customModels.empty')}</small>}
      {verifyOnSelect && selected && <button type="button" className="quiet-button" disabled={saving} onClick={() => void save(selected)}>{t('customModels.verify')}</button>}
      {baseURL && <>
        {!manual ? <button type="button" className="quiet-button" disabled={saving} onClick={() => setManual(true)}>{t('customModels.manual')}</button>
          : <form className="codex-auth-settings-form" onSubmit={event => { event.preventDefault(); if (manualValid) void save(manualModel.trim()) }}>
            <label htmlFor={`${id}-manual`}>{t('connections.model')}</label>
            <input id={`${id}-manual`} value={manualModel} maxLength={256} disabled={saving} autoComplete="off" spellCheck={false} onChange={event => setManualModel(event.target.value)} />
            <small>{reference ? <a href={reference.url} onClick={event => { event.preventDefault(); void window.agentsDock.native.openExternal(reference.url) }}>{t('connections.modelList', { provider: reference.provider })}</a> : t('connections.modelListUnknown')}</small>
            <button type="submit" className="quiet-button" disabled={saving || !manualValid}>{t('customModels.save')}</button>
          </form>}
      </>}
    </>}
    {catalog?.check_available && selected && selected !== 'auto' && !verifyOnSelect && <>
      <small>{t('customModels.checkHelp')}</small>
      <button type="button" className="quiet-button" disabled={saving || loading} onClick={() => void check()}>{t('customModels.check')}</button>
    </>}
    {checkResult && <small role="status">{t(checkResult === 'verified' ? 'customModels.check.verified'
      : ['unsupported', 'model_unavailable'].includes(checkResult) ? 'customModels.check.unavailable'
      : checkResult === 'rate_limited' ? 'customModels.check.rateLimited'
      : checkResult === 'authentication_failed' ? 'customModels.check.authFailed' : 'customModels.check.inconclusive')}</small>}
    {failed && <small role="alert" className="codex-auth-settings-error">{t('customModels.failed')}</small>}
    <button type="button" className="quiet-button" disabled={loading || saving} onClick={() => setReload(value => value + 1)}>{t('customModels.refresh')}</button>
  </div>
}
