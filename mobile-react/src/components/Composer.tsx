import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type NativeSyntheticEvent,
  type TextInputSelectionChangeEventData,
} from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Image } from 'expo-image'
import * as DocumentPicker from 'expo-document-picker'
import * as ImagePicker from 'expo-image-picker'
import { useShallow } from 'zustand/react/shallow'
import { MenuView, type MenuAction } from '@expo/ui/community/menu'
import { ChatKeyboardShortcuts } from '../../modules/agentsdock-layout-geometry/src'
import { AlertCircle, Check, ChevronDown, CornerDownRight, File as FileIcon, ListOrdered, Mail, MessageCircleMore, MessageSquareShare, MessageSquareText, MoreHorizontal, Paperclip, Search, Send, Square, Trash2, Video as VideoIcon, X } from 'lucide-react-native'
import { client, useAppStore } from '../store/useAppStore'
import { useLanguageStore } from '../store/useLanguageStore'
import { translate } from '../i18n'
import {
  COMPOSER_INPUT_MIN_HEIGHT,
  composerInputHeight,
  composerViewportLimits,
  measuredComposerInputHeight,
} from '../lib/composer-input-size'
import { trackEvent } from '../lib/analytics'
import { backendLabel, formatBytes, isImage, isVideo } from '../lib/format'
import { fullscreenModalPadding } from '../lib/fullscreen-modal-layout'
import { isAsyncQueuedChatMessage, isCrossChatDeliveryQueuedTurn, isQueuedTurnStarting, isUserQueuedTurn, isVisibleQueuedTurn, queuedDeliverySkipIdentity, queuedMoveCrossesDeliveryBarrier, queuedTurnHasEarlierDeliveryBarrier } from '../lib/queue'
import { isImageUpload, isVideoUpload, mediaAssetsToUploads } from '../lib/uploads'
import { dismissAppKeyboard } from '../lib/app-keyboard'
import { mobileFileViewerKind } from '../lib/file-viewer'
import { useFileViewer } from './file-viewer/FileViewerContext'
import { sideChatSupported } from '../lib/side-chat'
import { awaitCodexPermissionUpdates } from '../lib/codex-permission-updates'
import { awaitClaudePermissionUpdates } from '../lib/claude-permission-updates'
import { awaitCursorPermissionUpdates } from '../lib/cursor-permission-updates'
import { isClaudeMcpCommand } from '../lib/claude-mcp'
import { isTeamMailCommandCandidate, TEAM_MAIL_COMMAND_SYNTAX, TEAM_MAIL_COMMAND_TEMPLATE, teamMailCapabilityError, teamMailCommandError } from '../lib/team-mail-command'
import { insertTeamReference, MAX_TEAM_REFERENCES, reconcileTeamReferences, teamMentionTrigger, teamMessagesAvailable, teamReferenceContractSupported, validTeamReferences, type TeamMentionCandidate, type TeamMentionTrigger } from '../lib/team-references'
import {
  caretAfterTextChange,
  chatMentionAction,
  chatMentionTrigger,
  chatReferenceLabel,
  chatReferenceWithAction,
  insertChatReference,
  localChatReferenceContractSupported,
  MAX_CHAT_REFERENCES,
  parseStoredChatReferences,
  reconcileChatReferences,
  routeHintMentionsAvailable,
  supportedCrossChatActions,
  supportedCrossChatTargetBackends,
  validChatReferences,
  type ChatMentionTrigger,
} from '../lib/chat-references'
import {
  COMPOSER_CARD_MAX_HEIGHT,
  COMPOSER_COMPACT_BACKEND_SLOT_WIDTH,
  COMPOSER_COMPACT_TOOLBAR_GAP,
  COMPOSER_DENSE_BACKEND_SLOT_WIDTH,
  COMPOSER_DENSE_TOOLBAR_GAP,
  COMPOSER_DENSE_TOOLBAR_PADDING,
  COMPOSER_SEND_FACE_SIZE,
  COMPOSER_SHELL_PADDING,
  COMPOSER_STOP_FACE_SIZE,
  COMPOSER_TOOLBAR_TOUCH_SIZE,
  isCompactComposerToolbar,
  isDenseComposerToolbar,
} from '../lib/composer-toolbar-layout'
import { runtimeEffortAfterModelChange, runtimeInventoryNotice } from '../lib/runtime-catalog'
import { chatBackendChoice, chatBackendLabel, chatBackendSelection, providerRuntimeCatalog, requestedSessionRuntime, sameModelBinding, sessionAgentChoices, sessionEffortChoices, sessionModelChoices, type ChatBackendChoice } from '../lib/provider-selection'
import { fontWeight, radius, spacing, typography, usePalette } from '../theme'
import { chatComposerStyles } from './chat-composer-styles'
import type { AgentCrossChatRoute, AgentFile, Backend, ChatReference, ChatReferenceAction, FailedUpload, QueuedRunStatus, QueuedTurn, Session, TeamReference, UploadRef } from '../types'
import { appendWelcomeExchange, isWelcomeSession } from '../lib/welcome-session'
import { Text, TextInput } from './AppText'
import { BackendMark } from './BackendMark'
import { AgentPicker } from './AgentPicker'
import { CodexPermissionMenu } from './CodexPermissionMenu'
import { useCodexRuntime } from './CodexRuntimeContext'
import { CodexGoalBar } from './CodexGoalBar'
import { ClaudePermissionMenu } from './ClaudePermissionMenu'
import { useClaudeRuntime } from './ClaudeRuntimeContext'
import { CursorPermissionMenu } from './CursorPermissionMenu'
import { OptionalAgentPermissionMenu } from './OptionalAgentPermissionMenu'
import { awaitOptionalPermissionUpdates } from '../lib/optional-agent-permissions'
import { IconButton, Pill, SheetCloseButton } from './ui'
import { SwipeDismissImage } from './FullscreenImageViewer'
import { FullscreenMediaStage, mediaOrientations } from './FullscreenMediaStage'
import { ComposerImagePaste, readClipboardImages, type ClipboardImageReceiver } from './ComposerImagePaste'
import { MentionText, MentionTextInput, setMentionCaret } from './MentionTextInput'
import { TeamTargetPicker } from './TeamTargetPicker'
import { useComposerVoice } from './useComposerVoice'

const EMPTY_FILES: AgentFile[] = []
const EMPTY_PENDING: UploadRef[] = []
const EMPTY_FAILED: FailedUpload[] = []
const EMPTY_QUEUE: QueuedTurn[] = []
const EMPTY_CHAT_REFERENCES: ChatReference[] = []
const EMPTY_TEAM_REFERENCES: TeamReference[] = []
const EMPTY_SESSIONS: Session[] = []
const EMPTY_ROUTES: AgentCrossChatRoute[] = []
const EMPTY_ROUTE_IDS: ReadonlySet<string> = new Set()
const ATTACHMENT_PICKER_SEND_GUARD_MS = 600
const QUICK_MESSAGES = ['Status report', 'Keep going.', 'Verify the result carefully.'] as const
type AttachmentImageSource = { uri: string; headers?: Record<string, string> }
type ComposerSelection = { start: number; end: number }
type ComposerMentionTrigger = ChatMentionTrigger | TeamMentionTrigger

