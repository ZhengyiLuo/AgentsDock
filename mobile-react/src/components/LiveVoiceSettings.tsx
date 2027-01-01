import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native'
import { Check } from 'lucide-react-native'
import type { VoiceSettings } from '../api/AgentServerClient'
import { t } from '../i18n'
import { GEMINI_VOICES, readGeminiVoice, saveGeminiVoice } from '../lib/gemini-voice'
import { voiceStages, type VoiceStage, type VoiceTiming } from '../lib/voice-timing'
import { selectedGeminiKey, selectedVoiceTarget, useLiveVoiceCall } from '../store/liveVoiceCall'
import { client } from '../store/useAppStore'
import { spacing, typography, usePalette } from '../theme'
import { Text } from './AppText'

// Mount only on explicit navigation. Opening a chat or making a Codex call
// should never wait for, or change, the account's voice preference.
export function LiveVoiceSettings({ sessionId, scope, provider }: {
  sessionId: string; scope: string; provider: 'codex' | 'gemini'
}) {
  const colors = usePalette()
  const [settings, setSettings] = useState<VoiceSettings>()
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState(false)
  const [saving, setSaving] = useState('')
  const request = useRef(0)
  function valid(id: number) {
    const current = selectedVoiceTarget(sessionId)
    return request.current === id && client.isValidated && !useLiveVoiceCall.getState().active
      && current?.key === scope && current.voiceSettings === provider
  }
  useEffect(() => {
    const id = ++request.current
    setError(false)
    setSettings(undefined)
    async function read() {
      if (!valid(id)) return
      if (provider === 'codex') return client.voiceSettings(sessionId)
      const key = selectedGeminiKey(sessionId)
      if (!key) throw new Error()
      return { selected: await readGeminiVoice(key), voices: GEMINI_VOICES.map(name => ({ id: name, name })) }
    }
    void read().then(result => { if (valid(id)) setSettings(result) },
      () => { if (valid(id)) setError(true) })
    return () => { request.current++ }
  }, [sessionId, scope, provider, retry])
  async function choose(voice: string) {
    if (!settings || settings.selected === voice || saving || !valid(request.current)) return
    const id = ++request.current
    setSaving(voice)
    try {
      let updated: VoiceSettings
      if (provider === 'codex') updated = await client.selectVoice(sessionId, voice)
      else {
        const key = selectedGeminiKey(sessionId)
        if (!key) throw new Error()
        await saveGeminiVoice(key, voice)
        updated = { ...settings, selected: voice }
      }
      if (valid(id)) setSettings(updated)
    } catch {
      if (valid(id)) setError(true)
    } finally {
      if (valid(id)) setSaving('')
    }
  }
  if (error) return <View>
    <Text accessibilityRole="alert" style={{ color: colors.text }} localize>Voice settings unavailable.</Text>
    <Pressable testID="agent-voice-retry" accessibilityRole="button" onPress={() => setRetry(v => v + 1)} style={styles.line}>
      <Text style={{ color: colors.blue }} localize>Retry</Text>
    </Pressable>
  </View>
  return <>
    <Text style={[styles.note, { color: colors.muted }]}>{t(provider === 'codex'
      ? 'Applies to this Codex account.' : 'Saved for this Gemini account on this device.')}</Text>
    {!settings ? <ActivityIndicator style={styles.note} color={colors.blue} /> : settings.voices.map(({ id, name }) => {
      const selected = settings.selected === id
      return <Pressable key={id} testID={'agent-voice-' + id} accessibilityRole="button" accessibilityLabel={name}
        accessibilityState={{ selected, disabled: !!saving, busy: saving === id }} disabled={!!saving}
        onPress={() => void choose(id)}
        style={({ pressed }) => [styles.line, { borderColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth, opacity: pressed ? 0.55 : 1 }]}>
        <Text style={[styles.name, { color: selected ? colors.blue : colors.text }]}>{name}</Text>
        {saving === id ? <ActivityIndicator color={colors.blue} /> : selected ? <Check size={20} color={colors.blue} /> : null}
      </Pressable>
    })}
  </>
}

export function formatDuration(ms: number) {
  return ms < 1000 ? t('{value} ms', { value: ms }) : t('{value} s', { value: (ms / 1000).toFixed(2) })
}

export function LiveConnectionDetails({ timing }: { timing: VoiceTiming }) {
  const colors = usePalette()
  return <>
    <Text style={[styles.note, { color: colors.muted }]}>{t('Longest step · {step}', { step: t(voiceStages[timing.slowest]) })}</Text>
    {(Object.keys(voiceStages) as VoiceStage[]).map(stage => {
      const duration = timing.durations[stage]
      if (duration === undefined) return null
      return <View key={stage} style={styles.line}>
        <Text style={[styles.name, { color: colors.text }]}>{t(voiceStages[stage])}</Text>
        <Text style={[typography.body, { color: stage === timing.slowest ? colors.blue : colors.muted }]}>{formatDuration(duration)}</Text>
      </View>
    })}
    <Text style={[styles.note, { color: colors.muted }]} localize>Server connection and audio setup run at the same time.</Text>
  </>
}

const styles = StyleSheet.create({
  note: { ...typography.body, paddingVertical: spacing.md },
  name: { ...typography.title, flex: 1 },
  line: { minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.sm, gap: spacing.sm },
})
