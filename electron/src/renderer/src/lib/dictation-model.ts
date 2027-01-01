// Pin both the upstream revision and the quantized multilingual Tiny weights.
// Only these data bytes are fetched. The decoder and WASM ship with the app.
const MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q5_1.bin'
const MODEL_SIZE = 32_152_673
const MODEL_SHA256 = '818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7'

async function verifiedBytes(response: Response, onProgress?: (value: number) => void): Promise<ArrayBuffer> {
  if (!response.ok || !response.body) throw new Error('model')
  const reader = response.body.getReader()
  const bytes = new Uint8Array(MODEL_SIZE)
  let offset = 0
  let percent = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (offset + value.length > MODEL_SIZE) {
      await reader.cancel()
      throw new Error('model')
    }
    bytes.set(value, offset)
    offset += value.length
    const next = Math.floor(offset * 100 / MODEL_SIZE)
    if (next > percent && next < 100) onProgress?.(next / 100)
    percent = next
  }
  if (offset !== MODEL_SIZE) throw new Error('model')
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  if (sha256 !== MODEL_SHA256) throw new Error('model')
  return bytes.buffer
}

export async function loadDictationModel(onProgress: (value: number) => void): Promise<ArrayBuffer> {
  const cache = await caches.open('agentsdock-dictation-v1').catch(() => null)
  const cached = await cache?.match(MODEL_URL).catch(() => null)
  if (cached) {
    try { return await verifiedBytes(cached) }
    catch { await cache?.delete(MODEL_URL).catch(() => false) }
  }

  onProgress(0)
  const response = await fetch(MODEL_URL, {
    credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store'
  })
  const model = await verifiedBytes(response, onProgress)
  // Cache quota or disk errors needn't prevent transcribing with verified in-memory data.
  await cache?.put(MODEL_URL, new Response(model)).catch(() => undefined)
  return model
}
