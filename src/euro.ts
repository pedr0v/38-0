export const EURO_GROUP_IDS = ['A', 'B', 'C', 'D', 'E', 'F'] as const
export type EuroGroupId = typeof EURO_GROUP_IDS[number]
export type EuroThirdFacingWinnerGroup = 'B' | 'C' | 'E' | 'F'

export interface EuroThirdPlaceRow {
  pts: number
  w: number
  gf: number
  ga: number
  stableOrder: number
}

export interface EuroRankedGroup<T> {
  winner: T
  runnerUp: T
  third: T
}

export interface EuroThirdPlacePairing {
  winnerGroup: EuroThirdFacingWinnerGroup
  thirdGroup: EuroGroupId
}

// UEFA's fixed best-third lookup for the four winner lanes used by this 24-team bracket.
// Rows are in official table column order: 1B, 1C, 1E and 1F. The key is the alphabetized
// set of the four qualifying third-placed groups. Keeping all 15 combinations explicit
// makes the draw reviewable line by line.
export const EURO_THIRD_PLACE_COMBINATION_TABLE = {
  ABCD: [
    { winnerGroup: 'B', thirdGroup: 'A' },
    { winnerGroup: 'C', thirdGroup: 'D' },
    { winnerGroup: 'E', thirdGroup: 'B' },
    { winnerGroup: 'F', thirdGroup: 'C' },
  ],
  ABCE: [
    { winnerGroup: 'B', thirdGroup: 'A' },
    { winnerGroup: 'C', thirdGroup: 'E' },
    { winnerGroup: 'E', thirdGroup: 'B' },
    { winnerGroup: 'F', thirdGroup: 'C' },
  ],
  ABCF: [
    { winnerGroup: 'B', thirdGroup: 'A' },
    { winnerGroup: 'C', thirdGroup: 'F' },
    { winnerGroup: 'E', thirdGroup: 'B' },
    { winnerGroup: 'F', thirdGroup: 'C' },
  ],
  ABDE: [
    { winnerGroup: 'B', thirdGroup: 'D' },
    { winnerGroup: 'C', thirdGroup: 'E' },
    { winnerGroup: 'E', thirdGroup: 'A' },
    { winnerGroup: 'F', thirdGroup: 'B' },
  ],
  ABDF: [
    { winnerGroup: 'B', thirdGroup: 'D' },
    { winnerGroup: 'C', thirdGroup: 'F' },
    { winnerGroup: 'E', thirdGroup: 'A' },
    { winnerGroup: 'F', thirdGroup: 'B' },
  ],
  ABEF: [
    { winnerGroup: 'B', thirdGroup: 'E' },
    { winnerGroup: 'C', thirdGroup: 'F' },
    { winnerGroup: 'E', thirdGroup: 'B' },
    { winnerGroup: 'F', thirdGroup: 'A' },
  ],
  ACDE: [
    { winnerGroup: 'B', thirdGroup: 'E' },
    { winnerGroup: 'C', thirdGroup: 'D' },
    { winnerGroup: 'E', thirdGroup: 'C' },
    { winnerGroup: 'F', thirdGroup: 'A' },
  ],
  ACDF: [
    { winnerGroup: 'B', thirdGroup: 'F' },
    { winnerGroup: 'C', thirdGroup: 'D' },
    { winnerGroup: 'E', thirdGroup: 'C' },
    { winnerGroup: 'F', thirdGroup: 'A' },
  ],
  ACEF: [
    { winnerGroup: 'B', thirdGroup: 'E' },
    { winnerGroup: 'C', thirdGroup: 'F' },
    { winnerGroup: 'E', thirdGroup: 'C' },
    { winnerGroup: 'F', thirdGroup: 'A' },
  ],
  ADEF: [
    { winnerGroup: 'B', thirdGroup: 'E' },
    { winnerGroup: 'C', thirdGroup: 'F' },
    { winnerGroup: 'E', thirdGroup: 'D' },
    { winnerGroup: 'F', thirdGroup: 'A' },
  ],
  BCDE: [
    { winnerGroup: 'B', thirdGroup: 'E' },
    { winnerGroup: 'C', thirdGroup: 'D' },
    { winnerGroup: 'E', thirdGroup: 'B' },
    { winnerGroup: 'F', thirdGroup: 'C' },
  ],
  BCDF: [
    { winnerGroup: 'B', thirdGroup: 'F' },
    { winnerGroup: 'C', thirdGroup: 'D' },
    { winnerGroup: 'E', thirdGroup: 'C' },
    { winnerGroup: 'F', thirdGroup: 'B' },
  ],
  BCEF: [
    { winnerGroup: 'B', thirdGroup: 'F' },
    { winnerGroup: 'C', thirdGroup: 'E' },
    { winnerGroup: 'E', thirdGroup: 'C' },
    { winnerGroup: 'F', thirdGroup: 'B' },
  ],
  BDEF: [
    { winnerGroup: 'B', thirdGroup: 'F' },
    { winnerGroup: 'C', thirdGroup: 'E' },
    { winnerGroup: 'E', thirdGroup: 'D' },
    { winnerGroup: 'F', thirdGroup: 'B' },
  ],
  CDEF: [
    { winnerGroup: 'B', thirdGroup: 'F' },
    { winnerGroup: 'C', thirdGroup: 'E' },
    { winnerGroup: 'E', thirdGroup: 'D' },
    { winnerGroup: 'F', thirdGroup: 'C' },
  ],
} as const satisfies Record<string, readonly EuroThirdPlacePairing[]>

