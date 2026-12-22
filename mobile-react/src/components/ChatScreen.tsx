import { memo, useCallback, useEffect, useReducer, useRef, useState, type Ref } from 'react'
import { AppState, Keyboard, Platform, ScrollView, StyleSheet, View } from 'react-native'
import { KeyboardAvoidingView, KeyboardController, useGenericKeyboardHandler } from 'react-native-keyboard-controller'
import { runOnJS } from 'react-native-reanimated'
import { ChatKeyboardCoverageObserver, hasChatKeyboardCoverage, hasMeasuredChatKeyboardInset, MeasuredChatKeyboardLayout, type ChatKeyboardGeometry } from '../../modules/agentsdock-layout-geometry/src'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { initialIOSKeyboardLifecycle, iosChatKeyboardLayout, IOS_KEYBOARD_HIDE_FALLBACK_MS, reduceIOSKeyboardLifecycle } from '../lib/keyboard-lifecycle'
import { usePalette } from '../theme'
import { ChatHeader } from './ChatHeader'
import type { WorkspaceHeaderActions } from './ChatWorkspaceHeader'
import { ClaudeInteractionShelf } from './ClaudeInteractionShelf'
import { GeminiInteractionShelf } from './GeminiInteractionShelf'
import { ClaudeRuntimeProvider } from './ClaudeRuntimeContext'
import { CodexInteractionShelf } from './CodexInteractionShelf'
import { CodexRuntimeProvider } from './CodexRuntimeContext'
import { Composer } from './Composer'
import { Timeline, type TimelineHandle } from './Timeline'
import { WorkspaceTranscriptSwipe } from './WorkspaceTranscriptSwipe'
import { RuntimeHealthNotice } from './RuntimeHealth'
import { useAppStore } from '../store/useAppStore'
import { trackEvent } from '../lib/analytics'
import { dismissAppKeyboard } from '../lib/app-keyboard'
import { isWelcomeSession } from '../lib/welcome-session'
import { sideChatSupported } from '../lib/side-chat'
import { useFileViewer } from './file-viewer/FileViewerContext'
import { SideChatSheet } from './SideChatSheet'
import { useSideChatRail } from './WorkspaceSideChatRail'
import { sideChatPaneSize } from '../lib/side-chat-layout'
import { composerViewportLimits } from '../lib/composer-input-size'
import { COMPOSER_SHELL_PADDING, isCompactComposerToolbar } from '../lib/composer-toolbar-layout'

// Native body layout also changes while dragging the keyboard. Only timeline props
// or its own subscriptions should render the transcript during those frames.
const ChatTimeline = memo(Timeline)

