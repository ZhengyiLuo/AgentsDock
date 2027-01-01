export type DictationReply =
  | { progress: number }
  | { text: string }
  | { error: 'model' | 'transcription' }

/** Transcribe 16 kHz mono PCM. Progress tracks the one-time model download. */
export async function transcribeDictation(
  audio: Float32Array, { signal, onProgress }: { signal: AbortSignal; onProgress?: (progress: number) => void }
): Promise<string> {
  signal.throwIfAborted()
  // Avoid a download and Whisper's tendency to invent words for silent input.
  if (audio.length < 1600 || !audio.some(sample => Math.abs(sample) > 0.003)) return ''

  // A dedicated worker makes even synchronous WASM cancellable. Terminating
  // it drops the PCM, decoder state and model memory between dictations.
  const worker = new Worker(new URL('./local-dictation.worker.ts', import.meta.url), { type: 'module' })
  let abort: (() => void) | undefined
  try {
    return await new Promise<string>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      worker.onerror = worker.onmessageerror = () => reject(new Error('transcription'))
      worker.onmessage = ({ data }: MessageEvent<DictationReply>) => {
        if ('progress' in data) onProgress?.(data.progress)
        else if ('error' in data) reject(new Error(data.error))
        else resolve(data.text.trim())
      }
      worker.postMessage(audio)
    })
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
    worker.terminate()
  }
}
