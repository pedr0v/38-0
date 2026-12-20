import type { ReactNode } from 'react'
import { PassLevelChip } from './components/PassLevelChip'
import { rankingFrameIdentity, type RankingTableIdentity } from './components/rankingFrameIdentity'
import { isValidUserKey } from './friends'
import { passLevelShortLabel } from './multiplayerPassLabels'
import { multiplayerSeriesLabel, multiplayerSeriesOrNull } from './multiplayerSeries'
import type { MultiplayerSeasonRankingRow, RankingLoadoutFields } from './overallRanking'

// What a row of a player board says about its player: the name, the frame, the série and the
// Passport level. The Ranking screen and the Ranking segment of the Passport read the same rule.

/** The fields every player board sends for a row. */
export interface RankingIdentityRow extends RankingLoadoutFields {
  rank: number
  user_id: string
  userKey: string | null
  display_name: string
  is_member: boolean
}

export function isMultiplayerSeasonRow(row: object | null | undefined): row is MultiplayerSeasonRankingRow {
  return row != null && 'families_played' in row
}

/**
 * The shared table asks for one identity per row. The board decides what a row means. `detail` is
 * the first column after the score, which a phone shows under the name.
 */
export function rankingIdentity(
  row: RankingIdentityRow,
  userId: string | null,
  seasonBoard: boolean,
  detail?: ReactNode,
): RankingTableIdentity {
  const seasonRow = seasonBoard && isMultiplayerSeasonRow(row) ? row : null
  const series = seasonRow ? multiplayerSeriesOrNull(seasonRow.series) : null
  // The Passport level of a season of the miles. An older server, or a season of the stamps, sends
  // no level (or 0), and the row shows nothing new.
  const passLevel = typeof seasonRow?.passport_level === 'number' && seasonRow.passport_level > 0 ? seasonRow.passport_level : 0
  const passSeal = passLevel > 0 && seasonRow?.passport_all_competitions === true
  const isMember = row.is_member === true
  return {
    rank: row.rank,
    displayName: row.display_name,
    userKey: isValidUserKey(row.userKey) ? row.userKey : null,
    isMember,
    isCurrentUser: row.user_id === userId,
    series,
    ...rankingFrameIdentity({
      isMember,
      isPatron: row.is_patron,
      equippedFrameKey: row.equipped_frame_key,
      equippedMedalKey: row.equipped_medal_key,
    }),
    extra: passLevel > 0 ? <PassLevelChip level={passLevel} allCompetitions={passSeal} /> : undefined,
    // A phone hides the chips of the name line, so the line under the name says them.
    sub: [
      typeof detail === 'string' ? detail : null,
      series ? multiplayerSeriesLabel(series) : null,
      passLevel > 0 ? passLevelShortLabel(passLevel, passSeal) : null,
    ]
      .filter(Boolean)
      .join(' · ') || null,
  }
}
