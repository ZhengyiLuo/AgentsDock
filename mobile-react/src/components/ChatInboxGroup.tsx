import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { ChevronDown, ChevronRight, Inbox, Trash2 } from 'lucide-react-native'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { t } from '../i18n'
import { chatInboxMessageId, chatMailboxAvailable, inboxMessageMatchesEvent } from '../lib/chat-inbox'
import { appendInboxToComposer } from '../lib/inbox-composer'
import type { SystemRow } from '../lib/timeline'
import { captureTimelineWorkspaceScope, timelineWorkspaceScopeCurrent } from '../lib/timeline-workspace-scope'
import type { ChatInboxMessage, Event } from '../types'
import { client, useAppStore } from '../store/useAppStore'
import { typography, usePalette } from '../theme'
import { Text } from './AppText'
import { CrossChatMessageSurface, openTargetSession } from './CrossChatTimelineCards'
import { MarkdownContent } from './MarkdownContent'

const receiptClock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const receiptStates = ['deleted', 'cancelled', 'read', 'unread'] as const
const stateLabels = { unread: 'Unread', read: 'Read by agent', cancelled: 'Cancelled', deleted: 'Deleted' }
type Props = { row: SystemRow; sessionId: string; layoutWidth: number; fontScale: number }

function receiptEvent(child: SystemRow): Event {
  const events = child.events ?? [child.event]
  const state = receiptStates.find(state => events.some(event => event.inbox_state === state))
  const revision = events.reduce((latest, event) => Math.max(latest, event.message_revision ?? 0), 0)
  const bodyEvents = events.filter(event => (event.message_revision ?? 0) === revision)
  const latest = <K extends keyof Event>(key: K): Event[K] => {
    for (let i = bodyEvents.length - 1; i >= 0; i--) {
      const value = bodyEvents[i][key]
      if (value != null) return value
    }
    return undefined as Event[K]
  }
  return {
    ...child.event, message_revision: revision, inbox_state: state,
    handoff_preview: latest('handoff_preview'), message_body: latest('message_body'),
    handoff_body_truncated: latest('handoff_body_truncated'), handoff_body_chars: latest('handoff_body_chars'),
    handoff_body_sha256: latest('handoff_body_sha256'), message_edited_by_user: latest('message_edited_by_user'),
    received_at: child.event.received_at || child.anchorTs, reply_to_message_id: latest('reply_to_message_id'),
  }
}

function version(event: Event): string {
  return JSON.stringify([chatInboxMessageId(event), event.source_session_id, event.target_session_id, event.conversation_id, event.message_revision ?? 0, event.handoff_body_sha256])
}

export function ChatInboxGroup(props: Props) {
  const owner = useAppStore(state => JSON.stringify([state.activeProfileId, state.profileGeneration, state.selectedSessionId, state.connected,
    state.switchingProfileId, state.workspaceAdopting, state.health?.server_instance_id, client.validationRevision]))
  return <Mailbox key={JSON.stringify([owner, props.row.key, props.sessionId])} {...props} />
}

