import { AudioLines, Captions, Check, Copy, LoaderCircle, Mic, MicOff, PhoneOff, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { t } from '@shared/i18n'
import type { Health, RuntimeCatalog, Session, WorkspaceProfileScope } from '@shared/types'
import { recordDictation } from '../lib/dictation-recorder'
import { endpointModelReference } from '../lib/endpoint-model-reference'
import { transcribeDictation } from '../lib/local-dictation'
import { useTransientClose } from '../lib/transient-close'
import { startVoiceCall, voiceErrorMessage, type VoiceCaption } from '../lib/voice-session'
import { geminiVoicePreference, VoiceSelector } from './VoiceSelector'
import './ComposerVoice.css'

type Provider = 'codex' | 'gemini'
type Phase = 'idle' | 'requesting' | 'connecting' | 'live' | 'recording' | 'transcribing'
type Capture = { controller: AbortController; call: boolean; stream?: MediaStream; finish?: () => void }

// A workspace can contain multiple mounted composers. Never share a mic
// stream, unfinished recording or provider connection between them.
let microphoneOwner: Capture | undefined

export function voiceProvider(session: Session, health: Health | null, catalog: RuntimeCatalog | null): Provider | null {
  if (session.backend === 'codex' && health?.capabilities?.codex_voice_v1?.available
    && session.provider_connection !== 'custom' && session.codex_provider !== 'custom'
    && session.codex_provider_control?.requested_provider !== 'custom') return 'codex'
  if (session.backend === 'gemini' && session.provider_connection === 'custom'
    && health?.capabilities?.gemini_voice_v1?.available) {
    const endpoint = session.provider_connection_catalog ?? catalog?.backends.gemini?.custom_provider
    if (endpoint?.available && endpointModelReference(endpoint.base_url ?? '')?.provider === 'Gemini') return 'gemini'
  }
  return null
}

interface ComposerVoiceProps {
  scope: WorkspaceProfileScope
  sessionId: string
  accountId?: string | null
  provider: Provider | null
  connected: boolean
  focused: boolean
  disabled: boolean
  panelHost: RefObject<HTMLDivElement | null>
  prepareInsertion: () => (text: string) => void
  focusEditor: () => void
}

function mergeCaption(lines: VoiceCaption[], message: VoiceCaption): VoiceCaption[] {
  const previous = lines.findIndex(line => line.role === message.role && line.item_id === message.item_id)
  if (previous === -1) return [message, ...lines]
  const old = lines[previous]
  if (old.final) return lines
  const next = [...lines]
  next[previous] = message.final ? message : { ...message, text: old.text + message.text }
  return next
}

function microphoneError(error: unknown): string {
  if (error instanceof DOMException && error.name === 'NotAllowedError') return t('voice.permission')
  return t('voice.noMicrophone')
}

export function ComposerVoice({
  scope, sessionId, accountId, provider, connected, focused, disabled, panelHost, prepareInsertion, focusEditor
}: ComposerVoiceProps) {
  const preferenceKey = 'voice:gemini:' + (accountId ?? 'default')
  const capture = useRef<Capture | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<number | null>(null)
  const [muted, setMuted] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [remote, setRemote] = useState<MediaStream>()
  const [showCaptions, setShowCaptions] = useState(false)
  const [captions, setCaptions] = useState<VoiceCaption[]>([])
  const active = phase !== 'idle'
  const call = capture.current?.call
  const live = phase === 'live'

  function end(reason?: string) {
    capture.current?.controller.abort()
    capture.current = null
    setPhase('idle')
    setError(reason ?? '')
    setRemote(undefined)
    setSpeaking(false)
    setMuted(false)
    setShowCaptions(false)
    setCaptions([])
    setProgress(null)
  }

  useTransientClose(active || !!error, () => end())
  useLayoutEffect(() => () => capture.current?.controller.abort(), [])
  useLayoutEffect(() => {
    if (capture.current && (!focused || disabled || (capture.current.call && (!connected || !provider)))) {
      end(focused && !connected ? t('voice.connectionLost') : undefined)
    }
  }, [focused, disabled, connected, provider])
  useEffect(() => {
    if (!active) return
    const hide = () => { if (document.hidden || panelHost.current?.closest('[hidden]')) end() }
    const leave = () => end()
    const observer = new MutationObserver(hide)
    for (let el: HTMLElement | null = panelHost.current; el; el = el.parentElement) {
      observer.observe(el, { attributes: true, attributeFilter: ['hidden'] })
    }
    window.addEventListener('pagehide', leave)
    document.addEventListener('visibilitychange', hide)
    return () => {
      observer.disconnect()
      window.removeEventListener('pagehide', leave)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [active, panelHost])

  async function start(mode: Provider | 'dictate') {
    if (disabled || capture.current) return
    if (microphoneOwner) { setError(t('voice.inUse')); return }
    const current: Capture = { controller: new AbortController(), call: mode !== 'dictate' }
    capture.current = microphoneOwner = current
    const { signal } = current.controller
    signal.addEventListener('abort', () => {
      if (microphoneOwner === current) microphoneOwner = undefined
      for (const track of current.stream?.getTracks() ?? []) {
        track.onended = null
        if (track.readyState !== 'ended') track.stop()
      }
    }, { once: true })
    const insert = mode === 'dictate' ? prepareInsertion() : null
    setError('')
    setPhase('requesting')
    function fail(error: unknown) {
      if (!signal.aborted) end(voiceErrorMessage(error, t(current.call ? 'voice.connectionLost' : 'voice.recordingFailed')))
    }
    async function transcribe(audio: Float32Array) {
      try {
        const text = await transcribeDictation(audio, {
          signal,
          onProgress: value => { if (!signal.aborted) setProgress(value) }
        })
        if (signal.aborted) return
        if (!text.trim()) { end(t('voice.silence')); return }
        end()
        insert?.(text.trim())
      } catch (cause) {
        if (!signal.aborted) end(t(cause instanceof Error && cause.message === 'model' ? 'voice.modelFailed' : 'voice.transcriptionFailed'))
      }
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false
      })
      if (signal.aborted) { stream.getTracks().forEach(track => track.stop()); return }
      current.stream = stream
      const track = stream.getAudioTracks()[0]
      if (!track || track.readyState === 'ended') { end(t('voice.noMicrophone')); return }
      track.onended = () => fail(new Error(t('voice.noMicrophone')))
      if (mode === 'dictate') {
        current.finish = recordDictation(stream, signal, () => setPhase('transcribing'), transcribe, fail)
        setPhase('recording')
        return
      }
      setPhase('connecting')
      const timeout = window.setTimeout(() => fail(new Error(t('voice.timeout'))), 30_000)
      signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })
      await startVoiceCall(mode, {
        scope, sessionId, stream, signal,
        voice: mode === 'gemini' ? await geminiVoicePreference(scope, preferenceKey) : undefined,
        onConnected: () => {
          window.clearTimeout(timeout)
          if (!signal.aborted) setPhase('live')
        },
        onSpeaking: value => { if (!signal.aborted) setSpeaking(value) },
        onRemoteStream: value => { if (!signal.aborted) setRemote(value) },
        onCaption: value => { if (!signal.aborted) setCaptions(lines => mergeCaption(lines, value)) },
        onEnd: cause => { if (!signal.aborted) end(cause?.message) }
      })
    } catch (cause) {
      if (signal.aborted) return
      if (!current.stream) end(microphoneError(cause))
      else fail(cause)
    }
  }

  const close = () => { end(); requestAnimationFrame(focusEditor) }
  const toggleMute = () => {
    const track = capture.current?.stream?.getAudioTracks()[0]
    if (track) { track.enabled = !track.enabled; setMuted(!track.enabled) }
  }
  const dictation = t('voice.dictate')
  const label = provider === 'gemini' ? t('voice.startGemini') : t('voice.start')
  const endLabel = t(call ? 'voice.end' : 'voice.cancel')
  const muteLabel = t(muted ? 'voice.unmute' : 'voice.mute')
  const captionLabel = t(showCaptions ? 'voice.hideCaptions' : 'voice.showCaptions')
  const agentName = provider === 'gemini' ? 'Gemini Live' : 'Codex'
  const status = live ? t(muted ? 'voice.muted' : speaking ? 'voice.speaking' : 'voice.listening')
    : phase === 'transcribing' && progress !== null && progress < 1
      ? t('voice.downloading', { percent: Math.round(progress * 100) })
      : t('voice.' + phase)

  return <>
    {error && panelHost.current && createPortal(<div className="composer-voice-error" role="alert">
      <span>{error}</span>
      <button type="button" className="icon-button" aria-label={t('voice.dismiss')} onClick={close}><X size={15} /></button>
    </div>, panelHost.current)}
    {!active ? <>
      <button type="button" className="composer-icon voice-dictate" aria-label={dictation}
        title={t('voice.dictateHint')} disabled={disabled} onClick={() => void start('dictate')}><Mic size={17} /></button>
      {provider && <div className="voice-launch">
        <button type="button" className="voice-button voice-start" aria-label={label}
          title={t(provider === 'gemini' ? 'voice.geminiHint' : 'voice.startHint')}
          disabled={!connected || disabled} onClick={() => void start(provider)}><AudioLines size={19} /></button>
        <VoiceSelector scope={scope} sessionId={sessionId} provider={provider} preferenceKey={preferenceKey} disabled={!connected || disabled} />
      </div>}
    </> : <>
      {panelHost.current && createPortal(<div className={'composer-voice-panel ' + (call ? 'voice-call' : 'voice-recording')}>
        {live && showCaptions && <div className="composer-voice-captions" role="log" aria-label={t('voice.captions')}>
          {captions.length === 0 && <span>{t('voice.waiting')}</span>}
          {captions.map(line => <div key={line.role + line.item_id}>
            <strong>{line.role === 'user' ? t('voice.you') : agentName}</strong>
            {line.text}
          </div>)}
        </div>}
        <div className="composer-voice-status">
          {phase === 'recording' || live ? <span className={'voice-dot ' + (live ? 'live' : '')} />
            : <LoaderCircle className="spin" size={15} />}
          <span role="status">{status}</span>
          {phase === 'recording' && <RecordingTime />}
          {(phase === 'recording' || live) && <VoiceMeter microphone={capture.current?.stream} remote={remote} onSpeaking={setSpeaking} />}
          {showCaptions && captions.length > 0 && <CopyCaptions lines={captions} agent={agentName} />}
        </div>
      </div>, panelHost.current)}
      <div className="voice-controls" onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
      }}>
        <span className="voice-mode">{call ? provider === 'gemini' ? 'Gemini Live' : t('voice.codex') : t('voice.modelHint')}</span>
        {call && <>
          <button type="button" className="voice-button" title={captionLabel} aria-label={captionLabel}
            disabled={!live} aria-pressed={showCaptions} onClick={() => setShowCaptions(!showCaptions)}><Captions size={17} /></button>
          <button type="button" className="voice-button" title={muteLabel} aria-label={muteLabel}
            disabled={!capture.current?.stream} aria-pressed={muted} onClick={toggleMute}>{muted ? <MicOff size={16} /> : <Mic size={16} />}</button>
        </>}
        <button type="button" className={'voice-button' + (call ? ' voice-end' : '')} autoFocus
          aria-label={endLabel} title={endLabel} onClick={close}>{call ? <PhoneOff size={16} /> : <X size={17} />}</button>
        {phase === 'recording' && <button type="button" className="voice-button voice-finish"
          aria-label={t('voice.finish')} title={t('voice.finish')} onClick={() => capture.current?.finish?.()}><Check size={18} /></button>}
      </div>
    </>}
  </>
}

