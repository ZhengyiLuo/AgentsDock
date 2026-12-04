export const Image = 'Image'
export const CodexContextIndicator = () => null
export const ClaudeContextIndicator = () => null
export const CodexStatusButton = () => null
export const GestureDetector = 'GestureDetector'
export const Gesture = {
  Pan: () => ({
    enabled() { return this }, runOnJS() { return this }, activeOffsetX() { return this },
    failOffsetY() { return this }, onEnd() { return this },
  }),
}
