import { afterEach, describe, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { loadDictationModel } from './dictation-model'
import { transcribeDictation, type DictationReply } from './local-dictation'

class TestWorker {
  static instances: TestWorker[] = []
  constructor() { TestWorker.instances.push(this) }
  postMessage = vi.fn()
  terminate = vi.fn()
  onmessage?: (event: { data: DictationReply }) => void
  onerror?: () => void
}

afterEach(() => {
  TestWorker.instances = []
  vi.unstubAllGlobals()
})

describe('local dictation', () => {
  const audio = new Float32Array(16_000).fill(0.1)

  it('skips processing for silent or already cancelled audio', async () => {
    vi.stubGlobal('Worker', TestWorker)
    const controller = new AbortController()
    await expect(transcribeDictation(new Float32Array(16_000), controller)).resolves.toBe('')
    controller.abort()
    await expect(transcribeDictation(audio, controller)).rejects.toMatchObject({ name: 'AbortError' })
    expect(TestWorker.instances).toHaveLength(0)
  })

  it('cancels just the owning worker and returns the next recording without stale text', async () => {
    vi.stubGlobal('Worker', TestWorker)
    const first = new AbortController()
    const pending = transcribeDictation(audio, first)
    const [old] = TestWorker.instances
    first.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(old.terminate).toHaveBeenCalledOnce()

    const onProgress = vi.fn()
    const next = transcribeDictation(audio, { signal: new AbortController().signal, onProgress })
    const current = TestWorker.instances[1]
    expect(current.postMessage).toHaveBeenCalledWith(audio)
    old.onmessage?.({ data: { text: 'previous draft' } })
    current.onmessage?.({ data: { progress: 0.75 } })
    current.onmessage?.({ data: { text: ' new draft ' } })
    await expect(next).resolves.toBe('new draft')
    expect(onProgress).toHaveBeenCalledWith(0.75)
    expect(current.terminate).toHaveBeenCalledOnce()
  })

  it('separates model errors from runtime failures without exposing worker internals', async () => {
    vi.stubGlobal('Worker', TestWorker)
    const download = transcribeDictation(audio, new AbortController())
    TestWorker.instances[0].onmessage?.({ data: { error: 'model' } })
    await expect(download).rejects.toThrow('model')
    const runtime = transcribeDictation(audio, new AbortController())
    TestWorker.instances[1].onerror?.()
    await expect(runtime).rejects.toThrow('transcription')
    for (const worker of TestWorker.instances) expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('evicts a truncated cache, requests only pinned model data anonymously and rejects the wrong digest', async () => {
    const cache = {
      match: vi.fn(async () => new Response('truncated')),
      delete: vi.fn(async () => true),
      put: vi.fn()
    }
    vi.stubGlobal('crypto', webcrypto)
    vi.stubGlobal('caches', { open: async () => cache })
    const request = vi.fn(async () => new Response(new Uint8Array(32_152_673)))
    vi.stubGlobal('fetch', request)
    await expect(loadDictationModel(vi.fn())).rejects.toThrow('model')
    const url = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q5_1.bin'
    expect(cache.delete).toHaveBeenCalledWith(url)
    expect(request).toHaveBeenCalledExactlyOnceWith(url, {
      credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store'
    })
    expect(cache.put).not.toHaveBeenCalled()
  })
})
