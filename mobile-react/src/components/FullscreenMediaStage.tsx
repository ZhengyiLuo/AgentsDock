import type { ReactNode } from 'react'
import { Pressable, StyleSheet, View, type ModalProps } from 'react-native'
import { StatusBar } from 'expo-status-bar'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react-native'
import type { FullscreenModalPadding } from '../lib/fullscreen-modal-layout'
import { radius, usePalette } from '../theme'
import { Text } from './AppText'
import { IconButton, SheetCloseButton } from './ui'

export const mediaOrientations: ModalProps['supportedOrientations'] = ['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']

interface Props {
  children: ReactNode
  padding: FullscreenModalPadding
  title: string
  showCaption?: boolean
  closeLabel: string
  closeID: string
  onClose: () => void
  onToggleMenu?: () => void
  menu?: ReactNode
  notice?: ReactNode
  navigation?: { previous?: () => void; next?: () => void }
}

export function FullscreenMediaStage({ children, padding, title, showCaption, closeLabel, closeID, onClose, onToggleMenu, menu, notice, navigation }: Props) {
  const colors = usePalette()
  const chrome = [styles.pill, { backgroundColor: colors.surface, borderColor: colors.border }]
  const top = padding.paddingTop + 8
  const left = padding.paddingLeft + 8
  const right = padding.paddingRight + 8
  const bottom = padding.paddingBottom + 8

  return <GestureHandlerRootView style={styles.stage} onAccessibilityEscape={menu && onToggleMenu ? onToggleMenu : onClose}>
    <StatusBar hidden />
    <View testID="fullscreen-media-canvas" style={StyleSheet.absoluteFill} accessibilityElementsHidden={Boolean(menu)} importantForAccessibility={menu ? 'no-hide-descendants' : 'auto'}>
      {children}
    </View>
    {showCaption && !menu ? <View pointerEvents="none" style={[styles.captionPosition, { left, right, bottom }]}>
      <Text numberOfLines={1} style={styles.caption}>{title}</Text>
    </View> : null}
    {navigation && !menu ? <View pointerEvents="box-none" style={[styles.navigation, { left, right }]}>
      <View style={chrome}><IconButton icon={ChevronLeft} disabled={!navigation.previous} onPress={() => navigation.previous?.()} label="Previous file" /></View>
      <View style={chrome}><IconButton icon={ChevronRight} disabled={!navigation.next} onPress={() => navigation.next?.()} label="Next file" /></View>
    </View> : null}
    {menu && onToggleMenu ? <>
      <Pressable accessible={false} onPress={onToggleMenu} style={StyleSheet.absoluteFill} />
      <View pointerEvents="box-none" style={[styles.menuBounds, { top: top + 56, left, right, bottom }]}>
        <View style={[styles.menu, { backgroundColor: colors.surface, borderColor: colors.border }]}>{menu}</View>
      </View>
    </> : null}
    <View style={[styles.toolbar, { top, left }]}>
      <SheetCloseButton label={closeLabel} testID={closeID} onPress={onClose} activateOnPressIn />
      {onToggleMenu ? <View style={chrome}><IconButton icon={MoreHorizontal} label="More file actions" selected={Boolean(menu)} onPress={onToggleMenu} /></View> : null}
    </View>
    {notice ? <View pointerEvents="box-none" style={[styles.notice, { top: top + 56, left, right }]}>{notice}</View> : null}
  </GestureHandlerRootView>
}

const styles = StyleSheet.create({
  stage: { flex: 1, backgroundColor: '#050506' },
  toolbar: { position: 'absolute', flexDirection: 'row', gap: 6, alignItems: 'center' },
  pill: { borderRadius: radius.round, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  navigation: { position: 'absolute', top: '50%', marginTop: -23, flexDirection: 'row', justifyContent: 'space-between' },
  captionPosition: { position: 'absolute', alignItems: 'flex-start' },
  caption: { color: 'white', backgroundColor: 'rgba(16,16,20,0.80)', overflow: 'hidden', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5, fontSize: 12, fontWeight: '600' },
  menuBounds: { position: 'absolute', alignItems: 'flex-start' },
  menu: { maxHeight: '100%', width: 286, maxWidth: '100%', borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.sheet, overflow: 'hidden' },
  notice: { position: 'absolute' },
})
