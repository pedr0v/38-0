import type { ReactNode } from 'react'
import type { MultiplayerSeries } from '../multiplayerSeries'
import { multiplayerPlayerFrameKey, type MultiplayerFrameKey } from '../multiplayerMedals'

/** Everything the name column shows, whatever query produced the row. */
export interface RankingTableIdentity {
  rank: number
  displayName: string
  userKey: string | null
  isMember: boolean
  isPatron?: boolean
  isCurrentUser: boolean
  /** The série of the player on the season board. */
  series?: MultiplayerSeries | null
  frameKey?: MultiplayerFrameKey | null
  /** The displayed medal beside a patron frame. */
  medalKey?: string | null
  /** Screens add their own chip here, like the league owner mark. */
  extra?: ReactNode
  /** A short line under the name on a phone, for example "8/12 · Série B". CSS draws it. */
  sub?: string | null
}

/** The loadout of one row, in the words of the client row types. */
export interface RankingLoadout {
  isMember: boolean
  isPatron?: boolean | null
  equippedFrameKey?: string | null
  equippedMedalKey?: string | null
}

/**
 * The frame fields of an identity. The member, patron and medal rules come from
 * multiplayerPlayerFrameKey, the same rule as the room seats and the league table.
 */
export function rankingFrameIdentity(loadout: RankingLoadout): Pick<RankingTableIdentity, 'isPatron' | 'frameKey' | 'medalKey'> {
  return {
    isPatron: loadout.isPatron === true,
    frameKey: multiplayerPlayerFrameKey({
      is_member: loadout.isMember,
      is_patron: loadout.isPatron ?? undefined,
      equipped_frame_key: loadout.equippedFrameKey,
    }),
    medalKey: loadout.equippedMedalKey ?? null,
  }
}
