import type { WorkspaceProfileScope } from './types'

export const VOICE_PROTOCOL = 'agentsdock.voice.v1'

export type VoiceStart = { type: 'start'; sdp: string; voice?: string }

export interface VoiceSettings {
  selected: string
  voices: Array<{ id: string; name: string }>
}

export type VoiceMessage =
  | { type: 'answer'; sdp: string }
  | { type: 'transcript'; role: 'user' | 'assistant'; text: string; final: boolean; item_id: string }
  | { type: 'error'; message: string }
  | { type: 'closed' }

export interface VoiceEvent {
  connectionId: string
  sessionId: string
  message: VoiceMessage
}

export interface VoiceAPI {
  settings(scope: WorkspaceProfileScope, sessionId: string): Promise<VoiceSettings>
  select(scope: WorkspaceProfileScope, sessionId: string, voice: string): Promise<VoiceSettings>
  connect(scope: WorkspaceProfileScope, sessionId: string, connectionId: string, start: VoiceStart): Promise<void>
  disconnect(scope: WorkspaceProfileScope, sessionId: string, connectionId: string): Promise<void>
  onEvent(listener: (event: VoiceEvent) => void): () => void
}
