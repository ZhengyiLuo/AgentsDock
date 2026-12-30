export function setNotificationHandler(): void {}
let permissionRequests = 0
export const __scheduledNotifications: Array<{ content: { body: string; data?: Record<string, unknown> } }> = []
export async function requestPermissionsAsync(): Promise<{ status: string }> { permissionRequests += 1; return { status: 'granted' } }
export function __notificationPermissionRequests(): number { return permissionRequests }
export function __resetNotifications(): void { permissionRequests = 0; __scheduledNotifications.length = 0 }
export async function setBadgeCountAsync(): Promise<boolean> { return true }
export async function scheduleNotificationAsync(request: typeof __scheduledNotifications[number]): Promise<string> {
  __scheduledNotifications.push(request)
  return 'mock-notification'
}
export function addNotificationResponseReceivedListener(): { remove(): void } { return { remove() {} } }
export async function getLastNotificationResponseAsync(): Promise<null> { return null }
