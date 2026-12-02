import type { League, Squad } from './types'

// The European league pools of the club-season pipeline (data-sources/<chunk>, src/data/squads/<chunk>).
// Each pool holds the champion and the runner-up of every season that has a source and a text.
//
// `champions`: the league champions of the chunk. They also play the Champions League: the
// Champions pool takes them as it takes the English squads (src/data/championsPool.ts).
// `fromChampions`: club-seasons the game already had in the Champions chunk (a European finalist that
// also won or finished second in its league). The league pool plays that squad, at the rating the
// Champions pool gives it, instead of a second version of the same club-year.
//
// Both lists come from data-sources/<chunk>/generation-report.md (status `written` with kind
// `champion`, and status `reused`). tests/european-leagues.test.ts checks them against the plan and
// the squads.
export const EUROPEAN_LEAGUES = ['bundesliga', 'seriea', 'ligue1'] as const satisfies readonly League[]
export type EuropeanLeague = typeof EUROPEAN_LEAGUES[number]

export const EUROPEAN_LEAGUE_POOLS: Record<EuropeanLeague, { champions: readonly string[]; fromChampions: readonly string[] }> = {
  bundesliga: {
    champions: [
      '2008-bayern-munich', '2009-vfl-wolfsburg', '2011-borussia-dortmund', '2012-borussia-dortmund',
      '2015-bayern-munich', '2016-bayern-munich', '2017-bayern-munich', '2018-bayern-munich',
      '2019-bayern-munich', '2021-bayern-munich', '2022-bayern-munich', '2023-bayern-munich',
      '2024-bayer-leverkusen', '2025-bayern-munich', '2026-bayern-munich',
    ],
    fromChampions: [
      '1996-bayern-munich', '1999-bayern-munich', '2001-bayern-munich', '2002-bayer-leverkusen',
      '2010-bayern-munich', '2012-bayern-munich', '2013-bayern-munich', '2013-borussia-dortmund',
      '2020-bayern-munich',
    ],
  },
  seriea: {
    champions: [
      '2008-inter-milan', '2009-inter-milan', '2011-milan', '2012-juventus', '2014-juventus',
      '2016-juventus', '2018-juventus', '2019-juventus', '2020-juventus', '2021-inter-milan', '2022-milan',
      '2023-napoli', '2024-inter-milan', '2025-napoli', '2026-inter-milan',
    ],
    fromChampions: [
      '1993-milan', '1994-milan', '1995-parma', '1996-juventus', '1997-juventus', '1998-inter-milan',
      '1998-juventus', '1999-lazio', '2003-juventus', '2005-milan', '2010-inter-milan', '2015-juventus',
      '2017-juventus', '2025-inter-milan',
    ],
  },
  ligue1: {
    champions: [
      '2009-bordeaux', '2010-marseille', '2011-lille', '2012-montpellier', '2013-paris-saint-germain',
      '2014-paris-saint-germain', '2015-paris-saint-germain', '2016-paris-saint-germain', '2017-monaco',
      '2018-paris-saint-germain', '2019-paris-saint-germain', '2021-lille', '2022-paris-saint-germain',
      '2023-paris-saint-germain', '2024-paris-saint-germain',
    ],
    fromChampions: [
      '1991-marseille', '2020-paris-saint-germain', '2025-paris-saint-germain', '2026-paris-saint-germain',
    ],
  },
}

export function isEuropeanLeague(league: League): league is EuropeanLeague {
  return (EUROPEAN_LEAGUES as readonly string[]).includes(league)
}

// The pool of a European league: its own squads, then the Champions squads it reuses (in the order
// of the Champions pool). Throws when a listed Champions squad is missing, so a pool never shrinks
// silently.
export function buildEuropeanLeaguePool(league: EuropeanLeague, own: Squad[], championsPool: Squad[]): Squad[] {
  const wanted = new Set(EUROPEAN_LEAGUE_POOLS[league].fromChampions)
  const reused = championsPool.filter((squad) => wanted.has(squad.id))
  if (reused.length !== wanted.size) {
    const found = new Set(reused.map((squad) => squad.id))
    throw new Error(`${league} pool: Champions squads missing: ${[...wanted].filter((id) => !found.has(id)).join(', ')}`)
  }
  return [...own, ...reused]
}

// The league champions of the three chunks, for the Champions pool.
export function europeanLeagueChampions(squadsByLeague: Record<EuropeanLeague, Squad[]>): Squad[] {
  return EUROPEAN_LEAGUES.flatMap((league) => {
    const ids = new Set(EUROPEAN_LEAGUE_POOLS[league].champions)
    const champions = squadsByLeague[league].filter((squad) => ids.has(squad.id))
    if (champions.length !== ids.size) throw new Error(`${league}: league champions missing from the chunk`)
    return champions
  })
}