export function ChatScreen({ sessionId, composerRef, timelineRef, workspaceSheetOpen, workspace, onOpenChatWorkspaces, compact, contentWidth, viewportHeight, viewportTop = 0, bottomSafeArea, sidebarVisible, onToggleSidebar, inlineInspectorAvailable, onBack, onOptions, onSearch, onToggleInspector, onReview, onSetupServer, onOpenMcp }: { sessionId: string; composerRef?: Ref<{ focus: () => void }>; timelineRef?: Ref<TimelineHandle>; workspaceSheetOpen?: boolean; workspace?: WorkspaceHeaderActions; onOpenChatWorkspaces?: () => void; compact: boolean; contentWidth?: number; viewportHeight?: number; viewportTop?: number; bottomSafeArea?: number; sidebarVisible?: boolean; onToggleSidebar?: () => void; inlineInspectorAvailable: boolean; onBack: () => void; onOptions: () => void; onSearch: () => void; onToggleInspector: () => void; onReview: (runId: string) => void; onSetupServer: () => void; onOpenMcp: () => void }) {
  const colors = usePalette()
  const insets = useSafeAreaInsets()
  const { openWorkspace } = useFileViewer()
  const welcome = isWelcomeSession(sessionId)
  const [scrollRequest, setScrollRequest] = useState(0)
  const holdTimelinePosition = useRef(false)
  const inspectCodexControls = useCallback(() => { holdTimelinePosition.current = true }, [])
  const beginSend = useCallback(() => { holdTimelinePosition.current = false }, [])
  const [nonIOSKeyboardVisible, setNonIOSKeyboardVisible] = useState(() => Platform.OS !== 'ios' && KeyboardController.isVisible())
  const [iosLifecycle, dispatchIOSKeyboard] = useReducer(reduceIOSKeyboardLifecycle, AppState.currentState === 'active', initialIOSKeyboardLifecycle)
  const [measuredKeyboard] = useState(hasMeasuredChatKeyboardInset)
  const [keyboardCoverage, setKeyboardCoverage] = useState<boolean | null>(() => hasChatKeyboardCoverage() ? false : null)
  const readLegacyCoverage = useCallback((geometry: ChatKeyboardGeometry) => setKeyboardCoverage(geometry.covered), [])
  const iosKeyboard = iosChatKeyboardLayout(iosLifecycle, keyboardCoverage)
  const keyboardVisible = Platform.OS === 'ios' ? iosKeyboard.visible : nonIOSKeyboardVisible
  // During interactive iOS dismissal, `visible` clears at willHide while the
  // keyboard-avoidance frame remains active until didHide. Keep the composer
  // in its constrained layout for that full interval so its rails cannot grow
  // into the still keyboard-reduced viewport and hide the toolbar.
  const composerKeyboardConstrained = Platform.OS === 'ios' ? iosKeyboard.avoidanceEnabled : keyboardVisible
  const [keyboardSettleRequest, setKeyboardSettleRequest] = useState(0)
  const [bodySize, setBodySize] = useState<{ width: number; height: number } | null>(null)
  const [headerHeight, setHeaderHeight] = useState(0)
  const [shelfHeight, setShelfHeight] = useState(0)
  const bodyHeight = bodySize == null ? undefined : Math.min(bodySize.height,
    viewportHeight == null ? bodySize.height : Math.max(0, viewportHeight - headerHeight))
  const safeBottom = bottomSafeArea ?? insets.bottom
  const dockBottom = Platform.OS === 'ios'
    ? iosKeyboard.avoidanceEnabled ? 0 : safeBottom
    : keyboardVisible ? 0 : safeBottom
  const composerBodyHeight = bodyHeight == null ? undefined : Math.max(0, bodyHeight - shelfHeight - dockBottom)
  const backend = useAppStore(state => state.sessions.find(value => value.id === sessionId)?.backend)
  const health = useAppStore(state => state.health)
  const activeProfileId = useAppStore(state => state.activeProfileId)
  const profileGeneration = useAppStore(state => state.profileGeneration)
  const sideChatScope = `${activeProfileId ?? ''}:${profileGeneration}:${sessionId}`
  const rail = useSideChatRail()
  const paneSize = rail?.inlinePaneAvailable && rail.open && contentWidth != null
    ? sideChatPaneSize(contentWidth, rail.preferredWidth)
    : null
  const mainWidth = contentWidth == null ? undefined : contentWidth - (paneSize?.width ?? 0)
  const supportsSideChat = !welcome && sideChatSupported(health, backend)
  const openFromComposer = rail?.showComposerButton && supportsSideChat ? rail.toggle : undefined
  const completeIOSKeyboardControllerHide = useCallback(() => {
    if (Platform.OS !== 'ios') return
    dispatchIOSKeyboard({ type: 'keyboard-did-hide' })
    setKeyboardSettleRequest(value => value + 1)
  }, [])
  useGenericKeyboardHandler({
    onEnd: event => {
      'worklet'
      if (!measuredKeyboard && event.height <= 0) runOnJS(completeIOSKeyboardControllerHide)()
    },
  }, [completeIOSKeyboardControllerHide, measuredKeyboard])
  useEffect(() => {
    let hideFallbackTimer: ReturnType<typeof setTimeout> | null = null
    const cancelHideFallback = () => {
      if (hideFallbackTimer != null) clearTimeout(hideFallbackTimer)
      hideFallbackTimer = null
    }
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => {
      if (Platform.OS === 'ios') {
        cancelHideFallback()
        dispatchIOSKeyboard({ type: 'keyboard-will-show' })
      } else {
        setNonIOSKeyboardVisible(true)
        setKeyboardSettleRequest(value => value + 1)
      }
    })
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => {
      if (Platform.OS === 'ios') {
        dispatchIOSKeyboard({ type: 'keyboard-will-hide' })
      } else {
        setNonIOSKeyboardVisible(false)
        setKeyboardSettleRequest(value => value + 1)
      }
      if (Platform.OS === 'ios') {
        cancelHideFallback()
        hideFallbackTimer = setTimeout(() => {
          hideFallbackTimer = null
          dispatchIOSKeyboard({ type: 'keyboard-hide-timeout' })
          setKeyboardSettleRequest(value => value + 1)
        }, IOS_KEYBOARD_HIDE_FALLBACK_MS)
      }
    })
    const didShow = Platform.OS === 'ios' ? Keyboard.addListener('keyboardDidShow', () => {
      cancelHideFallback()
      dispatchIOSKeyboard({ type: 'keyboard-did-show' })
      setKeyboardSettleRequest(value => value + 1)
    }) : null
    const didHide = Platform.OS === 'ios' ? Keyboard.addListener('keyboardDidHide', () => {
      cancelHideFallback()
      dispatchIOSKeyboard({ type: 'keyboard-did-hide' })
      setKeyboardSettleRequest(value => value + 1)
    }) : null
    const appState = AppState.addEventListener('change', state => {
      // iOS can skip its keyboard hide notification while backgrounding. The
      // persistent app shell and native app delegate both end editing whenever
      // the scene resigns active, so revoke avoidance geometry on that exact
      // transition instead of waiting for a hide completion that may not come.
      if (Platform.OS === 'ios') {
        if (state !== 'active') {
          cancelHideFallback()
          if (measuredKeyboard) setKeyboardCoverage(false)
        }
        if (state === 'active' || state === 'inactive' || state === 'background') {
          dispatchIOSKeyboard({ type: 'app-state', status: state })
        }
        if (state === 'active') setKeyboardSettleRequest(value => value + 1)
      } else if (state !== 'active') setNonIOSKeyboardVisible(false)
    })
    return () => {
      cancelHideFallback()
      show.remove()
      hide.remove()
      didShow?.remove()
      didHide?.remove()
      appState.remove()
    }
  }, [measuredKeyboard])
  const main = (
    <View style={styles.root}>
      <View onLayout={event => { const value = Math.ceil(event.nativeEvent.layout.height); setHeaderHeight(current => current === value ? current : value) }}>
      <ChatHeader workspace={workspace} onOpenChatWorkspaces={onOpenChatWorkspaces} onInspectCodexControls={inspectCodexControls} sessionId={sessionId} compact={compact} contentWidth={mainWidth} sidebarVisible={sidebarVisible} onToggleSidebar={onToggleSidebar} inlineInspectorAvailable={inlineInspectorAvailable} onBack={onBack} onOptions={onOptions} onSearch={onSearch} onFiles={() => { trackEvent('open_file_clicked'); dismissAppKeyboard(); openWorkspace(sessionId) }} onToggleInspector={onToggleInspector} onSetupServer={onSetupServer} />
      {!welcome && backend ? <RuntimeHealthNotice backend={backend} sessionId={sessionId} /> : null}
      </View>
      <View testID="chat-available-body" style={styles.body} onLayout={event => {
        const { width, height } = event.nativeEvent.layout
        const next = { width: Math.floor(width), height: Math.floor(height) }
        setBodySize(current => current?.width === next.width && current.height === next.height ? current : next)
      }}>
        <WorkspaceTranscriptSwipe index={workspace?.index ?? -1} count={workspace?.count ?? 0}
          onStep={workspace?.onStep} style={styles.timeline}>
          <ChatTimeline ref={timelineRef} panelLayout={`${sidebarVisible}:${Boolean(rail?.open)}:${paneSize != null}:${Boolean(workspaceSheetOpen)}`} panelCovered={Boolean(rail?.open && !paneSize)} holdPosition={holdTimelinePosition} sessionId={sessionId} scrollRequest={scrollRequest} keyboardVisible={keyboardVisible} keyboardSettleRequest={keyboardSettleRequest} bottomInset={0} onReview={onReview} />
        </WorkspaceTranscriptSwipe>
        <ScrollView testID="chat-interaction-shelves" automaticallyAdjustKeyboardInsets={false} contentInsetAdjustmentBehavior="never" style={{ flexGrow: 0, maxHeight: bodyHeight == null ? 160 : Math.max(44, Math.min(160, Math.floor(bodyHeight * 0.3))) }} keyboardShouldPersistTaps="handled" nestedScrollEnabled
          onLayout={event => { const value = Math.ceil(event.nativeEvent.layout.height); setShelfHeight(current => current === value ? current : value) }}>
        {!welcome ? <CodexInteractionShelf /> : null}
        {!welcome ? <ClaudeInteractionShelf /> : null}
        {!welcome ? <GeminiInteractionShelf sessionId={sessionId} /> : null}
        </ScrollView>
        <ScrollView
          testID="chat-composer-dock"
          automaticallyAdjustKeyboardInsets={false} automaticallyAdjustContentInsets={false} contentInsetAdjustmentBehavior="never"
          style={[styles.composerDock, { maxHeight: bodyHeight == null ? undefined : Math.max(0, bodyHeight - shelfHeight) }]}
          contentContainerStyle={{ paddingBottom: dockBottom }}
          // Very short resized windows cannot fit the minimum input and
          // touch toolbar together. Keep both reachable by scrolling.
          scrollEnabled={composerBodyHeight != null && composerBodyHeight < 124}
          keyboardShouldPersistTaps="handled" nestedScrollEnabled bounces={false}
        >
          <Composer composerRef={composerRef} inlineSideChat={paneSize != null} onInspectGoal={inspectCodexControls} onSendStart={beginSend} sessionId={sessionId} keyboardVisible={composerKeyboardConstrained} availableWidth={bodySize?.width ?? mainWidth} availableHeight={composerBodyHeight} viewportHeight={viewportHeight} onSent={() => setScrollRequest(value => value + 1)} onOpenMcp={onOpenMcp} onSideChat={openFromComposer} />
        </ScrollView>
      </View>
    </View>
  )
  const columns = (
    <View style={styles.workspace}>
      {main}
      {/* Keep the open draft through transient health or validation loss. */}
      {!welcome && rail?.open ? <SideChatSheet key={sideChatScope} sessionId={sessionId} onClose={rail.close}
        pane={paneSize && mainWidth != null ? {
          ...paneSize,
          bottomInset: dockBottom,
          compactToolbar: isCompactComposerToolbar((bodySize?.width ?? mainWidth) - 2 * COMPOSER_SHELL_PADDING),
          inputMaxHeight: composerViewportLimits(paneSize.width, viewportHeight ?? bodyHeight ?? 0, composerKeyboardConstrained, composerBodyHeight).inputMaxHeight,
          onWidthChange: rail.setPreferredWidth,
        } : undefined} /> : null}
    </View>
  )
  const content = (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      {measuredKeyboard ? (
        <MeasuredChatKeyboardLayout active={iosLifecycle.appActive} onCoveredChange={setKeyboardCoverage}>
          {columns}
        </MeasuredChatKeyboardLayout>
      ) : (
        <>
          {/* Keep the workspace flexible when a delivery error arrives as the
              keyboard closes. Height mode can retain the old frame and push
              Send below Android's navigation bar. Use the measured top of the
              workspace including banners, even on the first keyboard frame. */}
          <KeyboardAvoidingView
            style={styles.body}
            behavior={Platform.OS === 'ios' || Platform.OS === 'android' ? 'padding' : undefined}
            enabled={Platform.OS !== 'ios' || iosKeyboard.avoidanceEnabled}
            keyboardVerticalOffset={insets.top + viewportTop}
          >
            {columns}
          </KeyboardAvoidingView>
          <ChatKeyboardCoverageObserver onChange={readLegacyCoverage} />
        </>
      )}
    </View>
  )
  if (welcome) return content
  return <CodexRuntimeProvider sessionId={sessionId}><ClaudeRuntimeProvider sessionId={sessionId}>{content}</ClaudeRuntimeProvider></CodexRuntimeProvider>
}
const styles = StyleSheet.create({
  workspace: { flex: 1, flexDirection: 'row', minWidth: 0 },
  root: { flex: 1, minWidth: 0 },
  body: { flex: 1, minHeight: 0 },
  timeline: { flex: 1, minHeight: 0, overflow: 'hidden' },
  composerDock: { flexGrow: 0, flexShrink: 0 },
})
