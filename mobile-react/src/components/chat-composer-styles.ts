import { StyleSheet } from 'react-native'
import { COMPOSER_INPUT_MAX_HEIGHT, COMPOSER_INPUT_MIN_HEIGHT } from '../lib/composer-input-size'
import {
  COMPOSER_CARD_MAX_HEIGHT, COMPOSER_COMPACT_TOOLBAR_GAP, COMPOSER_COMPACT_TOOLBAR_HEIGHT,
  COMPOSER_COMPACT_TOOLBAR_PADDING, COMPOSER_EMPTY_CARD_MIN_HEIGHT,
} from '../lib/composer-toolbar-layout'
import { radius, spacing, typography } from '../theme'

export const chatComposerStyles = StyleSheet.create({
  card: { maxHeight: COMPOSER_CARD_MAX_HEIGHT, minHeight: COMPOSER_EMPTY_CARD_MIN_HEIGHT, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  input: { ...typography.body, minHeight: COMPOSER_INPUT_MIN_HEIGHT, maxHeight: COMPOSER_INPUT_MAX_HEIGHT, paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  toolbar: { minHeight: 48, flexShrink: 0, paddingHorizontal: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  toolbarCompact: { minHeight: COMPOSER_COMPACT_TOOLBAR_HEIGHT, paddingHorizontal: COMPOSER_COMPACT_TOOLBAR_PADDING, gap: COMPOSER_COMPACT_TOOLBAR_GAP },
})
