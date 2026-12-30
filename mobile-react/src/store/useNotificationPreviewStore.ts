import AsyncStorage from '@react-native-async-storage/async-storage'
import { create } from 'zustand'

const STORAGE_KEY = 'agentsdock.react.notificationPreviews'
let revision = 0
let hydration: Promise<void> | null = null
let persistence = Promise.resolve()

interface NotificationPreviewState {
  enabled: boolean
  hydrated: boolean
  error: string | null
  hydrate(): Promise<void>
  setEnabled(enabled: boolean): Promise<void>
}

export const useNotificationPreviewStore = create<NotificationPreviewState>((set, get) => ({
  enabled: true,
  hydrated: false,
  error: null,
  async hydrate() {
    if (get().hydrated) return
    if (hydration) return hydration
    const started = revision
    hydration = (async () => {
      try {
        const stored = await AsyncStorage.getItem(STORAGE_KEY)
        if (started === revision) set({ enabled: stored === null || stored === 'true', hydrated: true })
      } catch {
        // A failed read may be hiding a saved opt-out.
        if (started === revision) set({ enabled: false, hydrated: true, error: 'Could not load the saved notification preference. Previews are off.' })
      }
    })()
    try { await hydration } finally { hydration = null }
  },
  setEnabled(enabled) {
    const started = ++revision
    set({ enabled, hydrated: true, error: null })
    persistence = persistence.then(() => AsyncStorage.setItem(STORAGE_KEY, String(enabled))).catch(() => {
      if (started === revision) set({ error: 'Could not save the notification preference for the next launch.' })
    })
    return persistence
  },
}))
