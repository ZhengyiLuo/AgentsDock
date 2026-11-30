export const MIN_SIDE_CHAT_PANE_WIDTH = 252
export const MIN_MAIN_CHAT_PANE_WIDTH = 308
export const MIN_INLINE_SIDE_CHAT_WORKSPACE = MIN_SIDE_CHAT_PANE_WIDTH + MIN_MAIN_CHAT_PANE_WIDTH

/** Make room for both composers and a useful amount of the main conversation. */
export function sideChatPaneSize(available: number, preferred: number | null) {
  const minWidth = MIN_SIDE_CHAT_PANE_WIDTH
  const maxWidth = Math.min(520, Math.floor(available) - MIN_MAIN_CHAT_PANE_WIDTH)
  if (!Number.isFinite(available) || maxWidth < minWidth) return null
  const initialWidth = Math.round(available * 0.45)
  const width = Math.min(maxWidth, Math.max(minWidth, preferred ?? initialWidth))
  return { width, minWidth, maxWidth }
}
