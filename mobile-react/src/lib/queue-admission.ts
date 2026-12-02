import type { Event } from '../types'

/** Only this complete discriminator confirms delivery inside a native Codex goal. */
export function isNativeGoalSteerEvent(event: Event): boolean {
  return event.type === 'turn_steered'
    && event.native_goal_steer === true && event.native_steer === true
    && event.backend === 'codex' && event.purpose === 'codex_goal_resume'
    && event.provider_user_authored === true && Boolean(event.run_id?.trim())
}

/** Admission removes only the item whose queued ID is present on this event. */
export function isQueuedTurnAdmission(event: Event): boolean {
  return event.type === 'turn_started' || isNativeGoalSteerEvent(event)
    || (event.type === 'turn_steered' && event.backend === 'claude' && event.native_steer === true
      && event.native_followup === true && event.provider_user_authored === true && !!event.run_id?.trim()
      && !!event.provider_message_id?.trim())
}
