import type { League, Squad } from './types'

// The league pools of the Americas that reuse squads of the Libertadores chunk
// (data-sources/<chunk>, src/data/squads/<chunk>). Each pool holds the champions and runners-up of
// the league that have a source and a text, plus the squads of clubs of that country the game
// already had in the Libertadores chunk (src/data/squads/libertadores).
// The Argentine league champions also join the Libertadores pool (ARGENTINE_LEAGUE_CHAMPIONS below).
//
// `fromLibertadores`: every squad of the Libertadores chunk whose club is of that country. The
// league pool plays that squad as the Libertadores pool does: same file, same rating. No listed
// squad is a club-year the league chunk also has, so a pool never holds a club-year twice.
// tests/americas-leagues.test.ts checks the lists against the chunk by club name: a new Argentine
// or Mexican squad in the Libertadores chunk fails it until it is listed here.
//
// `leftOut`: the squads of those clubs that the league pool does not play. Estudiantes de La Plata
// of 2026, runners-up of the Libertadores, joined the Libertadores chunk after the title rates of the
// Argentine league were measured on its pool (tests/engine.test.ts, at most 15% of titles in each
// draft): with that squad in the pool the Stars draft gives 16.0% on the seeds of that test (13.7%
// over 600 seeds, against 8.8% without it). It joins the pool when the league is measured again.
//
// The MLS has no squad anywhere else: its pool is its own chunk (src/data/squads.ts).
export const AMERICAS_LEAGUES = ['ligamx', 'argentina'] as const satisfies readonly League[]
export type AmericasLeague = typeof AMERICAS_LEAGUES[number]

// The clubs of each country that have a squad in the Libertadores chunk, by the `club` of the squad.
export const AMERICAS_LEAGUE_CLUBS: Record<AmericasLeague, readonly string[]> = {
  ligamx: ['Cruz Azul', 'Guadalajara', 'Tigres UANL'],
  argentina: [
    'Argentinos Juniors', 'Arsenal de Sarandí', 'Boca Juniors', 'Colón', 'Defensa y Justicia',
    'Estudiantes de La Plata', 'Independiente', 'Lanús', "Newell's Old Boys", 'Racing Club', 'River Plate',
    'San Lorenzo', 'Vélez Sarsfield',
  ],
}

export const AMERICAS_LEAGUE_POOLS: Record<AmericasLeague, { fromLibertadores: readonly string[]; leftOut: readonly string[] }> = {
  ligamx: {
    fromLibertadores: ['2001-cruz-azul-lib', '2010-guadalajara-lib', '2015-tigres-uanl-lib'],
    leftOut: [],
  },
  argentina: {
    fromLibertadores: [
      '1963-boca-juniors-lib', '1964-independiente-lib', '1965-independiente-lib', '1966-river-plate-lib',
      '1967-racing-club-lib', '1968-estudiantes-de-la-plata-lib', '1969-estudiantes-de-la-plata-lib',
      '1970-estudiantes-de-la-plata-lib', '1971-estudiantes-de-la-plata-lib', '1972-independiente-lib',
      '1973-independiente-lib', '1974-independiente-lib', '1975-independiente-lib', '1976-river-plate-lib',
      '1977-boca-juniors-lib', '1978-boca-juniors-lib', '1979-boca-juniors-lib', '1984-independiente-lib',
      '1985-argentinos-juniors-lib', '1986-river-plate-lib', '1988-newell-s-old-boys-lib',
      '1992-newell-s-old-boys-lib', '1994-velez-sarsfield-lib', '1996-river-plate-lib', '2000-boca-juniors-lib',
      '2001-boca-juniors-lib', '2002-san-lorenzo-de-almagro-lib', '2003-boca-juniors-lib', '2004-boca-juniors-lib',
      '2005-boca-juniors-lib', '2007-arsenal-de-sarandi-lib', '2007-boca-juniors-lib',
      '2009-estudiantes-de-la-plata-lib', '2010-independiente-lib', '2012-boca-juniors-lib', '2014-river-plate-lib',
      '2014-san-lorenzo-lib', '2015-river-plate-lib', '2017-lanus-lib', '2018-boca-juniors-lib',
      '2018-river-plate-lib', '2019-colon-lib', '2019-river-plate-lib', '2020-defensa-y-justicia-lib',
      '2020-lanus-lib', '2023-boca-juniors-lib', '2024-racing-club-lib',
    ],
    leftOut: ['2026-estudiantes-de-la-plata-lib'],
  },
}

export function isAmericasLeague(league: League): league is AmericasLeague {
  return (AMERICAS_LEAGUES as readonly string[]).includes(league)
}

// The Argentine league champions: every squad of the `argentina` chunk that won at least one
// tournament of the plan (data-sources/argentina/editions.json, a clubSeason of kind `champion`);
// runners-up only do not count. From engine v8 on they also play the Copa Libertadores: the
// Libertadores pool is the Libertadores chunk, the Brazilian squads and these squads
// (src/data/squads.ts). tests/americas-leagues.test.ts checks the list against the plan and the
// squad files, and that the Libertadores pool holds no squad id and no club-year twice.
export const ARGENTINE_LEAGUE_CHAMPIONS: readonly string[] = [
  '1999-boca-juniors', '2002-river-plate', '2003-river-plate', '2015-boca-juniors', '2017-boca-juniors',
  '2019-racing-club', '2020-boca-juniors', '2022-boca-juniors', '2025-estudiantes-de-la-plata', '2025-platense',
  '2025-rosario-central', '2026-boca-juniors',
]

// The league champions of the `argentina` chunk, in the order of the chunk, for the Libertadores
// pool. Throws when a listed squad is missing, so the pool never shrinks silently.
export function argentineLeagueChampions(argentina: readonly Squad[]): Squad[] {
  const ids = new Set(ARGENTINE_LEAGUE_CHAMPIONS)
  const champions = argentina.filter((squad) => ids.has(squad.id))
  if (champions.length !== ids.size) {
    const found = new Set(champions.map((squad) => squad.id))
    throw new Error(`argentina: league champions missing from the chunk: ${[...ids].filter((id) => !found.has(id)).join(', ')}`)
  }
  return champions
}

// The same club in the same year, whatever the chunk and the id.
export function americasClubYearKey(squad: Pick<Squad, 'club' | 'year'>): string {
  return `${squad.club}|${squad.year}`
}

// The pool of a league: its own squads, then the Libertadores squads it reuses (in the order of the
// Libertadores chunk). Throws when a listed Libertadores squad is missing, so a pool never shrinks
// silently.
//
// `addedLater`: the ids the given edition of the chunk does not hold by design. The v7 edition of the
// Libertadores chunk has none of the squads v8 added to it (src/data/squadEditions.ts), so a game of
// PREVIOUS_ENGINE_VERSION plays the league without those; every other listed squad must be there.
export function buildAmericasLeaguePool(league: AmericasLeague, own: Squad[], libertadoresChunk: Squad[], addedLater: readonly string[] = []): Squad[] {
  const later = new Set(addedLater)
  const wanted = new Set(AMERICAS_LEAGUE_POOLS[league].fromLibertadores.filter((id) => !later.has(id)))
  const reused = libertadoresChunk.filter((squad) => wanted.has(squad.id))
  if (reused.length !== wanted.size) {
    const found = new Set(reused.map((squad) => squad.id))
    throw new Error(`${league} pool: Libertadores squads missing: ${[...wanted].filter((id) => !found.has(id)).join(', ')}`)
  }
  return [...own, ...reused]
}
