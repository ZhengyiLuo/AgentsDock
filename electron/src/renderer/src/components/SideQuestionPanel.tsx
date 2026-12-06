import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowDown, ArrowUp, Eraser, Info, Square } from 'lucide-react'
import { t } from '@shared/i18n'
import { sideChatMultipleAvailable, sideChatSyncAvailable, sideChatRuntimeSettingsAvailable, sideQuestionLimit, sideQuestionsAvailable, type SideQuestionScope } from '@shared/side-questions'
import type { Session } from '@shared/types'
import { useLocale } from '../lib/i18n'
import { SideChatController } from '../lib/side-chat'
import { useAppStore } from '../store/app-store'
import { SideChatResponse } from './SideChatResponse'
import { SideChatRuntimeMenu } from './SideChatRuntimeMenu'
import './SideQuestionPanel.css'

export function SideQuestionPanel({ session, scope, controller, active = true, focusVersion = 0, autoFocus = true, onFocusHandled }: {
  session: Session; scope: SideQuestionScope; controller: SideChatController; active?: boolean; focusVersion?: number; autoFocus?: boolean; onFocusHandled?: () => void
}) {
  useLocale()
  const subscribe = useCallback((listener: () => void) => controller.subscribe(scope, session.id, listener), [controller, scope.profileId, scope.profileGeneration, scope.serverIdentity, session.id])
  const getSnapshot = useCallback(() => controller.snapshot(scope, session.id), [controller, scope.profileId, scope.profileGeneration, scope.serverIdentity, session.id])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  const health = useAppStore(state => state.health)
  const connected = useAppStore(state => state.connected)
  const switchingProfileId = useAppStore(state => state.switchingProfileId)
  const textarea = useRef<HTMLTextAreaElement | null>(null)
  const history = useRef<HTMLDivElement | null>(null)
  const stickToBottom = useRef(true)
  const restoringScroll = useRef(false)
  const [showLatest, setShowLatest] = useState(false)
  const inputId = useId()
  const supported = !window.agentsDock.sharedChat && Boolean(window.agentsDock.sideQuestions) && sideQuestionsAvailable(health, session.backend)
  const online = supported && connected && !switchingProfileId && Boolean(scope.profileId)
  const sync = sideChatSyncAvailable(health)
  const multiple = sideChatMultipleAvailable(health)
  const runtimeSettingsAvailable = sideChatRuntimeSettingsAvailable(health, session.backend)
  const sideModel = snapshot.runtimeSettings?.model ?? snapshot.model ?? (snapshot.exchanges.length ? undefined : session.model ?? undefined)
  const sideEffort = snapshot.runtimeSettings?.effort ?? snapshot.effort ?? (snapshot.exchanges.length ? undefined : session.effort ?? undefined)
  const ready = online && (!sync || snapshot.revision !== undefined)
  useEffect(() => {
    if (!active || !online) return
    return controller.connect(scope, session)
  }, [active, online, sync, multiple, controller, scope.profileId, scope.profileGeneration, scope.serverIdentity, session.id])
  const limit = sideQuestionLimit(health)
  const length = Array.from(snapshot.draft.trim()).length
  useEffect(() => {
    if (!active || !ready || (!autoFocus && !focusVersion)) return
    textarea.current?.focus({ preventScroll: true })
    if (!autoFocus) textarea.current?.closest('.side-chat-composer')?.scrollIntoView({ block: 'nearest' })
    onFocusHandled?.()
  }, [active, focusVersion, session.id, scope.profileId, scope.profileGeneration, ready, autoFocus, onFocusHandled])
  useLayoutEffect(() => {
    const element = history.current
    if (!element || !active) return
    const saved = controller.historyScroll(scope, session.id)
    stickToBottom.current = saved?.atBottom ?? true
    restoringScroll.current = true
    const restore = () => { element.scrollTop = stickToBottom.current ? element.scrollHeight : saved?.scrollTop ?? 0 }
    restore()
    setShowLatest(!stickToBottom.current)
    // The popup's available height is measured after its children first mount.
    const frame = requestAnimationFrame(() => {
      restore()
      restoringScroll.current = false
    })
    return () => { cancelAnimationFrame(frame); restoringScroll.current = false }
  }, [active, controller, scope.profileId, scope.profileGeneration, scope.serverIdentity, session.id, snapshot.sideChatId])
  useLayoutEffect(() => {
    const element = history.current
    if (!element || !active) return
    const followLatest = () => {
      if (stickToBottom.current) element.scrollTop = element.scrollHeight
    }
    followLatest()
    const observer = new ResizeObserver(followLatest)
    observer.observe(element)
    for (const exchange of element.children) observer.observe(exchange)
    return () => observer.disconnect()
  }, [active, snapshot.exchanges])
  const jumpToLatest = () => {
    stickToBottom.current = true
    setShowLatest(false)
    if (history.current) history.current.scrollTop = history.current.scrollHeight
    controller.saveHistoryScroll(scope, session.id, snapshot.sideChatId, {
      scrollTop: history.current?.scrollTop ?? 0, atBottom: true
    })
  }
  const send = () => {
    if (!ready || !length || length > limit || snapshot.pending) return
    jumpToLatest()
    void controller.send(scope, session)
  }

  return <section className="side-chat" aria-label={t('sideChat.title')} data-session-id={session.id}>
    <details className="side-chat-context">
      <summary aria-label={t('sideChat.contextInfo')}><span>{t('sideChat.about', { title: session.title })}</span><Info size={13} /></summary>
      <p>{t('sideQuestion.context')}{snapshot.contextNote && <><br />{snapshot.contextNote}</>}</p>
    </details>
    <div className="side-chat-history" hidden={!snapshot.exchanges.length} ref={history} role="log" aria-label={t('sideChat.messages')} aria-live="polite"
      onScroll={event => {
        if (restoringScroll.current || !active) return
        const element = event.currentTarget
        stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48
        setShowLatest(!stickToBottom.current)
        controller.saveHistoryScroll(scope, session.id, snapshot.sideChatId, {
          scrollTop: element.scrollTop, atBottom: stickToBottom.current
        })
      }}>
      {snapshot.exchanges.map(exchange => <div className="side-chat-exchange" key={exchange.id}>
        <div className="side-chat-user">{exchange.question}</div>
        <SideChatResponse exchange={exchange} />
        {exchange.state === 'cancelled' && <p className="side-chat-status">{t('sideChat.cancelled')}</p>}
        {exchange.state === 'error' && <p className="side-chat-error" role="alert">{sideQuestionError(exchange.error)}</p>}
      </div>)}
    </div>
    <div className="side-chat-bottom">
      {showLatest && <button type="button" className="icon-button side-chat-jump" aria-label={t('timeline.ui.jumpToLatest')}
        title={t('timeline.ui.jumpToLatest')} onClick={jumpToLatest}><ArrowDown size={14} /></button>}
      {!supported && <p className="side-chat-note" role="status">{t('sideQuestion.unsupported')}</p>}
      {supported && !online && <p className="side-chat-note" role="status">{t('sideQuestion.connect')}</p>}
      {online && snapshot.loading && <p className="side-chat-note" role="status">{t('sideChat.syncing')}</p>}
      {online && snapshot.error === 'side_chat_sync_failed' && <button type="button" className="quiet-button"
        onClick={() => { void controller.refresh(scope, session.id) }}>{t('timeline.ui.retry')}</button>}
      {snapshot.historyOmitted && <p className="side-chat-note">{t('sideChat.historyOmitted')}</p>}
      {snapshot.error && <p className="side-chat-error" role="alert">{sideQuestionError(snapshot.error)}</p>}
      {length > limit && <p className="side-chat-error" role="status">{t('sideQuestion.limit', { count: length, limit })}</p>}
      {supported && <form className={`side-chat-composer${runtimeSettingsAvailable ? ' side-chat-composer-with-runtime' : ''}`} onSubmit={event => { event.preventDefault(); send() }}>
        <label className="visually-hidden" htmlFor={inputId}>{t('sideChat.message')}</label>
        <textarea id={inputId} ref={textarea} value={snapshot.draft} rows={1} disabled={!ready}
          placeholder={t('sideChat.placeholder')} onChange={event => controller.setDraft(scope, session.id, event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault(); send()
            }
          }} />
        <div className="side-chat-composer-actions">
          {runtimeSettingsAvailable && <SideChatRuntimeMenu session={session} model={sideModel} effort={sideEffort}
            onChange={settings => controller.setRuntimeSettings(scope, session, settings)} />}
          <button type="button" className="side-chat-clear" aria-label={t('sideChat.clear')}
            title={t('sideChat.clearDescription')} disabled={sync && !ready}
            onClick={() => controller.clear(scope, session.id)}>
            <Eraser size={14} /><span>{t('sideChat.clearLabel')}</span>
          </button>
          {snapshot.pending
            ? <button type="button" className="side-chat-send" aria-label={t('sideChat.cancel')} title={t('sideChat.cancel')}
              onClick={() => { void controller.cancel(scope, session.id, true) }}><Square size={12} fill="currentColor" /></button>
            : <button type="submit" className="side-chat-send" aria-label={t('sideChat.send')} title={t('sideChat.send')}
              disabled={!ready || !length || length > limit}><ArrowUp size={16} /></button>}
        </div>
      </form>}
    </div>
  </section>
}

export function sideQuestionError(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause)
  if (/side_chat_sync_failed/.test(message)) return t('sideChat.syncFailed')
  if (/side_question_interrupted/.test(message)) return t('sideQuestion.interrupted')
  if (/side_question_history_unsupported/.test(message)) return t('sideChat.historyUnsupported')
  if (/side_question_cancel_failed/.test(message)) return t('sideQuestion.cancelFailed')
  if (/side_question_unsupported|side_question_http_(?:404|405|501)/.test(message)) return t('sideQuestion.unsupported')
  if (/side_question_http_(?:401|403)/.test(message)) return t('sideQuestion.unauthorized')
  if (/side_question_http_409/.test(message)) return t('sideQuestion.unavailableContext')
  if (/side_question_http_410/.test(message)) return t('sideQuestion.ended')
  if (/side_question_http_429/.test(message)) return t('sideQuestion.busy')
  if (/side_question_http_503/.test(message)) return t('sideQuestion.providerUnavailable')
  if (/side_question_http_504|side_question_timeout|timeout|timed out/i.test(message)) return t('sideQuestion.timeout')
  return t('sideQuestion.failed')
}
