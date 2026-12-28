import type { Session, SidebarGroupingPreferences, WorkspacePreferences } from '../types'
import { isUnread } from './format'
import { notificationLevelRank, sessionAttentionLevel, type NotificationLevel } from './notification-levels'
import { compareSessions, orderedSessionSections, type SessionSection } from './session-order'
import { isWelcomeSession } from './welcome-session'

export type SidebarStatus = 'unread' | 'running'
type SidebarPreferences = SidebarGroupingPreferences & Pick<WorkspacePreferences, 'statusChatOrder'>
export interface SidebarSection extends SessionSection {
  status?: SidebarStatus
  attentionLevel?: NotificationLevel
}

export function sidebarSessionStatus(session: Session, activeSessionIds: ReadonlySet<string>, options: SidebarGroupingPreferences = {}): SidebarStatus | null {
  if (session.archived || isWelcomeSession(session.id)) return null
  const running = activeSessionIds.has(session.id)
  if (running && options.groupRunningChats === false) return null
  if (options.groupUnreadChats !== false) {
    const attention = sessionAttentionLevel(session)
    if (attention === 'important' || attention === 'emergency' || (!running && isUnread(session))) return 'unread'
  }
  return running ? 'running' : null
}

// Status groups can mix pinned chats and several real folders. Their order
// belongs to this device and must never issue a cross-folder server move.
function sortStatusChats(chats: Session[], order?: string[]) {
  if (!order?.length) return chats.sort(compareSessions)
  const rank = new Map(order.map((id, index) => [id, index]))
  return chats.sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1) || compareSessions(a, b))
}

export function moveStatusChat(
  sessions: Session[], active: ReadonlySet<string>, options: SidebarPreferences, status: SidebarStatus,
  id: string, target: string, placement: 'before' | 'after',
): string[] | null {
  const members = sessions.filter(chat => sidebarSessionStatus(chat, active, options) === status)
  const ids = sortStatusChats(members, options.statusChatOrder?.[status]).map(chat => chat.id)
  if (id === target || !ids.includes(id) || !ids.includes(target)) return null
  ids.splice(ids.indexOf(id), 1)
  ids.splice(ids.indexOf(target) + (placement === 'after' ? 1 : 0), 0, id)
  return ids
}

export function sidebarSessionSections(
  sessions: Session[],
  activeSessionIds: ReadonlySet<string>,
  folderOrder: string[],
  includeEmptyFolders: boolean,
  options: SidebarPreferences = {},
): SidebarSection[] {
  const groups: Record<SidebarStatus, Session[]> = { unread: [], running: [] }
  const ordinary: Session[] = []
  for (const session of sessions) {
    const status = sidebarSessionStatus(session, activeSessionIds, options)
    if (status) groups[status].push(session)
    else ordinary.push(session)
  }
  const statusSections: SidebarSection[] = (['unread', 'running'] as const)
    .filter(status => groups[status].length > 0)
    .map(status => ({
      id: status,
      status,
      title: status === 'unread' ? 'Unread' : 'Running',
      sessions: sortStatusChats(groups[status], options.statusChatOrder?.[status]),
      attentionLevel: status === 'unread' ? groups.unread.reduce<NotificationLevel>((highest, session) => {
        const level = sessionAttentionLevel(session) ?? 'normal'
        return notificationLevelRank(level) > notificationLevelRank(highest) ? level : highest
      }, 'normal') : undefined,
    }))
  return [...statusSections, ...orderedSessionSections(ordinary, folderOrder, true, includeEmptyFolders)]
}
