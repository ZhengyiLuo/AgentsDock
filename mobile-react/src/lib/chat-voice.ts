import type { Backend, Health, RuntimeCatalog, Session } from '../types'

export interface LiveVoiceProfile {
  label: string
  channel: string
  voice?: string
  parse: (message: VoicePacket) => CaptionChange | undefined
}

type VoiceSelection = Pick<Session, 'backend' | 'provider_account_id' | 'provider_connection' | 'provider_connection_catalog' | 'codex_provider' | 'codex_provider_catalog' | 'codex_provider_control'>
export type VoicePacket = Record<string, unknown>
type CaptionChange = { id: string; role?: 'user' | 'assistant'; kind: 'start' | 'delta' | 'interim' | 'final'; text?: string }
export type Caption = { id: string; role: 'user' | 'assistant'; text: string; preview: string; final: boolean }

export function supportsDictation(backend?: Backend) {
  return backend === 'codex' || backend === 'claude' || backend === 'gemini'
    || backend === 'cursor' || backend === 'opencode'
}

function geminiBinding(session: VoiceSelection, runtime?: RuntimeCatalog | null) {
  const catalog = session.provider_account_id ? runtime?.account_catalogs?.[session.provider_account_id] : runtime
  return session.provider_connection_catalog ?? catalog?.backends.gemini?.custom_provider
}

export function liveVoiceProfile(session: VoiceSelection, health?: Health | null, runtime?: RuntimeCatalog | null): LiveVoiceProfile | null {
  if (session.backend === 'codex') {
    if (health?.capabilities?.codex_voice_v1?.available !== true || session.codex_provider_control?.pending
      || session.codex_provider === 'custom' || session.provider_connection === 'custom') return null
    return { label: 'Codex', channel: 'oai-events', parse: codexCaption }
  }
  if (session.backend !== 'gemini' || session.provider_connection !== 'custom'
    || health?.capabilities?.gemini_voice_v1?.available !== true) return null
  const binding = geminiBinding(session, runtime)
  if (!binding?.configured || binding.available === false
    || !/^https:\/\/generativelanguage\.googleapis\.com(?::443)?(?:\/v1(?:beta)?)?\/?$/i.test(binding.base_url?.trim() ?? '')) return null
  return { label: 'Gemini Live', channel: 'events', parse: geminiCaption }
}

export function voiceBinding(session: VoiceSelection, runtime?: RuntimeCatalog | null) {
  const binding = session.backend === 'gemini' ? geminiBinding(session, runtime)
    : session.backend === 'codex' ? session.codex_provider_catalog : session.provider_connection_catalog
  return [session.backend, session.provider_account_id, session.provider_connection, session.codex_provider, binding?.credential_id, binding?.base_url]
}

// A recognizer can finish each clip with punctuation. Join at both edges of
// the insertion, keeping existing whitespace, line breaks and unspaced text.
function dictationGap(left: string, right: string) {
  return /[\p{Script=Latin}\p{N}.,!?;:…)\]}”’"]$/u.test(left)
    && /^[\p{Script=Latin}\p{N}]/u.test(right) ? ' ' : ''
}

export function insertDictation(draft: string, selection: { start: number; end: number }, text: string) {
  const spoken = text.trim()
  const start = Math.min(draft.length, Math.max(0, selection.start))
  const end = Math.min(draft.length, Math.max(start, selection.end))
  if (!spoken) return { text: draft, caret: start }
  const before = draft.slice(0, start)
  const after = draft.slice(end)
  const prefix = before + dictationGap(before, spoken) + spoken
  return { text: prefix + dictationGap(spoken, after) + after, caret: prefix.length }
}

// The server normalizes the native caption stream. Only use these events,
// even if the WebRTC channel also delivers transcripts for the same item.
function codexCaption(event: VoicePacket): CaptionChange | undefined {
  if (event.type !== 'transcript' || typeof event.item_id !== 'string' || !event.item_id
    || (event.role !== 'user' && event.role !== 'assistant')
    || typeof event.text !== 'string' || typeof event.final !== 'boolean') return
  return { id: event.item_id, role: event.role, text: event.text, kind: event.final ? 'final' : 'delta' }
}

function geminiCaption(event: VoicePacket): CaptionChange | undefined {
  const id = event.transcript_id
  if (typeof id !== 'string' || !id || id.length > 256) return
  switch (event.event_type) {
    case 'output.transcript.start':
      if (event.source !== 'user' && event.source !== 'model' && event.source !== 'assistant') return
      return { id, kind: 'start', role: event.source === 'user' ? 'user' : 'assistant' }
    case 'output.transcript.delta':
      if (typeof event.text === 'string') return { id, kind: event.transcription_type === 'interim' ? 'interim' : 'delta', text: event.text }
      return
    case 'output.transcript.stop':
      return { id, kind: 'final' }
  }
}

// The rolling preview lives only for this call. Interim hypotheses replace each other.
// Final provider deltas append once, with ordering across overlapping speakers.
export function mergeCaption(rows: Caption[], change: CaptionChange): Caption[] {
  const previous = rows.find(row => row.id === change.id)
  if (previous?.final || (!previous && !change.role)) return rows
  const next: Caption = { id: change.id, role: change.role ?? previous!.role, text: previous?.text ?? '', preview: '', final: false }
  if (change.kind === 'delta') next.text = (next.text + (change.text ?? '')).slice(-4000)
  if (change.kind === 'interim') next.preview = (change.text ?? '').slice(-4000)
  if (change.kind === 'final') {
    next.final = true
    next.text = (change.text ?? next.text).slice(-4000)
  }
  return previous ? rows.map(row => row === previous ? next : row) : [...rows.slice(-11), next]
}

type VoiceTranscript = { type: 'transcript'; item_id: string; role: Caption['role']; text: string; final: true }

// The visible captions are limited to recent text. Build history directly
// from the provider's committed fragments, keeping overlapping speech in
// start order. At hangup, unfinished hypotheses cannot strand later replies.
export function geminiHistory(save: (line: VoiceTranscript) => void) {
  const seen = new Set<string>()
  const pending = new Map<string, Pick<Caption, 'role' | 'text' | 'final'>>()
  function flush(ending = false) {
    for (const [id, item] of pending) {
      if (!item.final && !ending) break
      pending.delete(id)
      if (item.final && item.text.trim()) {
        for (const frame of transcriptFrames({ ...item, type: 'transcript', item_id: id, final: true })) save(frame)
      }
    }
  }
  return {
    accept(change: CaptionChange) {
      const { id, kind, role } = change
      if (kind === 'start' && role && !seen.has(id)) {
        seen.add(id)
        pending.set(id, { role, text: '', final: false })
        return
      }
      const item = pending.get(id)
      if (!item || item.final) return
      if (kind === 'delta') item.text += change.text ?? ''
      if (kind === 'final') {
        item.final = true
        flush()
      }
    },
    finish() { flush(true); seen.clear() },
  }
}

// The signaling socket accepts 64 KiB per frame. Split only oversized lines.
// In Unicode mode each match keeps code points intact, even adjacent to newlines.
// Each code point occupies at most six bytes of escaped JSON.
function transcriptFrames(line: VoiceTranscript): VoiceTranscript[] {
  if (new TextEncoder().encode(JSON.stringify(line)).length <= 64 * 1024) return [line]
  const parts = line.text.match(/[\s\S]{1,10000}/gu) ?? []
  return parts.map((text, i) => ({ ...line, text, item_id: line.item_id.slice(0, 228) + '_part_' + i }))
}
