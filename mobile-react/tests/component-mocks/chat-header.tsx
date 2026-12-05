import type { ProviderMenuTrigger } from '../../src/components/ChatWorkspaceMenu'

export const openedProviders: string[] = []
export const Image = 'Image'
export const CodexContextIndicator = () => null
export const ClaudeContextIndicator = ({ renderMenu }: { renderMenu?: ProviderMenuTrigger }) => renderMenu?.(() => { openedProviders.push('claude') }, '25%') ?? null
export const CodexStatusButton = ({ renderMenu }: { renderMenu?: ProviderMenuTrigger }) => renderMenu?.(() => { openedProviders.push('codex') }, 'Idle') ?? null
export const GestureDetector = 'GestureDetector'
export const Gesture = {
  Pan: () => ({
    enabled() { return this }, runOnJS() { return this }, activeOffsetX() { return this },
    failOffsetY() { return this }, onEnd() { return this },
  }),
}
