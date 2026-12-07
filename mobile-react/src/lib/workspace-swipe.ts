const minWorkspaceFlickDistance = 30

export function workspaceSwipeIntent(dx: number, dy: number, elapsed: number, index: number, count: number) {
  'worklet'
  // Fail before a vertical scroll engages, or after a hold for text selection.
  if (elapsed >= 350 || index < 0 || count < 2) return 'fail'
  const x = Math.abs(dx)
  const y = Math.abs(dy)
  if (x < 8 && y < 8) return 'wait'
  if (x < y * 1.7 || (dx > 0 ? index === 0 : index >= count - 1)) return 'fail'
  // An early sideways drift can still turn into a vertical reading gesture.
  return x >= minWorkspaceFlickDistance ? 'activate' : 'wait'
}

export function workspaceSwipeStep(dx: number, dy: number, velocityX: number): -1 | 0 | 1 {
  'worklet'
  const x = Math.abs(dx)
  if (x < Math.abs(dy) * 1.7) return 0
  const flick = x >= minWorkspaceFlickDistance && Math.sign(velocityX) === Math.sign(dx) && Math.abs(velocityX) >= 650
  if (x < 56 && !flick) return 0
  return dx < 0 ? 1 : -1
}