export function Composer({ sessionId, composerRef, keyboardVisible, inlineSideChat = false, availableWidth, availableHeight, viewportHeight, onSent, onOpenMcp, onSideChat, onInspectGoal, onSendStart }: { sessionId: string; composerRef?: Ref<{ focus: () => void }>; keyboardVisible: boolean; inlineSideChat?: boolean; availableWidth?: number; availableHeight?: number; viewportHeight?: number; onSent: () => void; onOpenMcp: () => void; onSideChat?: () => void; onInspectGoal?: () => void; onSendStart?: () => void }) {
  const welcome = isWelcomeSession(sessionId)
  const colors = usePalette()
  const locale = useLanguageStore(state => state.locale)
  const quickMessageActions = useMemo<MenuAction[]>(() => QUICK_MESSAGES.map((phrase, index) => ({
    id: `quick-message:${index}`,
    title: translate(phrase, locale),
  })), [locale])
  const insets = useSafeAreaInsets()
  const { width, height } = useWindowDimensions()
  const savedDraft = useAppStore(state => state.drafts[sessionId] ?? '')
  const uploads = useAppStore(state => state.uploads[sessionId]) ?? EMPTY_FILES
  const pending = useAppStore(state => state.uploadPending[sessionId]) ?? EMPTY_PENDING
  const failed = useAppStore(state => state.uploadFailed[sessionId]) ?? EMPTY_FAILED
  const queuedTurns = useAppStore(state => state.snapshots[sessionId]?.queuedTurns) ?? EMPTY_QUEUE
  const queuedRunStatus = useAppStore(state => state.queuedRunStatus[sessionId])
  const health = useAppStore(state => state.health)
  const references = useAppStore(state => state.chatReferencesBySession[sessionId]) ?? EMPTY_CHAT_REFERENCES
  const teamReferences = useAppStore(state => state.teamReferencesBySession[sessionId]) ?? EMPTY_TEAM_REFERENCES
  const sourceSession = useAppStore(useShallow(state => {
    const current = state.sessions.find(value => value.id === sessionId)
    const session = current && requestedSessionRuntime(current)
    return session ? {
      backend: session.backend,
      provider_account_id: session.provider_account_id,
      codex_provider: session.codex_provider,
      provider_connection: session.provider_connection,
      codex_provider_catalog: session.codex_provider_catalog,
      provider_connection_catalog: session.provider_connection_catalog,
      model: session.model,
      effort: session.effort,
      backend_locked: session.backend_locked,
      session_id: session.session_id,
      claude_session_id: session.claude_session_id,
      codex_thread_id: session.codex_thread_id,
      cursor_session_id: session.cursor_session_id,
      opencode_session_id: session.opencode_session_id,
      gemini_session_id: session.gemini_session_id,
    } : null
  }))
  const backend = sourceSession?.backend
  const showSideChat = !welcome && Boolean(onSideChat) && sideChatSupported(health, backend)
  const model = sourceSession?.model
  const effort = sourceSession?.effort
  const active = useAppStore(state => state.activeSessionIds.has(sessionId))
  const deliveryMode = active && backend === 'codex' && health?.capabilities?.codex_turn_steer_v1?.available === true
    ? 'steer' : active && backend === 'claude' && health?.capabilities?.claude_turn_followup_v1?.available === true
      ? 'followup' : undefined
  const primaryQueues = active && !deliveryMode
  const alternateAction = deliveryMode === 'steer' ? 'queue' : 'send-now'
  const activeProfileId = useAppStore(state => state.activeProfileId)
  const profileGeneration = useAppStore(state => state.profileGeneration)
  const connected = useAppStore(state => state.connected)
  const connecting = useAppStore(state => state.connecting)
  const switchingProfileId = useAppStore(state => state.switchingProfileId)
  const workspaceAdopting = useAppStore(state => state.workspaceAdopting)
  const setSessionDraft = useAppStore(state => state.setSessionDraft)
  const setChatReferencesForSession = useAppStore(state => state.setChatReferencesForSession)
  const setTeamReferencesForSession = useAppStore(state => state.setTeamReferencesForSession)
  const sendPrompt = useAppStore(state => state.sendPrompt)
  const stopTurn = useAppStore(state => state.stopTurn)
  const reloadProvider = useAppStore(state => state.reloadProvider)
  const updateSession = useAppStore(state => state.updateSession)
  const runtime = useAppStore(state => state.runtime)
  const runtimeCatalogLoading = useAppStore(state => state.runtimeCatalogLoading)
  const runtimeCatalogError = useAppStore(state => state.runtimeCatalogError)
  const { refresh: refreshCodexRuntime, supported: codexSupported, runtime: codexRuntime, session: codexSession } = useCodexRuntime()
  const { refresh: refreshClaudeRuntime } = useClaudeRuntime()
  const attachFiles = useAppStore(state => state.attachFiles)
  const removeUpload = useAppStore(state => state.removeUpload)
  const removeFailedUpload = useAppStore(state => state.removeFailedUpload)
  const sending = useAppStore(state => state.sendingSessionIds.has(sessionId))
  const admitting = useAppStore(state => Boolean(state.turnAdmissionTokens[sessionId]))
  const admissionPreflight = admitting && !sending
  const stopping = useAppStore(state => state.stoppingSessionIds.has(sessionId))
  const [preparingImages, setPreparingImages] = useState(0)
  const preparingImagesRef = useRef(0)
  const [pasteRecovery, setPasteRecovery] = useState<'retry' | 'partial' | null>(null)
  const nativePasteBatch = useRef({ pending: 0, failed: false, attached: false })
  const imagePasteReceiver = useRef<ClipboardImageReceiver | null>(null)
  const pasteOwner = useMemo(() => Symbol('composer'), [activeProfileId, profileGeneration, sessionId])
  const activePasteOwner = useRef<symbol | null>(pasteOwner)
  useEffect(() => {
    activePasteOwner.current = pasteOwner
    return () => { activePasteOwner.current = null }
  }, [pasteOwner])
  const [pickingAttachment, setPickingAttachment] = useState(false)
  const [providerReloading, setProviderReloading] = useState(false)
  const [attachmentSendGuarded, setAttachmentSendGuarded] = useState(false)
  const [preview, setPreview] = useState<{ name: string; source: AttachmentImageSource } | null>(null)
  const [pickerTrigger, setPickerTrigger] = useState<ComposerMentionTrigger | null>(null)
  const [inputHeight, setInputHeight] = useState(COMPOSER_INPUT_MIN_HEIGHT)
  const [composerWidth, setComposerWidth] = useState(0)
  const [leadingActionsWidth, setLeadingActionsWidth] = useState(0)
  const inputRef = useRef<TextInput>(null)
  useImperativeHandle(composerRef, () => ({ focus: () => inputRef.current?.focus() }), [])
  const draftRef = useRef(savedDraft)
  const referencesRef = useRef<ChatReference[]>(references)
  const teamReferencesRef = useRef<TeamReference[]>(teamReferences)
  const pickerTriggerRef = useRef<ComposerMentionTrigger | null>(pickerTrigger)
  const selectionRef = useRef<ComposerSelection>({ start: savedDraft.length, end: savedDraft.length })
  const pendingCaretRef = useRef<number | null>(null)
  const dismissedMentionStartRef = useRef<number | null>(null)
  const attachmentSendGuardedRef = useRef(false)
  const attachmentSendGuardTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const queued = useMemo(() => queuedTurns.filter(isVisibleQueuedTurn), [queuedTurns])
  const routeRevoking = useAppStore(state => [...(state.revokingAgentRouteIds ?? EMPTY_ROUTE_IDS)].some(key => key.startsWith(`${sessionId}:`)))
  const referencedTargetIds = useMemo(() => new Set(references.map(reference => reference.session_id)), [references])
  // Live events replace the sessions array and the active session object. Keep
  // typing isolated from that high-frequency stream: referenced target objects
  // stay referentially stable unless their own eligibility actually changes.
  useAppStore(state => referencedTargetIds.size ? [...referencedTargetIds].map(targetId => {
    const target = state.sessions.find(candidate => candidate.id === targetId)
    return target ? `${target.id}:${target.backend}:${target.archived ? 1 : 0}` : `${targetId}:missing`
  }).join('|') : '')
  const supportedChatActions = useMemo(() => supportedCrossChatActions(health), [health])
  const supportedTargetBackends = useMemo(() => supportedCrossChatTargetBackends(health), [health])
  const routeHintsSupported = routeHintMentionsAvailable(health)
  const requestReplySupportedForSource = supportedChatActions.includes('request_reply')
    && Boolean(backend && supportedTargetBackends.includes(backend))
  const crossChatSupported = routeHintsSupported
    && supportedChatActions.includes('route')
    && supportedTargetBackends.length > 0
  const referenceSupported = useCallback((reference: ChatReference): boolean => {
    const target = useAppStore.getState().sessions.find(candidate => candidate.id === reference.session_id)
    return Boolean(
      crossChatSupported
      && localChatReferenceContractSupported(health, reference)
      && (reference.action !== 'request_reply' || requestReplySupportedForSource)
      && target
      && !target.archived
      && supportedTargetBackends.includes(target.backend)
    )
  }, [crossChatSupported, health, requestReplySupportedForSource, supportedTargetBackends])
  const referencesSupported = references.length === 0 || references.every(referenceSupported)
  const teamMentionsSupported = teamMessagesAvailable(health)
  const teamReferencesSupported = teamReferences.every(reference => teamReferenceContractSupported(health, reference))
  const switching = Boolean(switchingProfileId) || workspaceAdopting
  const networkDisabled = !connected || connecting || switching || !client.isValidated
  const mailCommandSuggested = !welcome && isTeamMailCommandCandidate(savedDraft)
  const mcpCommandLabel = backend === 'claude' ? 'Open Claude MCP servers' : 'Run /mcp command'
  const voice = useComposerVoice(sessionId, welcome || switching || sending || admitting || !!pickerTrigger, networkDisabled, () => {
    const draft = draftRef.current
    const selection = selectionRef.current
    const current = () => composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)
      && draftRef.current === draft && (useAppStore.getState().drafts[sessionId] ?? '') === draft
    return {
      draft, selection,
      commit(inserted) {
        if (!current()) return false
        updateComposerDraft(inserted.text)
        // Accept speech at the selection without opening a dismissed keyboard.
        placeCaret(inserted.caret, inserted.text, { focus: false })
        return true
      },
      restoreSelection() {
        requestAnimationFrame(() => {
          if (current()) inputRef.current?.setSelection(selection.start, selection.end)
        })
      },
    }
  })
  const draft = voice.preview?.text ?? savedDraft
  const awaitingSpeech = voice.dictating && !voice.preview
  const hasReadyContent = Boolean(draft.trim()) || (!welcome && uploads.length > 0)
  const mcpCommand = !welcome && isClaudeMcpCommand(draft)
  const sendDisabled = welcome ? false : (awaitingSpeech || networkDisabled || pending.length > 0 || failed.length > 0 || preparingImages > 0 || sending || admitting || routeRevoking || attachmentSendGuarded || !referencesSupported || !teamReferencesSupported)
  const effectiveSendDisabled = mcpCommand ? switching || admitting || awaitingSpeech : sendDisabled
  const effectiveSendBusy = !mcpCommand && (sending || admitting || preparingImages > 0)
  const attachmentDisabled = networkDisabled || pickingAttachment || admissionPreflight
  const quickMessageDisabled = networkDisabled || sending || admitting
  const providerReloadDisabled = networkDisabled || active || sending || admitting || stopping || providerReloading || (backend !== 'codex' && backend !== 'claude')
  const agentBusy = active || sending || admitting || stopping
  // An active Codex draft renders every toolbar action at once. Keep the
  // entire phone-width row icon-only so the trailing Send target cannot clip.
  // Window width is not the usable composer width when the sidebar or
  // inspector is beside the chat. Measure the card itself before choosing
  // labeled controls; the first render stays compact to avoid a clipped flash.
  const compactToolbar = composerWidth === 0 || isCompactComposerToolbar(composerWidth)
  const denseToolbar = compactToolbar && (composerWidth === 0 ? width < 352 : isDenseComposerToolbar(composerWidth))
  const viewportLimits = composerViewportLimits(availableWidth ?? width, viewportHeight ?? height, keyboardVisible, availableHeight)
  const displayedInputHeight = Math.min(composerInputHeight(draft, inputHeight), viewportLimits.inputMaxHeight)
  // Fabric emits content-size events during layout. Leave a live iOS field
  // intrinsically sized so typed or wrapped lines can trigger that layout.
  const intrinsicDraft = inlineSideChat && Platform.OS === 'ios' && draft.length > 0
  const exceptionalChats = references.filter(reference => reference.action !== 'route' || !referenceSupported(reference))
  const exceptionalTeams = teamReferences.filter(reference => !teamReferenceContractSupported(health, reference))
  const suggestionHeight = Math.max(48, Math.min(188, (availableHeight ?? height * 0.65) - displayedInputHeight - 78))
  const hasAuxiliaryContent = mailCommandSuggested || exceptionalChats.length > 0 || exceptionalTeams.length > 0 || queued.length > 0 || Boolean(queuedRunStatus) || uploads.length > 0 || pending.length > 0 || failed.length > 0
  const hasCodexGoal = !welcome && backend === 'codex' && codexSupported && Boolean(codexSession && (codexRuntime ? codexRuntime.goal : codexSession.codex_goal))
  const validationRevision = client.validationRevision
  useEffect(() => {
    if (welcome || networkDisabled || !routeHintsSupported) return
    void useAppStore.getState().refreshAgentRoutes(sessionId, profileGeneration)
  }, [welcome, networkDisabled, routeHintsSupported, activeProfileId, profileGeneration, sessionId, validationRevision, health?.server_identity, health?.server_instance_id])
  const closePreview = useCallback(() => {
    setPreview(null)
    requestAnimationFrame(dismissAppKeyboard)
  }, [])
  const openPreview = useCallback((name: string, source: AttachmentImageSource) => {
    setPreview({ name, source })
    requestAnimationFrame(dismissAppKeyboard)
  }, [])
  // Native TextInput can deliver multiple edits before React commits a render.
  // Keep authority-bearing spans synchronized with the latest native edit,
  // rather than with the render closure that happened to create the handler.
  draftRef.current = savedDraft
  referencesRef.current = references
  teamReferencesRef.current = teamReferences
  pickerTriggerRef.current = pickerTrigger
  useEffect(() => {
    setPreview(null)
    setPickerTrigger(null)
    pickerTriggerRef.current = null
    selectionRef.current = { start: savedDraft.length, end: savedDraft.length }
    pendingCaretRef.current = null
    dismissedMentionStartRef.current = null
  }, [activeProfileId, profileGeneration, sessionId])
  useEffect(() => setInputHeight(COMPOSER_INPUT_MIN_HEIGHT), [activeProfileId, profileGeneration, sessionId])
  useEffect(() => {
    if (!draft.length) {
      setInputHeight(COMPOSER_INPUT_MIN_HEIGHT)
      setPickerTrigger(null)
      pickerTriggerRef.current = null
    }
  }, [draft.length])
  useEffect(() => {
    preparingImagesRef.current = 0
    setPreparingImages(0)
    nativePasteBatch.current = { pending: 0, failed: false, attached: false }
    setPasteRecovery(null)
    setPickingAttachment(false)
    attachmentSendGuardedRef.current = false
    setAttachmentSendGuarded(false)
    if (attachmentSendGuardTimer.current) clearTimeout(attachmentSendGuardTimer.current)
    attachmentSendGuardTimer.current = null
  }, [activeProfileId, profileGeneration, sessionId])
  useEffect(() => () => {
    if (attachmentSendGuardTimer.current) clearTimeout(attachmentSendGuardTimer.current)
  }, [])

  const guardSendAfterPicker = useCallback(() => {
    attachmentSendGuardedRef.current = true
    setAttachmentSendGuarded(true)
    if (attachmentSendGuardTimer.current) clearTimeout(attachmentSendGuardTimer.current)
    attachmentSendGuardTimer.current = setTimeout(() => {
      attachmentSendGuardTimer.current = null
      attachmentSendGuardedRef.current = false
      setAttachmentSendGuarded(false)
    }, ATTACHMENT_PICKER_SEND_GUARD_MS)
  }, [])

  const storeReferences = useCallback((next: ChatReference[]) => {
    if (!composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
    referencesRef.current = next
    setChatReferencesForSession(sessionId, next, profileGeneration)
  }, [activeProfileId, profileGeneration, sessionId, setChatReferencesForSession])

  const storeTeamReferences = useCallback((next: TeamReference[]) => {
    if (!composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
    teamReferencesRef.current = next
    setTeamReferencesForSession(sessionId, next, profileGeneration)
  }, [activeProfileId, profileGeneration, sessionId, setTeamReferencesForSession])

  const discoverMention = useCallback((trigger: ComposerMentionTrigger | null) => {
    if (!trigger) dismissedMentionStartRef.current = null
    const next = trigger && dismissedMentionStartRef.current !== trigger.start
      && (trigger.kind === '@@' || crossChatSupported)
      && remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId) ? trigger : null
    const previous = pickerTriggerRef.current
    if (previous?.kind === next?.kind && previous?.start === next?.start && previous?.end === next?.end && previous?.query === next?.query) return
    pickerTriggerRef.current = next
    setPickerTrigger(next)
  }, [activeProfileId, profileGeneration, sessionId, crossChatSupported])

  const updateComposerDraft = useCallback((text: string) => {
    if (!composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
    pendingCaretRef.current = null
    const previousDraft = draftRef.current
    const nextReferences = reconcileChatReferences(previousDraft, text, referencesRef.current)
    const nextTeamReferences = reconcileTeamReferences(previousDraft, text, teamReferencesRef.current)
    const previousSelection = selectionRef.current
    const caret = caretAfterTextChange(previousDraft, text, previousSelection)
    draftRef.current = text
    referencesRef.current = nextReferences
    teamReferencesRef.current = nextTeamReferences
    selectionRef.current = { start: caret, end: caret }
    if (!text.length) setInputHeight(COMPOSER_INPUT_MIN_HEIGHT)
    setSessionDraft(sessionId, text, profileGeneration)
    setChatReferencesForSession(sessionId, nextReferences, profileGeneration)
    setTeamReferencesForSession(sessionId, nextTeamReferences, profileGeneration)
    const trigger = teamMentionTrigger(text, caret, nextReferences, nextTeamReferences) ?? chatMentionTrigger(text, caret, nextReferences)
    discoverMention(trigger)
  }, [activeProfileId, discoverMention, profileGeneration, sessionId, setChatReferencesForSession, setTeamReferencesForSession, setSessionDraft])

  const placeCaret = useCallback((caret: number, text: string, { focus = true } = {}) => {
    selectionRef.current = { start: caret, end: caret }
    pendingCaretRef.current = caret
    requestAnimationFrame(() => {
      if (pendingCaretRef.current !== caret || draftRef.current !== text || !composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
      if (focus) inputRef.current?.focus()
      setMentionCaret(inputRef.current, caret)
      pendingCaretRef.current = null
    })
  }, [activeProfileId, profileGeneration, sessionId])

  const closeTargetPicker = useCallback(() => {
    dismissedMentionStartRef.current = pickerTriggerRef.current?.start ?? null
    pickerTriggerRef.current = null
    setPickerTrigger(null)
  }, [])

  const openTargetPicker = useCallback((trigger?: ComposerMentionTrigger) => {
    if (trigger?.kind !== '@@' && !crossChatSupported) {
      Alert.alert('Chat handoffs unavailable', 'Update the active AgentsServer to use agent-to-agent chat handoffs.')
      return
    }
    const text = draftRef.current
    const start = trigger?.start ?? selectionRef.current.start
    const end = trigger?.end ?? selectionRef.current.end
    const leadingSpace = start > 0 && !/\s|[([{]/u.test(text[start - 1]) ? ' ' : ''
    const token = leadingSpace + (trigger?.kind === '@@' ? '@@' : '@')
    const next = text.slice(0, start) + token + text.slice(end)
    dismissedMentionStartRef.current = null
    selectionRef.current = { start, end }
    updateComposerDraft(next)
    placeCaret(start + token.length, next)
  }, [crossChatSupported, placeCaret, updateComposerDraft])

  const chooseTarget = useCallback((target: Session): boolean => {
    const currentTrigger = pickerTriggerRef.current
    if (!currentTrigger || currentTrigger.kind === '@@' || !crossChatSupported || !remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return false
    if (referencesRef.current.length >= MAX_CHAT_REFERENCES) {
      Alert.alert('Chat reference limit reached', `A message can reference up to ${MAX_CHAT_REFERENCES} chats. Remove one before adding another.`)
      return false
    }
    const action = chatMentionAction(currentTrigger)
    if (!supportedChatActions.includes(action)) {
      Alert.alert('Chat handoffs unavailable', 'This server did not advertise a supported handoff action.')
      return false
    }
    const currentReferences = referencesRef.current
    const state = useAppStore.getState()
    const currentTarget = state.sessions.find(candidate => candidate.id === target.id)
    if (!currentTarget || currentTarget.archived || currentTarget.id === sessionId || !supportedCrossChatTargetBackends(state.health).includes(currentTarget.backend)) return false
    const routeSnapshot = state.agentRoutesBySession?.[sessionId]
    if (routeSnapshot && routeCapacityReached(routeSnapshot.routes, routeSnapshot.max_routes, currentReferences, target.id)) {
      Alert.alert('Route access limit reached', 'Revoke a granted route before adding another chat. Already granted chats remain available.')
      return false
    }
    if (currentReferences.some(reference => reference.session_id === target.id && reference.action === action)) {
      Alert.alert('Already selected', `${chatReferenceLabel(action)} is already selected for ${target.title}.`)
      return false
    }
    const currentDraft = draftRef.current
    if (currentTarget.title.trim().startsWith('@')) {
      Alert.alert('Cannot reference this chat', 'Rename this chat so its name does not start with @.')
      return false
    }
    const inserted = insertChatReference(currentDraft, currentTrigger, currentTarget, action)
    const shifted = reconcileChatReferences(currentDraft, inserted.text, currentReferences)
    const nextReferences = [...shifted, inserted.reference]
      .sort((left, right) => left.source_text_start - right.source_text_start)
    placeCaret(inserted.caret, inserted.text)
    draftRef.current = inserted.text
    pickerTriggerRef.current = null
    setSessionDraft(sessionId, inserted.text, profileGeneration)
    storeReferences(nextReferences)
    storeTeamReferences(reconcileTeamReferences(currentDraft, inserted.text, teamReferencesRef.current))
    setPickerTrigger(null)
    return true
  }, [activeProfileId, backend, crossChatSupported, placeCaret, health, profileGeneration, sessionId, setSessionDraft, storeReferences, storeTeamReferences])

  const chooseTeamTarget = useCallback((candidate: TeamMentionCandidate) => {
    const trigger = pickerTriggerRef.current
    if (!trigger || trigger.kind !== '@@' || !remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId) || !teamMessagesAvailable(useAppStore.getState().health)) return false
    if (teamReferencesRef.current.length >= MAX_TEAM_REFERENCES) return false
    if (teamReferencesRef.current.some(reference => reference.team_id === candidate.target.team_id && reference.target_id === candidate.target.target_id)) {
      Alert.alert('Already selected', `${candidate.label} is already selected for this message.`)
      return false
    }
    const previousText = draftRef.current
    const inserted = insertTeamReference(previousText, trigger, candidate.target)
    if (!teamReferenceContractSupported(useAppStore.getState().health, inserted.reference)) return false
    const nextTeamReferences = [...reconcileTeamReferences(previousText, inserted.text, teamReferencesRef.current), inserted.reference]
    pickerTriggerRef.current = null
    placeCaret(inserted.caret, inserted.text)
    draftRef.current = inserted.text
    setSessionDraft(sessionId, inserted.text, profileGeneration)
    storeReferences(reconcileChatReferences(previousText, inserted.text, referencesRef.current))
    storeTeamReferences(nextTeamReferences)
    setPickerTrigger(null)
    return true
  }, [activeProfileId, profileGeneration, sessionId, placeCaret, setSessionDraft, storeReferences, storeTeamReferences])

  const changeReferenceAction = useCallback((reference: ChatReference) => {
    showReferenceActionPicker({
      width,
      reference,
      actions: availableChatReferenceActions(supportedChatActions, requestReplySupportedForSource),
      onSelect: action => {
        const currentReferences = referencesRef.current
        const selected = currentReferences.find(candidate => sameChatReference(candidate, reference))
        if (!selected) return
        if (currentReferences.some(candidate => !sameChatReference(candidate, selected) && candidate.session_id === selected.session_id && candidate.action === action)) {
          Alert.alert('Already selected', `${chatReferenceLabel(action)} is already selected for ${reference.display_title_snapshot}.`)
          return
        }
        storeReferences(currentReferences.map(candidate => sameChatReference(candidate, selected) ? chatReferenceWithAction(candidate, action) : candidate))
      },
    })
  }, [requestReplySupportedForSource, storeReferences, supportedChatActions, width])

  const revokeReference = useCallback((reference: ChatReference) => {
    storeReferences(referencesRef.current.filter(candidate => !sameChatReference(candidate, reference)))
  }, [storeReferences])

  const handleSelectionChange = useCallback((event: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => {
    const selection = event.nativeEvent.selection
    selectionRef.current = selection
    if (selection.start !== selection.end) { discoverMention(null); return }
    const trigger = teamMentionTrigger(draftRef.current, selection.start, referencesRef.current, teamReferencesRef.current) ?? chatMentionTrigger(draftRef.current, selection.start, referencesRef.current)
    discoverMention(trigger)
  }, [discoverMention])

  const send = async (action: 'send' | 'queue' | 'send-now', promptOverride?: string, consumeComposer = true) => {
    if (consumeComposer && voice.dictating && !voice.acceptPreview()) return
    if (welcome) {
      if (!consumeComposer) return
      const text = (useAppStore.getState().drafts[sessionId] ?? draftRef.current).trim()
      if (!text) return
      const snapshot = useAppStore.getState().snapshots[sessionId]
      if (!snapshot || !isWelcomeSession(snapshot.session.id)) return
      const nextSnapshot = appendWelcomeExchange(snapshot, text)
      useAppStore.setState(prev => {
        const prevSnapshot = prev.snapshots[sessionId]
        if (prevSnapshot !== snapshot) return prev
        return {
          snapshots: { ...prev.snapshots, [sessionId]: nextSnapshot },
          sessions: prev.sessions.map(session => isWelcomeSession(session.id) ? nextSnapshot.session : session),
          drafts: { ...prev.drafts, [sessionId]: '' },
          chatReferencesBySession: { ...prev.chatReferencesBySession, [sessionId]: [] },
          teamReferencesBySession: { ...prev.teamReferencesBySession, [sessionId]: [] },
        }
      })
      inputRef.current?.clear()
      onSent()
      return
    }
    const currentState = useAppStore.getState()
    const currentDraft = consumeComposer ? currentState.drafts[sessionId] ?? draftRef.current : ''
    if (consumeComposer && isClaudeMcpCommand(currentDraft)) {
      if (!composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
      const currentSession = currentState.sessions.find(candidate => candidate.id === sessionId)
      draftRef.current = ''
      setSessionDraft(sessionId, '', profileGeneration)
      inputRef.current?.clear()
      if (currentSession?.backend === 'claude') onOpenMcp()
      else Alert.alert('Claude MCP only', '/mcp is available in Claude chats only.')
      return
    }
    if (!remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
    const currentUploads = consumeComposer ? currentState.uploads[sessionId] ?? uploads : EMPTY_FILES
    const currentReferences = consumeComposer ? currentState.chatReferencesBySession[sessionId] ?? referencesRef.current : EMPTY_CHAT_REFERENCES
    const currentTeamReferences = consumeComposer ? currentState.teamReferencesBySession[sessionId] ?? teamReferencesRef.current : EMPTY_TEAM_REFERENCES
    const currentHasReadyContent = Boolean(currentDraft.trim()) || currentUploads.length > 0
    const currentReferencesSupported = currentReferences.every(referenceSupported)
    const currentSendDisabled = networkDisabled
      || (currentState.uploadPending[sessionId]?.length ?? 0) > 0
      || (currentState.uploadFailed[sessionId]?.length ?? 0) > 0
      || currentState.sendingSessionIds.has(sessionId)
      || Boolean(currentState.turnAdmissionTokens[sessionId])
      || attachmentSendGuardedRef.current
      || preparingImagesRef.current > 0
      || !currentReferencesSupported
      || (currentTeamReferences.length > 0 && !teamMessagesAvailable(currentState.health))
    if (consumeComposer && (currentSendDisabled || !currentHasReadyContent)) return
    if (!consumeComposer && (networkDisabled || sending || admitting || !promptOverride?.trim())) return
    const mailError = consumeComposer ? teamMailCommandError(currentState.health, currentDraft) : null
    if (mailError) {
      Alert.alert('Team Network mail unavailable', mailError)
      return
    }
    const outgoingReferences = consumeComposer
      ? validChatReferences(currentDraft, currentReferences, sessionId)
      : EMPTY_CHAT_REFERENCES
    if (consumeComposer && outgoingReferences.length !== currentReferences.length) {
      Alert.alert('Chat reference changed', 'Remove the changed reference and select that chat again.')
      return
    }
    if (consumeComposer && !outgoingReferences.every(referenceSupported)) {
      Alert.alert('Chat handoff unavailable', 'This server cannot deliver one or more selected actions or target chats.')
      return
    }
    const outgoingTeamReferences = validTeamReferences(currentDraft, currentTeamReferences, outgoingReferences)
    if (outgoingTeamReferences.length !== currentTeamReferences.length) {
      Alert.alert('Team Network reference changed', 'Remove the changed reference and select that recipient again.')
      return
    }
    const admissionToken = useAppStore.getState().beginTurnAdmission(sessionId)
    if (!admissionToken) return
    onSendStart?.()
    const admittedDraft = consumeComposer ? currentDraft : undefined
    const admittedFiles = consumeComposer ? currentUploads : undefined
    try {
      try {
        if (backend === 'codex' && activeProfileId) {
          await awaitCodexPermissionUpdates({ profileId: activeProfileId, profileGeneration, sessionId })
        } else if (backend === 'claude' && activeProfileId) {
          await awaitClaudePermissionUpdates({ profileId: activeProfileId, profileGeneration, sessionId })
        } else if ((backend === 'cursor' || backend === 'opencode' || backend === 'gemini') && activeProfileId) {
          const wait = backend === 'cursor' ? awaitCursorPermissionUpdates : awaitOptionalPermissionUpdates
          await wait({ profileId: activeProfileId, profileGeneration, sessionId })
        }
      } catch (error) {
        useAppStore.getState().reportTurnAdmissionError(sessionId, admissionToken, error instanceof Error ? error.message : String(error))
        return
      }
      const state = useAppStore.getState()
      if (state.activeProfileId !== activeProfileId || state.profileGeneration !== profileGeneration
        || state.turnAdmissionTokens[sessionId] !== admissionToken || state.switchingProfileId || state.workspaceAdopting
        || !state.connected || state.connecting || !client.isValidated || !state.sessions.some(chat => chat.id === sessionId)) return
      let nativeAdmissionObserved = false
      const beforeConsumption = useAppStore.getState()
      const clearConsumedInput = (state: ReturnType<typeof useAppStore.getState>, previous: ReturnType<typeof useAppStore.getState>) => {
        if (!consumeComposer || nativeAdmissionObserved || previous.sendingSessionIds.has(sessionId)
          || !state.sendingSessionIds.has(sessionId)) return
        // Draft consumption may follow an async recipient preflight. Observe
        // its atomic transition, not the HTTP result that could clear newer
        // typing. Retire even when a newer draft was preserved.
        nativeAdmissionObserved = true
        if (!composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)
          || state.turnAdmissionTokens[sessionId] !== admissionToken
          || (state.drafts[sessionId] ?? '').length) return
        inputRef.current?.clear()
        setPasteRecovery(null)
      }
      const unsubscribeConsumption = consumeComposer ? useAppStore.subscribe(clearConsumedInput) : () => {}
      try {
        // Native follow-ups go in the original submission. Only an explicit
        // Send now may promote a queue item or interrupt the active provider.
        const request = sendPrompt(action === 'send-now', profileGeneration, sessionId, {
          deliveryMode: action === 'send' && consumeComposer ? deliveryMode : undefined,
          queueOnly: action === 'queue',
          promptOverride,
          consumeComposer,
          admissionToken,
          admittedDraft,
          admittedFiles,
          chatReferences: outgoingReferences,
          teamReferences: outgoingTeamReferences,
        })
        clearConsumedInput(useAppStore.getState(), beforeConsumption)
        const sent = await request
        if (sent) trackEvent('message_sent')
        if (sent && remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) onSent()
      } catch {
        // The store surfaces request failures; keep the draft available to retry.
      } finally {
        unsubscribeConsumption()
      }
    } finally {
      useAppStore.getState().endTurnAdmission(sessionId, admissionToken)
    }
  }
  const submitMessage = () => {
    if (!effectiveSendDisabled) void send('send')
  }
  const pickFiles = async () => {
    if (attachmentDisabled || !remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
    setPickingAttachment(true)
    try {
      const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true })
      if (!result.canceled && remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) {
        guardSendAfterPicker()
        void attachFiles(result.assets.map(file => ({ uri: file.uri, name: file.name, type: file.mimeType ?? undefined, size: file.size })), profileGeneration, sessionId)
      }
    } catch (error) {
      if (composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) Alert.alert('Files unavailable', pickerError(error))
    } finally {
      if (composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) setPickingAttachment(false)
    }
  }
  const pickMedia = async () => {
    if (attachmentDisabled || !remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
    setPickingAttachment(true)
    try {
      if (Platform.OS === 'ios') {
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync(false)
        if (!permission.granted) {
          Alert.alert('Photos and videos unavailable', 'Allow AgentsDock to access your photo library in Settings, then try again.')
          return
        }
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images', 'videos'],
        allowsMultipleSelection: true,
        orderedSelection: true,
        selectionLimit: 20,
        shouldDownloadFromNetwork: true,
      })
      if (!result.canceled && remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) {
        const media = mediaAssetsToUploads(result.assets)
        if (media.length) {
          guardSendAfterPicker()
          void attachFiles(media, profileGeneration, sessionId)
        }
      }
    } catch (error) {
      if (composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) Alert.alert('Photos and videos unavailable', pickerError(error))
    } finally {
      if (composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) setPickingAttachment(false)
    }
  }
  const imagePreparationChanged = (started: boolean) => {
    if (activePasteOwner.current !== pasteOwner || (started && !composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId))) return
    preparingImagesRef.current = Math.max(0, preparingImagesRef.current + (started ? 1 : -1))
    setPreparingImages(preparingImagesRef.current)
  }
  const attachPastedImages = (images: UploadRef[]) => {
    if (activePasteOwner.current !== pasteOwner || welcome || !remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
    if (images.length) void attachFiles(images, profileGeneration, sessionId)
  }
  const nativeImagePreparationChanged = (started: boolean) => {
    if (activePasteOwner.current !== pasteOwner) return
    const batch = nativePasteBatch.current
    if (started) {
      if (!composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
      if (!batch.pending) {
        batch.failed = false
        batch.attached = false
        setPasteRecovery(null)
      }
      batch.pending += 1
    } else {
      if (!batch.pending) return
      batch.pending -= 1
      if (!batch.pending && batch.failed && composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) {
        setPasteRecovery(batch.attached ? 'partial' : 'retry')
      }
    }
    imagePreparationChanged(started)
  }
  const pasteImage = async () => {
    if (activePasteOwner.current !== pasteOwner || attachmentDisabled || preparingImagesRef.current > 0 || !remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
    setPasteRecovery(null)
    imagePreparationChanged(true)
    try {
      const title = translate('Paste image', locale)
      const receiver = imagePasteReceiver.current
      const { files, failures, cancelled } = await (receiver?.readImages ? receiver.readImages(title) : readClipboardImages(title))
      if (activePasteOwner.current !== pasteOwner || !remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
      if (files.length) attachPastedImages(files)
      if (failures) Alert.alert(translate('Could not paste image', locale))
      else if (!files.length && !cancelled) Alert.alert(translate('No image on the clipboard', locale))
    } catch (error) {
      if (activePasteOwner.current === pasteOwner && composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) Alert.alert(translate('Could not paste image', locale), pickerError(error))
    } finally {
      imagePreparationChanged(false)
    }
  }
  const attachmentActions = [
    { id: 'chat', title: 'Reference another chat', run: () => openTargetPicker() },
    { id: 'photos', title: 'Photos and Videos', run: () => void pickMedia() },
    { id: 'files', title: 'Files', run: () => void pickFiles() },
    { id: 'server', title: 'Reference a server (@@)', run: () => openTargetPicker({
      kind: '@@', start: Math.min(selectionRef.current.start, selectionRef.current.end),
      end: Math.max(selectionRef.current.start, selectionRef.current.end), query: '',
    }) },
    { id: 'paste', title: 'Paste image', run: () => void pasteImage() },
  ]
  const chooseAttachment = () => {
    if (attachmentDisabled || !remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
    const options = [...attachmentActions.map(action => translate(action.title, locale)), translate('Cancel', locale)]
    if (Platform.OS === 'ios' && width < 720) {
      ActionSheetIOS.showActionSheetWithOptions({ title: translate('Add', locale), options, cancelButtonIndex: attachmentActions.length },
        index => { if (remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) attachmentActions[index]?.run() })
      return
    }
    Alert.alert(translate('Add', locale), undefined, [
      ...attachmentActions.map((action, index) => ({ text: options[index], onPress: action.run })),
      { text: translate('Cancel', locale), style: 'cancel' },
    ])
  }
  const quickMessageTrigger = <View
    testID="chat-quick-messages"
    accessible
    accessibilityRole="button"
    accessibilityLabel={translate('Quick messages', locale)}
    accessibilityState={{ disabled: quickMessageDisabled }}
    style={[styles.quickMessages, { opacity: quickMessageDisabled ? 0.35 : 1 }]}
  >
    <MessageCircleMore size={19} color={colors.muted} strokeWidth={1.9} />
  </View>
  const quickMessageControl = quickMessageDisabled ? quickMessageTrigger : <MenuView
    title={translate('Quick messages', locale)}
    actions={quickMessageActions}
    onPressAction={event => {
      if (!remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
      const prefix = 'quick-message:'
      if (!event.nativeEvent.event.startsWith(prefix)) return
      const phrase = QUICK_MESSAGES[Number(event.nativeEvent.event.slice(prefix.length))]
      if (phrase) void send('send', translate(phrase, locale), false)
    }}
    style={styles.quickMessagesMenu}
  >
    {quickMessageTrigger}
  </MenuView>
  const openSideChat = () => {
    if (!onSideChat || !composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
    const current = useAppStore.getState()
    if (!sideChatSupported(current.health, current.sessions.find(session => session.id === sessionId)?.backend)) return
    onSideChat()
  }
  const chooseMailCommand = () => {
    if (networkDisabled || !remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
    const capabilityError = teamMailCapabilityError(health)
    if (capabilityError) {
      Alert.alert('Team Network mail unavailable', capabilityError)
      return
    }
    const caret = TEAM_MAIL_COMMAND_TEMPLATE.length
    updateComposerDraft(TEAM_MAIL_COMMAND_TEMPLATE)
    pendingCaretRef.current = caret
    selectionRef.current = { start: caret, end: caret }
    requestAnimationFrame(() => {
      if (!composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
      inputRef.current?.focus()
      setMentionCaret(inputRef.current, caret)
      pendingCaretRef.current = null
    })
  }
  const providerChoice = sourceSession ? chatBackendChoice(sourceSession) : null
  const providerName = providerChoice ? chatBackendLabel(providerChoice) : 'Claude'
  const reloadChatAgent = async () => {
    if (providerReloadDisabled || !backend || !remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
    setProviderReloading(true)
    try {
      const result = await reloadProvider(sessionId, profileGeneration)
      if (!composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return
      if (!result) {
        Alert.alert(`Could not reload ${providerName}`, useAppStore.getState().error || 'The server did not reload this chat agent.')
        return
      }
      if (backend === 'codex') await refreshCodexRuntime()
      else await refreshClaudeRuntime()
      if (composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) {
        Alert.alert(`${providerName} reloaded`, result.message?.trim() || 'This chat kept its transcript and now has a fresh agent process.')
      }
    } finally {
      if (composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) setProviderReloading(false)
    }
  }
  // iOS delivers selections after dismissal. Recheck the actual chat and its
  // current connection so a stale row cannot apply to another endpoint.
  const currentPickerSession = () => {
    if (providerReloading || !remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) return null
    const session = useAppStore.getState().sessions.find(value => value.id === sessionId)
    const selected = session && requestedSessionRuntime(session)
    if (!selected || !sourceSession || !sameModelBinding(sourceSession, selected)) return null
    return selected
  }
  const switchChatBackend = async (next: ChatBackendChoice) => {
    const session = currentPickerSession()
    if (!session || next === providerChoice) return
    const state = useAppStore.getState()
    const busy = state.activeSessionIds.has(sessionId) || state.sendingSessionIds.has(sessionId) || Boolean(state.turnAdmissionTokens[sessionId]) || state.stoppingSessionIds.has(sessionId)
    if (!sessionAgentChoices(state.health, state.runtime, session, busy).includes(next)) return
    const changed = await updateSession(sessionId, { ...chatBackendSelection(next), model: null, effort: null }, profileGeneration)
    if (!changed && composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) {
      Alert.alert('Could not change chat agent', useAppStore.getState().error || 'The server did not change this chat agent.')
    }
  }
  const switchChatModel = async (next: string) => {
    const session = currentPickerSession()
    if (!session || (session.model ?? '') !== (model ?? '') || (session.effort ?? '') !== (effort ?? '') || next === (model ?? '')) return
    const { health, runtime } = useAppStore.getState()
    if (!sessionModelChoices(health, runtime, session).some(choice => choice.value === next)) return
    const catalog = providerRuntimeCatalog(runtime, session)
    const changed = await updateSession(sessionId, { model: next || null, effort: runtimeEffortAfterModelChange(catalog, session.backend, next, session.effort) }, profileGeneration)
    if (!changed && composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) {
      Alert.alert(translate('Could not change model', locale), useAppStore.getState().error || undefined)
    }
  }
  const switchChatEffort = async (next: string) => {
    const session = currentPickerSession()
    if (!session || (session.model ?? '') !== (model ?? '') || (session.effort ?? '') !== (effort ?? '') || next === (effort ?? '')) return
    const { health, runtime } = useAppStore.getState()
    if (!sessionEffortChoices(health, runtime, session).some(choice => choice.value === next)) return
    const changed = await updateSession(sessionId, { effort: next || null }, profileGeneration)
    if (!changed && composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) {
      Alert.alert(translate('Could not change effort', locale), useAppStore.getState().error || undefined)
    }
  }
  const backendChoices = useMemo(() => sourceSession ? sessionAgentChoices(health, runtime, sourceSession, agentBusy) : [], [health, runtime, sourceSession, agentBusy])
  const modelChoices = useMemo(() => sourceSession ? sessionModelChoices(health, runtime, sourceSession) : [], [health, runtime, sourceSession])
  const effortChoices = useMemo(() => sourceSession ? sessionEffortChoices(health, runtime, sourceSession) : [], [health, runtime, sourceSession])
  const modelNotice = useMemo(() => sourceSession ? runtimeInventoryNotice(providerRuntimeCatalog(runtime, sourceSession), sourceSession.backend) : null, [runtime, sourceSession])
  const runtimeInteractive = Boolean(backend) && !networkDisabled && !providerReloading
  const runtimeTrigger = welcome ? <View
    testID="chat-runtime-menu"
    accessible
    accessibilityRole="text"
    accessibilityLabel="AgentsDock"
    style={[styles.runtime, compactToolbar && styles.runtimeCompact, denseToolbar && styles.runtimeDense]}
  >
    <Image source={require('../../assets/icon.png')} contentFit="contain" style={{ width: 21, height: 21, borderRadius: radius.md }} />
    {!compactToolbar ? <Text style={[styles.backend, { color: colors.text }]} localize>AgentsDock</Text> : null}
  </View> : backend ? <View
    testID={runtimeInteractive ? undefined : 'chat-runtime-menu'}
    accessible={!runtimeInteractive}
    accessibilityRole="button"
    accessibilityLabel={`Chat agent options for ${providerName}`}
    accessibilityState={{ disabled: !runtimeInteractive, busy: providerReloading }}
    style={[styles.runtime, compactToolbar && styles.runtimeCompact, denseToolbar && styles.runtimeDense, { opacity: runtimeInteractive ? 1 : 0.45 }]}
  >
    {providerReloading ? <ActivityIndicator size="small" color={colors.muted} /> : <BackendMark backend={backend} size={21} />}
    {!compactToolbar ? <><Text style={[styles.backend, { color: colors.text }]} numberOfLines={1}>{providerName}</Text><Pill tone="neutral">{model || translate('Server model', locale)}{effort ? ` · ${effort}` : ''}</Pill></> : null}
  </View> : null
  const runtimeControl = welcome || !runtimeTrigger || !runtimeInteractive || !providerChoice ? runtimeTrigger : <AgentPicker
    key={`${activeProfileId}:${profileGeneration}:${sessionId}`}
    testID="chat-runtime-menu"
    label={`Chat agent options for ${providerName}`}
    value={providerChoice}
    choices={backendChoices}
    voice={voice.settings}
    timing={voice.timing}
    effort={effortChoices.length ? {
      value: effort ?? '',
      choices: effortChoices,
      onChange: next => void switchChatEffort(next),
    } : undefined}
    models={{
      value: model ?? '',
      choices: modelChoices,
      notice: modelNotice,
      error: runtimeCatalogError,
      loading: runtimeCatalogLoading,
      onChange: next => void switchChatModel(next),
      onRefresh: force => {
        if (currentPickerSession()) void useAppStore.getState().refreshSessionModels(sessionId, profileGeneration, force)
      },
    }}
    onChange={next => void switchChatBackend(next)}
    onReload={providerReloadDisabled ? undefined : () => void reloadChatAgent()}
    style={[styles.runtimeMenu, compactToolbar && styles.runtimeMenuCompact, denseToolbar && styles.runtimeMenuDense]}
  >
    {runtimeTrigger}
  </AgentPicker>

  return (
    <View testID="chat-composer" style={[styles.shell, { backgroundColor: colors.background }]}>
      {preparingImages > 0 ? <View testID="composer-image-preparing" style={styles.preparingImage} accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" color={colors.muted} /><Text style={{ color: colors.muted }} localize>Preparing image…</Text>
      </View> : null}
      {pasteRecovery ? <View testID="composer-image-paste-recovery" style={styles.pasteRecovery}>
        <Text accessibilityLiveRegion="polite" style={[styles.pasteRecoveryText, { color: colors.muted }]} localize>
          {pasteRecovery === 'partial' ? 'Some images could not be pasted. Copy those images separately to retry.' : 'Could not paste image'}
        </Text>
        {pasteRecovery === 'retry' ? <Pressable testID="composer-image-paste-retry" accessibilityRole="button"
          accessibilityLabel={translate('Paste image', locale)} accessibilityState={{ disabled: attachmentDisabled }}
          disabled={attachmentDisabled} onPress={() => void pasteImage()}
          style={styles.pasteRecoveryAction}>
          <Text style={[typography.label, { color: attachmentDisabled ? colors.muted : colors.blue }]} localize>Paste image</Text>
        </Pressable> : null}
        <IconButton testID="composer-image-paste-dismiss" icon={X} label={translate('Dismiss', locale)} onPress={() => setPasteRecovery(null)} />
      </View> : null}
      {!pickerTrigger && (hasAuxiliaryContent || hasCodexGoal) ? <ScrollView
        testID="composer-auxiliary-scroll"
        style={[styles.auxiliaryScroll, { maxHeight: viewportLimits.auxiliaryMaxHeight }, viewportLimits.auxiliaryMaxHeight === 0 && { display: 'none' }]}
        contentContainerStyle={styles.auxiliaryContent}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
      >
        {queued.length || queuedRunStatus ? <QueueShelf sessionId={sessionId} profileId={activeProfileId} profileGeneration={profileGeneration} networkDisabled={networkDisabled} shortViewport={viewportLimits.auxiliaryMaxHeight <= 100} /> : null}
        {hasCodexGoal ? <CodexGoalBar keyboardVisible={keyboardVisible} onInspect={onInspectGoal} /> : null}
        {mailCommandSuggested ? <Pressable
          testID="chat-mail-command-suggestion"
          accessibilityRole="button"
          accessibilityLabel={`Send Team Network mail. Use ${TEAM_MAIL_COMMAND_SYNTAX}`}
          accessibilityState={{ disabled: networkDisabled }}
          disabled={networkDisabled}
          onPress={chooseMailCommand}
          style={({ pressed }) => [styles.commandSuggestion, { backgroundColor: colors.raised, borderColor: colors.border, opacity: networkDisabled ? 0.45 : pressed ? 0.68 : 1 }]}
        >
          <Mail size={17} color={colors.blue} />
          <View style={styles.commandSuggestionText}>
            <Text style={[styles.commandSuggestionTitle, { color: colors.text }]} localize>Send Team Network mail</Text>
            <Text style={[styles.commandSuggestionSyntax, { color: colors.muted }]}>{TEAM_MAIL_COMMAND_SYNTAX}</Text>
          </View>
        </Pressable> : null}
        {exceptionalChats.length ? <ChatReferenceShelf
          references={exceptionalChats}
          referenceSupported={referenceSupported}
          onChangeAction={changeReferenceAction}
          onRemove={revokeReference}
          warning={!referencesSupported ? 'This server cannot deliver one or more selected actions or target chats.' : null}
          testID="composer-chat-references"
        /> : null}
        {exceptionalTeams.length ? <View testID="composer-team-references" accessibilityLabel="Team Network recipients" style={styles.referenceShelfWrap}>
          {exceptionalTeams.map(reference => <View key={`${reference.team_id}:${reference.target_id}`} style={[styles.referenceShelf, { borderColor: colors.border }]}>
            <Mail size={16} color={colors.blue} /><Text style={{ flex: 1, color: colors.text }} localize>@@{reference.display_name_snapshot} · Server inbox</Text>
            <IconButton icon={X} size={16} touchSize={44} label={`Remove reference to ${reference.display_name_snapshot}`} onPress={() => storeTeamReferences(teamReferencesRef.current.filter(candidate => candidate.team_id !== reference.team_id || candidate.target_id !== reference.target_id))} />
          </View>)}
          {!teamReferencesSupported ? <Text accessibilityRole="alert" style={{ color: colors.red }} localize>Reconnect this server to Team Network or remove the recipient reference.</Text> : null}
        </View> : null}
        {(uploads.length || pending.length || failed.length) ? <AttachmentShelf
          sessionId={sessionId}
          uploads={uploads}
          pending={pending}
          failed={failed}
          connectionReady={!networkDisabled}
          disabled={switching || admissionPreflight}
          retryDisabled={networkDisabled || admissionPreflight}
          compact={viewportLimits.auxiliaryMaxHeight < 64}
          onPreview={openPreview}
          onRemove={fileId => { if (composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) removeUpload(fileId, profileGeneration, sessionId) }}
          onRemoveFailed={fileUri => { if (composerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) removeFailedUpload(fileUri, profileGeneration, sessionId) }}
          onRetry={file => { if (remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) void attachFiles([file], profileGeneration, sessionId) }}
        /> : null}
      </ScrollView> : null}
      {voice.panel}
      <View
        onLayout={event => {
          const nextWidth = Math.floor(event.nativeEvent.layout.width)
          setComposerWidth(current => current === nextWidth ? current : nextWidth)
        }}
        style={[styles.composer, { backgroundColor: colors.surface, borderColor: colors.border }, pickerTrigger && { maxHeight: COMPOSER_CARD_MAX_HEIGHT + suggestionHeight }]}
      >
        <ChatTargetPicker
          visible={!welcome && pickerTrigger != null && pickerTrigger.kind !== '@@'}
          width={width}
          inlineHeight={suggestionHeight}
          query={pickerTrigger?.query ?? ''}
          sourceSessionId={sessionId}
          supportedTargetBackends={supportedTargetBackends}
          references={references}
          requestReplySupported={requestReplySupportedForSource}
          referenceLimitReached={references.length >= MAX_CHAT_REFERENCES}
          onTeamNetwork={() => { if (pickerTrigger) openTargetPicker({ ...pickerTrigger, kind: '@@' }) }}
          onSelect={chooseTarget}
          onClose={closeTargetPicker}
        />
        <TeamTargetPicker
          visible={!welcome && pickerTrigger?.kind === '@@'}
          width={width}
          inlineHeight={suggestionHeight}
          query={pickerTrigger?.query ?? ''}
          sourceSessionId={sessionId}
          referenceLimitReached={teamReferences.length >= MAX_TEAM_REFERENCES}
          onSelect={chooseTeamTarget}
          onClose={closeTargetPicker}
        />
        <ComposerImagePaste key={JSON.stringify([activeProfileId, profileGeneration, sessionId])}
          receiverRef={imagePasteReceiver}
          enabled={!welcome && !networkDisabled && !admissionPreflight}
          onPreparing={nativeImagePreparationChanged}
          onImagePaste={file => {
            if (activePasteOwner.current !== pasteOwner) return
            nativePasteBatch.current.attached = true
            attachPastedImages([file])
          }}
          onError={() => { if (activePasteOwner.current === pasteOwner) nativePasteBatch.current.failed = true }}
        >
          <ChatKeyboardShortcuts onSubmit={submitMessage}>
            <MentionTextInput
              ref={inputRef}
              chatReferences={voice.preview ? reconcileChatReferences(savedDraft, draft, references) : references}
              teamReferences={voice.preview ? reconcileTeamReferences(savedDraft, draft, teamReferences) : teamReferences}
              sourceSessionId={sessionId}
              testID="chat-composer-input"
              accessibilityLabel="Message"
              value={draft}
              selection={voice.preview ? { start: voice.preview.caret, end: voice.preview.caret } : undefined}
              onChangeText={voice.dictating ? text => {
                if (text === draft) return
                voice.edit()
                updateComposerDraft(text)
              } : updateComposerDraft}
              onSelectionChange={voice.preview ? undefined : handleSelectionChange}
              onContentSizeChange={event => setInputHeight(measuredComposerInputHeight(event.nativeEvent.contentSize.height))}
              placeholder={voice.placeholder ?? (welcome ? 'Ask about setup…' : workspaceAdopting ? 'Preparing this server workspace…' : networkDisabled ? 'Server offline — drafts stay on this device' : primaryQueues ? 'Queue a follow-up…' : active ? 'Send a follow-up…' : 'Message')}
              placeholderTextColor={colors.muted}
              multiline
              editable={!switching && !admissionPreflight}
              textAlignVertical="top"
              scrollEnabled
              autoCorrect
              style={[styles.input, { color: colors.text, height: intrinsicDraft ? undefined : displayedInputHeight, maxHeight: viewportLimits.inputMaxHeight }, voice.inset > 0 && { paddingRight: voice.inset }]}
            />
          </ChatKeyboardShortcuts>
        </ComposerImagePaste>
        {voice.buttons}
        <View testID="chat-composer-toolbar" style={[styles.toolbar, compactToolbar && styles.toolbarCompact, denseToolbar && styles.toolbarDense]}>
          {/* Bound the labeled row to the space left by the pinned actions so the model pill can shrink.
              The compact row can still scroll in very narrow panes. */}
          <ScrollView testID="chat-composer-actions" horizontal keyboardShouldPersistTaps="always" keyboardDismissMode="none" showsHorizontalScrollIndicator={false}
            onLayout={event => setLeadingActionsWidth(Math.floor(event.nativeEvent.layout.width))}
            style={styles.toolbarActions} contentContainerStyle={[styles.toolbarActionsContent, !compactToolbar && leadingActionsWidth > 0 && { width: leadingActionsWidth }, compactToolbar && styles.toolbarActionsCompact, denseToolbar && styles.toolbarActionsDense, compactToolbar && showSideChat && styles.toolbarActionsWithSideChat]}>
          {!welcome && Platform.OS === 'android' && !attachmentDisabled ? <MenuView
            title={translate('Add', locale)} actions={attachmentActions.map(({ id, title }) => ({ id, title: translate(title, locale) }))}
            onPressAction={event => { if (remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) attachmentActions.find(action => action.id === event.nativeEvent.event)?.run() }}
          ><View testID="chat-attach" accessible accessibilityRole="button" accessibilityLabel={translate('Add files, photos, videos, or another chat', locale)} style={styles.attachmentMenuTrigger}>
            <Paperclip size={20} color={colors.muted} />
          </View></MenuView> : !welcome ? <IconButton icon={Paperclip} disabled={attachmentDisabled} onPress={chooseAttachment} label="Add files, photos, videos, or another chat" testID="chat-attach" /> : null}
          {runtimeControl}
          {!welcome ? quickMessageControl : null}
          {!welcome && backend === 'codex' ? <CodexPermissionMenu sessionId={sessionId} compact={compactToolbar} /> : null}
          {!welcome && backend === 'claude' ? <ClaudePermissionMenu sessionId={sessionId} compact={compactToolbar} /> : null}
          {!welcome && backend === 'cursor' ? <CursorPermissionMenu sessionId={sessionId} compact={compactToolbar} /> : null}
          {!welcome && (backend === 'opencode' || backend === 'gemini') ? <OptionalAgentPermissionMenu sessionId={sessionId} /> : null}
          <View style={styles.toolbarSpacer} />
          </ScrollView>
          <View testID="chat-composer-send-actions" style={[styles.sendActions, compactToolbar && styles.sendActionsCompact, denseToolbar && styles.sendActionsDense]}>
          {showSideChat ? <Pressable testID="chat-side-chat" accessibilityRole="button" accessibilityLabel={translate('Open side chat', locale)}
            onPress={openSideChat} style={({ pressed }) => [styles.sideChatButton, { opacity: pressed ? 0.65 : 1 }]}>
            <MessageSquareText size={18} color={colors.text} />
            <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.sideChatLabel, { color: colors.text }]} localize>Side chat</Text>
          </Pressable> : null}
          {active ? <Pressable
            accessibilityRole="button"
            accessibilityLabel={stopping ? 'Stopping agent' : 'Stop agent'}
            accessibilityState={{ disabled: networkDisabled || stopping, busy: stopping }}
            testID="chat-stop"
            disabled={networkDisabled || stopping}
            onPress={() => { if (remoteComposerScopeIsCurrent(activeProfileId, profileGeneration, sessionId)) void stopTurn(profileGeneration, sessionId) }}
            style={({ pressed }) => [styles.stop, !compactToolbar && styles.stopWide, { opacity: networkDisabled || stopping ? 0.35 : pressed ? 0.65 : 1 }]}
          >
            <View style={[!compactToolbar && styles.wideStopFace, { backgroundColor: compactToolbar ? 'transparent' : colors.red }]}>
              {compactToolbar ? <View style={[styles.compactStopFace, { backgroundColor: `${colors.red}18`, borderColor: `${colors.red}55` }]}>
                {stopping ? <ActivityIndicator size="small" color={colors.red} /> : <Square size={14} color={colors.red} fill={colors.red} strokeWidth={2} />}
              </View> : <>
                {stopping ? <ActivityIndicator size="small" color="white" /> : <Square size={17} color="white" fill="white" strokeWidth={2.2} />}
                <Text style={styles.stopLabel} localize>{stopping ? 'Stopping' : 'Stop'}</Text>
              </>}
            </View>
          </Pressable> : null}
          {active && hasReadyContent && !mcpCommand ? <Pressable
            accessibilityRole="button"
            accessibilityLabel={alternateAction === 'queue' ? 'Queue message' : 'Send now'}
            accessibilityState={{ disabled: sendDisabled, busy: sending || admitting }}
            testID={alternateAction === 'queue' ? 'chat-queue' : 'chat-send-now'}
            disabled={sendDisabled}
            onPress={() => void send(alternateAction)}
            style={({ pressed }) => [styles.steer, compactToolbar && styles.steerCompact, { opacity: sendDisabled || pressed ? 0.45 : 1 }]}
          >
            {alternateAction === 'queue'
              ? <ListOrdered size={compactToolbar ? 19 : 15} color={colors.blue} />
              : <CornerDownRight size={compactToolbar ? 17 : 13} color={colors.blue} />}
            {!compactToolbar ? <Text style={{ color: colors.blue, fontSize: 11, fontWeight: '700' }} localize>{alternateAction === 'queue' ? 'Queue' : 'Send now'}</Text> : null}
          </Pressable> : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={mcpCommand ? mcpCommandLabel : primaryQueues ? 'Queue message' : deliveryMode === 'steer' ? 'Steer current turn' : 'Send message'}
            accessibilityState={{ disabled: effectiveSendDisabled || !hasReadyContent, busy: effectiveSendBusy }}
            testID="chat-send"
            disabled={effectiveSendDisabled || !hasReadyContent}
            onPress={submitMessage}
            style={({ pressed }) => [styles.send, { opacity: effectiveSendDisabled || pressed ? 0.6 : 1 }]}
          >
            <View style={[styles.sendFace, { backgroundColor: !effectiveSendDisabled && hasReadyContent ? colors.blue : colors.raised }]}>{effectiveSendBusy ? <ActivityIndicator size="small" color={!effectiveSendDisabled && hasReadyContent ? 'white' : colors.muted} /> : <Send size={17} color={!effectiveSendDisabled && hasReadyContent ? 'white' : colors.muted} />}</View>
          </Pressable>
          </View>
        </View>
      </View>
      <Modal visible={preview != null} animationType="fade" presentationStyle="fullScreen" supportedOrientations={mediaOrientations} statusBarTranslucent navigationBarTranslucent onRequestClose={closePreview}>
        {preview ? <FullscreenMediaStage
          padding={fullscreenModalPadding(insets, Platform.OS)}
          title={preview.name}
          showCaption
          closeLabel="Close image preview"
          closeID="attachment-preview-close"
          onClose={closePreview}
        >
          <SwipeDismissImage onDismiss={closePreview} resetKey={preview.source.uri} testID="attachment-image-dismiss-surface" gestureTestID="attachment-image-dismiss-gesture" controlInsets={fullscreenModalPadding(insets, Platform.OS)} style={styles.previewImage}>
            <Image source={preview.source} contentFit="contain" style={StyleSheet.absoluteFill} transition={120} />
          </SwipeDismissImage>
        </FullscreenMediaStage> : null}
      </Modal>

    </View>
  )
}

function ChatReferenceShelf({ references, referenceSupported, onChangeAction, onRemove, warning, testID }: {
  references: readonly ChatReference[]
  referenceSupported: (reference: ChatReference) => boolean
  onChangeAction: (reference: ChatReference) => void
  onRemove?: (reference: ChatReference) => void
  warning?: string | null
  testID: string
}) {
  const colors = usePalette()
  return <View testID={testID} accessibilityLabel="Cross-chat actions" style={styles.referenceShelfWrap}>
    <ScrollView
      horizontal
      style={styles.referenceRail}
      contentContainerStyle={styles.referenceShelf}
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
    >
      {references.map(reference => {
        const supported = referenceSupported(reference)
        return <View
          key={`${reference.session_id}:${reference.source_text_start}:${reference.source_text_end}`}
          style={[styles.referenceChip, { backgroundColor: supported ? `${colors.blue}14` : `${colors.red}14`, borderColor: supported ? `${colors.blue}66` : colors.red }]}
        >
          <MessageSquareShare size={14} color={supported ? colors.blue : colors.red} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Cross-chat action for ${reference.display_title_snapshot}: ${chatReferenceLabel(reference.action)}. Change action`}
            onPress={() => onChangeAction(reference)}
            style={styles.referenceAction}
          >
            <Text style={[styles.referenceTitle, { color: colors.text }]} numberOfLines={1} localize>@{reference.display_title_snapshot}</Text>
            <Text style={[styles.referenceLabel, { color: supported ? colors.blue : colors.red }]} numberOfLines={1} localize>· {chatReferenceLabel(reference.action)}</Text>
            <ChevronDown size={13} color={supported ? colors.blue : colors.red} />
          </Pressable>
          {onRemove ? <IconButton icon={X} size={13} touchSize={44} onPress={() => onRemove(reference)} label={`Remove reference to ${reference.display_title_snapshot}`} /> : null}
        </View>
      })}
    </ScrollView>
    {warning ? <View accessibilityRole="alert" style={styles.referenceWarning}><AlertCircle size={13} color={colors.red} /><Text style={[styles.referenceWarningText, { color: colors.red }]}>{warning}</Text></View> : null}
  </View>
}

export function ChatTargetPicker({ visible, width, query, inlineHeight, grantedOnly = false, sourceSessionId, supportedTargetBackends, references, requestReplySupported, referenceLimitReached, onQueryChange, onTeamNetwork, onSelect, onClose, onDidDismiss }: {
  inlineHeight?: number
  grantedOnly?: boolean
  visible: boolean
  width: number
  query: string
  sourceSessionId: string
  supportedTargetBackends: readonly Session['backend'][]
  references: readonly ChatReference[]
  requestReplySupported: boolean
  referenceLimitReached: boolean
  onQueryChange?: (query: string) => void
  onTeamNetwork?: () => void
  onSelect: (target: Session) => boolean
  onClose: () => void
  onDidDismiss?: () => void
}) {
  const colors = usePalette()
  const tablet = width >= 720
  const searchInputRef = useRef<TextInput>(null)
  const routeSnapshot = useAppStore(state => visible ? state.agentRoutesBySession?.[sourceSessionId] : undefined)
  const routes = routeSnapshot?.routes ?? EMPTY_ROUTES
  const loading = useAppStore(state => visible && (state.agentRouteLoadingSessionIds?.has(sourceSessionId) ?? false))
  const error = useAppStore(state => visible ? state.agentRouteErrorsBySession?.[sourceSessionId] : undefined)
  const revoking = useAppStore(state => visible ? state.revokingAgentRouteIds ?? EMPTY_ROUTE_IDS : EMPTY_ROUTE_IDS)
  const profileId = useAppStore(state => state.activeProfileId)
  const generation = useAppStore(state => state.profileGeneration)
  const connected = useAppStore(state => state.connected && !state.connecting && !state.switchingProfileId && !state.workspaceAdopting)
  const revokedInFlight = useRef(new Map<string, symbol>())
  const selected = useRef(false)
  const validationRevision = client.validationRevision
  const actionScopeKey = useAppStore(state => composerActionScopeKey(state, sourceSessionId))
  useEffect(() => {
    selected.current = false
    revokedInFlight.current.clear()
    if (visible && connected && client.isValidated) void useAppStore.getState().refreshAgentRoutes(sourceSessionId, generation)
    return () => { revokedInFlight.current.clear() }
  }, [visible, sourceSessionId, profileId, generation, connected, validationRevision, actionScopeKey])
  const grantByTarget = useMemo(() => new Map(routes.map(route => [route.target_session_id, route])), [routes])
  const revoke = async (route: AgentCrossChatRoute) => {
    if (revokedInFlight.current.has(route.route_id) || !remoteComposerScopeIsCurrent(profileId, generation, sourceSessionId) || composerActionScopeKey(useAppStore.getState(), sourceSessionId) !== actionScopeKey) return
    const token = Symbol()
    revokedInFlight.current.set(route.route_id, token)
    try { await useAppStore.getState().revokeAgentRoute(sourceSessionId, route.route_id, route.revision, generation) }
    finally { if (revokedInFlight.current.get(route.route_id) === token) revokedInFlight.current.delete(route.route_id) }
  }
  const targets = useAppStore(useShallow(state => visible ? rankChatTargets(
    state.sessions.filter(candidate => (
      candidate.id !== sourceSessionId
      && !candidate.archived
      && (!grantedOnly || grantByTarget.get(candidate.id)?.actions.includes('instruction'))
      && supportedTargetBackends.includes(candidate.backend)
    )),
    query,
  ) : EMPTY_SESSIONS))
  // Status changes that do not affect session metadata (notably queued-turn
  // bookkeeping) still refresh an open picker through one stable primitive.
  useAppStore(state => visible ? targets.map(target => [
    target.id,
    state.activeSessionIds.has(target.id) ? 1 : 0,
    state.snapshots[target.id]?.queuedTurns.filter(isUserQueuedTurn).length ?? 0,
  ].join(':')).join('|') : '')
  const activeSessionIds = useAppStore.getState().activeSessionIds
  const queuedCount = (targetId: string) => useAppStore.getState().snapshots[targetId]?.queuedTurns.filter(isUserQueuedTurn).length ?? 0
  const needle = query.trim().toLocaleLowerCase()
  const detachedGrants = routes.filter(route => !targets.some(target => target.id === route.target_session_id)
    && (!needle || [route.alias, route.target.title, route.target_session_id].some(value => value?.toLocaleLowerCase().includes(needle))))
  const routeRevokeButton = (route: AgentCrossChatRoute) => {
    const busy = revoking.has(`${sourceSessionId}:${route.route_id}`)
    const disabled = busy || !connected || !client.isValidated
    return <Pressable testID={`chat-route-revoke-${route.route_id}`} accessibilityRole="button" accessibilityLabel={`Revoke access to ${route.target.title || route.alias || 'chat'}`} accessibilityState={{ disabled, busy }} disabled={disabled} onPress={() => void revoke(route)} style={({ pressed }) => [styles.routeRevoke, { opacity: disabled || pressed ? 0.5 : 1 }]}>{busy ? <ActivityIndicator size="small" color={colors.red} /> : <Text style={{ color: colors.red, fontSize: 12, fontWeight: '700' }} localize>Revoke</Text>}</Pressable>
  }
  if (!visible) return null
  const inline = inlineHeight !== undefined
  const body = <>
      {inline ? <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 6 }}>
        {onTeamNetwork && inlineHeight >= 96 ? <Pressable testID="chat-target-team-network" accessibilityRole="button" accessibilityLabel="Reference a server inbox with @@" onPress={onTeamNetwork} style={{ minHeight: 40, justifyContent: 'center' }}><Text style={{ color: colors.blue }} localize>Team Network (@@)</Text></Pressable> : null}
        <SheetCloseButton onPress={onClose} label="Close chat picker" testID="chat-target-picker-close" />
      </View> : <>
        <View style={[styles.targetPickerHeader, { borderColor: colors.border }]}>
          <View style={styles.targetPickerHeading}>
            <Text style={[styles.targetPickerTitle, { color: colors.text }]} localize>Reference another chat</Text>
            <Text style={[styles.targetPickerSubtitle, { color: colors.muted }]} localize>Choose a chat. New access is granted when you send.</Text>
          </View>
          <SheetCloseButton onPress={onClose} label="Close chat picker" testID="chat-target-picker-close" />
        </View>
        <View style={[styles.targetSearch, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Search size={17} color={colors.muted} />
          <TextInput
            ref={searchInputRef}
            testID="chat-target-search"
            accessibilityLabel="Search target chats"
            value={query}
            onChangeText={onQueryChange}
            returnKeyType="search"
            submitBehavior="blurAndSubmit"
            onSubmitEditing={dismissAppKeyboard}
            clearButtonMode="while-editing"
            placeholder="Search chats"
            placeholderTextColor={colors.muted}
            style={[styles.targetSearchInput, { color: colors.text }]}
          />
        </View>
        </>}
        {referenceLimitReached ? <View accessibilityRole="alert" testID="chat-target-reference-limit" style={[styles.referenceWarning, styles.targetLimitWarning]}><AlertCircle size={14} color={colors.red} /><Text style={[styles.referenceWarningText, { color: colors.red }]} localize>Maximum {MAX_CHAT_REFERENCES} chat references reached. Remove one before adding another.</Text></View> : null}
        {loading ? <View testID="chat-routes-loading" style={styles.routeNotice}><ActivityIndicator size="small" color={colors.blue} /><Text style={{ color: colors.muted }} localize>Refreshing granted access…</Text></View> : null}
        {error ? <View testID="chat-routes-error" accessibilityRole="alert" style={styles.routeNotice}><Text style={{ color: colors.red, flex: 1 }}>{error}</Text><Pressable testID="chat-routes-retry" accessibilityRole="button" accessibilityLabel="Retry loading granted chat access" disabled={!connected || loading} onPress={() => { if (remoteComposerScopeIsCurrent(profileId, generation, sourceSessionId)) void useAppStore.getState().refreshAgentRoutes(sourceSessionId, generation) }} style={styles.routeRevoke}><Text style={{ color: colors.blue }} localize>Retry</Text></Pressable></View> : null}
        {!inline && onTeamNetwork ? <Pressable testID="chat-target-team-network" accessibilityRole="button" accessibilityLabel="Reference a server inbox with @@" onPress={onTeamNetwork} style={[styles.targetRow, { marginHorizontal: 16, backgroundColor: colors.surface, borderColor: colors.border }]}><Mail size={20} color={colors.blue} /><Text style={{ color: colors.blue }} localize>Servers (@@) · Team Network inbox</Text></Pressable> : null}
        <FlatList
          testID="chat-target-list"
          data={targets}
          keyExtractor={target => target.id}
          keyboardShouldPersistTaps="always"
          keyboardDismissMode={inline ? 'none' : 'on-drag'}
          onScrollBeginDrag={inline ? undefined : dismissAppKeyboard}
          style={{ flex: 1 }}
          contentContainerStyle={inline ? { gap: 2 } : [styles.targetList, !targets.length && styles.targetListEmpty]}
          ListEmptyComponent={<View style={styles.targetEmpty}><MessageSquareShare size={28} color={colors.muted} /><Text style={[styles.targetEmptyTitle, { color: colors.text }]} localize>No matching chats</Text><Text style={[styles.targetEmptyBody, { color: colors.muted }]} localize>Try another title, folder, backend, or chat ID.</Text></View>}
          ListFooterComponent={inline ? null : <View style={{ gap: 8 }}>
            {detachedGrants.map(route => <View key={route.route_id} testID={`chat-detached-route-${route.route_id}`} style={[styles.targetRow, { borderColor: colors.border, backgroundColor: colors.surface }]}><View style={styles.targetIdentity}><Text style={[styles.targetTitle, { color: colors.text }]}>{route.target.title || route.alias || 'Unavailable chat'}</Text><Text style={[styles.targetMeta, { color: colors.muted }]} localize>Granted · {routeActionLabel(route)} · {route.target.available ? 'Available' : 'Target unavailable'}</Text></View>{routeRevokeButton(route)}</View>)}
            {routeSnapshot && routeCapacityReached(routes, routeSnapshot.max_routes, references) ? <Text testID="chat-route-capacity" style={{ color: colors.orange, fontSize: 12 }} localize>Route access limit reached. Granted chats remain available; revoke one to grant another.</Text> : null}
            {routes.length ? <Text style={{ color: colors.muted, fontSize: 12 }} localize>Revoke removes this chat’s granted cross-chat access. Removing a draft reference does not revoke access.</Text> : null}
          </View>}
          renderItem={({ item }) => {
            const count = queuedCount(item.id)
            const status = chatTargetStatus(item, activeSessionIds.has(item.id), count)
            const meta = [item.folder?.trim(), backendLabel(item.backend), tablet ? item.id.slice(0, 8) : null].filter(Boolean).join(' · ')
            const grant = grantByTarget.get(item.id)
            const capacityReached = Boolean(routeSnapshot && routeCapacityReached(routes, routeSnapshot.max_routes, references, item.id))
            const disabled = referenceLimitReached || capacityReached || !connected || !client.isValidated || Boolean(grant && revoking.has(`${sourceSessionId}:${grant.route_id}`))
            return <View style={[styles.routeRow, { backgroundColor: colors.surface, borderColor: colors.border }]}><Pressable
              testID={`chat-target-${item.id}`}
              accessibilityRole="button"
              accessibilityLabel={`Reference ${item.title}. ${grant ? 'Granted' : 'Will grant when sent'}. ${status}`}
              accessibilityHint={capacityReached ? 'Revoke an existing route to grant another chat.' : undefined}
              accessibilityState={{ disabled }}
              disabled={disabled}
              onPress={() => {
                if (selected.current || disabled || !remoteComposerScopeIsCurrent(profileId, generation, sourceSessionId) || composerActionScopeKey(useAppStore.getState(), sourceSessionId) !== actionScopeKey) return
                if (grantedOnly && !useAppStore.getState().agentRoutesBySession?.[sourceSessionId]?.routes.some(route => route.target_session_id === item.id && route.actions.includes('instruction') && !useAppStore.getState().revokingAgentRouteIds?.has(`${sourceSessionId}:${route.route_id}`))) return
                selected.current = onSelect(item)
              }}
              style={({ pressed }) => [styles.targetRow, styles.routeTarget, tablet && styles.targetRowTablet, inline && { minHeight: 44, paddingVertical: 4, paddingHorizontal: 8 }, { backgroundColor: pressed ? colors.raised : colors.surface, opacity: disabled ? 0.45 : 1 }]}
            >
              <View style={[styles.targetBackend, { backgroundColor: colors.raised }]}><BackendMark backend={item.backend} size={22} /></View>
              <View style={styles.targetIdentity}><Text style={[styles.targetTitle, { color: colors.text }]} numberOfLines={1}>{item.title || item.id}</Text>{!inline ? <Text style={[styles.targetMeta, { color: colors.muted }]}>{grant ? `Granted · ${routeActionLabel(grant)}` : `Will grant when sent · ${requestReplySupported ? 'Send + Ask' : 'Send'}`}</Text> : null}<Text style={[styles.targetMeta, { color: colors.muted }]} numberOfLines={1} localize>{meta} · {status}</Text></View>
            </Pressable>{grant && !grantedOnly ? routeRevokeButton(grant) : null}</View>
          }}
        />
    </>
  if (inline) return <View testID="chat-target-inline" onAccessibilityEscape={onClose} style={{ height: inlineHeight, flexDirection: inlineHeight < 96 ? 'row-reverse' : 'column', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border }}>{body}</View>
  return <Modal visible={visible} animationType="slide" presentationStyle={Platform.OS === 'ios' ? tablet ? 'formSheet' : 'pageSheet' : 'fullScreen'} allowSwipeDismissal onShow={() => searchInputRef.current?.focus()} onRequestClose={onClose} onDismiss={onDidDismiss}>
    <SafeAreaView edges={Platform.OS === 'ios' ? ['bottom'] : ['top', 'bottom']} onAccessibilityEscape={onClose} style={[styles.targetPickerSafe, { backgroundColor: colors.background }]}>
      <View style={styles.targetPickerGrabber} /><View style={[styles.targetPickerPanel, tablet && styles.targetPickerPanelTablet]}>{body}</View>
    </SafeAreaView>
  </Modal>
}

function availableChatReferenceActions(actions: readonly ChatReferenceAction[], requestReplySupportedForSource: boolean): ChatReferenceAction[] {
  // Modern local mentions grant a route; legacy one-shot actions must not be
  // offered as if they could be submitted through the current v7 contract.
  if (actions.includes('route')) return ['route']
  return actions.filter(action => action !== 'request_reply' || requestReplySupportedForSource)
}

function routeActionLabel(route: AgentCrossChatRoute): string {
  const send = route.actions.includes('instruction')
  const ask = route.actions.includes('request_reply')
  return send && ask ? 'Send + Ask' : send ? 'Send' : ask ? 'Ask' : 'No actions'
}

function routeCapacityReached(routes: readonly AgentCrossChatRoute[], maximum: number | null, references: readonly ChatReference[], targetId?: string): boolean {
  if (maximum === null) return false
  const granted = new Set(routes.map(route => route.target_session_id))
  const pending = new Set(references.filter(reference => reference.target_kind !== 'secure_peer' && reference.action === 'route' && reference.grant_intent === true && !granted.has(reference.session_id)).map(reference => reference.session_id))
  if (targetId && (granted.has(targetId) || pending.has(targetId))) return false
  return routes.length + pending.size >= maximum
}

function sameChatReference(left: ChatReference, right: ChatReference): boolean {
  return left.session_id === right.session_id
    && left.display_title_snapshot === right.display_title_snapshot
    && left.source_text_start === right.source_text_start
    && left.source_text_end === right.source_text_end
}

function showReferenceActionPicker({ width, reference, actions, onSelect }: {
  width: number
  reference: ChatReference
  actions: readonly ChatReferenceAction[]
  onSelect: (action: ChatReferenceAction) => void
}) {
  const ordered = (['route', 'direct_message', 'request_reply', 'instruction', 'final_result'] as const).filter(action => actions.includes(action))
  if (!ordered.length) {
    Alert.alert('Chat handoffs unavailable', 'This server did not advertise any compatible actions.')
    return
  }
  const labels = ordered.map(chatReferenceActionMenuLabel)
  if (Platform.OS === 'ios' && width < 720) {
    const options = [...labels, 'Cancel']
    ActionSheetIOS.showActionSheetWithOptions({
      title: `@${reference.display_title_snapshot} · ${chatReferenceLabel(reference.action)}`,
      options,
      cancelButtonIndex: options.length - 1,
    }, index => {
      const action = ordered[index]
      if (action) onSelect(action)
    })
    return
  }
  Alert.alert(`@${reference.display_title_snapshot}`, 'Choose how this chat should receive the message.', [
    ...ordered.map(action => ({ text: chatReferenceActionMenuLabel(action), onPress: () => onSelect(action) })),
    { text: 'Cancel', style: 'cancel' as const },
  ])
}

function chatReferenceActionMenuLabel(action: ChatReferenceAction): string {
  if (action === 'route') return 'Grant durable route'
  if (action === 'direct_message') return 'Direct message'
  if (action === 'request_reply') return 'Ask & return reply'
  if (action === 'final_result') return 'Send my final result'
  return 'Send only'
}

function rankChatTargets(targets: Session[], query: string): Session[] {
  const needle = query.trim().toLocaleLowerCase()
  return [...targets].sort((left, right) => {
    const leftRank = chatTargetSearchRank(left, needle)
    const rightRank = chatTargetSearchRank(right, needle)
    if (leftRank !== rightRank) return leftRank - rightRank
    const leftActivity = Date.parse(left.latest_event_at || left.updated_at || left.created_at || '') || 0
    const rightActivity = Date.parse(right.latest_event_at || right.updated_at || right.created_at || '') || 0
    if (leftActivity !== rightActivity) return rightActivity - leftActivity
    return (left.title || left.id).localeCompare(right.title || right.id)
  }).filter(target => chatTargetSearchRank(target, needle) < 9)
}

function chatTargetSearchRank(target: Session, needle: string): number {
  if (!needle) return 0
  const title = (target.title || '').toLocaleLowerCase()
  const folder = (target.folder || '').toLocaleLowerCase()
  const backend = target.backend.toLocaleLowerCase()
  const id = target.id.toLocaleLowerCase()
  if (title === needle) return 0
  if (title.startsWith(needle)) return 1
  if (title.includes(needle)) return 2
  if (folder.startsWith(needle)) return 3
  if (folder.includes(needle) || backend.includes(needle) || id.includes(needle)) return 4
  return 9
}

function chatTargetStatus(session: Session, active: boolean, queued: number): string {
  if (session.codex_needs_user_action || session.claude_needs_user_action) return 'Needs approval'
  if (active) return 'Running'
  if (queued > 0) return `Queued ${queued}`
  return 'Idle'
}

function failedUploadLabel(file: FailedUpload, connected: boolean) {
  if (!connected) return 'Reconnect to retry'
  if (file.failureKind === 'connection') return 'Retry · Connection lost'
  if (file.failureKind === 'timeout') return 'Retry · Timed out'
  return 'Retry upload'
}

function AttachmentShelf({ sessionId, uploads, pending, failed, connectionReady, disabled, retryDisabled, compact, onPreview, onRemove, onRemoveFailed, onRetry }: {
  sessionId: string
  uploads: AgentFile[]
  pending: UploadRef[]
  failed: FailedUpload[]
  connectionReady: boolean
  disabled: boolean
  retryDisabled: boolean
  compact: boolean
  onPreview: (name: string, source: AttachmentImageSource) => void
  onRemove: (fileId: string) => void
  onRemoveFailed: (fileUri: string) => void
  onRetry: (file: FailedUpload) => void
}) {
  const colors = usePalette()
  const rowStyle = [styles.upload, compact && styles.uploadCompact]
  const { openArtifacts } = useFileViewer()
  const profileId = useAppStore(state => state.activeProfileId)
  const generation = useAppStore(state => state.profileGeneration)
  const previewable = uploads.filter(file => (!file.session_id || file.session_id === sessionId)
    && mobileFileViewerKind(file.filename, file.content_type) !== 'unsupported')
  const identityStyle = [styles.uploadIdentity, compact && styles.uploadIdentityCompact]
  const thumbnailStyle = [styles.fileIconWell, compact && styles.fileIconCompact]
  return <ScrollView
    horizontal
    testID="attachment-shelf"
    style={[styles.uploadRail, compact && styles.uploadRailCompact]}
    contentContainerStyle={styles.uploads}
    showsHorizontalScrollIndicator={false}
    keyboardShouldPersistTaps="handled"
  >
    {uploads.map(file => {
      const image = isImage(file)
      const video = isVideo(file)
      // fileURL/authHeaders intentionally assert a validated connection, so
      // never evaluate them while the app is offline or switching servers.
      const canPreview = connectionReady && previewable.includes(file)
      const source = image && canPreview ? { uri: client.fileURL(sessionId, file.id), headers: client.authHeaders() } : null
      return <View key={`ready:${file.id}`} testID={`attachment-ready-${file.id}`} style={[rowStyle, { backgroundColor: colors.raised, borderColor: colors.border }]}>
        <Pressable testID={`attachment-preview-${file.id}`}
          disabled={!canPreview}
          accessibilityRole={canPreview ? 'button' : undefined}
          accessibilityLabel={canPreview ? `Preview ${file.filename}` : file.filename}
          onPress={() => {
            if (!canPreview || !remoteComposerScopeIsCurrent(profileId, generation, sessionId)) return
            if (source) return onPreview(file.filename, source)
            openArtifacts({ sessionId, files: previewable, initialId: file.id, ownerKey: `draft:${sessionId}` })
            requestAnimationFrame(dismissAppKeyboard)
          }} style={identityStyle}>
          <View style={[thumbnailStyle, { backgroundColor: colors.surface }]}>{source ? <Image source={source} contentFit="cover" style={StyleSheet.absoluteFill} transition={120} /> : video ? <VideoIcon size={21} color={colors.muted} strokeWidth={1.8} /> : <FileIcon size={21} color={colors.muted} strokeWidth={1.8} />}</View>
          <View style={styles.uploadText}><Text style={[styles.uploadName, { color: colors.text }]} numberOfLines={1}>{file.filename}</Text><Text style={[styles.uploadMeta, { color: colors.muted }]} numberOfLines={1}>{formatBytes(file.size) || (image ? 'Photo ready' : video ? 'Video ready' : 'File ready')}</Text></View>
        </Pressable>
        <IconButton icon={X} size={14} disabled={disabled} onPress={() => onRemove(file.id)} label={`Remove ${file.filename}`} />
      </View>
    })}
    {pending.map((file, index) => {
      const image = isImageUpload(file)
      const video = isVideoUpload(file)
      const source = image ? { uri: file.uri } : null
      return <View key={`pending:${file.uri}`} testID={`attachment-pending-${index}`} style={[rowStyle, { backgroundColor: colors.raised, borderColor: colors.border }]}>
        <Pressable disabled={!source} accessibilityRole={source ? 'button' : undefined} accessibilityLabel={source ? `Preview ${file.name}` : file.name} onPress={() => source && onPreview(file.name, source)} style={identityStyle}>
          <View style={[thumbnailStyle, { backgroundColor: colors.surface }]}>{source ? <Image source={source} contentFit="cover" style={StyleSheet.absoluteFill} /> : video ? <VideoIcon size={21} color={colors.muted} strokeWidth={1.8} /> : <FileIcon size={21} color={colors.muted} strokeWidth={1.8} />}<View style={styles.uploadBusy}><ActivityIndicator size="small" color="white" /></View></View>
          <View style={styles.uploadText}><Text style={[styles.uploadName, { color: colors.text }]} numberOfLines={1}>{file.name}</Text><Text style={[styles.uploadMeta, { color: colors.blue }]} numberOfLines={1} localize>Uploading…</Text></View>
        </Pressable>
        <View style={styles.uploadActionSpacer} />
      </View>
    })}
    {failed.map((file, index) => <View key={`failed:${file.uri}`} testID={`attachment-failed-${index}`} style={[rowStyle, { backgroundColor: `${colors.red}12`, borderColor: colors.red }]}>
      <Pressable disabled={retryDisabled} accessibilityRole="button" accessibilityLabel={`Retry ${file.name}`} accessibilityState={{ disabled: retryDisabled }} accessibilityHint={file.error} onPress={() => onRetry(file)} style={identityStyle}>
        <View style={[thumbnailStyle, { backgroundColor: colors.surface }]}>{isImageUpload(file) ? <Image source={{ uri: file.uri }} contentFit="cover" style={StyleSheet.absoluteFill} /> : isVideoUpload(file) ? <VideoIcon size={21} color={colors.red} strokeWidth={1.8} /> : <FileIcon size={21} color={colors.red} strokeWidth={1.8} />}<View style={styles.uploadError}><AlertCircle size={15} color="white" fill={colors.red} /></View></View>
        <View style={styles.uploadText}><Text style={[styles.uploadName, { color: colors.text }]} numberOfLines={1}>{file.name}</Text><Text style={[styles.uploadMeta, { color: colors.red }]} numberOfLines={1} localize>{failedUploadLabel(file, connectionReady)}</Text></View>
      </Pressable>
      <IconButton icon={X} size={14} disabled={disabled} onPress={() => onRemoveFailed(file.uri)} label={`Remove ${file.name}`} />
    </View>)}
  </ScrollView>
}

export function QueueShelf({ sessionId, profileId, profileGeneration, networkDisabled, shortViewport = false }: { sessionId: string; profileId: string | null; profileGeneration: number; networkDisabled: boolean; shortViewport?: boolean }) {
  const colors = usePalette()
  const { width, height } = useWindowDimensions()
  const allTurns = useAppStore(state => state.snapshots[sessionId]?.queuedTurns) ?? EMPTY_QUEUE
  const turns = useMemo(() => allTurns.filter(isVisibleQueuedTurn), [allTurns])
  const health = useAppStore(state => state.health)
  const sourceBackend = useAppStore(state => state.sessions.find(session => session.id === sessionId)?.backend)
  const steeringCodex = useAppStore(state => state.activeSessionIds.has(sessionId)) && sourceBackend === 'codex'
  const queuedTargetIds = useMemo(() => new Set(turns.flatMap(turn => (turn.chat_references ?? []).map(reference => reference.session_id))), [turns])
  useAppStore(state => queuedTargetIds.size ? [...queuedTargetIds].map(targetId => {
    const target = state.sessions.find(candidate => candidate.id === targetId)
    return target ? `${target.id}:${target.backend}:${target.archived ? 1 : 0}` : `${targetId}:missing`
  }).join('|') : '')
  const supportedChatActions = useMemo(() => supportedCrossChatActions(health), [health])
  const supportedTargetBackends = useMemo(() => supportedCrossChatTargetBackends(health), [health])
  const requestReplySupportedForSource = supportedChatActions.includes('request_reply')
    && Boolean(sourceBackend && supportedTargetBackends.includes(sourceBackend))
  const pendingQueuedRunIds = useAppStore(state => state.pendingQueuedRunIds)
  const runStatus = useAppStore(state => state.queuedRunStatus[sessionId])
  const update = useAppStore(state => state.updateQueued)
  const remove = useAppStore(state => state.removeQueued)
  const move = useAppStore(state => state.moveQueued)
  const runNow = useAppStore(state => state.runQueuedNow)
  const skipDelivery = useAppStore(state => state.skipQueuedDelivery)
  const skippingDeliveryIds = useAppStore(state => state.skippingQueuedDeliveryIds ?? EMPTY_ROUTE_IDS)
  const sourceTitles = useAppStore(useShallow(state => Object.fromEntries(turns.filter(isAsyncQueuedChatMessage).map(turn => [turn.source_session_id ?? '', state.sessions.find(session => session.id === turn.source_session_id)?.title ?? 'Unknown agent']))))
  const clearRunStatus = useAppStore(state => state.clearQueuedRunStatus)
  const [editing, setEditing] = useState<string | null>(null)
  const editorRef = useRef<TextInput>(null)
  const editSelection = useRef({ start: 0, end: 0 })
  const [mention, setMention] = useState<ComposerMentionTrigger | null>(null)
  const mentionRef = useRef<ComposerMentionTrigger | null>(null)
  const setEditMention = (next: ComposerMentionTrigger | null) => {
    mentionRef.current = next
    setMention(next)
  }
  const [editText, setEditText] = useState('')
  const [editReferences, setEditReferences] = useState<ChatReference[]>([])
  const [editTeamReferences, setEditTeamReferences] = useState<TeamReference[]>([])
  const editTextRef = useRef('')
  const editReferencesRef = useRef<ChatReference[]>([])
  const editTeamReferencesRef = useRef<TeamReference[]>([])
  const editingQueuedIdRef = useRef<string | null>(null)
  const locale = useLanguageStore(state => state.locale)
  const [foldPreference, setFolded] = useState<boolean | null>(null)
  const folded = !editing && (foldPreference ?? turns.every(turn => isUserQueuedTurn(turn) && !turn.paused))
  const [action, setAction] = useState<{ id: string; run?: QueuedTurn } | null>(null)
  const busyTurn = action?.id
  const lastRunTap = useRef<{ turn: QueuedTurn; at: number } | null>(null)
  const noticeLayout = useRef<{ status: QueuedRunStatus; height: number } | null>(null)
  const [retryNotice, setRetryNotice] = useState<{ status: QueuedRunStatus; height: number }>()
  const actionInFlight = useRef<symbol | null>(null)
  const actionScopeKey = useAppStore(state => composerActionScopeKey(state, sessionId))
  useEffect(() => {
    actionInFlight.current = null
    setAction(null)
    setFolded(null)
    lastRunTap.current = null
    setRetryNotice(undefined)
    return () => { actionInFlight.current = null }
  }, [actionScopeKey])
  useEffect(() => {
    editingQueuedIdRef.current = null
    editTextRef.current = ''
    editReferencesRef.current = []
    editTeamReferencesRef.current = []
    setEditing(null)
    setEditText('')
    setEditReferences([])
    setEditTeamReferences([])
  }, [profileId, profileGeneration, sessionId])
  const actionScopeCurrent = () => remoteComposerScopeIsCurrent(profileId, profileGeneration, sessionId)
    && composerActionScopeKey(useAppStore.getState(), sessionId) === actionScopeKey
  const referenceSupported = useCallback((reference: ChatReference): boolean => {
    const target = useAppStore.getState().sessions.find(candidate => candidate.id === reference.session_id)
    return Boolean(
      localChatReferenceContractSupported(health, reference)
      && (reference.action !== 'request_reply' || requestReplySupportedForSource)
      && target
      && !target.archived
      && supportedTargetBackends.includes(target.backend)
    )
  }, [health, requestReplySupportedForSource, supportedTargetBackends])
  const beginEdit = (turn: QueuedTurn, references?: ChatReference[]) => {
    if (turn.claude_followup_pending || actionInFlight.current || !actionScopeCurrent()) return
    const text = turn.display_prompt || turn.prompt
    const nextReferences = references ?? parseStoredChatReferences(turn.chat_references, text, sessionId)
    const nextTeamReferences = validTeamReferences(text, turn.team_references ?? [])
    if (nextTeamReferences.length !== (turn.team_references?.length ?? 0)) {
      Alert.alert('Recipient unavailable', 'This queued item has a Team Network reference that Mobile cannot edit. Edit it from Mac.')
      return
    }
    setEditMention(null)
    editSelection.current = { start: text.length, end: text.length }
    editTextRef.current = text
    editingQueuedIdRef.current = turn.queued_id
    editReferencesRef.current = nextReferences
    editTeamReferencesRef.current = nextTeamReferences
    setEditTeamReferences(nextTeamReferences)
    setEditing(turn.queued_id)
    setEditText(text)
    setEditReferences(nextReferences)
  }
  const cancelEdit = () => {
    setEditMention(null)
    editingQueuedIdRef.current = null
    editTextRef.current = ''
    editReferencesRef.current = []
    editTeamReferencesRef.current = []
    setEditTeamReferences([])
    setEditing(null)
    setEditText('')
    setEditReferences([])
  }
  const findMention = (text: string, caret: number, chats: ChatReference[], teams: TeamReference[]) => {
    const team = teamMentionTrigger(text, caret, chats, teams)
    if (team) return teamMessagesAvailable(health) ? team : null
    return routeHintMentionsAvailable(health) ? chatMentionTrigger(text, caret, chats) : null
  }
  const editorCurrent = (queuedId: string) => editingQueuedIdRef.current === queuedId
    && !networkDisabled && !actionInFlight.current && actionScopeCurrent()
    && useAppStore.getState().snapshots[sessionId]?.queuedTurns.some(turn => turn.queued_id === queuedId && isUserQueuedTurn(turn))
  const changeEditedText = (text: string, caret: number, chat?: ChatReference, team?: TeamReference) => {
    const previous = editTextRef.current
    const chats = reconcileChatReferences(previous, text, editReferencesRef.current)
    if (chat) chats.push(chat)
    const teams = reconcileTeamReferences(previous, text, editTeamReferencesRef.current)
    if (team) teams.push(team)
    const nextChats = validChatReferences(text, chats, sessionId)
    const nextTeams = validTeamReferences(text, teams, nextChats)
    editSelection.current = { start: caret, end: caret }
    editTextRef.current = text
    editReferencesRef.current = nextChats
    editTeamReferencesRef.current = nextTeams
    setEditText(text)
    setEditReferences(nextChats)
    setEditTeamReferences(nextTeams)
    setEditMention(chat || team ? null : findMention(text, caret, nextChats, nextTeams))
  }
  const restoreEditorCaret = (queuedId: string, caret: number, text: string) => {
    // The picker shares the editor's keyboard. Only move the caret if this
    // insertion is still the latest edit when the native input has laid out.
    requestAnimationFrame(() => {
      if (!editorCurrent(queuedId) || editTextRef.current !== text) return
      editorRef.current?.focus()
      setMentionCaret(editorRef.current, caret)
    })
  }
  const grantedForQueue = (targetId: string) => {
    const state = useAppStore.getState()
    return state.agentRoutesBySession?.[sessionId]?.routes.some(route => route.target_session_id === targetId
      && route.actions.includes('instruction') && !state.revokingAgentRouteIds?.has(`${sessionId}:${route.route_id}`))
  }
  const chooseQueuedTarget = (queuedId: string, target: Session) => {
    if (!editorCurrent(queuedId) || !mention || mentionRef.current !== mention || mention.kind === '@@') return false
    const state = useAppStore.getState()
    const exact = state.sessions.find(candidate => candidate.id === target.id && !candidate.archived)
    if (!exact || exact.id === sessionId || !routeHintMentionsAvailable(state.health)
      || !supportedCrossChatTargetBackends(state.health).includes(exact.backend) || !grantedForQueue(exact.id)
      || editReferencesRef.current.length >= MAX_CHAT_REFERENCES || editReferencesRef.current.some(ref => ref.session_id === exact.id)) return false
    try {
      const inserted = insertChatReference(editTextRef.current, mention, exact, 'route')
      changeEditedText(inserted.text, inserted.caret, inserted.reference)
      restoreEditorCaret(queuedId, inserted.caret, inserted.text)
      return true
    } catch (error) {
      Alert.alert('Chat reference unavailable', error instanceof Error ? error.message : 'Choose another chat.')
      return false
    }
  }
  const chooseQueuedTeamTarget = (queuedId: string, candidate: TeamMentionCandidate) => {
    if (!editorCurrent(queuedId) || !mention || mentionRef.current !== mention || mention.kind !== '@@'
      || editTeamReferencesRef.current.length >= MAX_TEAM_REFERENCES || editTeamReferencesRef.current.some(ref =>
        ref.recipient_kind === candidate.target.recipient_kind && ref.team_id === candidate.target.team_id && ref.target_id === candidate.target.target_id)) return false
    try {
      const inserted = insertTeamReference(editTextRef.current, mention, candidate.target)
      if (!teamReferenceContractSupported(useAppStore.getState().health, inserted.reference)) return false
      changeEditedText(inserted.text, inserted.caret, undefined, inserted.reference)
      restoreEditorCaret(queuedId, inserted.caret, inserted.text)
      return true
    } catch (error) {
      Alert.alert('Team reference unavailable', error instanceof Error ? error.message : 'Choose another recipient.')
      return false
    }
  }
  const commitEdit = async (turn: QueuedTurn) => {
    if (networkDisabled || actionInFlight.current || editingQueuedIdRef.current !== turn.queued_id || !actionScopeCurrent()) return
    const currentText = editTextRef.current
    const currentReferences = editReferencesRef.current
    const currentTeamReferences = editTeamReferencesRef.current
    const prompt = currentText.trim()
    const leadingWhitespace = currentText.length - currentText.trimStart().length
    const references = validChatReferences(currentText, currentReferences, sessionId).map(reference => ({
      ...reference,
      source_text_start: reference.source_text_start - leadingWhitespace,
      source_text_end: reference.source_text_end - leadingWhitespace,
    }))
    if (!prompt) {
      Alert.alert('Queued message is empty', 'Enter a message or cancel editing.')
      return
    }
    if (references.length !== currentReferences.length) {
      Alert.alert('Chat reference changed', 'Remove the changed reference or restore its exact @chat text.')
      return
    }
    if (!currentReferences.every(referenceSupported)) {
      Alert.alert('Chat handoff unavailable', 'This server cannot deliver one or more queued actions or target chats.')
      return
    }
    const stored = parseStoredChatReferences(turn.chat_references, turn.display_prompt || turn.prompt, sessionId)
    if (references.some(ref => ref.action === 'route' && !stored.some(old => old.session_id === ref.session_id && old.action === 'route')
      && !grantedForQueue(ref.session_id))) {
      Alert.alert('Chat access changed', 'Queue edits can reference chats that still have Send access.')
      return
    }
    const teamReferences = validTeamReferences(currentText, currentTeamReferences, currentReferences).map(reference => ({ ...reference, source_text_start: reference.source_text_start - leadingWhitespace, source_text_end: reference.source_text_end - leadingWhitespace }))
    if (teamReferences.length !== currentTeamReferences.length || !teamReferences.every(reference => teamReferenceContractSupported(health, reference))) {
      Alert.alert('Team Network reference unavailable', 'Reconnect this server or remove the recipient reference.')
      return
    }
    await act(turn.queued_id, async () => {
      const updated = await update(sessionId, turn.queued_id, prompt, references, profileGeneration, teamReferences)
      if (updated && actionScopeCurrent()) cancelEdit()
      return updated
    }, { savingEdit: true })
  }
  const chooseQueuedAction = (turn: QueuedTurn, reference: ChatReference, currentReferences: ChatReference[]) => {
    if (editing && editing !== turn.queued_id) {
      Alert.alert('Finish the current edit', 'Save or cancel the queued message you are editing first.')
      return
    }
    showReferenceActionPicker({
      width,
      reference,
      actions: availableChatReferenceActions(supportedChatActions, requestReplySupportedForSource),
      onSelect: action => {
        const availableReferences = editing === turn.queued_id ? editReferencesRef.current : currentReferences
        const selected = availableReferences.find(candidate => sameChatReference(candidate, reference))
        if (!selected) return
        if (availableReferences.some(candidate => !sameChatReference(candidate, selected) && candidate.session_id === selected.session_id && candidate.action === action)) {
          Alert.alert('Already selected', `${chatReferenceLabel(action)} is already selected for ${reference.display_title_snapshot}.`)
          return
        }
        const next = availableReferences.map(candidate => sameChatReference(candidate, selected) ? chatReferenceWithAction(candidate, action) : candidate)
        if (editing !== turn.queued_id) beginEdit(turn, next)
        else {
          editReferencesRef.current = next
          setEditReferences(next)
        }
      },
    })
  }
  const act = async (queuedId: string, perform: () => Promise<boolean>, { savingEdit, run }: { savingEdit?: boolean; run?: QueuedTurn } = {}) => {
    if (actionInFlight.current || (!savingEdit && editingQueuedIdRef.current) || pendingQueuedRunIds.has(queuedId) || networkDisabled || !actionScopeCurrent()) return false
    const token = Symbol()
    actionInFlight.current = token
    setAction({ id: queuedId, run })
    try {
      const result = await perform()
      return actionInFlight.current === token && actionScopeCurrent() ? result : false
    }
    catch { return false }
    finally {
      if (actionInFlight.current === token) {
        actionInFlight.current = null
        if (actionScopeCurrent()) setAction(null)
      }
    }
  }
  const queueBusy = Boolean(busyTurn) || Boolean(editing) || turns.some(value => pendingQueuedRunIds.has(value.queued_id) || skippingDeliveryIds.has(`${sessionId}:${value.queued_id}`))
  const first = turns[0]
  const preview = (turn: QueuedTurn) => turn.display_prompt || turn.prompt || (turn.file_ids?.length ? translate('Attachments ({count})', locale, { count: turn.file_ids.length }) : '')
  const confirming = (turn: QueuedTurn) => action?.run?.queued_id === turn.queued_id || pendingQueuedRunIds.has(turn.queued_id)
  const deliveryWarning = (turn: QueuedTurn) => turn.paused && turn.pause_reason === 'delivery_uncertain' && !confirming(turn)
    ? translate('Delivery unconfirmed. Check the chat.', locale) : ''
  const accessiblePreview = (turn: QueuedTurn) => [preview(turn), deliveryWarning(turn)].filter(Boolean).join('. ')
  const promotionPending = allTurns.some(isQueuedTurnStarting)
  const retrying = retryNotice && turns.some(turn => turn.queued_id === retryNotice.status.queued_id && (confirming(turn) || isQueuedTurnStarting(turn)))
  const feedback = runStatus ?? (retrying ? retryNotice?.status : undefined)
  const owner = feedback && turns.find(turn => turn.queued_id === feedback.queued_id)
  // A stopped row already explains the hold. Keep other producer messages,
  // including a goal follow-up refusal reported by the same pause event.
  const originalRow = lastRunTap.current?.turn
  const wasStopped = owner && originalRow?.queued_id === owner.queued_id && originalRow.pause_reason === 'stopped'
  const routineStop = feedback?.reason === 'stopped' && (owner?.pause_reason === 'stopped' || wasStopped)
  const fencedRow = feedback?.delivery_uncertain && owner?.paused && owner.pause_reason === 'delivery_uncertain'
  const warn = feedback?.tone === 'error' || feedback?.delivery_uncertain === true
  // Keep the tapped control in place during a retry. The button already announces progress.
  const notice = !runStatus && retrying && retryNotice
    ? <View testID="queued-retry-space" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={{ minHeight: Math.max(44, retryNotice.height) }} />
    : feedback && !routineStop && !fencedRow ? <View testID="queued-run-status" accessibilityRole={warn ? 'alert' : undefined}
    accessibilityLiveRegion="polite"
    onLayout={event => { noticeLayout.current = { status: feedback, height: event.nativeEvent.layout.height } }}
    style={[styles.queueStatus, { backgroundColor: warn ? `${colors.red}14` : colors.raised, borderColor: warn ? colors.red : colors.controlBorder }]}>
    {warn ? <AlertCircle size={14} color={colors.red} /> : null}
    <Text style={[styles.queueStatusText, { color: colors.text }]}>{feedback.message}</Text>
    <IconButton icon={X} size={13} onPress={() => {
      if (!composerScopeIsCurrent(profileId, profileGeneration, sessionId)) return
      setRetryNotice(undefined)
      clearRunStatus(sessionId, profileGeneration)
    }} label="Dismiss queue status" />
  </View> : null
  const runButton = (turn: QueuedTurn) => {
    const pending = confirming(turn)
    const starting = isQueuedTurnStarting(turn)
    if (turn.paused && turn.pause_reason === 'delivery_uncertain' && !pending) return null
    const barrier = queuedTurnHasEarlierDeliveryBarrier(allTurns, turn.queued_id)
    const automatic = turn.send_when_idle === true && !turn.paused && !starting
    const disabled = networkDisabled || queueBusy || barrier || promotionPending || automatic
    const label = translate(automatic ? 'Will send' : starting ? 'Starting…' : pending ? 'Sending…' : steeringCodex ? 'Steer' : 'Send now', locale)
    const press = () => {
      if (disabled || actionInFlight.current || !actionScopeCurrent()) return
      const snapshot = useAppStore.getState().snapshots[sessionId]?.queuedTurns ?? EMPTY_QUEUE
      const current = snapshot.find(candidate => candidate.queued_id === turn.queued_id)
      if (!current || (current.send_when_idle && !current.paused) || (current.paused && current.pause_reason === 'delivery_uncertain') || !isUserQueuedTurn(current) || snapshot.some(isQueuedTurnStarting) || queuedTurnHasEarlierDeliveryBarrier(snapshot, current.queued_id)) return
      // A quick second tap can land on the next row after the preceding receipt removes its button.
      const now = performance.now()
      const previous = lastRunTap.current
      if (previous && previous.turn.queued_id !== turn.queued_id && now - previous.at < 350
        && !snapshot.some(candidate => candidate.queued_id === previous.turn.queued_id)) return
      setFolded(folded)
      lastRunTap.current = { turn, at: now }
      const measured = noticeLayout.current
      setRetryNotice(runStatus?.queued_id === turn.queued_id ? { status: runStatus, height: measured?.status === runStatus ? measured.height : 44 } : undefined)
      void act(turn.queued_id, () => runNow(sessionId, turn.queued_id, profileGeneration), { run: turn })
    }
    // Disabled Pressables decline the tap. Claim just this busy control's hit
    // area before either "handled" scroll ancestor can use it to blur the draft.
    return <View accessible={false} collapsable={false} onStartShouldSetResponder={() => pending || starting || automatic}>
      <Pressable testID={`queued-send-now-${turn.queued_id}`} accessibilityRole="button"
        accessibilityLabel={automatic ? translate('Will send automatically', locale) : pending || starting ? label : translate(steeringCodex ? 'Steer current turn' : 'Send queued message now', locale)}
        accessibilityValue={folded ? { text: preview(turn) } : undefined}
        accessibilityHint={barrier ? translate('Wait for the earlier delivery barrier to finish.', locale) : undefined}
        accessibilityState={{ disabled, busy: pending || starting }} disabled={disabled} onPress={press}
        style={({ pressed }) => [styles.runNow, { opacity: disabled && !pending && !starting && !automatic ? 0.45 : pressed ? 0.65 : 1 }]}>
        <View style={[styles.runFace, { backgroundColor: colors.controlSurface, borderColor: colors.controlBorder }]}>
          <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.runLabelSizer}>
            {[steeringCodex ? 'Steer' : 'Send now', 'Sending…', 'Starting…', 'Will send'].map(value => <Text key={value} numberOfLines={1} style={styles.runLabelText}>{translate(value, locale)}</Text>)}
          </View>
          <Text testID={`queued-run-label-${turn.queued_id}`} numberOfLines={1} style={[styles.runLabelText, { color: colors.text }]}>{label}</Text>
        </View>
      </Pressable>
    </View>
  }
  const moreActions = (turn: QueuedTurn, index: number) => {
    const disabled = networkDisabled || queueBusy || isQueuedTurnStarting(turn)
    const trigger = <View accessible accessibilityRole="button" accessibilityLabel={translate('Queued message actions', locale)}
      accessibilityState={{ disabled }} style={styles.queueMore}>
      <MoreHorizontal size={18} color={disabled ? colors.subtle : colors.muted} />
    </View>
    if (disabled) return trigger
    // Older Android Expo hosts crash when a menu item requests a custom tint.
    const removeAction: MenuAction = {
      id: 'remove', title: translate('Remove from queue', locale),
      ...(Platform.OS === 'ios' ? { image: 'trash', attributes: { destructive: true } } : {}),
    }
    const actions: MenuAction[] = turn.claude_followup_pending ? [removeAction] : [
      { id: 'edit', title: translate('Edit queued message', locale), image: 'pencil' },
      { id: 'up', title: translate('Move up', locale), image: 'arrow.up', attributes: { disabled: index === 0 || queuedMoveCrossesDeliveryBarrier(allTurns, turn.queued_id, 'up') } },
      { id: 'down', title: translate('Move down', locale), image: 'arrow.down', attributes: { disabled: index === turns.length - 1 || queuedMoveCrossesDeliveryBarrier(allTurns, turn.queued_id, 'down') } },
      removeAction,
    ]
    return <MenuView testID={`queued-more-${turn.queued_id}`} actions={actions} style={styles.queueMore} onPressAction={({ nativeEvent: { event } }) => {
      if (!actionScopeCurrent() || editingQueuedIdRef.current || actionInFlight.current) return
      const state = useAppStore.getState()
      const queue = state.snapshots[sessionId]?.queuedTurns ?? EMPTY_QUEUE
      const visible = queue.filter(isVisibleQueuedTurn)
      const position = visible.findIndex(item => item.queued_id === turn.queued_id)
      const current = visible[position]
      if (!current || (current.claude_followup_pending && event !== 'remove') || !isUserQueuedTurn(current) || isQueuedTurnStarting(current)) return
      if (queue.some(item => state.pendingQueuedRunIds.has(item.queued_id) || state.skippingQueuedDeliveryIds?.has(`${sessionId}:${item.queued_id}`))) return
      if (event === 'edit') {
        beginEdit(current)
        setFolded(false)
      } else if (event === 'remove') {
        void act(current.queued_id, () => remove(sessionId, current.queued_id, profileGeneration))
      } else if (event === 'up' || event === 'down') {
        if (!visible[position + (event === 'up' ? -1 : 1)] || queuedMoveCrossesDeliveryBarrier(queue, current.queued_id, event)) return
        void act(current.queued_id, () => move(sessionId, current.queued_id, event, profileGeneration))
      }
    }}>{trigger}</MenuView>
  }
  // In a short keyboard viewport the header and first action must share a line.
  // Otherwise the button can scroll below the visible part of the composer.
  const inlineDisclosure = shortViewport && first && !folded && !editing && isUserQueuedTurn(first)
  return <View style={styles.queue}>
    {first && !inlineDisclosure ? <View style={[styles.queueHeader, folded && { backgroundColor: isAsyncQueuedChatMessage(first) ? colors.crossChat : colors.surface, borderColor: isAsyncQueuedChatMessage(first) ? colors.crossChatBorder : colors.border, borderWidth: StyleSheet.hairlineWidth }]}>
      <Pressable testID="queued-shelf-toggle" accessibilityRole="button" accessibilityState={{ expanded: !folded, disabled: Boolean(editing) }}
        accessibilityValue={{ text: folded ? accessiblePreview(first) : String(turns.length) }}
        accessibilityLabel={translate(folded ? 'Expand queue' : 'Collapse queue', locale)} disabled={Boolean(editing)}
        onPress={() => setFolded(!folded)} style={({ pressed }) => [styles.queueDisclosure, { opacity: pressed ? 0.68 : 1 }]}>
        <ChevronDown size={15} color={colors.muted} style={{ transform: [{ rotate: folded ? '-90deg' : '0deg' }] }} />
        <View style={styles.queueSummary}>
          <Text numberOfLines={1} style={[styles.queueLabel, { color: colors.muted }]}>{folded && first.claude_followup_pending ? translate('Waiting for Claude', locale) : translate('Queued {count}', locale, { count: turns.length })}{folded && first.paused && !confirming(first) ? ` · ${translate(first.pause_reason === 'delivery_uncertain' ? 'Delivery unconfirmed. Check the chat.' : first.pause_reason === 'stopped' ? 'Paused after Stop' : 'Paused', locale)}` : ''}</Text>
          {folded ? <Text testID="queued-folded-preview" numberOfLines={1}
            style={[styles.queueText, { color: isAsyncQueuedChatMessage(first) ? colors.crossChatText : colors.text }]}>
            {preview(first)}
          </Text> : null}
        </View>
      </Pressable>
      {folded && isUserQueuedTurn(first) ? <>{runButton(first)}{moreActions(first, 0)}</> : null}
    </View> : null}
    {!folded && turns.length ? <View style={styles.queueList}>
      {turns.map((turn, index) => {
        const busy = busyTurn === turn.queued_id || pendingQueuedRunIds.has(turn.queued_id) || skippingDeliveryIds.has(`${sessionId}:${turn.queued_id}`)
        const crossChatDelivery = isCrossChatDeliveryQueuedTurn(turn)
        const agentMessage = isAsyncQueuedChatMessage(turn)
        const sender = turn.source_title?.trim() || sourceTitles[turn.source_session_id ?? ''] || 'Unknown agent'
        const canSkip = Boolean(queuedDeliverySkipIdentity(turn, health))
        const starting = isQueuedTurnStarting(turn)
        const inProgress = confirming(turn) || starting || turn.claude_followup_pending
        // Retain the original caption line through receipt and promotion, but
        // let the primary button own progress for rows that never had a pause.
        const wasPaused = originalRow?.queued_id === turn.queued_id && originalRow.paused
        let pausedLabel: string | null = turn.claude_followup_pending ? 'Waiting for Claude' : null
        if (inProgress && wasPaused) pausedLabel = starting ? 'Waiting to start…' : 'Waiting for provider confirmation…'
        if (!inProgress && turn.paused) {
          pausedLabel = turn.pause_reason === 'delivery_uncertain' ? 'Delivery unconfirmed. Check the chat.'
            : turn.pause_reason === 'stopped' ? 'Paused after Stop' : 'Paused'
        }
        const turnText = turn.display_prompt || turn.prompt
        const storedReferences = parseStoredChatReferences(turn.chat_references, turnText, sessionId)
        const rowReferences = editing === turn.queued_id ? editReferences : storedReferences
        const fallbackReferences = rowReferences.filter(ref => ref.action !== 'route' || !referenceSupported(ref))
        const validEditReferences = editing !== turn.queued_id
          || (validChatReferences(editText, editReferences, sessionId).length === editReferences.length && editReferences.every(referenceSupported)
            && validTeamReferences(editText, editTeamReferences, editReferences).length === editTeamReferences.length
            && editTeamReferences.every(reference => teamReferenceContractSupported(health, reference)))
        const queueRowStyle = agentMessage
          ? { backgroundColor: colors.crossChat, borderColor: colors.crossChatBorder, borderStartWidth: 3, borderStartColor: colors.crossChatLink }
          : { backgroundColor: colors.surface, borderColor: colors.border }
        const promptDisabled = crossChatDelivery || turn.claude_followup_pending === true || starting || networkDisabled || queueBusy
        return <View key={turn.queued_id} testID={`queued-row-${turn.queued_id}`} style={[styles.queueRow, queueRowStyle]}>
          <View style={editing !== turn.queued_id && !crossChatDelivery ? styles.queueLine : undefined}>
          {index === 0 && inlineDisclosure ? <Pressable testID="queued-shelf-toggle" accessibilityRole="button"
            accessibilityLabel={translate('Collapse queue', locale)} accessibilityState={{ expanded: true }}
            accessibilityValue={{ text: String(turns.length) }} onPress={() => setFolded(true)} style={styles.queueMore}>
            <ChevronDown size={15} color={colors.muted} />
          </Pressable> : null}
          {editing === turn.queued_id && !crossChatDelivery ? <>
            <MentionTextInput
              ref={editorRef}
              testID={`queued-editor-${turn.queued_id}`}
              accessibilityLabel="Edit queued message text"
              autoFocus
              editable={!networkDisabled && !busy}
              value={editText}
              chatReferences={editReferences}
              teamReferences={editTeamReferences}
              sourceSessionId={sessionId}
              onChangeText={next => {
                if (editorCurrent(turn.queued_id)) changeEditedText(next, caretAfterTextChange(editTextRef.current, next, editSelection.current))
              }}
              onSelectionChange={({ nativeEvent: { selection } }) => {
                if (!editorCurrent(turn.queued_id) || (selection.start === editSelection.current.start && selection.end === editSelection.current.end)) return
                editSelection.current = selection
                setEditMention(selection.start === selection.end ? findMention(editTextRef.current, selection.start, editReferencesRef.current, editTeamReferencesRef.current) : null)
              }}
              multiline
              style={[styles.queueInput, { color: colors.text }]}
            />
            {mention && !networkDisabled && !busy ? mention.kind === '@@' ? <TeamTargetPicker
              inlineHeight={Math.min(210, Math.max(96, height * 0.24))}
              visible width={width} query={mention.query} sourceSessionId={sessionId}
              referenceLimitReached={editTeamReferences.length >= MAX_TEAM_REFERENCES}
              onQueryChange={() => {}} onSelect={candidate => chooseQueuedTeamTarget(turn.queued_id, candidate)}
              onClose={() => setEditMention(null)} onDidDismiss={() => {}}
            /> : <ChatTargetPicker
              inlineHeight={Math.min(210, Math.max(96, height * 0.24))} grantedOnly
              visible width={width} query={mention.query} sourceSessionId={sessionId}
              supportedTargetBackends={supportedTargetBackends} references={editReferences}
              requestReplySupported={requestReplySupportedForSource} referenceLimitReached={editReferences.length >= MAX_CHAT_REFERENCES}
              onQueryChange={() => {}} onTeamNetwork={teamMessagesAvailable(health) ? () => {
                if (!editorCurrent(turn.queued_id) || mentionRef.current !== mention || !teamMessagesAvailable(health)) return
                const text = editTextRef.current
                changeEditedText(text.slice(0, mention.start) + '@@' + mention.query + text.slice(mention.end), mention.start + 2 + mention.query.length)
                restoreEditorCaret(turn.queued_id, editSelection.current.end, editTextRef.current)
              } : undefined}
              onSelect={target => chooseQueuedTarget(turn.queued_id, target)}
              onClose={() => setEditMention(null)} onDidDismiss={() => {}}
            /> : null}
          </> : <Pressable accessibilityRole={crossChatDelivery || turn.claude_followup_pending ? undefined : 'button'}
            accessibilityLabel={agentMessage ? `${sender}: ${turnText}` : crossChatDelivery ? 'Incoming cross-chat delivery' : turn.claude_followup_pending ? translate('Waiting for Claude', locale) : 'Edit queued message'}
            accessibilityValue={turn.claude_followup_pending || deliveryWarning(turn) ? { text: accessiblePreview(turn) } : undefined}
            accessibilityState={{ disabled: promptDisabled }} disabled={promptDisabled} style={styles.queuePrompt}
            onPress={() => { if (remoteComposerScopeIsCurrent(profileId, profileGeneration, sessionId)) beginEdit(turn) }}>
            {agentMessage ? <Text style={{ ...typography.label, color: colors.crossChatLink, fontWeight: '700' }}>{sender}</Text> : null}
            <MentionText value={preview(turn)} sourceSessionId={sessionId} numberOfLines={shortViewport && !crossChatDelivery ? 1 : 3}
              chatReferences={crossChatDelivery ? EMPTY_CHAT_REFERENCES : storedReferences}
              teamReferences={crossChatDelivery ? EMPTY_TEAM_REFERENCES : turn.team_references ?? EMPTY_TEAM_REFERENCES}
              style={[styles.queueText, agentMessage ? { ...typography.body, color: colors.crossChatText } : { color: colors.text }]} />
            {crossChatDelivery && !agentMessage
              ? <Text style={{ color: colors.muted, fontSize: 10 }} localize>Cross-chat delivery · starts automatically</Text>
              : !agentMessage && pausedLabel
                ? <Text localize numberOfLines={1} style={{ color: inProgress ? colors.muted : colors.orange, fontSize: 10 }}>{pausedLabel}</Text>
                : null}
          </Pressable>}
          {editing !== turn.queued_id && !crossChatDelivery ? <>{runButton(turn)}{moreActions(turn, index)}</> : null}
          </View>
          {!crossChatDelivery && !turn.claude_followup_pending && fallbackReferences.length ? <ChatReferenceShelf
            references={fallbackReferences}
            referenceSupported={referenceSupported}
            onChangeAction={reference => chooseQueuedAction(turn, reference, rowReferences)}
            onRemove={reference => {
              if (editing && editing !== turn.queued_id) {
                Alert.alert('Finish the current edit', 'Save or cancel the queued message you are editing first.')
                return
              }
              const next = rowReferences.filter(candidate => candidate !== reference)
              if (editing !== turn.queued_id) beginEdit(turn, next)
              else {
                editReferencesRef.current = next
                setEditReferences(next)
              }
            }}
            warning={!rowReferences.every(referenceSupported) ? 'Change this action or target before saving.' : null}
            testID={`queued-chat-references-${turn.queued_id}`}
          /> : null}
          {crossChatDelivery ? <View style={styles.queueActions}><View style={styles.toolbarSpacer} /><Pressable testID={`queued-skip-${turn.queued_id}`} accessibilityRole="button" accessibilityLabel={`Remove queued message from ${sender}`} accessibilityHint={!canSkip ? 'Update AgentsServer to safely remove this delivery.' : undefined} accessibilityState={{ disabled: networkDisabled || queueBusy || !canSkip, busy }} disabled={networkDisabled || queueBusy || !canSkip} onPress={() => void act(turn.queued_id, () => skipDelivery(sessionId, turn.queued_id, profileGeneration))} style={({ pressed }) => [styles.routeRevoke, { opacity: networkDisabled || queueBusy || !canSkip || pressed ? 0.45 : 1 }]}>{busy ? <ActivityIndicator size="small" color={colors.red} /> : <Trash2 size={16} color={colors.red} />}</Pressable></View> : editing === turn.queued_id ? <View style={styles.queueEditActions}>
            <Pressable accessibilityRole="button" accessibilityLabel="Cancel queued message edit" disabled={Boolean(busyTurn)} onPress={cancelEdit} style={({ pressed }) => [styles.queueEditButton, { backgroundColor: colors.raised, opacity: busyTurn || pressed ? 0.5 : 1 }]}><Text style={[styles.queueEditButtonText, { color: colors.text }]} localize>Cancel</Text></Pressable>
            <Pressable testID={`queued-save-${turn.queued_id}`} accessibilityRole="button" accessibilityLabel="Save queued message" accessibilityState={{ disabled: networkDisabled || busy || !editText.trim() || !validEditReferences, busy }} disabled={networkDisabled || busy || !editText.trim() || !validEditReferences} onPress={() => void commitEdit(turn)} style={({ pressed }) => [styles.queueEditButton, { backgroundColor: colors.blue, opacity: networkDisabled || busy || !editText.trim() || !validEditReferences || pressed ? 0.45 : 1 }]}>{busy ? <ActivityIndicator size="small" color="white" /> : <><Check size={14} color="white" /><Text style={[styles.queueEditButtonText, { color: 'white' }]} localize>Save</Text></>}</Pressable>
          </View> : null}
          {owner?.queued_id === turn.queued_id ? notice : null}
        </View>
      })}
    </View> : null}
    {folded || !owner ? notice : null}
  </View>
}

function composerScopeIsCurrent(profileId: string | null, profileGeneration: number, sessionId: string): boolean {
  const state = useAppStore.getState()
  return state.activeProfileId === profileId
    && state.profileGeneration === profileGeneration
    && state.selectedSessionId === sessionId
    && !state.switchingProfileId
    && !state.workspaceAdopting
}

function composerActionScopeKey(state: ReturnType<typeof useAppStore.getState>, sessionId: string): string {
  return JSON.stringify([
    state.activeProfileId, state.profileGeneration, sessionId, state.selectedSessionId,
    client.validationRevision, client.isValidated,
    state.health?.server_identity, state.health?.server_instance_id,
    state.connected, state.connecting, state.switchingProfileId, state.workspaceAdopting,
  ])
}

function remoteComposerScopeIsCurrent(profileId: string | null, profileGeneration: number, sessionId: string): boolean {
  const state = useAppStore.getState()
  return composerScopeIsCurrent(profileId, profileGeneration, sessionId) && client.isValidated && state.connected && !state.connecting
}

function pickerError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'The attachment picker could not be opened.'
}

const styles = StyleSheet.create({
  routeNotice: { paddingHorizontal: 16, paddingVertical: 8, gap: 8, flexDirection: 'row', alignItems: 'center' },
  routeRow: { flexDirection: 'row', alignItems: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, overflow: 'hidden' },
  routeTarget: { flex: 1, minWidth: 0, borderWidth: 0 },
  routeRevoke: { minWidth: 64, minHeight: 44, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center' },
  shell: { padding: COMPOSER_SHELL_PADDING, gap: spacing.sm },
  auxiliaryScroll: { flexGrow: 0 }, auxiliaryContent: { gap: spacing.sm },
  commandSuggestion: { minHeight: 54, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.sm }, commandSuggestionText: { minWidth: 0, flex: 1, gap: spacing.xs }, commandSuggestionTitle: { ...typography.label, fontWeight: '600' }, commandSuggestionSyntax: { ...typography.caption, fontFamily: 'Menlo' },
  referenceShelfWrap: { minWidth: 0, gap: 3 },
  referenceRail: { flexGrow: 0, minHeight: 44, maxHeight: 44 },
  referenceShelf: { flexDirection: 'row', gap: 6, paddingRight: 2 },
  referenceChip: { minWidth: 0, maxWidth: 310, height: 44, flexShrink: 0, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, paddingLeft: 9, flexDirection: 'row', alignItems: 'center', gap: 5 },
  referenceAction: { minWidth: 0, maxWidth: 230, height: 44, flexDirection: 'row', alignItems: 'center', gap: 3 },
  referenceTitle: { minWidth: 34, maxWidth: 118, flexShrink: 1, fontSize: 11.5, fontWeight: '800' },
  referenceLabel: { minWidth: 0, maxWidth: 114, flexShrink: 1, fontSize: 10.5, fontWeight: '700' },
  referenceWarning: { minHeight: 24, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 4 },
  referenceWarningText: { minWidth: 0, flex: 1, fontSize: 10.5, lineHeight: 14, fontWeight: '600' },
  composer: chatComposerStyles.card,
  pasteRecovery: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  pasteRecoveryText: { flex: 1, ...typography.caption },
  pasteRecoveryAction: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  preparingImage: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md },
  attachmentMenuTrigger: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  input: chatComposerStyles.input,
  toolbar: chatComposerStyles.toolbar,
  toolbarCompact: chatComposerStyles.toolbarCompact,
  toolbarDense: { paddingHorizontal: COMPOSER_DENSE_TOOLBAR_PADDING, gap: COMPOSER_DENSE_TOOLBAR_GAP },
  toolbarActions: { flex: 1, minWidth: 0 },
  toolbarActionsContent: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  toolbarActionsCompact: { gap: COMPOSER_COMPACT_TOOLBAR_GAP },
  toolbarActionsDense: { gap: COMPOSER_DENSE_TOOLBAR_GAP },
  toolbarActionsWithSideChat: { gap: 0 },
  sideChatButton: { width: COMPOSER_TOOLBAR_TOUCH_SIZE, height: COMPOSER_TOOLBAR_TOUCH_SIZE, flexShrink: 0, alignItems: 'center', justifyContent: 'center', gap: 1 },
  sideChatLabel: { fontSize: 11, fontWeight: '600', textAlign: 'center' },
  sendActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flexShrink: 0 },
  sendActionsCompact: { gap: COMPOSER_COMPACT_TOOLBAR_GAP },
  sendActionsDense: { gap: COMPOSER_DENSE_TOOLBAR_GAP },
  quickMessagesMenu: { width: COMPOSER_TOOLBAR_TOUCH_SIZE, height: COMPOSER_TOOLBAR_TOUCH_SIZE, flexShrink: 0 }, quickMessages: { width: COMPOSER_TOOLBAR_TOUCH_SIZE, height: COMPOSER_TOOLBAR_TOUCH_SIZE, flexShrink: 0, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  runtimeMenu: { minWidth: COMPOSER_TOOLBAR_TOUCH_SIZE, minHeight: COMPOSER_TOOLBAR_TOUCH_SIZE, justifyContent: 'center', flexShrink: 1 }, runtimeMenuCompact: { width: COMPOSER_COMPACT_BACKEND_SLOT_WIDTH, height: COMPOSER_TOOLBAR_TOUCH_SIZE, flexShrink: 0 }, runtimeMenuDense: { width: COMPOSER_TOOLBAR_TOUCH_SIZE, height: COMPOSER_TOOLBAR_TOUCH_SIZE, alignItems: 'center', justifyContent: 'center' }, runtime: { minWidth: 0, flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }, runtimeCompact: { width: COMPOSER_COMPACT_BACKEND_SLOT_WIDTH, height: COMPOSER_TOOLBAR_TOUCH_SIZE, flexShrink: 0, justifyContent: 'center', gap: 0 }, runtimeDense: { width: COMPOSER_DENSE_BACKEND_SLOT_WIDTH }, backend: { minWidth: 0, flexShrink: 1, fontSize: 12, fontWeight: '700' }, toolbarSpacer: { flex: 1, minWidth: 0 },
  stop: { width: COMPOSER_TOOLBAR_TOUCH_SIZE, height: COMPOSER_TOOLBAR_TOUCH_SIZE, flexShrink: 0, borderRadius: radius.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 }, stopWide: { width: 76 }, wideStopFace: { width: '100%', height: COMPOSER_SEND_FACE_SIZE, borderRadius: radius.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 }, compactStopFace: { width: COMPOSER_STOP_FACE_SIZE, height: COMPOSER_STOP_FACE_SIZE, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' }, stopLabel: { color: 'white', fontSize: 11, fontWeight: '800' }, send: { width: COMPOSER_TOOLBAR_TOUCH_SIZE, height: COMPOSER_TOOLBAR_TOUCH_SIZE, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }, sendFace: { width: COMPOSER_SEND_FACE_SIZE, height: COMPOSER_SEND_FACE_SIZE, borderRadius: COMPOSER_SEND_FACE_SIZE / 2, alignItems: 'center', justifyContent: 'center' }, steer: { minHeight: COMPOSER_TOOLBAR_TOUCH_SIZE, flexShrink: 0, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 }, steerCompact: { width: COMPOSER_TOOLBAR_TOUCH_SIZE, paddingHorizontal: 0 },
  uploadCompact: { height: 44, width: 230 },
  uploadIdentityCompact: { height: 44 },
  fileIconCompact: { width: 34, minWidth: 34, height: 34 },
  uploadRailCompact: { minHeight: 44, maxHeight: 44 },
  uploadRail: { flexGrow: 0, minHeight: 64, maxHeight: 64 }, uploads: { flexDirection: 'row', gap: 7, paddingRight: 2 }, upload: { width: 216, height: 64, flexShrink: 0, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, paddingLeft: 7, flexDirection: 'row', alignItems: 'center' }, uploadIdentity: { minWidth: 0, flex: 1, height: 62, flexDirection: 'row', alignItems: 'center', gap: 8 }, fileIconWell: { width: 48, height: 48, minWidth: 48, flexShrink: 0, borderRadius: radius.md, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }, uploadText: { minWidth: 0, flex: 1, gap: 2 }, uploadName: { fontSize: 12, fontWeight: '700' }, uploadMeta: { fontSize: 10.5 }, uploadActionSpacer: { width: 44, height: 44, flexShrink: 0 }, uploadBusy: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: '#00000066' }, uploadError: { position: 'absolute', right: 3, bottom: 3, width: 19, height: 19, borderRadius: radius.round, backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center' },
  previewImage: { flex: 1 },
  targetPickerSafe: { flex: 1 },
  targetPickerGrabber: { width: 38, height: 5, marginTop: 8, marginBottom: 3, borderRadius: radius.round, backgroundColor: '#8e8e9380', alignSelf: 'center' },
  targetPickerPanel: { flex: 1, width: '100%', alignSelf: 'center' }, targetPickerPanelTablet: { maxWidth: 760 },
  targetPickerHeader: { minHeight: 70, paddingLeft: 16, paddingRight: 10, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 10 },
  targetPickerHeading: { minWidth: 0, flex: 1, gap: 3 }, targetPickerTitle: { fontSize: 18, fontWeight: '800' }, targetPickerSubtitle: { fontSize: 12.5 },
  targetSearch: { height: 46, marginHorizontal: 12, marginTop: 12, marginBottom: 8, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8 },
  targetSearchInput: { minWidth: 0, flex: 1, height: 44, paddingVertical: 0, fontSize: 15 },
  targetLimitWarning: { minHeight: 40, marginHorizontal: 12, marginBottom: 8, paddingVertical: 6 },
  targetList: { paddingHorizontal: 12, paddingBottom: 20, gap: 7 }, targetListEmpty: { flexGrow: 1 },
  targetRow: { minHeight: 66, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 9 }, targetRowTablet: { minHeight: 74, paddingHorizontal: 14 },
  targetBackend: { width: 40, height: 40, flexShrink: 0, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  targetIdentity: { minWidth: 0, flex: 1, gap: 3 }, targetTitle: { fontSize: 14, fontWeight: '700' }, targetMeta: { fontSize: 10.5 },
  targetStatus: { minHeight: 25, maxWidth: 104, borderRadius: radius.sm, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' }, targetStatusText: { fontSize: 10.5, fontWeight: '700' },
  targetEmpty: { flex: 1, minHeight: 200, alignItems: 'center', justifyContent: 'center', gap: 7, padding: 24 }, targetEmptyTitle: { fontSize: 17, fontWeight: '700' }, targetEmptyBody: { maxWidth: 300, fontSize: 12.5, lineHeight: 18, textAlign: 'center' },
  queue: { gap: spacing.sm }, queueLabel: { ...typography.caption, fontWeight: '600' },
  queueHeader: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingLeft: spacing.sm, borderRadius: radius.md },
  queueDisclosure: { flex: 1, flexDirection: 'row', minWidth: 0, minHeight: 44, alignItems: 'center', gap: spacing.xs },
  queueSummary: { flex: 1, minWidth: 0, gap: 2 },
  runNow: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'stretch' },
  runFace: { minHeight: 32, paddingVertical: spacing.xs, paddingHorizontal: spacing.md, alignItems: 'center', justifyContent: 'center', borderRadius: radius.round, borderWidth: 1 },
  runLabelSizer: { height: 0, overflow: 'hidden' },
  runLabelText: { ...typography.label, fontWeight: fontWeight.semibold },
  queueStatus: { minHeight: 44, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, paddingLeft: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.sm }, queueStatusText: { ...typography.caption, minWidth: 0, flex: 1, paddingVertical: spacing.sm },
  queueList: { gap: spacing.xs },
  queueLine: { flexDirection: 'row', alignItems: 'center' },
  queueMore: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  queueRow: { minHeight: 44, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, paddingHorizontal: spacing.xs, gap: spacing.xs }, queuePrompt: { flexGrow: 1, flexShrink: 1, flexBasis: 'auto', paddingHorizontal: spacing.xs, minWidth: 0, minHeight: 44, justifyContent: 'center', paddingVertical: spacing.sm }, queueText: { ...typography.label }, queueInput: { ...typography.label, width: '100%', minHeight: 52, paddingVertical: spacing.sm }, queueActions: { minHeight: 44, width: '100%', flexDirection: 'row', alignItems: 'center' },
  queueEditActions: { minHeight: 50, width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 },
  queueEditButton: { minWidth: 82, height: 44, borderRadius: radius.md, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 }, queueEditButtonText: { fontSize: 12, fontWeight: '800' },
})
