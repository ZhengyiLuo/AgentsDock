let handler: { handleNotification: (notification: any) => Promise<unknown> } | undefined
export function setNotificationHandler(value: typeof handler): void { handler = value }
export function __handleNotification(notification: any): Promise<unknown> | undefined { return handler?.handleNotification(notification) }
export const AndroidImportance = { HIGH: 4 }
export async function setNotificationChannelAsync(): Promise<null> { return null }
const scheduled: unknown[] = []
export function __scheduledNotifications(): unknown[] { return [...scheduled] }
export function __clearScheduledNotifications(): void { scheduled.length = 0 }
let permissionRequests = 0
export async function requestPermissionsAsync(): Promise<{ status: string }> { permissionRequests += 1; return { status: 'granted' } }
let permissionStatus = 'granted'
export function __setNotificationPermission(value: string): void { permissionStatus = value }
export async function getPermissionsAsync(): Promise<{ status: string }> { return { status: permissionStatus } }
export async function getPresentedNotificationsAsync(): Promise<unknown[]> { return [] }
export async function getExpoPushTokenAsync(): Promise<{ data: string }> { return { data: 'ExpoPushToken[test-only-1234567890]' } }
export function __notificationPermissionRequests(): number { return permissionRequests }
export function __resetNotifications(): void { permissionRequests = 0; scheduled.length = 0 }
export async function setBadgeCountAsync(): Promise<boolean> { return true }
export async function scheduleNotificationAsync(request: unknown): Promise<string> { scheduled.push(request); return 'mock-notification' }
export function addNotificationResponseReceivedListener(): { remove(): void } { return { remove() {} } }
export async function getLastNotificationResponseAsync(): Promise<null> { return null }
