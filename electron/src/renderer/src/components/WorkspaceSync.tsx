import { useEffect, useState } from 'react'
import type { WorkspaceDocument, WorkspaceSnapshot } from '@shared/workspace-layout'
import { useAppStore } from '../store/app-store'
import { captureWorkspaceScope, getWorkspacePreference, setWorkspacePreference } from '../lib/workspace-preferences'
import './WorkspaceSync.css'
const KEY = 'workspace-sync:v1'
function documentNow(): WorkspaceDocument {
  return { workspaces: useAppStore.getState().chatWorkspaces.map(w => ({
    id: w.id, title: w.title ?? null, paneCount: w.paneCount,
    panes: Object.fromEntries(['primary', 'secondary', 'tertiary', 'quaternary'].map(key => [key, w.panes[key as keyof typeof w.panes] ?? null])),
    threePaneLayout: w.threePaneLayout ?? 'split'
  })) }
}
const same = (a: WorkspaceDocument, b: WorkspaceDocument): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Shared definitions; focus, file tabs and proportions remain local. */
export function WorkspaceSync() {
  const hasWorkspaces = useAppStore(s => s.chatWorkspaces.length > 0)
  const initialized = useAppStore(s => s.initialized)
  const profileId = useAppStore(s => s.activeProfileId)
  const generation = useAppStore(s => s.profileGeneration)
  const identity = useAppStore(s => s.profiles.find(p => p.id === s.activeProfileId)?.serverIdentity)
  const switching = useAppStore(s => s.switchingProfileId)
  const [notice, setNotice] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [actions, setActions] = useState<{ resolve: (choice: 'local' | 'remote' | 'both') => void; retry: () => void } | null>(null)
  useEffect(() => {
    setNotice(null); setConflict(false)
    const scope = captureWorkspaceScope(useAppStore.getState())
    if (!initialized || switching || !scope?.serverIdentity || !window.agentsDock.workspaceLayouts) return
    let stopped = false, applying = false, ready = false
    let base: WorkspaceSnapshot | null = null, remoteConflict: WorkspaceSnapshot | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let chain = Promise.resolve()
    const enqueue = (operation: () => Promise<void>): void => {
      chain = chain.then(async () => { if (!stopped) await operation() }).catch(() => {
        if (!stopped) setNotice('Workspace sync paused. Your changes are saved on this device.')
      })
    }
    const remember = async (snapshot: WorkspaceSnapshot): Promise<void> => {
      base = snapshot
      await setWorkspacePreference(scope, KEY, snapshot)
    }
    const apply = (document: WorkspaceDocument): void => {
      applying = true; useAppStore.getState().applySharedWorkspaces(document); applying = false
    }
    const showConflict = (snapshot: WorkspaceSnapshot): void => {
      remoteConflict = snapshot; setConflict(true); setNotice('This workspace layout was also changed on another device.')
    }
    const accept = async (snapshot: WorkspaceSnapshot): Promise<void> => {
      if (stopped || base && snapshot.revision < base.revision) return
      const local = documentNow()
      if (same(local, snapshot.document)) { await remember(snapshot); remoteConflict = null; setConflict(false); setNotice(null); return }
      if (base && same(local, base.document) || !base && !local.workspaces.length) {
        apply(snapshot.document); await remember(snapshot); remoteConflict = null; setConflict(false); setNotice(null)
      } else if (base && same(snapshot.document, base.document) || !base && snapshot.revision === 0) {
        await remember(snapshot); await save()
      } else showConflict(snapshot)
    }
    const save = async (): Promise<void> => {
      if (stopped || !ready || !base || remoteConflict) return
      const document = documentNow()
      if (same(document, base.document)) return
      const result = await window.agentsDock.workspaceLayouts.save(scope, base.revision, document)
      if (stopped) return
      if (result.conflict) { await accept(result.snapshot); return }
      await remember(result.snapshot); setNotice(null)
      if (!same(documentNow(), result.snapshot.document)) enqueue(save)
    }
    const connect = async (): Promise<void> => {
      const snapshot = await window.agentsDock.workspaceLayouts.read(scope)
      if (stopped) return
      if (!snapshot) { setNotice('Update this server to sync workspace layouts. Your local workspaces are available.'); return }
      ready = true; await accept(snapshot)
      if (!stopped) await window.agentsDock.workspaceLayouts.watch(scope)
    }
    const offEvent = window.agentsDock.events.on('server:workspace-layout', event => {
      if (event.profileId === scope.profileId && event.profileGeneration === scope.profileGeneration && event.serverIdentity === scope.serverIdentity) enqueue(() => accept(event.snapshot))
    })
    let previous = JSON.stringify(documentNow())
    const offStore = useAppStore.subscribe(() => {
      const next = JSON.stringify(documentNow())
      if (next === previous) return
      previous = next
      if (stopped || applying) return
      clearTimeout(timer); timer = setTimeout(() => enqueue(save), 200)
    })
    const retry = (): void => enqueue(connect)
    setActions({ retry, resolve: choice => enqueue(async () => {
      const remote = remoteConflict
      if (!remote) return
      const local = documentNow()
      if (choice === 'remote') apply(remote.document)
      if (choice === 'both') {
        const combined = [...remote.document.workspaces]
        for (const workspace of local.workspaces) {
          const match = combined.find(w => w.id === workspace.id)
          if (match && same({ workspaces: [match] }, { workspaces: [workspace] })) continue
          combined.push(match ? { ...workspace, id: crypto.randomUUID(), title: `${workspace.title ?? 'Workspace'} (this device)` } : workspace)
        }
        apply({ workspaces: combined })
      }
      remoteConflict = null; setConflict(false); await remember(remote)
      setNotice(null); await save()
    }) })
    enqueue(async () => { base = await getWorkspacePreference<WorkspaceSnapshot | null>(scope, KEY, null); await connect() })
    window.addEventListener('online', retry)
    return () => {
      stopped = true; clearTimeout(timer); offStore(); offEvent(); window.removeEventListener('online', retry)
      void window.agentsDock.workspaceLayouts.unwatch(scope).catch(() => undefined)
    }
  }, [initialized, profileId, generation, identity, switching])
  if (!notice || !hasWorkspaces) return null
  return <div className="workspace-sync-notice" role="status">
    <span>{notice}</span>
    {conflict ? <>
      <button onClick={() => actions?.resolve('local')}>Keep this device</button>
      <button onClick={() => actions?.resolve('remote')}>Use synced layout</button>
      <button onClick={() => actions?.resolve('both')}>Keep both</button>
    </> : <button onClick={() => actions?.retry()}>Retry sync</button>}
  </div>
}
