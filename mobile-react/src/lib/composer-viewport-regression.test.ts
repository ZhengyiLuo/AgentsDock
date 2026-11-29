import {
  COMPOSER_AUXILIARY_COMPACT_KEYBOARD_MAX_HEIGHT,
  COMPOSER_AUXILIARY_COMPACT_MAX_HEIGHT,
  COMPOSER_AUXILIARY_REGULAR_MAX_HEIGHT,
  COMPOSER_INPUT_COMPACT_KEYBOARD_MAX_HEIGHT,
  COMPOSER_INPUT_MAX_HEIGHT,
  COMPOSER_INPUT_MIN_HEIGHT,
  composerViewportLimits,
} from './composer-input-size'

// Tabletop and split windows can be short even without a software keyboard.
for (const keyboard of [false, true]) {
  for (const bodyHeight of [124, 125, 167, 168, 170, 200, 250, 320, 500, 800]) {
    const limits = composerViewportLimits(951, 669, keyboard, bodyHeight)
    if (limits.inputMaxHeight < COMPOSER_INPUT_MIN_HEIGHT) throw new Error('The editable input remains usable')
    if (limits.auxiliaryMaxHeight !== 0 && limits.auxiliaryMaxHeight < 44) throw new Error('An auxiliary control must be fully scrollable into view')
    if (limits.inputMaxHeight + limits.auxiliaryMaxHeight + 78 > bodyHeight) throw new Error(`Composer chrome must fit measured body ${bodyHeight}`)
    if (bodyHeight >= 200 && limits.inputMaxHeight + limits.auxiliaryMaxHeight + 78 >= bodyHeight) throw new Error('Leave room to read the conversation')
  }
  for (const bodyHeight of [0, 78, 110, 123]) {
    const limits = composerViewportLimits(951, 669, keyboard, bodyHeight)
    if (limits.inputMaxHeight !== COMPOSER_INPUT_MIN_HEIGHT || limits.auxiliaryMaxHeight !== 0) {
      throw new Error('Very short windows must retain the minimum input and toolbar in the scrollable dock')
    }
  }
}
const tabletopWithoutKeyboard = composerViewportLimits(951, 300, false)
if (tabletopWithoutKeyboard.inputMaxHeight + tabletopWithoutKeyboard.auxiliaryMaxHeight + 78 >= 250) {
  throw new Error('Initial tabletop layout cannot assume a full-height window')
}

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

const portraitPhoneWithKeyboard = composerViewportLimits(393, 852, true)
assert(
  portraitPhoneWithKeyboard.inputMaxHeight === COMPOSER_INPUT_COMPACT_KEYBOARD_MAX_HEIGHT,
  'a portrait phone keyboard must cap the growing input',
)
assert(
  portraitPhoneWithKeyboard.auxiliaryMaxHeight === COMPOSER_AUXILIARY_COMPACT_KEYBOARD_MAX_HEIGHT,
  'a portrait phone keyboard must keep queued turns and attachments inside a short scroll rail',
)

const landscapePhoneWithKeyboard = composerViewportLimits(852, 393, true)
assert(
  landscapePhoneWithKeyboard.inputMaxHeight === COMPOSER_INPUT_MIN_HEIGHT,
  'a landscape phone keyboard must reserve room for the toolbar before growing the input',
)
assert(
  landscapePhoneWithKeyboard.auxiliaryMaxHeight === 0,
  'a landscape phone keyboard must not let auxiliary content cover the toolbar',
)

const portraitPhoneWithoutKeyboard = composerViewportLimits(393, 852, false)
assert(portraitPhoneWithoutKeyboard.inputMaxHeight === COMPOSER_INPUT_MAX_HEIGHT, 'a hidden keyboard must restore full draft growth')
assert(
  portraitPhoneWithoutKeyboard.auxiliaryMaxHeight === COMPOSER_AUXILIARY_COMPACT_MAX_HEIGHT,
  'a hidden phone keyboard must restore the compact auxiliary rail',
)

const tabletWithKeyboard = composerViewportLimits(1024, 1366, true)
assert(tabletWithKeyboard.inputMaxHeight === COMPOSER_INPUT_MAX_HEIGHT, 'an iPad has room for the full input above its keyboard')
assert(
  tabletWithKeyboard.auxiliaryMaxHeight === COMPOSER_AUXILIARY_REGULAR_MAX_HEIGHT,
  'an iPad must retain the regular auxiliary rail',
)

console.log('composer viewport regressions passed')
