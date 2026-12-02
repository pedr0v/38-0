import type { League, Player, Pos, Squad } from '../data/types'
import { SECTOR, type Formation, FORMATIONS } from './formations'
import { teamLabel } from '../i18n'
import { maximumWeightAssignment } from './assignment'
import { usesBundesligaHistoryCatalog, usesPositionCatalog } from './positionCatalog'

export interface SectorRatings {
  def: number
  mid: number
  atk: number
  overall: number
}

export interface TeamInfo {
  id: string
  sourceLeague?: League
  seasonCompetition?: 'league' | 'domesticCup' | 'continental' | 'worldCup'
  name: string
  shortName: string
  colors: { primary: string; secondary: string }
  ratings: SectorRatings
  // Style+formation multipliers (goals created / conceded). Neutral = 1/1.
  mods: { own: number; opp: number }
  // Momentum: EMA of recent results (win +1, loss -1). Resets every season.
  form: number
  isUser: boolean
  // Copa do Brasil only: the underdog's "cup magic" — rating-points that narrow the gap to the
  // Série A clubs (giant-killing), so a humble draft can actually go on a cup run. 0 elsewhere.
  cupEdge?: number
  // The reverse of cupEdge: rating points every opponent gains against the user, on top of the
  // "game of their lives" edge of sim.ts. Set by rivalEdgeFor from the league row
  // (LeagueProfile.rivalEdge); absent in a league whose row has none.
  rivalEdge?: number
}

function avg(ns: number[]): number {
  return ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : 0
}

export function ratingsFromXI(xi: { pos: Pos; overall: number }[]): SectorRatings {
  const by = { def: [] as number[], mid: [] as number[], atk: [] as number[] }
  for (const p of xi) by[SECTOR[p.pos]].push(p.overall)
  const def = avg(by.def)
  const mid = avg(by.mid)
  const atk = avg(by.atk)
  return { def, mid, atk, overall: def * 0.35 + mid * 0.3 + atk * 0.35 }
}

const NATURAL_ROLE_BONUS = 10_000

type SquadXI = { pos: Pos; player: Player }[]

// These league tags identify the reviewed chunks even when they are borrowed by a continental pool.
// A Champions/Libertadores copy can have the same id, but it is not an edited league squad.
const REVIEWED_LEAGUES: ReadonlySet<League> = new Set(['argentina', 'bundesliga', 'ligamx', 'ligue1', 'mls', 'seriea'])
// Literal generator fallback arrays only: e.g. MEI/VOL (primary/secondary) can be reviewed.
const GENERIC_POSITIONS = new Set(['ZAG/LD/LE', 'VOL/MEI', 'CA/PD/PE'])
// Revision C: every player of the German history batch has a detailed source label (or a dated
// position in data-sources/bundesliga/history-position-evidence.json), and a central midfielder
// (`cm`) is written VOL/MEI, the same array as the MF fallback, so in C only the two other arrays
// are fallbacks. Eight of B's 41 Bundesliga squads have VOL/MEI players too; their CPU XI is the same
// in B and in C in every formation (tests/bundesliga-history-catalog.test.ts).
const BUNDESLIGA_HISTORY_GENERIC_POSITIONS = new Set(['ZAG/LD/LE', 'CA/PD/PE'])

function assignXI(players: readonly Player[], formation: Formation, naturalOnly: boolean): SquadXI {
  const assigned = maximumWeightAssignment(
    formation.slots.length,
    players.length,
    (slotIndex, playerIndex) => {
      const pos = formation.slots[slotIndex].pos
      const player = players[playerIndex]
      if (player.pos.includes(pos)) return NATURAL_ROLE_BONUS + player.overall
      // Legacy emergency rule: never move a goalkeeper outfield or an outfielder into goal.
      if (naturalOnly || pos === 'GOL' || player.pos.includes('GOL')) return null
      return player.overall - 6
    },
  )
  return assigned.flatMap((playerIndex, slotIndex) => {
    if (playerIndex === null) return []
    const pos = formation.slots[slotIndex].pos
    const player = players[playerIndex]
    const penalty = player.pos.includes(pos) ? 0 : 6
    return [{ pos, player: { ...player, overall: player.overall - penalty } }]
  })
}

// The global assignment is important for flexible players: an LD/ZAG at LD must not strand ZAG.
export function bestXI(squad: Squad, formation: Formation = FORMATIONS[1], catalogRevision?: string): SquadXI {
  if (!usesPositionCatalog(catalogRevision) || !squad.league || !REVIEWED_LEAGUES.has(squad.league)) {
    return assignXI(squad.players, formation, false)
  }
  const historyRules = usesBundesligaHistoryCatalog(catalogRevision) && squad.league === 'bundesliga'
  const generic = historyRules ? BUNDESLIGA_HISTORY_GENERIC_POSITIONS : GENERIC_POSITIONS
  const qualified = squad.players.filter((player) => !generic.has(player.pos.join('/')))
  for (const candidate of [formation, ...FORMATIONS.filter((f) => f.id !== formation.id)]) {
    if (candidate.slots.length !== 11) continue
    const xi = assignXI(qualified, candidate, true)
    if (xi.length === 11) return xi
  }
  throw new Error(`No natural XI for reviewed squad ${squad.id}`)
}

// Pot strength keeps its own legacy ordering rule, including on the revised roster data.
export function squadRatings(squad: Squad): SectorRatings {
  return ratingsFromXI(bestXI(squad).map((e) => ({ pos: e.pos, overall: e.player.overall })))
}

// Nominal XI of an opponent squad (for attributing their goals).
export function xiEntries(squad: Squad, formation: Formation = FORMATIONS[1], catalogRevision?: string): { pos: Pos; name: string; overall: number }[] {
  return bestXI(squad, formation, catalogRevision).map((e) => ({ pos: e.pos, name: e.player.name, overall: e.player.overall }))
}

export function squadToTeam(squad: Squad, catalogRevision?: string): TeamInfo {
  return squadOpponent(squad, catalogRevision).team
}

export function squadOpponent(squad: Squad, catalogRevision?: string) {
  const xi = xiEntries(squad, FORMATIONS[1], catalogRevision)
  const team: TeamInfo = {
    id: squad.id,
    sourceLeague: squad.league ?? 'brasileirao',
    name: teamLabel(squad.club, squad.year),
    shortName: squad.shortName,
    colors: squad.colors,
    ratings: ratingsFromXI(xi),
    mods: { own: 1, opp: 1 },
    form: 0,
    isUser: false,
  }
  return { team, xi }
}
