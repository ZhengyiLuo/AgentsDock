import * as Popover from '@radix-ui/react-popover'
import { LoaderCircle, MessageCircleQuestion, Plus, Trash2, X } from 'lucide-react'
import { useCallback, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { t } from '@shared/i18n'
import { sideChatDeleteAvailable, sideChatMultipleAvailable, type SideQuestionScope } from '@shared/side-questions'
import type { Session } from '@shared/types'
import { useLocale } from '../lib/i18n'
import { SideChatController } from '../lib/side-chat'
import { useTransientClose } from '../lib/transient-close'
import { useSideChatSize } from '../lib/side-chat-size'
import { useAppStore } from '../store/app-store'
import { SideQuestionPanel } from './SideQuestionPanel'

export function SideChatPopover({ session, scope, controller, open, focusVersion, onOpenChange }: {
  session: Session; scope: SideQuestionScope; controller: SideChatController
  open: boolean; focusVersion: number; onOpenChange: (open: boolean) => void
}) {
  useLocale()
  const titleId = useId()
  const content = useRef<HTMLDivElement>(null)
  const health = useAppStore(state => state.health)
  const { size, resizeHandle } = useSideChatSize(open)
  useTransientClose(open, () => onOpenChange(false))
  if (window.agentsDock.sharedChat || !['codex', 'claude'].includes(session.backend)) return null
  return <div className="side-chat-anchor">
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button type="button" className={`icon-button side-chat-trigger${open ? ' active' : ''}`}
          aria-label={t('sideChat.title')} title={t('sideChat.title')}><MessageCircleQuestion size={18} /></button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content ref={content} className={`side-chat-popover${size ? " resized" : ""}`} side="top" align="end" sideOffset={8} collisionPadding={12}
          style={size ? { width: size.width, height: size.height } : undefined}
          aria-labelledby={titleId} onOpenAutoFocus={event => {
            const input = content.current?.querySelector<HTMLTextAreaElement>('textarea')
            if (input && !input.disabled) { event.preventDefault(); input.focus({ preventScroll: true }) }
          }}>
          <button type="button" className="side-chat-resize" aria-label={t('sideChat.resize')} title={t('sideChat.resize')} {...resizeHandle} />
          <header className="side-chat-heading">
            <h3 id={titleId}><MessageCircleQuestion size={16} />{t('sideChat.title')}</h3>
            <Popover.Close asChild><button type="button" className="icon-button" aria-label={t('sideChat.close')} title={t('sideChat.close')}><X size={16} /></button></Popover.Close>
          </header>
          {sideChatMultipleAvailable(health) && <SideChatTabs session={session} scope={scope} controller={controller} />}
          <SideQuestionPanel session={session} scope={scope} controller={controller} focusVersion={focusVersion} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  </div>
}

function SideChatTabs({ session, scope, controller }: { session: Session; scope: SideQuestionScope; controller: SideChatController }) {
  const subscribe = useCallback((listener: () => void) => controller.subscribe(scope, session.id, listener), [controller, scope.profileId, scope.profileGeneration, scope.serverIdentity, session.id])
  const getSnapshot = useCallback(() => controller.tabs(scope, session.id), [controller, scope.profileId, scope.profileGeneration, scope.serverIdentity, session.id])
  const tabs = useSyncExternalStore(subscribe, getSnapshot)
  const tabList = useRef<HTMLDivElement>(null)
  const deleteButton = useRef<HTMLButtonElement>(null)
  const deleteNoticeId = useId()
  const online = useAppStore(state => state.connected && !state.switchingProfileId)
  const canDelete = useAppStore(state => sideChatDeleteAvailable(state.health))
  const deletesCodexThread = useAppStore(state => state.health?.capabilities?.side_questions?.delete_codex_thread === true)
  const supportsDeleteScope = useAppStore(state => state.health?.capabilities?.side_questions?.delete_scope === true)
  const [includeProvider, setIncludeProvider] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const selectedIndex = tabs.chats.findIndex(chat => chat.sideChatId === tabs.selectedId)
  const selectedName = t('sideChat.numbered', { number: selectedIndex + 1 })
  const selectingDelete = deleteTarget !== null && deleteTarget === tabs.selectedId
  const selected = tabs.chats[selectedIndex]
  const running = Boolean(selected?.pending)
  const offersProvider = supportsDeleteScope && deletesCodexThread && (selected?.hasCodexForks === true || (running && session.backend === 'codex'))
  let confirmation = t(running ? 'sideChat.confirmDeleteRunning' : 'sideChat.confirmDelete', { name: selectedName })
  if (supportsDeleteScope) {
    const label = offersProvider && includeProvider
      ? (running ? 'sideChat.deleteCodexRunning' : 'sideChat.deleteCodex')
      : (running ? 'sideChat.removeLocalRunning' : 'sideChat.removeLocal')
    confirmation = t(label, { name: selectedName })
  } else if (session.backend === 'codex') {
    const label = deletesCodexThread
      ? (running ? 'sideChat.deleteCodexRunning' : 'sideChat.deleteCodex')
      : (running ? 'sideChat.deleteDockOnlyRunning' : 'sideChat.deleteDockOnly')
    confirmation = t(label, { name: selectedName })
  }

  useLayoutEffect(() => { setDeleteTarget(null) }, [tabs.selectedId, scope.profileGeneration, session.id])
  async function deleteSelected() {
    if (!deleteTarget || deleting === deleteTarget) return
    const target = deleteTarget
    const mode = supportsDeleteScope ? (offersProvider && includeProvider ? 'provider' : 'local') : undefined
    setDeleting(target)
    try {
      if (await controller.remove(scope, session.id, target, mode)) {
        setDeleteTarget(current => current === target ? null : current)
        if (document.activeElement === document.body) tabList.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus()
      }
    } finally {
      setDeleting(current => current === target ? null : current)
    }
  }
  useLayoutEffect(() => {
    const list = tabList.current
    const selected = list?.querySelector<HTMLElement>('.side-chat-tab-group.selected')
    if (!list || !selected) return
    if (selected.offsetLeft < list.scrollLeft) list.scrollLeft = selected.offsetLeft
    else if (selected.offsetLeft + selected.offsetWidth > list.scrollLeft + list.clientWidth) list.scrollLeft = selected.offsetLeft + selected.offsetWidth - list.clientWidth
  }, [tabs.selectedId])
  return <>
    <div className="side-chat-tabs-row">
      <div ref={tabList} className="side-chat-tabs" role="tablist" aria-label={t('sideChat.conversations')} onKeyDown={event => {
        if ((event.target as HTMLElement).getAttribute('role') !== 'tab') return
        const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        if (!direction && event.key !== 'Home' && event.key !== 'End') return
        event.preventDefault()
        const index = tabs.chats.findIndex(chat => chat.sideChatId === tabs.selectedId)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.chats.length - 1 : (index + direction + tabs.chats.length) % tabs.chats.length
        controller.select(scope, session.id, tabs.chats[next].sideChatId)
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
      }}>
        {tabs.chats.map((chat, index) => <div key={chat.sideChatId} role="presentation"
          className={`side-chat-tab-group${chat.sideChatId === tabs.selectedId ? ' selected' : ''}`}>
          <button type="button" role="tab"
            className="side-chat-tab" aria-selected={chat.sideChatId === tabs.selectedId} tabIndex={chat.sideChatId === tabs.selectedId ? 0 : -1}
            aria-label={t('sideChat.numbered', { number: index + 1 })}
            title={chat.exchanges[0]?.question ?? t('sideChat.numbered', { number: index + 1 })}
            onClick={() => controller.select(scope, session.id, chat.sideChatId)}>
            <span>{t('sideChat.numbered', { number: index + 1 })}</span>
            {chat.pending && <span role="status" aria-label={t('sideChat.running')}><LoaderCircle size={12} className="side-chat-tab-running" /></span>}
          </button>
          {chat.sideChatId === tabs.selectedId && <button ref={deleteButton} type="button" className="side-chat-tab-delete"
            aria-label={t('sideChat.deleteNamed', { name: selectedName })} title={t('sideChat.deleteNamed', { name: selectedName })}
            aria-expanded={selectingDelete} aria-controls={selectingDelete ? deleteNoticeId : undefined} disabled={chat.revision === undefined}
            onClick={() => { setIncludeProvider(false); setDeleteTarget(selectingDelete ? null : chat.sideChatId) }}><Trash2 size={13} /></button>}
        </div>)}
      </div>
      <button type="button" className="icon-button side-chat-new" aria-label={t('sideChat.new')} title={t('sideChat.new')}
        disabled={!online || tabs.creating || !tabs.chats.some(chat => chat.revision !== undefined)}
        onClick={() => { void controller.create(scope, session.id) }}><Plus size={16} /></button>
    </div>
    {selectingDelete && <div id={deleteNoticeId} className="side-chat-delete-confirm">
      {canDelete ? <>
        <div className="side-chat-delete-details"><span>{confirmation}</span>
          {offersProvider && <label><input type="checkbox" checked={includeProvider} disabled={deleting === deleteTarget}
            onChange={event => setIncludeProvider(event.target.checked)} />{t('deleteChat.includeProvider', { provider: 'Codex' })}</label>}
        </div>
        <button type="button" className="quiet-button" disabled={deleting === deleteTarget}
          onClick={() => { setDeleteTarget(null); deleteButton.current?.focus() }}>{t('editor.cancel')}</button>
        <button type="button" className="quiet-button side-chat-delete-action" disabled={!online || deleting === deleteTarget}
          onClick={() => { void deleteSelected() }}>{t(deleting === deleteTarget ? 'editor.deleting' : 'editor.delete')}</button>
      </> : <span role="status">{t('sideChat.deleteUnavailable')}</span>}
    </div>}
    {selectingDelete && (!offersProvider || includeProvider) && deleting !== deleteTarget && tabs.providerDeleteErrorId === deleteTarget && <div className="side-chat-tabs-error" role="alert">
      {t('sideChat.providerDeleteFailed')}
    </div>}
    {tabs.error && <div className="side-chat-tabs-error" role="alert"><span>{t(tabs.error === 'side_chat_delete_unconfirmed' ? 'sideChat.deleteScopeUnconfirmed' : 'sideChat.syncFailed')}</span>
      <button type="button" className="quiet-button" onClick={() => { void controller.refresh(scope, session.id) }}>{t('timeline.ui.retry')}</button></div>}
  </>
}
