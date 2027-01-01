import { t } from '@shared/i18n'

/** Keep the recording in memory until the user confirms. Cancellation drops
 * every chunk before decoding or loading the speech model. */
export function recordDictation(
  stream: MediaStream, signal: AbortSignal,
  onFinish: () => void, onAudio: (audio: Float32Array) => void, onError: (error: Error) => void
): () => void {
  const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' })
  const chunks: Blob[] = []
  const failed = () => onError(new Error(t('voice.recordingFailed')))
  const finish = () => {
    if (recorder.state !== 'recording') return
    recorder.stop()
    onFinish()
    for (const track of stream.getTracks()) track.stop()
  }
  recorder.ondataavailable = event => { if (!signal.aborted && event.data.size) chunks.push(event.data) }
  recorder.onerror = failed
  recorder.onstop = async () => {
    if (signal.aborted) return
    try {
      // Decoding in the target sample rate uses Chromium's resampler.
      const bytes = await new Blob(chunks).arrayBuffer()
      chunks.length = 0
      if (signal.aborted) return
      const decoded = await new OfflineAudioContext(1, 1, 16_000).decodeAudioData(bytes)
      if (!signal.aborted) onAudio(decoded.getChannelData(0))
    } catch { if (!signal.aborted) failed() }
  }
  recorder.start()
  signal.addEventListener('abort', () => {
    chunks.length = 0
    if (recorder.state !== 'inactive') recorder.stop()
  }, { once: true })
  return finish
}
