import type { Event, Session } from '../types'
import { isChatMailboxEvent } from './chat-inbox'
import { sessionNeedsProviderInteraction } from './claude-controls'
import { isUnread, stripInjectedProviderAuthority } from './format'

export type NotificationLevel = 'normal' | 'important' | 'emergency'

export interface AgentNotification {
  level: NotificationLevel
  title: string
  body: string
  key: string
}

const previewLimit = 160
const providerEnvelope = /<\/?(?:system(?:[-_]reminder|[-_]notification)?|task-notification|subagent_notification|environment_context|codex_internal_context|turn_aborted|node_repl_review_evidence|permissions instructions|collaboration_mode|recommended_plugins|think(?:ing)?|analysis)(?:\s|>)|\[AgentsDock (?:provider (?:authority|instructions)\]|delivery kind=)/iu
const privateMailContext = /\b(?:user_delegation|source_user_instruction|authority-file|unread peer mail is available in this chat)\b/iu

function singleLinePreview(text: string): string | null {
  const line = text.replace(/[\s\u0000-\u001f\u007f]+/gu, ' ').trim()
  if (!/[^\s\u200b-\u200f\u202a-\u202e\u2060-\u2069]/u.test(line)) return null
  if (line.length <= previewLimit) return line
  // Leave room for the ellipsis and never split a UTF-16 surrogate pair.
  return line.slice(0, previewLimit - 1).replace(/[\uD800-\uDBFF]$/u, '').trimEnd() + '…'
}

/** The recipient's timeline card renders handoff_preview. The event's message
 * is server bookkeeping, and its prompt and delegation fields are private. */
