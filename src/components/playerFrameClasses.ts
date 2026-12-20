import {
  MULTIPLAYER_MEMBER_FRAME_KEY,
  isMultiplayerPatronFrameKey,
  multiplayerFrameClass,
  type MultiplayerFrameKey,
  type MultiplayerMedalKey,
} from '../multiplayerMedals'

// One place builds the equipped-frame class string. Seats, sheets and profile avatars share it.
export interface PlayerFrameTuning {
  isMember?: boolean | null
  isPatron?: boolean | null
}

// A patron frame key reaches the client only after the server resolved the account as a patron.
// So the key alone turns the patron motion on. Many rows (old snapshots) omit is_patron.
// A patron who wears a medal or the member frame gets the member motion, because every
// patron is also a member and the medal CSS animates only under is-member-tuned.
function playerFrameTuneClass(
  frameKey: MultiplayerFrameKey | null,
  tuning: PlayerFrameTuning,
): string {
  if (!frameKey) return ''
  if (isMultiplayerPatronFrameKey(frameKey)) return 'is-patron-tuned'
  return tuning.isMember === true || tuning.isPatron === true ? 'is-member-tuned' : ''
}

export function playerFrameClasses(
  frameKey: MultiplayerFrameKey | null,
  tuning: PlayerFrameTuning = {},
): string {
  if (!frameKey) return ''
  return `has-equipped-frame ${multiplayerFrameClass(frameKey)} ${playerFrameTuneClass(frameKey, tuning)}`
}

// A patron combines any frame with any displayed medal. A medal frame already is its medal,
// so the extra seal appears only beside a patron frame.
export function playerFrameMedalKey(
  frameKey: MultiplayerFrameKey | null | undefined,
  medalKey: string | null | undefined,
): MultiplayerMedalKey | null {
  if (!frameKey || !isMultiplayerPatronFrameKey(frameKey)) return null
  const key = medalKey?.trim()
  if (!key || key === frameKey || key === MULTIPLAYER_MEMBER_FRAME_KEY || isMultiplayerPatronFrameKey(key)) return null
  return key
}
