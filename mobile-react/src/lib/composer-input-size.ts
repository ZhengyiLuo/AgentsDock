export const COMPOSER_INPUT_MIN_HEIGHT = 46
export const COMPOSER_INPUT_MAX_HEIGHT = 178
export const COMPOSER_INPUT_COMPACT_KEYBOARD_MAX_HEIGHT = 126
export const COMPOSER_AUXILIARY_REGULAR_MAX_HEIGHT = 236
export const COMPOSER_AUXILIARY_COMPACT_MAX_HEIGHT = 144
export const COMPOSER_AUXILIARY_COMPACT_KEYBOARD_MAX_HEIGHT = 72

export interface ComposerViewportLimits {
  inputMaxHeight: number
  auxiliaryMaxHeight: number
}

export function composerViewportLimits(width: number, height: number, keyboardVisible: boolean, availableBodyHeight?: number): ComposerViewportLimits {
  const compact = width < 720 || Math.min(width, height) < 600
  if (Number.isFinite(availableBodyHeight) && availableBodyHeight! >= 0) {
    // This is the measured body AFTER keyboard avoidance and interaction shelves.
    // A tabletop window or hardware keyboard can leave very little height even
    // when the software keyboard is hidden. Keep the input/Send row reachable and
    // bound the scrollable goal, queue and attachment area to the remaining space.
    const body = Math.floor(availableBodyHeight!)
    const chrome = 78 // shell padding, toolbar, border and auxiliary gap
    const minimumAuxiliary = 44
    const timeline = Math.min(96, Math.floor(body * 0.28), Math.max(0, body - chrome - COMPOSER_INPUT_MIN_HEIGHT - minimumAuxiliary))
    const budget = Math.max(COMPOSER_INPUT_MIN_HEIGHT, body - chrome - timeline)
    const inputLimit = compact && keyboardVisible ? COMPOSER_INPUT_COMPACT_KEYBOARD_MAX_HEIGHT : COMPOSER_INPUT_MAX_HEIGHT
    const auxiliaryLimit = compact
      ? keyboardVisible ? COMPOSER_AUXILIARY_COMPACT_KEYBOARD_MAX_HEIGHT : COMPOSER_AUXILIARY_COMPACT_MAX_HEIGHT
      : COMPOSER_AUXILIARY_REGULAR_MAX_HEIGHT
    const auxiliary = budget >= COMPOSER_INPUT_MIN_HEIGHT + minimumAuxiliary
      ? Math.min(auxiliaryLimit, Math.max(minimumAuxiliary, Math.floor(budget * 0.4)), budget - COMPOSER_INPUT_MIN_HEIGHT)
      : 0
    return { inputMaxHeight: Math.min(inputLimit, budget - auxiliary), auxiliaryMaxHeight: auxiliary }
  }
  // Conservative first layout until the actual body is measured, including
  // short windows with an external keyboard or no keyboard at all.
  if (height < 500) return { inputMaxHeight: COMPOSER_INPUT_MIN_HEIGHT, auxiliaryMaxHeight: keyboardVisible ? 0 : 44 }
  if (!compact) {
    return {
      inputMaxHeight: COMPOSER_INPUT_MAX_HEIGHT,
      auxiliaryMaxHeight: COMPOSER_AUXILIARY_REGULAR_MAX_HEIGHT,
    }
  }
  if (!keyboardVisible) {
    return {
      inputMaxHeight: COMPOSER_INPUT_MAX_HEIGHT,
      auxiliaryMaxHeight: COMPOSER_AUXILIARY_COMPACT_MAX_HEIGHT,
    }
  }
  return {
    inputMaxHeight: COMPOSER_INPUT_COMPACT_KEYBOARD_MAX_HEIGHT,
    auxiliaryMaxHeight: COMPOSER_AUXILIARY_COMPACT_KEYBOARD_MAX_HEIGHT,
  }
}

export function measuredComposerInputHeight(measuredHeight: number): number {
  if (!Number.isFinite(measuredHeight)) return COMPOSER_INPUT_MIN_HEIGHT
  return Math.min(
    COMPOSER_INPUT_MAX_HEIGHT,
    Math.max(COMPOSER_INPUT_MIN_HEIGHT, Math.ceil(measuredHeight)),
  )
}

export function composerInputHeight(draft: string, measuredHeight: number): number {
  if (!draft.length) return COMPOSER_INPUT_MIN_HEIGHT
  return measuredComposerInputHeight(measuredHeight)
}
