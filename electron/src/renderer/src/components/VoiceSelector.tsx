import { useRef, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Check, ChevronDown, LoaderCircle } from 'lucide-react'
import { t } from '@shared/i18n'
import type { WorkspaceProfileScope } from '@shared/types'
import type { VoiceSettings } from '@shared/voice'
import { voiceErrorMessage } from '../lib/voice-session'
import { GEMINI_VOICES } from '../lib/gemini-voice'
import { getWorkspacePreference, setWorkspacePreference } from '../lib/workspace-preferences'

interface VoiceSelectorProps {
  scope: WorkspaceProfileScope
  sessionId: string
  provider: 'codex' | 'gemini'
  preferenceKey: string
  disabled: boolean
}

export async function geminiVoicePreference(scope: WorkspaceProfileScope, key: string): Promise<string> {
  const saved = await getWorkspacePreference<string>(scope, key, GEMINI_VOICES[0])
  return GEMINI_VOICES.find(voice => voice === saved) ?? GEMINI_VOICES[0]
}

/** Opening the menu is the only action that reads Codex voice settings.
 * Codex owns its account preference. Gemini Live uses a local preference. */
export function VoiceSelector({ scope, sessionId, provider, preferenceKey, disabled }: VoiceSelectorProps) {
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState<VoiceSettings | null>(null)
  const [saving, setSaving] = useState('')
  const [error, setError] = useState('')
  const revision = useRef(0)
  const label = t(provider === 'gemini' ? 'voice.geminiSelection' : 'voice.codexSelection')
  async function changeOpen(value: boolean) {
    setOpen(value)
    const request = ++revision.current
    if (!value) return
    setError('')
    setSettings(null)
    try {
      const result = provider === 'codex'
        ? await window.agentsDock.voice.settings(scope, sessionId)
        : { selected: await geminiVoicePreference(scope, preferenceKey), voices: GEMINI_VOICES.map(id => ({ id, name: id })) }
      if (request === revision.current) setSettings(result)
    } catch (cause) {
      if (request === revision.current) setError(voiceErrorMessage(cause, t('voice.settingsFailed')))
    }
  }
  async function select(id: string) {
    if (saving || settings?.selected === id) return
    setSaving(id)
    setError('')
    try {
      if (provider === 'codex') await window.agentsDock.voice.select(scope, sessionId, id)
      else await setWorkspacePreference(scope, preferenceKey, id)
      setOpen(false)
    } catch (cause) {
      setError(voiceErrorMessage(cause, t('voice.settingsFailed')))
    } finally { setSaving('') }
  }
  return <DropdownMenu.Root open={open} onOpenChange={value => void changeOpen(value)}>
    <DropdownMenu.Trigger asChild>
      <button type="button" className="composer-icon voice-choose" disabled={disabled || !!saving}
        aria-label={t('voice.choose')} title={label}><ChevronDown size={13} /></button>
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content side="top" align="end" sideOffset={6} collisionPadding={8} className="menu-content voice-menu">
        <DropdownMenu.Label className="menu-label">{label}</DropdownMenu.Label>
        {error && <div role="alert">{error}</div>}
        {!error && !settings && <div className="menu-item" role="status"><LoaderCircle className="spin" size={15} />{t('voice.loading')}</div>}
        {settings && <DropdownMenu.RadioGroup value={settings.selected} onValueChange={id => void select(id)}>
          {settings.voices.map(({ id, name }) => <DropdownMenu.RadioItem key={id} value={id} className="menu-item"
            disabled={!!saving} onSelect={event => { if (id !== settings.selected) event.preventDefault() }}>
            {name}
            {saving === id ? <LoaderCircle className="spin" size={15} /> : <DropdownMenu.ItemIndicator><Check size={15} /></DropdownMenu.ItemIndicator>}
          </DropdownMenu.RadioItem>)}
        </DropdownMenu.RadioGroup>}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
}
