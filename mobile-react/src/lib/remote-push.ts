import * as Notifications from 'expo-notifications'
import { AgentServerClient } from '../api/AgentServerClient'
import type { Health } from '../types'
import app from '../../app.json'

export interface PushRegistration {
  token: string
  profile_id: string
  server_identity: string
  locale: 'en' | 'zh-CN'
}

export function completionPushAvailable(health: Health): boolean {
  return health.capabilities?.mobile_completion_push_v1?.available === true
}

// No push token or provider credentials are persisted in ordinary app storage.
// Expo maintains the native token, while each server owns its expiring lease.
export async function registerCompletionPush(
  client: AgentServerClient, health: Health, profileId: string, identity: string,
  locale: 'en' | 'zh-CN', isCurrent: () => boolean,
): Promise<void> {
  if (!completionPushAvailable(health) || !isCurrent()) return
  const permission = await Notifications.getPermissionsAsync()
  if (!isCurrent()) return
  if (permission.status !== 'granted') {
    await client.removePushSubscription(profileId)
    return
  }
  const token = await Notifications.getExpoPushTokenAsync({ projectId: app.expo.extra.eas.projectId })
  if (!isCurrent()) return
  await client.registerPushSubscription({ token: token.data, profile_id: profileId, server_identity: identity, locale })
}

export async function revokeCompletionPush(baseURL: string, token: string, profileId: string, identity: string): Promise<void> {
  const client = new AgentServerClient(baseURL, token)
  try {
    const health = await client.health(3000)
    if (health.server_identity === identity && completionPushAvailable(health)) await client.removePushSubscription(profileId)
  } finally { client.dispose() }
}