export function compareEuroThirdPlaceRows(a: EuroThirdPlaceRow, b: EuroThirdPlaceRow): number {
  return b.pts - a.pts
    || (b.gf - b.ga) - (a.gf - a.ga)
    || b.gf - a.gf
    || b.w - a.w
    || a.stableOrder - b.stableOrder
}

export function euroRoundOf16Pairings<T>(
  rankedGroups: Record<EuroGroupId, EuroRankedGroup<T>>,
  qualifyingThirdGroups: readonly EuroGroupId[],
): readonly (readonly [T, T])[] {
  const key = [...qualifyingThirdGroups].sort().join('')
  const assignment = EURO_THIRD_PLACE_COMBINATION_TABLE[key as keyof typeof EURO_THIRD_PLACE_COMBINATION_TABLE]
  if (!assignment || qualifyingThirdGroups.length !== 4 || new Set(qualifyingThirdGroups).size !== 4) {
    throw new Error(`Euro round of 16 requires four unique qualifying third-place groups (received ${key || 'none'})`)
  }

  const thirdByWinner = new Map(
    assignment.map(({ winnerGroup, thirdGroup }) => [winnerGroup, rankedGroups[thirdGroup].third]),
  )
  const third = (winnerGroup: EuroThirdFacingWinnerGroup): T => {
    const team = thirdByWinner.get(winnerGroup)
    if (team === undefined) throw new Error(`Euro third-place assignment missing for winner ${winnerGroup}`)
    return team
  }

  // Fixed bracket order. Winners B/C/E/F occupy the four third-place lanes; winners A/D and
  // the six runners-up fill the other four ties. Adjacent winners continue through a fixed bracket.
  return [
    [rankedGroups.B.winner, third('B')],
    [rankedGroups.A.winner, rankedGroups.C.runnerUp],
    [rankedGroups.F.winner, third('F')],
    [rankedGroups.D.runnerUp, rankedGroups.E.runnerUp],
    [rankedGroups.E.winner, third('E')],
    [rankedGroups.D.winner, rankedGroups.F.runnerUp],
    [rankedGroups.C.winner, third('C')],
    [rankedGroups.A.runnerUp, rankedGroups.B.runnerUp],
  ]
}