function Mailbox({ row, sessionId, layoutWidth, fontScale }: Props) {
  const colors = usePalette()
  const available = useAppStore(state => chatMailboxAvailable(state.health))
  const generation = useAppStore(state => state.profileGeneration)
  const entries = useMemo(() => (row.mailboxMessages ?? [row]).map(receiptEvent), [row])
  const senderId = entries[0].source_session_id ?? ''
  const peer = useAppStore(state => state.sessions.find(session => session.id === senderId && !session.archived))
  const sender = entries[0].source_title || peer?.title || t('Unknown agent')
  const [open, setOpen] = useState(false)
  const [limit, setLimit] = useState(25)
  const [messages, setMessages] = useState<ChatInboxMessage[]>([])
  const [bodies, setBodies] = useState<Record<string, string>>({})
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [deleted, setDeleted] = useState<ReadonlySet<string>>(() => new Set())
  const [drafted, setDrafted] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const pending = useRef('')
  const page = useRef<'idle' | 'loading' | 'loaded'>('idle')
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const currentEntries = useRef(entries)
  currentEntries.current = entries
  const validated = (event: Event) => messages.find(message => inboxMessageMatchesEvent(message, event)
    && (!event.handoff_body_sha256 || message.body_sha256.toLowerCase() === event.handoff_body_sha256.toLowerCase()))
  const stateFor = (event: Event) => receiptStates.find(value => value === event.inbox_state || value === validated(event)?.state) ?? 'unread'
  const visible = entries.filter(event => !deleted.has(chatInboxMessageId(event)) && stateFor(event) !== 'deleted')
  const current = (scope: ReturnType<typeof captureTimelineWorkspaceScope>, event?: Event) => mounted.current
    && timelineWorkspaceScopeCurrent(scope) && (!event || currentEntries.current.some(value => version(value) === version(event)
      && value.inbox_state !== 'deleted' && value.inbox_state !== 'cancelled'))
  const load = async () => {
    const scope = captureTimelineWorkspaceScope(sessionId)
    if (!available || page.current !== 'idle' || !current(scope)) return
    page.current = 'loading'
    setLoading(true)
    setError('')
    try {
      const result = await scope.connection.chatInbox(sessionId, null, 25)
      if (!current(scope)) return
      setMessages(result.messages.filter(message => currentEntries.current.some(event => inboxMessageMatchesEvent(message, event))))
      page.current = 'loaded'
    } catch {
      if (current(scope)) { page.current = 'idle'; setError('Could not load inbox messages. Try again.') }
    } finally { if (current(scope)) setLoading(false) }
  }
  const toggleBody = (key: string) => setExpanded(previous => {
    const next = new Set(previous)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  const messageAction = async (event: Event, action: 'draft' | 'expand' | 'delete') => {
    const scope = captureTimelineWorkspaceScope(sessionId)
    if (!available || pending.current || !mounted.current || !timelineWorkspaceScopeCurrent(scope)) return
    const id = chatInboxMessageId(event)
    const key = version(event)
    pending.current = id
    setBusy(id)
    setError('')
    if (action === 'draft') setDrafted('')
    try {
      if (action === 'delete') {
        const receipt = await scope.connection.deleteChatInboxMessage(sessionId, id)
        if (!mounted.current || !timelineWorkspaceScopeCurrent(scope)) return
        if (receipt.ok !== true || receipt.session_id !== sessionId || receipt.message_id !== id || receipt.state !== 'deleted') throw Error()
        setDeleted(previous => new Set([...previous, id]))
        return
      }
      const detail = await scope.connection.crossChatHandoff(id)
      if (!current(scope, event)) return
      const revision = event.message_revision ?? 0
      if (detail.id !== id || detail.message_id !== id || detail.source_session_id !== event.source_session_id
        || detail.target_session_id !== sessionId || detail.conversation_id !== event.conversation_id
        || detail.conversation_mode !== 'async_route_v1' || detail.delivery_mode !== 'mailbox'
        || detail.message_revision !== revision || (revision > 0 && detail.message_edited_by_user !== true)
        || detail.inbox_state === 'deleted' || (action === 'draft' && detail.inbox_state === 'cancelled')) throw Error()
      const body = revision > 0 ? detail.target_body : detail.body
      const hash = event.handoff_body_sha256 || (revision === 0 ? detail.body_sha256 : undefined)
      const chars = event.handoff_body_chars ?? (revision === 0 ? detail.body_chars : undefined)
      if (typeof body !== 'string' || (hash && bytesToHex(sha256(utf8ToBytes(body))) !== hash.toLowerCase())
        || (action === 'draft' && (!hash || !body.trim() || (chars != null && Array.from(body).length !== chars)))) throw Error()
      setBodies(previous => ({ ...previous, [key]: body }))
      if (action === 'expand') toggleBody(key)
      else if (appendInboxToComposer(scope, body)) setDrafted(key)
      else setError("Open this chat's composer and try again.")
    } catch {
      if (mounted.current && timelineWorkspaceScopeCurrent(scope)) setError(action === 'delete' ? 'Could not delete this message. Try again.' : 'Could not load inbox messages. Try again.')
    } finally {
      if (mounted.current && timelineWorkspaceScopeCurrent(scope)) { pending.current = ''; setBusy('') }
    }
  }
  if (!visible.length) return null
  const unread = visible.filter(event => stateFor(event) === 'unread').length
  const count = unread ? t('{count} unread', { count: unread }) : visible.length === 1 ? t('1 message') : t('{count} messages', { count: visible.length })
  const latest = visible[visible.length - 1]
  const firstId = chatInboxMessageId(entries[0])
  const identity = `cross-chat-inbox-${firstId}`
  const link = (label: string, testID: string, onPress: () => void, disabled = false) => <Pressable testID={testID} accessibilityRole="button" accessibilityState={{ disabled }}
    disabled={disabled} onPress={onPress} style={styles.control}><Text style={[styles.controlText, { color: colors.crossChatLink }]} localize>{label}</Text></Pressable>
  return <CrossChatMessageSurface testID={identity} incoming layoutWidth={layoutWidth}>
    <View style={styles.heading}>
      <Inbox size={15} color={colors.crossChatLink} />
      {peer ? <Pressable testID={`${identity}-peer`} style={styles.sender} accessibilityRole="link" accessibilityLabel={t('Open {title}', { title: sender })}
        onPress={() => openTargetSession(senderId, sessionId, generation, setError)}><Text style={[styles.title, { color: colors.crossChatLink }]} numberOfLines={2}>{sender}</Text></Pressable>
        : <Text accessibilityRole="header" style={[styles.sender, styles.title, { color: colors.crossChatLink }]} numberOfLines={2}>{sender}</Text>}
      <Pressable testID={`${identity}-toggle`} style={styles.toggle} accessibilityRole="button" accessibilityState={{ expanded: open }}
        accessibilityLabel={`${sender} · ${count}`} onPress={() => { setOpen(!open); if (!open) void load() }}>
        <Text style={[styles.meta, { color: colors.muted }]}>{count}</Text>
        {open ? <ChevronDown size={15} color={colors.muted} /> : <ChevronRight size={15} color={colors.muted} />}
      </Pressable>
    </View>
    {!open ? <Text style={[styles.preview, { color: colors.crossChatText }]} numberOfLines={4}>{(latest.handoff_preview || latest.message_body || '').slice(0, 240)}</Text>
      : visible.slice(0, limit).map(event => {
        const id = chatInboxMessageId(event), key = version(event), message = validated(event)
        const state = stateFor(event), body = bodies[key] ?? message?.body ?? event.message_body ?? event.handoff_preview ?? ''
        const full = expanded.has(key), needsFetch = bodies[key] == null && !message && !event.message_body && (event.handoff_body_truncated || (event.handoff_body_chars ?? 0) > body.length)
        const date = new Date(event.received_at || message?.received_at || event.ts)
        const reply = event.reply_to_message_id ?? message?.reply_to_message_id
        return <View key={id} testID={`cross-chat-inbox-entry-${id}`} style={[styles.entry, { borderColor: colors.crossChatBorder }]}>
          <View style={styles.heading}>
            <Text style={[styles.meta, { color: colors.muted }]}>{Number.isFinite(date.getTime()) ? receiptClock.format(date) : ''}</Text>
            <Text style={[styles.sender, styles.meta, { color: colors.muted }]} localize>{stateLabels[state]}</Text>
            {available ? <Pressable accessibilityRole="button" testID={`cross-chat-inbox-delete-${id}`} accessibilityLabel={t('Delete message')}
              accessibilityState={{ disabled: Boolean(busy) }} disabled={Boolean(busy)} style={styles.icon} onPress={() => void messageAction(event, 'delete')}>
              <Trash2 size={15} color={colors.red} /></Pressable> : null}
          </View>
          {reply ? <Text style={[styles.meta, { color: colors.muted }]}>{t('Reply to {id}', { id: reply.slice(-12) })}</Text> : null}
          {event.message_edited_by_user ? <Text style={[styles.meta, { color: colors.muted }]} localize>Edited by you</Text> : null}
          <MarkdownContent fitContent value={full ? body : body.slice(0, 800)} fontScale={fontScale} color={colors.crossChatText} />
          {(needsFetch || body.length > 800) && (!needsFetch || available)
            ? link(full ? 'Show less' : 'View message', `cross-chat-inbox-expand-${id}`, () => needsFetch && !full ? void messageAction(event, 'expand') : toggleBody(key), Boolean(busy)) : null}
          {available && (state === 'unread' || state === 'read') ? link('Edit and send', `cross-chat-inbox-edit-${id}`, () => void messageAction(event, 'draft'), Boolean(busy)) : null}
          {drafted === key ? <Text style={[styles.meta, { color: colors.muted }]} accessibilityLiveRegion="polite" localize>Added to your draft. Review and send as your instruction.</Text> : null}
        </View>
      })}
    {open && visible.length > limit ? link('Show 25 more messages', `${identity}-more`, () => setLimit(value => value + 25)) : null}
    {open && loading ? <Text style={[styles.meta, { color: colors.muted }]} localize>Loading messages…</Text> : null}
    {error ? <Text accessibilityRole="alert" style={[styles.meta, { color: colors.red }]} localize>{error}</Text> : null}
  </CrossChatMessageSurface>
}

const styles = StyleSheet.create({
  heading: { flexDirection: 'row', alignItems: 'center', gap: 7, minWidth: 0 },
  sender: { flexShrink: 1, minWidth: 0, minHeight: 44, justifyContent: 'center', textAlignVertical: 'center' },
  title: { ...typography.label, fontWeight: '700' },
  toggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4, minHeight: 44, minWidth: 44, maxWidth: '55%' },
  preview: typography.body,
  entry: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 4, minWidth: 0 },
  meta: { flexShrink: 1, fontSize: 11, lineHeight: 16 },
  control: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  controlText: { fontSize: 12, lineHeight: 17, fontWeight: '600' },
  icon: { width: 44, height: 44, alignItems: 'flex-end', justifyContent: 'center' },
})
