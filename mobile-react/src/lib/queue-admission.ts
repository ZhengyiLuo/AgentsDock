import type { Event } from '../types'

/** Only this complete discriminator confirms delivery inside a native Codex goal. */
export function isNativeGoalSteerEvent(event: Event): boolean {
  return event.type === 'turn_steered'
    && event.native_goal_steer === true && event.native_steer === true
    && event.backend === 'codex' && event.purpose === 'codex_goal_resume'
    && event.provider_user_authored === true && Boolean(event.run_id?.trim())
}

/** Both the transcript and the queue must wait for the same provider receipt. */
export function isAcceptedNativeInput(event: Event): boolean {
  if (event.type !== 'turn_steered') return false
  if (isNativeGoalSteerEvent(event)) return true
  if (event.native_steer !== true || event.native_followup !== true || event.purpose != null
    || event.provider_user_authored !== true || event.provider_generated === true
    || !event.run_id?.trim() || !event.provider_message_id?.trim()) return false
  return event.backend === 'claude' || (event.backend === 'codex' && Boolean(event.provider_turn_id?.trim())
    && event.provider_message_id === event.queued_id)
}

/** Admission removes only the item whose queued ID is present on this event. */
export function isQueuedTurnAdmission(event: Event): boolean {
  return event.type === 'turn_started' || isAcceptedNativeInput(event)
}
