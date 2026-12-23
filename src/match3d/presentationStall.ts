// What a `match_3d_fallback` event says about the moment the scene never acted out.
type PendingMoment = 'goal' | 'penalty-call' | 'penalty-missed' | 'foul' | 'period-end'

export interface PresentationStall {
  pending_moment: PendingMoment
  scene_just_entered: boolean
}

// The broadcast shows the scene a moment up to 3 minutes ahead, so one that entered later than that
// may have missed the build-up, such as the call of the penalty it is asked to miss.
const JUST_ENTERED_MINUTES = 3

export function presentationStall(pending: PendingMoment, minute: number, entryMinute: number): PresentationStall {
  return { pending_moment: pending, scene_just_entered: minute - entryMinute <= JUST_ENTERED_MINUTES }
}
