import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AppState, Keyboard, type KeyboardEvent, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { MessageSquareText } from 'lucide-react-native'
import { LayoutGeometryObserver, type LayoutGeometrySnapshot } from '../../modules/agentsdock-layout-geometry/src'
import { t } from '../i18n'
import { dismissAppKeyboard } from '../lib/app-keyboard'
import { CHAT_COMPACT_WIDTH } from '../lib/chat-layout'
import { sideChatSupported } from '../lib/side-chat'
import { isWelcomeSession } from '../lib/welcome-session'
import { layoutGeometryForViewport, type LayoutRect } from '../lib/layout-geometry'
import { workspaceSideRailLayout } from '../lib/workspace-side-rail'
import { useAppStore } from '../store/useAppStore'
import { radius, usePalette } from '../theme'
import { Text } from './AppText'
import { createWorkspaceRailRegistry, WorkspaceChatActionsContext, workspaceRailSlots, WorkspaceListActionsContext, type WorkspaceRailSurface, WorkspaceRailSurfaceContext, WorkspacePaneLayoutContext, WorkspaceSideChatRailContext } from './WorkspaceSideChatRail'

export function WorkspaceSideChatRailHost({ children }: { children: ReactNode }) {
  const colors = usePalette()
  const { width, height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const [geometry, setGeometry] = useState<LayoutGeometrySnapshot | null>(null)
  const [surface, setSurface] = useState<WorkspaceRailSurface>('chat')
  const covered = surface !== 'chat'
  const [preferredWidth, setPreferredWidth] = useState<number | null>(null)
  const [openScope, setOpenScope] = useState<string | null>(null)
  const scope = useAppStore(state => state.selectedSessionId
    ? JSON.stringify([state.activeProfileId, state.profileGeneration, state.selectedSessionId]) : null)
  const visibleChat = useAppStore(state => state.initialized && !state.switchingProfileId && !state.workspaceAdopting
    && !isWelcomeSession(state.selectedSessionId) && state.sessions.some(session => session.id === state.selectedSessionId))
  const supported = useAppStore(state => sideChatSupported(state.health,
    state.sessions.find(session => session.id === state.selectedSessionId)?.backend))
  const frame = Platform.OS === 'ios' && !Platform.isPad
    ? workspaceSideRailLayout(width, height, insets, geometry) : null
  const hasRail = Boolean(frame)
  const [keyboard, setKeyboard] = useState<LayoutRect>()
  useEffect(() => {
    if (!hasRail) return
    const update = (metrics: KeyboardEvent['endCoordinates'] | undefined) => {
      setKeyboard(metrics && { x: metrics.screenX, y: metrics.screenY, width: metrics.width, height: metrics.height })
    }
    update(Keyboard.metrics())
    const change = Keyboard.addListener('keyboardWillChangeFrame', event => update(event.endCoordinates))
    const show = Keyboard.addListener('keyboardWillShow', event => update(event.endCoordinates))
    const hide = Keyboard.addListener('keyboardWillHide', () => update(undefined))
    const app = AppState.addEventListener('change', state => update(state === 'active' ? Keyboard.metrics() : undefined))
    return () => { change.remove(); show.remove(); hide.remove(); app.remove() }
  }, [hasRail, width, height])
  // Keep the open pane and both drafts mounted even if the keyboard covers the entire rail.
  const usable = frame && keyboard ? workspaceSideRailLayout(width, height, insets, geometry, keyboard) : frame
  const actions = surface === 'list' || visibleChat ? usable?.actions : null
  const registry = useMemo(createWorkspaceRailRegistry, [scope])
  const open = Boolean(scope && openScope === scope)
  const showSideChat = visibleChat && (supported || open)
  // The flat inner display has regular size classes in either orientation.
  // Its top sensor in portrait leaves no lateral safe area for a button rail.
  const snapshot = layoutGeometryForViewport(geometry, width, height)
  const regularPhone = Platform.OS === 'ios' && !Platform.isPad && snapshot?.available === true
    && snapshot.divisions.length === 0 && snapshot.horizontalSizeClass === 'regular' && snapshot.verticalSizeClass === 'regular'
  const resizable = (regularPhone || hasRail) && width - insets.left - insets.right >= CHAT_COMPACT_WIDTH
  const inlinePaneAvailable = resizable && showSideChat
  const button = showSideChat && !covered ? usable?.button : undefined
  const showComposerButton = visibleChat && supported && !covered && !open && !button
  const dismissOnOpen = !inlinePaneAvailable || (hasRail && !button)
  const eligibility = useRef({ scope, supported, visibleChat, covered, open, dismissOnOpen })
  eligibility.current = { scope, supported, visibleChat, covered, open, dismissOnOpen }
  useEffect(() => { setOpenScope(current => current === scope ? current : null) }, [scope])
  const toggle = useCallback(() => {
    const current = eligibility.current
    if (!scope || scope !== current.scope || !current.visibleChat || current.covered) return
    setOpenScope(previous => {
      if (previous === scope) return null
      return current.supported ? scope : previous
    })
    if (current.supported && !current.open && current.dismissOnOpen) requestAnimationFrame(dismissAppKeyboard)
  }, [scope])
  const close = useCallback(() => { setOpenScope(current => current === scope ? null : current) }, [scope])
  const paneLayout = useMemo(() => ({ resizable, sideChatOpen: inlinePaneAvailable && open, closeSideChat: close }),
    [resizable, inlinePaneAvailable, open, close])
  const value = useMemo(() => ({ inlinePaneAvailable, showComposerButton, open, toggle, close, preferredWidth, setPreferredWidth }),
    [inlinePaneAvailable, showComposerButton, open, toggle, close, preferredWidth])

  return <WorkspaceRailSurfaceContext.Provider value={setSurface}>
    <WorkspacePaneLayoutContext.Provider value={paneLayout}>
      <WorkspaceSideChatRailContext.Provider value={value}>
        <View style={styles.root}>
          <WorkspaceListActionsContext.Provider value={actions && surface === 'list' ? registry : null}>
            <WorkspaceChatActionsContext.Provider value={actions && surface !== 'list' ? registry : null}>{children}</WorkspaceChatActionsContext.Provider>
          </WorkspaceListActionsContext.Provider>
          {Platform.OS === 'ios' && !Platform.isPad ? <LayoutGeometryObserver testID="workspace-rail-geometry" onGeometryChange={setGeometry} /> : null}
          {actions && surface !== 'covered' ? <RailActions registry={registry} frame={actions} list={surface === 'list'} /> : null}
          {button ? <Pressable
            testID="workspace-side-chat-rail-button" accessibilityRole="button" accessibilityLabel={t('Side chat')}
            accessibilityState={{ expanded: open }} onPress={toggle}
            style={({ pressed }) => [styles.button, { left: button.x, top: button.y, width: button.width, height: button.height,
              backgroundColor: open ? colors.blue + '20' : colors.surface, borderColor: open ? colors.blue : colors.border,
              opacity: pressed ? 0.7 : 1 }]}>
            <MessageSquareText size={20} color={open ? colors.blue : colors.text} />
            <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.label, { color: open ? colors.blue : colors.text }]} localize>Side chat</Text>
          </Pressable> : null}
        </View>
      </WorkspaceSideChatRailContext.Provider>
    </WorkspacePaneLayoutContext.Provider>
  </WorkspaceRailSurfaceContext.Provider>
}

