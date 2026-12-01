import { Pressable, StyleSheet } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { t } from '../i18n'
import { radius, usePalette } from '../theme'
import { Text } from './AppText'

export function RailTool({ icon: Icon, label, accessibilityLabel, testID, onPress, disabled = false }: {
  icon: LucideIcon; label: string; accessibilityLabel: string; testID: string; onPress: () => void; disabled?: boolean
}) {
  const colors = usePalette()
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={t(accessibilityLabel)} disabled={disabled} accessibilityState={{ disabled }} onPress={onPress}
    style={({ pressed }) => [styles.railTool, { backgroundColor: pressed ? colors.raised : 'transparent', opacity: disabled ? 0.45 : 1 }]}>
    <Icon size={19} color={colors.text} />
    <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.railLabel, { color: colors.muted }]} localize>{label}</Text>
  </Pressable>
}

const styles = StyleSheet.create({
  railTool: { minHeight: 48, minWidth: 44, width: '100%', alignItems: 'center', justifyContent: 'center', borderRadius: radius.md, gap: 2 },
  railLabel: { fontWeight: '600', fontSize: 10, lineHeight: 13 },
})
