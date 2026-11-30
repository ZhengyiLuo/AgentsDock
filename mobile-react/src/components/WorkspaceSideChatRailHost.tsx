import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Platform, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { MessageSquareText } from 'lucide-react-native'
import { LayoutGeometryObserver, type LayoutGeometrySnapshot } from '../../modules/agentsdock-layout-geometry/src'
import { t } from '../i18n'
import { sideChatSupported } from '../lib/side-chat'
import { isWelcomeSession } from '../lib/welcome-session'
import { workspaceSideRailFrame } from '../lib/workspace-side-rail'
import { useAppStore } from '../store/useAppStore'
import { radius, usePalette } from '../theme'
import { Text } from './AppText'
import { WorkspaceRailCoveredContext, WorkspaceRailSpaceContext, WorkspaceSideChatRailContext } from './WorkspaceSideChatRail'

export function WorkspaceSideChatRailHost({ children }: { children: ReactNode }) {
  const colors = usePalette()
  const { width, height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const [geometry, setGeometry] = useState<LayoutGeometrySnapshot | null>(null)
  const [covered, setCovered] = useState(false)
  const [preferredWidth, setPreferredWidth] = useState<number | null>(null)
  const [openScope, setOpenScope] = useState<string | null>(null)
  const scope = useAppStore(state => state.selectedSessionId
    ? JSON.stringify([state.activeProfileId, state.profileGeneration, state.selectedSessionId]) : null)
  const visibleChat = useAppStore(state => state.initialized && !state.switchingProfileId && !state.workspaceAdopting
    && !isWelcomeSession(state.selectedSessionId) && state.sessions.some(session => session.id === state.selectedSessionId))
  const supported = useAppStore(state => sideChatSupported(state.health,
    state.sessions.find(session => session.id === state.selectedSessionId)?.backend))
  const eligibility = useRef({ scope, supported, visibleChat, covered })
  eligibility.current = { scope, supported, visibleChat, covered }
  const frame = Platform.OS === 'ios' && !Platform.isPad
    ? workspaceSideRailFrame(width, height, insets, geometry) : null
  const open = Boolean(scope && openScope === scope)
  const available = Boolean(frame && visibleChat && (supported || open))
  useEffect(() => { setOpenScope(current => current === scope ? current : null) }, [scope])
  const toggle = useCallback(() => {
    const current = eligibility.current
    if (!scope || scope !== current.scope || !current.visibleChat || current.covered) return
    setOpenScope(previous => {
      if (previous === scope) return null
      return current.supported ? scope : previous
    })
  }, [scope])
  const close = useCallback(() => { setOpenScope(current => current === scope ? null : current) }, [scope])
  const value = useMemo(() => ({ available, open, toggle, close, preferredWidth, setPreferredWidth }),
    [available, open, toggle, close, preferredWidth])

  return <WorkspaceRailCoveredContext.Provider value={setCovered}>
    <WorkspaceRailSpaceContext.Provider value={Boolean(frame)}>
      <WorkspaceSideChatRailContext.Provider value={value}>
        <View style={styles.root}>
          {children}
          {Platform.OS === 'ios' && !Platform.isPad ? <LayoutGeometryObserver testID="workspace-rail-geometry" onGeometryChange={setGeometry} /> : null}
          {available && !covered && frame ? <Pressable
            testID="workspace-side-chat-rail-button" accessibilityRole="button" accessibilityLabel={t('Side chat')}
            accessibilityState={{ expanded: open }} onPress={toggle}
            style={({ pressed }) => [styles.button, { left: frame.x, top: frame.y, width: frame.width, height: frame.height,
              backgroundColor: open ? colors.blue : colors.raised, borderColor: open ? colors.blue : colors.border,
              opacity: pressed ? 0.7 : 1 }]}>
            <MessageSquareText size={20} color={open ? '#ffffff' : colors.text} />
            <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.label, { color: open ? '#ffffff' : colors.text }]} localize>Side chat</Text>
          </Pressable> : null}
        </View>
      </WorkspaceSideChatRailContext.Provider>
    </WorkspaceRailSpaceContext.Provider>
  </WorkspaceRailCoveredContext.Provider>
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  button: { position: 'absolute', borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', gap: 3, paddingHorizontal: 3 },
  label: { fontSize: 11, fontWeight: '600' },
})