function RailActions({ registry, frame, list }: { list: boolean; registry: ReturnType<typeof createWorkspaceRailRegistry>; frame: LayoutRect }) {
  const items = useSyncExternalStore(registry.subscribe, registry.snapshot)
  return <View testID={list ? "workspace-list-actions-frame" : "workspace-chat-actions-frame"} collapsable={false} pointerEvents="box-none"
    style={{ position: 'absolute', overflow: 'hidden', left: frame.x, top: frame.y, width: frame.width, height: frame.height }}>
    <ScrollView testID={list ? "workspace-list-actions-rail" : "workspace-chat-actions-rail"} accessibilityLabel={t(list ? 'Chat list actions' : 'Chat actions')}
      keyboardShouldPersistTaps="always" keyboardDismissMode="none" contentInsetAdjustmentBehavior="never" scrollsToTop={false}
      showsVerticalScrollIndicator={false} alwaysBounceVertical={false} style={styles.railScroll} contentContainerStyle={styles.railContent}>
      {workspaceRailSlots.filter(slot => (slot === 'list') === list).map(slot => <Fragment key={slot}>{items[slot]}</Fragment>)}
    </ScrollView>
  </View>
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  railScroll: { flex: 1 },
  railContent: { alignItems: 'stretch', gap: 4 },
  button: { position: 'absolute', borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.sheet, alignItems: 'center', justifyContent: 'center', gap: 3, paddingHorizontal: 3 },
  label: { fontSize: 11, fontWeight: '600' },
})
