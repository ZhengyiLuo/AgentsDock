import { useSyncExternalStore } from 'react'

type CodexFollowUpMode = 'steer' | 'queue'
const key = 'agentsdock.codexFollowUpMode'
let unsavedMode: CodexFollowUpMode | undefined

function readMode(): CodexFollowUpMode {
  if (unsavedMode) return unsavedMode
  try { return localStorage.getItem(key) === 'queue' ? 'queue' : 'steer' }
  catch { return 'steer' }
}

export function setCodexFollowUpMode(mode: CodexFollowUpMode) {
  try { localStorage.setItem(key, mode); unsavedMode = undefined }
  catch { unsavedMode = mode }
  window.dispatchEvent(new Event(key))
}

function subscribe(listener: () => void) {
  const storageChanged = (event: StorageEvent) => {
    if (event.key === key || event.key === null) {
      unsavedMode = undefined
      listener()
    }
  }
  window.addEventListener('storage', storageChanged)
  window.addEventListener(key, listener)
  return () => {
    window.removeEventListener('storage', storageChanged)
    window.removeEventListener(key, listener)
  }
}

export function useCodexFollowUpMode() {
  return useSyncExternalStore(subscribe, readMode, () => 'steer' as const)
}
