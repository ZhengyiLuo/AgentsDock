// Relative milliseconds only. No identifiers, microphone data, text or SDP.
export const voiceStages = {
  setup: 'Preparing Live',
  microphone: 'Microphone access',
  server: 'Server connection',
  offer: 'Audio setup',
  answer: 'Waiting for voice service',
  media: 'Connecting audio',
} as const
export type VoiceStage = keyof typeof voiceStages
export type VoiceTiming = {
  total: number
  durations: Partial<Record<VoiceStage, number>>
  slowest: VoiceStage
  waiting?: VoiceStage
}

// Signaling and the local WebRTC offer run concurrently. Their durations
// overlap, so wall time must never be calculated by adding the rows.
export function voiceStartup(report: (timing: VoiceTiming) => void, now = () => performance.now()) {
  const start = now()
  const running = new Map<VoiceStage, number>([['setup', start]])
  const complete: VoiceTiming['durations'] = {}
  let finished = false
  function record(done?: VoiceStage, next: VoiceStage[] = [], end = false) {
    if (finished || (done && !running.has(done))) return
    const at = now()
    if (done) {
      complete[done] = Math.round(at - running.get(done)!)
      running.delete(done)
    }
    for (const stage of next) running.set(stage, at)
    finished = end
    const durations = { ...complete }
    for (const [stage, since] of running) durations[stage] = Math.round(at - since)
    const stages = Object.keys(durations) as VoiceStage[]
    const slowest = stages.reduce((a, b) => durations[b]! > durations[a]! ? b : a)
    report({ total: Math.round(at - start), durations, slowest, waiting: end ? undefined : running.keys().next().value })
  }
  return {
    ready: () => record('setup', ['microphone']),
    microphone: () => record('microphone', ['offer', 'server']),
    server: () => record('server'),
    offer: () => record('offer'),
    sent: () => record(undefined, ['answer']),
    answered: () => record('answer', ['media']),
    finish: () => record(undefined, [], true),
  }
}
