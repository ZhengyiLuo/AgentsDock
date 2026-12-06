import assert from 'node:assert/strict'
import { AgentServerClient } from '../api/AgentServerClient'
import { completionPushAvailable, registerCompletionPush } from './remote-push'
import * as Notifications from 'expo-notifications'

const client = new AgentServerClient('http://localhost:17859', 'test-only')
const calls: unknown[] = []
client.registerPushSubscription = async value => { calls.push(value); return { ok: true, expires_at: 9999 } }
const health = { ok: true, capabilities: { mobile_completion_push_v1: { available: true } } }
assert.equal(completionPushAvailable({ ok: true }), false)
await registerCompletionPush(client, { ok: true }, 'profile', 'identity', 'en', () => true)
assert.equal(calls.length, 0, 'old servers do not receive unsupported registration calls')
await registerCompletionPush(client, health, 'profile', 'identity', 'en', () => false)
assert.equal(calls.length, 0, 'stale scope does not register')
await registerCompletionPush(client, health, 'profile', 'identity', 'zh-CN', () => true)
assert.equal(calls.length, 1)
assert.deepEqual(calls[0], { token: 'ExpoPushToken[test-only-1234567890]', profile_id: 'profile', server_identity: 'identity', locale: 'zh-CN' })
let checks = 0
await registerCompletionPush(client, health, 'old-profile', 'old-server', 'en', () => ++checks < 3)
assert.equal(calls.length, 1, 'switching while obtaining token cannot register the old profile')
const permissions = Notifications as typeof Notifications & { __setNotificationPermission(value: string): void }
permissions.__setNotificationPermission('denied')
const removed: string[] = []
client.removePushSubscription = async id => { removed.push(id) }
await registerCompletionPush(client, health, 'profile', 'identity', 'en', () => true)
assert.deepEqual(removed, ['profile'], 'revoked OS permission revokes the server subscription')
assert.equal(calls.length, 1)
permissions.__setNotificationPermission('granted')
client.dispose()
console.log('Remote push registration tests passed')