function CopyCaptions({ lines, agent }: { lines: VoiceCaption[]; agent: string }) {
  const [state, setState] = useState('copy')
  useEffect(() => {
    if (state === 'copy') return
    const timer = window.setTimeout(() => setState('copy'), 1800)
    return () => window.clearTimeout(timer)
  }, [state])
  const copy = () => {
    const transcript = lines.slice().reverse().map(line =>
      (line.role === 'user' ? t('voice.you') : agent) + '\n' + line.text
    ).join('\n\n')
    void window.agentsDock.native.writeClipboard(transcript).then(() => setState('copied'), () => setState('copyFailed'))
  }
  const label = t('voice.' + state)
  return <button type="button" className="icon-button voice-copy" title={label} aria-label={label} onClick={copy}>
    {state === 'copied' ? <Check size={15} /> : state === 'copyFailed' ? <X size={15} /> : <Copy size={15} />}
  </button>
}

function RecordingTime() {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const start = performance.now()
    const timer = window.setInterval(() => setElapsed(Math.floor((performance.now() - start) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return <time>
    {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
  </time>
}

/** One SVG path updated from the actual mic or remote track. Audio samples
 * never enter React state or cause the composer/timeline to render. */
function VoiceMeter({ microphone, remote, onSpeaking }: {
  microphone?: MediaStream
  remote?: MediaStream
  onSpeaking: (value: boolean) => void
}) {
  const path = useRef<SVGPathElement>(null)
  useEffect(() => {
    if (!microphone || !window.AudioContext) return
    const context = new AudioContext()
    const monitor = (stream: MediaStream) => {
      const analyser = context.createAnalyser()
      analyser.fftSize = 2048
      context.createMediaStreamSource(stream).connect(analyser)
      const samples = new Float32Array(analyser.fftSize)
      return () => {
        analyser.getFloatTimeDomainData(samples)
        let peak = 0
        for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
        return peak
      }
    }
    const input = monitor(microphone)
    const output = remote && monitor(remote)
    const history = new Array<number>(54).fill(1)
    let speaking = false
    let audibleUntil = 0
    const interval = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 200 : 45
    const timer = window.setInterval(() => {
      const level = output?.() ?? 0
      // Codex may not emit buffer events over the data channel. Hold through
      // brief pauses between syllables so the status doesn't flicker.
      if (level > 0.012) audibleUntil = performance.now() + 350
      const audible = performance.now() < audibleUntil
      if (output && speaking !== audible) {
        speaking = audible
        onSpeaking(audible)
      }
      history.shift()
      history.push(1 + Math.min(11, Math.sqrt(audible ? level : input()) * 17))
      path.current?.setAttribute('d', history.map((height, i) => 'M' + (2 + i * 5) + ' ' + (14 - height) + 'v' + height * 2).join(''))
    }, interval)
    return () => { window.clearInterval(timer); void context.close() }
  }, [microphone, remote, onSpeaking])
  return <svg className="voice-meter" aria-hidden="true" viewBox="0 0 270 28" preserveAspectRatio="none">
    <path ref={path} stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
  </svg>
}