function incomingMailPreview(event: Event): string | null {
  if (!isChatMailboxEvent(event) || event.type !== 'chat_conversation_message_received'
    || event.inbox_state !== 'unread' || event.handoff_status !== 'stored'
    || !event.session_id || event.target_session_id !== event.session_id
    || !event.source_session_id || event.source_session_id === event.session_id
    || !event.conversation_id || !event.message_id || event.message_id !== event.cross_chat_envelope_id
    || event.message_id !== event.handoff_id || event.imported || event.forked || event.purpose || event.phase
    || event.exchange_id || event.cross_chat_exchange_id) return null
  const text = event.handoff_preview
  // Peer text may contain copied provider envelopes, private links, or keys.
  // Limit lock-screen previews to plain prose, otherwise use the receipt label.
  if (typeof text !== 'string' || text.length > 4096
    || /[^\p{L}\p{M}\p{N} \t\r\n.,!?'’“”"()…，。！？、：；—–-]/u.test(text)
    || /[\p{L}\p{N}]\.[\p{L}\p{N}]|[a-z0-9-]{24,}|\d{6,}/iu.test(text)
    || privateMailContext.test(text)
    || /\b(?:authorization|authority|bearer|password|passcode|credentials?|secrets?|tokens?|api[\s-]?key|private[\s-]key|user[\s-]delegation)\b/iu.test(text)) return null
  return singleLinePreview(text)
}

/** Only fields explicitly rendered as visible messages may reach the notification surface. */
export function ordinaryNotificationPreview(event: Event): string | null {
  if (event.metadata_only || event.provider_generated) return null
  if (event.type === 'chat_conversation_message_received') return incomingMailPreview(event)
  if (event.type === 'artifact_created') {
    const file = event.artifact ?? event.file
    if (typeof file?.filename !== 'string' || (file.session_id && file.session_id !== event.session_id)) return null
    // URLs are not filenames and may carry credentials or signed parameters.
    if (/^(?:[a-z][\w+.-]*:\/\/|data:)/iu.test(file.filename.trim())) return null
    const filename = file.filename.split(/[\\/]/u).pop()?.trim()
    return filename && filename !== '.' && filename !== '..' ? singleLinePreview(filename) : null
  }
  const source = event.type === 'assistant_text' ? event.text : event.type === 'turn_finished' ? event.result_text : null
  if (typeof source !== 'string' || (event.phase && !['commentary', 'final_answer'].includes(event.phase))) return null
  // Process a bounded prefix even when the reply is an entire document.
  const prefix = stripInjectedProviderAuthority(source.slice(0, 4096))
  if (privateMailContext.test(prefix)) return null
  const envelope = prefix.search(providerEnvelope)
  const visible = envelope < 0 ? prefix : prefix.slice(0, envelope)
  return singleLinePreview(visible
    .replace(/^\s*```[^\r\n]*$/gmu, '')
    .replace(/^\s*(?:#{1,6}|>|[-*+])\s+/gmu, '')
    .replace(/!?\[([^\[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*(?:\)|$)/gmu, '$1')
    .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__/gu, '$1$2')
    .replace(/`([^`\n]+)`/gu, '$1'))
}

function hasUnreadCompletedGoal(session: Session): boolean {
  if (goalStatus(session) !== 'complete') return false
  const readAt = Date.parse(session.last_read_agent_event_at ?? '')
  const updatedAt = goalUpdatedAt(session)
  return !Number.isFinite(readAt) || updatedAt === null || updatedAt * 1000 > readAt
}

function goalStatus(session: Session): Session['codex_goal_status'] {
  return session.codex_goal_status !== undefined ? session.codex_goal_status : session.codex_goal?.status
}

function goalUpdatedAt(session: Session): number | null {
  return session.codex_goal_updated_at !== undefined ? session.codex_goal_updated_at : session.codex_goal?.updatedAt ?? null
}

export function sessionAttentionLevel(session: Session): NotificationLevel | null {
  if (!isUnread(session)) return null
  if (session.emergency_alert?.status === 'active') return 'emergency'
  return session.unread_notification_level || 'normal'
}

export function notificationForEvent(
  event: Event,
  session: Session,
  translate: (text: string) => string = text => text,
  showPreviews = true,
): AgentNotification | null {
  const title = session.title
  const runKey = event.run_id || `event:${event.seq}`
  if (event.type === 'agent_notification' && event.notification_level) return {
    level: event.notification_level,
    title: `${translate(event.notification_level === 'emergency' ? 'Emergency' : event.notification_level === 'important' ? 'Important' : 'Notification')} · ${title}`,
    body: (showPreviews && event.message) || translate('You got a new message.'),
    key: `agent-notification:${event.seq}`,
  }
  if (event.type === 'emergency_alert_raised') return {
    level: 'emergency', title: `${translate('Emergency')} · ${title}`,
    body: (showPreviews && (event.message || event.emergency_alert?.message)) || translate('The agent raised an emergency alert.'),
    key: `emergency:${event.emergency_alert_id || event.emergency_alert?.id || event.id}`,
  }
  if (session.unread_notification_level && event.seq > (session.unread_notification_seq ?? 0)) return null
  if (event.type === 'codex_interaction_requested' || event.type === 'claude_interaction_requested' || event.type === 'gemini_interaction_requested') return {
    level: 'normal', title: `${translate('Action needed')} · ${title}`, body: translate('The agent needs your input.'),
    key: `interaction:${event.interaction_id || event.interaction?.id || event.id}`,
  }
  if (event.type === 'job_error') return {
    level: 'normal', title: `${translate('Task needs attention')} · ${title}`, body: translate('A scheduled task failed.'),
    key: `job-error:${event.job_occurrence_id || event.id}`,
  }
  if (event.type === 'job_finished') return {
    level: 'normal', title: `${translate('Task complete')} · ${title}`, body: translate('A scheduled task finished.'),
    key: `job-finished:${event.job_occurrence_id || event.id}`,
  }
  if (event.type === 'codex_goal_updated' && event.goal?.status === 'complete') return {
    level: 'normal', title: `${translate('Goal complete')} · ${title}`, body: translate('The agent completed its goal.'),
    key: `goal-complete:${event.seq}`,
  }
  if (['assistant_text', 'artifact_created'].includes(event.type)) return {
    level: 'normal', title, body: (showPreviews && ordinaryNotificationPreview(event)) || translate('You got a new message.'), key: `run:${runKey}`,
  }
  return null
}

export function notificationForSessionUpdate(
  previous: Session | undefined,
  session: Session,
  translate: (text: string) => string = text => text,
  showPreviews = true,
): AgentNotification | null {
  if (!previous) return null
  const emergency = session.emergency_alert?.status === 'active' ? session.emergency_alert : null
  if (emergency && emergency.id !== previous.emergency_alert?.id) return {
    level: 'emergency', title: `${translate('Emergency')} · ${session.title}`,
    body: (showPreviews && emergency.message) || translate('The agent raised an emergency alert.'), key: `emergency:${emergency.id}`,
  }
  const latestSeq = session.latest_agent_event_seq ?? 0
  const previousSeq = previous.latest_agent_event_seq ?? 0
  const newAgentEvent = latestSeq > previousSeq
  const needsInput = sessionNeedsProviderInteraction(session)
  if (session.unread_notification_level && session.unread_notification_seq
    && session.unread_notification_seq !== previous.unread_notification_seq && isUnread(session)) return {
    level: session.unread_notification_level,
    title: `${translate(session.unread_notification_level === 'emergency' ? 'Emergency' : session.unread_notification_level === 'important' ? 'Important' : 'Notification')} · ${session.title}`,
    body: showPreviews && session.latest_notification_level === session.unread_notification_level
      ? session.latest_notification_message || translate('You got a new message.')
      : translate('You got a new message.'),
    key: `agent-notification:${session.unread_notification_seq}`,
  }
  if (session.unread_notification_level || emergency) return null
  if (needsInput && (!sessionNeedsProviderInteraction(previous) || newAgentEvent)) return {
    level: 'normal', title: `${translate('Action needed')} · ${session.title}`,
    body: translate('The agent needs your input.'), key: `interaction-summary:${latestSeq}`,
  }
  if (!newAgentEvent) return null
  if (session.latest_agent_event_type === 'job_error') return {
    level: 'normal', title: `${translate('Task needs attention')} · ${session.title}`,
    body: translate('A scheduled task failed.'), key: `job-error-summary:${latestSeq}`,
  }
  if (session.latest_agent_event_type === 'job_finished') return {
    level: 'normal', title: `${translate('Task complete')} · ${session.title}`,
    body: translate('A scheduled task finished.'), key: `job-finished-summary:${latestSeq}`,
  }
  if (hasUnreadCompletedGoal(session) && (
    goalStatus(previous) !== 'complete'
    || goalUpdatedAt(previous) !== goalUpdatedAt(session)
  )) return {
    level: 'normal', title: `${translate('Goal complete')} · ${session.title}`,
    body: translate('The agent completed its goal.'), key: `goal-complete-summary:${latestSeq}`,
  }
  return { level: 'normal', title: session.title, body: translate(summaryLabel(session.latest_agent_event_type)), key: `summary:${latestSeq}` }
}

function summaryLabel(type: Session['latest_agent_event_type']): string {
  switch (type) {
    case 'chat_conversation_message_received': return 'Incoming cross-chat delivery'
    case 'chat_conversation_message_registered': return 'Sent'
    case 'chat_conversation_message_read': return 'Read by agent'
    case 'chat_conversation_message_deleted': return 'Deleted'
    case 'chat_conversation_message_cancelled': return 'Cancelled'
    case 'chat_conversation_message_failed': return 'Delivery failed'
    case 'chat_conversation_message_queued': return 'Queued'
    case 'chat_conversation_message_started': return 'Message running'
    case 'chat_conversation_message_delivered': return 'Delivered'
    default: return type?.startsWith('cross_chat_') || type?.startsWith('chat_conversation_message_')
      ? 'Agent conversation' : 'You got a new message.'
  }
}

export function notificationLevelRank(level: NotificationLevel): number {
  return level === 'emergency' ? 3 : level === 'important' ? 2 : 1
}
