import type { Squad } from './types'

// The Copa Sudamericana pool is a list of campaigns, as the Club World Cup one: every champion and
// runner-up of the cup that the game has as a squad. The squads of the `sudamericana` chunk were
// written for this cup (finals line-ups, PR of the chunk); the others are live squads of the
// `libertadores` chunk whose club-year is a Sudamericana finalist. Never fill a gap with another
// season of the club: a missing finalist stays out (SUDAMERICANA_MISSING_FINALISTS).

export const SUDAMERICANA_TOURNAMENT_SIZE = 32

export type SudamericanaCampaignResult = 'champion' | 'runner-up'

export interface SudamericanaCampaign {
  edition: number
  result: SudamericanaCampaignResult
  squadId: string
}

export interface MissingSudamericanaFinalist {
  edition: number
  result: SudamericanaCampaignResult
  club: string
  reason: 'final-not-played-yet'
}

type Final = readonly [edition: number, championSquadId: string, runnerUpSquadId: string]

// Source: the "<year> Copa Sudamericana finals" pages of the English Wikipedia (revisions in
// data-sources/sudamericana/provenance.json). 2016: the final was never played (the Chapecoense
// air disaster); CONMEBOL awarded the title to Chapecoense at the request of Atlético Nacional.
const FINALS: readonly Final[] = [
  [2002, '2002-san-lorenzo-de-almagro-lib', '2002-atletico-nacional-sula'],
  [2003, '2003-cienciano-lib', '2003-river-plate-sula'],
  [2004, '2004-boca-juniors-lib', '2004-bolivar-sula'],
  [2005, '2005-boca-juniors-lib', '2005-pumas-unam-sula'],
  [2006, '2006-pachuca-sula', '2006-colo-colo-sula'],
  [2007, '2007-arsenal-de-sarandi-lib', '2007-america-sula'],
  [2008, '2008-internacional-sula', '2008-estudiantes-de-la-plata-sula'],
  [2009, '2009-ldu-quito-lib', '2009-fluminense-sula'],
  [2010, '2010-independiente-lib', '2010-goias-sula'],
  [2011, '2011-universidad-de-chile-lib', '2011-ldu-quito-sula'],
  [2012, '2012-sao-paulo-sula', '2012-tigre-sula'],
  [2013, '2013-lanus-sula', '2013-ponte-preta-sula'],
  [2014, '2014-river-plate-lib', '2014-atletico-nacional-sula'],
  [2015, '2015-independiente-santa-fe-lib', '2015-huracan-sula'],
  [2016, '2016-chapecoense-sula', '2016-atletico-nacional-lib'],
  [2017, '2017-independiente-sula', '2017-flamengo-sula'],
  [2018, '2018-athletico-pr-sula', '2018-junior-sula'],
  [2019, '2019-independiente-del-valle-lib', '2019-colon-lib'],
  [2020, '2020-defensa-y-justicia-lib', '2020-lanus-lib'],
  [2021, '2021-athletico-pr-sula', '2021-red-bull-bragantino-sula'],
  [2022, '2022-independiente-del-valle-sula', '2022-sao-paulo-sula'],
  [2023, '2023-ldu-quito-sula', '2023-fortaleza-sula'],
  [2024, '2024-racing-club-lib', '2024-cruzeiro-sula'],
  [2025, '2025-lanus-sula', '2025-atletico-mg-sula'],
]

export const SUDAMERICANA_CAMPAIGNS: readonly SudamericanaCampaign[] = FINALS.flatMap(([edition, champion, runnerUp]) => [
  { edition, result: 'champion' as const, squadId: champion },
  { edition, result: 'runner-up' as const, squadId: runnerUp },
])

// The 2026 final (Atlético Mineiro x Boca Juniors) is played on 21 November 2026.
export const SUDAMERICANA_MISSING_FINALISTS: readonly MissingSudamericanaFinalist[] = [
  { edition: 2026, result: 'champion', club: 'Atlético Mineiro or Boca Juniors', reason: 'final-not-played-yet' },
  { edition: 2026, result: 'runner-up', club: 'Atlético Mineiro or Boca Juniors', reason: 'final-not-played-yet' },
]

const ELIGIBLE_SQUAD_IDS = [...new Set(SUDAMERICANA_CAMPAIGNS.map((campaign) => campaign.squadId))]

export const SUDAMERICANA_SQUAD_COUNT = ELIGIBLE_SQUAD_IDS.length
export const SUDAMERICANA_PLAYER_COUNT = 971

export function buildSudamericanaPool(libertadores: readonly Squad[], sudamericana: readonly Squad[]): Squad[] {
  const available = new Map<string, Squad>()
  for (const squad of [...libertadores, ...sudamericana]) {
    if (available.has(squad.id)) throw new Error(`Duplicate Sudamericana source squad: ${squad.id}`)
    available.set(squad.id, squad)
  }
  const missing = ELIGIBLE_SQUAD_IDS.filter((squadId) => !available.has(squadId))
  if (missing.length > 0) throw new Error(`Sudamericana campaign squads missing from source data: ${missing.join(', ')}`)
  const pool = ELIGIBLE_SQUAD_IDS.map((squadId) => available.get(squadId)!)
  if (pool.length < SUDAMERICANA_TOURNAMENT_SIZE) throw new Error('Sudamericana pool requires at least 32 eligible squads')
  return pool
}

// Revision D (v8-sudamericana-expansion, docs/sudamericana-pool-cutover.md): the pool above, in its
// order, then every other squad of D's own chunk source (the frozen campaigns of the expansion:
// Copa CONMEBOL finalists, semifinalists and the 2026 final), in the order of the source. A and B
// never call it: their pool is the 48 finalists, byte for byte.
export function buildSudamericanaExpansionPool(libertadores: readonly Squad[], sudamericana: readonly Squad[]): Squad[] {
  const pool = buildSudamericanaPool(libertadores, sudamericana)
  const eligible = new Set(ELIGIBLE_SQUAD_IDS)
  return [...pool, ...sudamericana.filter((squad) => !eligible.has(squad.id))]
}
