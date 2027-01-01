import loader from '@fugood/node-whisper-wasm/index.js?url'
import runtime from '@fugood/node-whisper-wasm/wasm/whisper-node.js?url'
import wasm from '@fugood/node-whisper-wasm/wasm/whisper-node.wasm?url'
import { loadDictationModel } from './dictation-model'
import type { DictationReply } from './local-dictation'

const reply = (message: DictationReply) => self.postMessage(message)

async function transcribe(audio: Float32Array, model: ArrayBuffer): Promise<string> {
  // Bundle only the single-threaded artifacts. This doesn't need SharedArrayBuffer,
  // cross-origin isolation or access to Node in the renderer.
  const whisper: typeof import('@fugood/node-whisper-wasm') = await import(/* @vite-ignore */ loader)
  whisper.configureWasm({ worker: false, threads: false, jsPath: runtime, wasmPath: wasm })
  const filePath = URL.createObjectURL(new Blob([model]))
  try {
    const engine = await whisper.initWhisper({ filePath, cacheModel: false })
    const { result } = await engine.transcribeData(audio, {
      language: 'auto', translate: false, audioCtx: 'auto', suppressNst: true
    }).promise
    return result
  } finally {
    URL.revokeObjectURL(filePath)
  }
}

self.onmessage = async ({ data }: MessageEvent<Float32Array>) => {
  let model: ArrayBuffer
  try {
    model = await loadDictationModel(progress => reply({ progress }))
    reply({ progress: 1 })
  } catch {
    reply({ error: 'model' })
    return
  }
  try {
    reply({ text: await transcribe(data, model) })
  } catch {
    reply({ error: 'transcription' })
  }
}
