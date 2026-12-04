import type { ProviderMenuTrigger } from '../../src/components/ChatWorkspaceMenu'

export const Image = 'Image'
export const CodexContextIndicator = () => null
let claudeContextOpens = 0
export const getClaudeContextOpens = () => claudeContextOpens
export const ClaudeContextIndicator = ({ renderMenu }: { renderMenu?: ProviderMenuTrigger }) => renderMenu?.(() => { claudeContextOpens++ }, '25%') ?? null
export const CodexStatusButton = ({ renderMenu, onInspect }: { renderMenu?: ProviderMenuTrigger; onInspect?: () => void }) => renderMenu?.(onInspect, 'Idle') ?? null
export const GestureDetector = 'GestureDetector'
export const Gesture = {
  Pan: () => ({
    enabled() { return this }, runOnJS() { return this }, activeOffsetX() { return this },
    failOffsetY() { return this }, onEnd() { return this },
  }),
}
let rail = false
export function setHeaderRail(value: boolean) { rail = value }
export const useWorkspaceChatActions = () => rail
export const WorkspaceChatActionSlot = ({ children }: { children: React.ReactNode }) => children
