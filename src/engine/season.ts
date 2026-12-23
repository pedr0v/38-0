import { shuffle, type Rng } from './rng'
import { doubleRoundRobin, libertadoresGroupFixtures, singleRoundRobin, twoZoneRoundRobin, type Fixture } from './schedule'
import {
  applyResult, emptyTable, simMatch, simExtraTime, sortTable, pickScorers, pickAssist, isCupMode,
  type MatchScore, type Mode, type League, type TableRow, type XIEntry,
} from './sim'
import type { MatchIncident } from './roster'
import { SECTOR } from './formations'
import { simulatePenaltyIncidents, weightedPenaltyOrder } from './penalties'
import { simulateOwnGoalEvents } from './ownGoals'
import { ratingsFromXI, type TeamInfo } from './team'
import { L } from '../i18n'
import {
  allSeasonCompetitions, leagueProfile, regularPhaseShape, seasonCalendarCompetitionsFor, seasonCalendarFor, seasonCompetitionsFor,
  type LocalizedNames, type RegularPhaseFormat,
} from './leagues'
import {
  EURO_GROUP_IDS,
  compareEuroThirdPlaceRows,
  euroRoundOf16Pairings,
  type EuroGroupId,
  type EuroRankedGroup,
} from '../euro'

export interface GoalEvent {
  minute: number
  team: 'user' | 'opp'
  scorer: string
  assist?: string
  penalty?: boolean
  ownGoal?: boolean
}

export interface UserMatch {
  opponent: number
  home: boolean
  score: MatchScore // always in the real home/away perspective
  scorers: string[] // your scorers
  oppScorers: string[] // their scorers
  events: GoalEvent[] // goals in minute order, for the live broadcast
  label: string // "Rodada 12" | "Quartas — ida" etc.
  incidents?: MatchIncident[] // Manager Mode: cards, injuries and post-match returns
  et?: { us: number; them: number } // goals in extra time, when a knockout went past 90'
  pens?: { won: boolean; us: number; them: number } // shootout result, when still level after ET
  shootout?: { side: 'us' | 'them'; taker: string; scored: boolean }[] // kick-by-kick, user POV
  aggregate?: { us: number; them: number } // two-legged aggregate, user perspective
  tieOutcome?: 'advanced' | 'eliminated' | 'champion' // knockout verdict after this match
}

// The user-perspective outcome of one match. A knockout settled on PENALTIES is a win or a loss —
// NEVER a draw — even though the 90'/120' goals are level (m.pens carries who went through). Extra
// time is already folded into m.score, so anything else just reads the scoreline. Shared by the
// live broadcast, the history list and the final paper so they can never disagree (this is what the
// "EMPATE shown for a shootout elimination" regression was).
export function userMatchOutcome(m: UserMatch): 'win' | 'draw' | 'loss' {
  if (m.pens) return m.pens.won ? 'win' : 'loss'
  const gf = m.home ? m.score.homeGoals : m.score.awayGoals
  const ga = m.home ? m.score.awayGoals : m.score.homeGoals
  return gf > ga ? 'win' : gf === ga ? 'draw' : 'loss'
}

export type SeasonCompetitionKey = 'league' | 'domesticCup' | 'continental' | 'worldCup'

export interface SeasonCompetitionSummary {
  key: SeasonCompetitionKey
  name: string
  played: number
  w: number
  d: number
  l: number
  gf: number
  ga: number
  trophy: boolean
  status: string
  position?: number
}

// The stored label prefixes of every Season-style competition in the league table. A label names its
// competition in Portuguese and is parsed back from saves, so the labels never change.
const SEASON_LABELS = (() => {
  const competitions = allSeasonCompetitions()
  const labels = (key: Exclude<SeasonCompetitionKey, 'worldCup'>) => [...new Set(competitions.map((item) => item[key].label))]
  const spellings = (key: Exclude<SeasonCompetitionKey, 'worldCup'>) => [...new Set(competitions.flatMap((item) => [item[key].label, ...(item[key].aliases ?? [])].map((text) => text.toLowerCase())))]
  return {
    domesticCup: labels('domesticCup'),
    continental: labels('continental'),
    display: { domesticCup: spellings('domesticCup'), continental: spellings('continental'), league: spellings('league') },
  }
})()

export function seasonFixtureCompetition(label: string, _league: League): SeasonCompetitionKey {
  void _league
  if (label.includes('Copa do Mundo')) return 'worldCup'
  if (SEASON_LABELS.domesticCup.some((name) => label.includes(name))) return 'domesticCup'
  if (SEASON_LABELS.continental.some((name) => label.includes(name))) return 'continental'
  return 'league'
}

const localized = (names: LocalizedNames): string => L(names.pt, names.en, names.es)

export function seasonCompetitionName(league: League, key: SeasonCompetitionKey): string {
  if (key === 'worldCup') return L('Copa do Mundo', 'World Cup', 'Copa del Mundo')
  return localized(seasonCompetitionsFor(league)[key].name)
}

function displayCompetitionPart(part: string, league: League): string {
  const lower = part.toLowerCase()
  const names = (spellings: string[]) => spellings.some((name) => lower.includes(name))
  if (/copa do mundo/i.test(part)) return seasonCompetitionName(league, 'worldCup')
  if (names(SEASON_LABELS.display.domesticCup)) return seasonCompetitionName(league, 'domesticCup')
  if (names(SEASON_LABELS.display.continental)) return seasonCompetitionName(league, 'continental')
  if (names(SEASON_LABELS.display.league)) return seasonCompetitionName(league, 'league')
  return part
}

function displayRoundPart(part: string): string {
  const compact = part.trim()
  const ordinal = compact.match(/^(\d+)ª rodada$/i)
  if (ordinal) return L(`${ordinal[1]}ª rodada`, `Matchday ${ordinal[1]}`, `Jornada ${ordinal[1]}`)
  const round = compact.match(/^rodada\s+(\d+)$/i)
  if (round) return L(`Rodada ${round[1]}`, `Round ${round[1]}`, `Jornada ${round[1]}`)
  return compact
}

function displayStagePart(part: string): string {
  const compact = part.trim()
  const leg = compact.match(/^(.*?)\s+—\s+(ida|volta|1st leg|2nd leg|vuelta)$/i)
  if (leg) {
    const translatedStage = displayStagePart(leg[1])
    const translatedLeg = /ida|1st/i.test(leg[2]) ? L('ida', '1st leg', 'ida') : L('volta', '2nd leg', 'vuelta')
    return `${translatedStage} — ${translatedLeg}`
  }
  const lower = compact.toLowerCase()
  if (lower === 'grupos') return L('grupos', 'group stage', 'grupos')
  if (lower === 'fase de liga') return L('fase de liga', 'league phase', 'fase de liga')
  if (lower === 'final') return L('FINAL', 'FINAL', 'FINAL')
  if (lower === 'play-off') return L('play-off', 'play-off', 'play-off')
  if (lower === '16 avos') return L('16 avos', 'Round of 32', '16avos')
  if (lower === 'oitavas') return L('oitavas', 'Round of 16', 'octavos')
  if (lower === 'quartas') return L('quartas', 'quarterfinals', 'cuartos')
  if (lower === 'semifinal') return L('semifinal', 'semifinal', 'semifinal')
  const phase = lower.match(/^(\d+)ª fase$/)
  if (phase) return L(`${phase[1]}ª fase`, `Round ${phase[1]}`, `Fase ${phase[1]}`)
  return displayRoundPart(compact)
}

export function seasonFixtureDisplayLabel(label: string, league: League): string {
  return label
    .split('·')
    .map((part, index) => index === 0 ? displayCompetitionPart(part.trim(), league) : displayStagePart(part))
    .join(' · ')
}

export interface Tie {
  a: number // higher seed (decides at home and holds the tiebreak advantage)
  b: number // lower seed (hosts the one-off matches in the single-leg early phases)
  // Single-leg phases: the only match, b at home (a at home when seedHostsSingleLeg(); read it with
  // singleLegGoals()). Two-legged: first leg (b at home)
  g1?: MatchScore
  g2?: MatchScore // second leg: a at home
  winner?: number
  decidedByCampaign?: boolean // aggregate tied → advanced on best seed (2002 rule)
  decidedByPens?: boolean // single-leg draw → settled on penalties
  pens?: { a: number; b: number } // the shootout scoreline (a's kicks vs b's), when decidedByPens
  shootout?: Kick[] // the kick-by-kick sequence, for the live shootout broadcast
  et?: { a: number; b: number } // goals scored in extra time (after a 90' draw)
  aet?: boolean // decided in extra time (a golden/late goal), before any shootout
}

// One penalty in a shootout: which side took it, who, and whether it went in.
export interface Kick {
  side: 'a' | 'b'
  taker: string
  scored: boolean
}

// Copa do Brasil 2026 ladder (faithful to the real format): four single-match rounds, then the
// 5th phase is the first two-legged round — where the Série A heavyweights parachute in. Two legs
// through the semis; the FINAL is a single match. Your team always enters in phase 1.
export type Stage =
  | 'phase1' | 'phase2' | 'phase3' | 'phase4' | 'phase5'
  | 'faround1' | 'faround2' | 'faround3' | 'faround4' | 'faround5' // FA Cup rounds
  | 'wcround32' // World Cup: knockout opens at the round of 32
  | 'championsplayoff' // Champions: 9th-24th league-phase clubs play for the round of 16
  | 'playoff' // Sudamericana: group runners-up meet group thirds for a place in the round of 16
  | 'round16' | 'quarterfinals' | 'semifinals' | 'final'

const TWO_LEGGED: Stage[] = ['phase5', 'championsplayoff', 'playoff', 'round16', 'quarterfinals', 'semifinals', 'final']
export const isTwoLegged = (stage: Stage): boolean => TWO_LEGGED.includes(stage)

// Whether a stage is decided by a SINGLE match in this competition. The FA Cup and the World Cup
// are single matches all the way (draws → penalties). The Copa do Brasil's phases 1–4 and one-off
// FINAL are single; the 2002 knockout final stays two-legged. A regular phase + knockout format
// (the `regularPhase` of the season) with `knockoutLegs: 1` plays every stage as one game.
export function singleLegStage(stage: Stage, mode: Mode, format?: RegularPhaseFormat): boolean {
  if (mode === 'facup' || mode === 'worldcup' || mode === 'euro' || mode === 'copaamerica' || mode === 'clubworldcup') return true
  if (mode === 'champions') return stage === 'final'
  if (seedHostsSingleLeg(mode, format)) return true
  if (!isTwoLegged(stage)) return true
  // Copa do Brasil and the modern Libertadores and Sudamericana: two legs everywhere, a one-off final.
  return stage === 'final' && (mode === 'copadobrasil' || mode === 'libertadores' || mode === 'sudamericana')
}

// The cups play a one-off game at the ground of the weaker side (tie.b). The single games of a
// regular phase + knockout format are the reward of the better campaign: the better seed (tie.a)
// hosts them.
export function seedHostsSingleLeg(mode: Mode, format?: RegularPhaseFormat): boolean {
  return mode === 'knockout2002' && format?.knockoutLegs === 1
}

// The 90-minute goals of a single-leg tie from the tie's own sides, whoever hosted it.
export function singleLegGoals(tie: Tie, seedHosts: boolean): { a: number; b: number } | undefined {
  if (!tie.g1) return undefined
  return seedHosts
    ? { a: tie.g1.homeGoals, b: tie.g1.awayGoals }
    : { a: tie.g1.awayGoals, b: tie.g1.homeGoals }
}

const NEUTRAL_CLUB_FINAL_MODES = new Set<Mode>(['champions', 'facup', 'copadobrasil', 'libertadores', 'sudamericana'])

export function neutralVenueForCompetition(mode: Mode, league: League): boolean {
  return (mode === 'worldcup' && (league === 'selecoes' || league === 'wc2026'))
    || (mode === 'euro' && league === 'euro')
    || mode === 'copaamerica' || mode === 'clubworldcup'
}

export function neutralVenueForClubFinal(mode: Mode, stage: Stage): boolean {
  return (mode === 'facup' && stage === 'semifinals')
    || (stage === 'final' && NEUTRAL_CLUB_FINAL_MODES.has(mode))
}

function finalStageLabel(label: string): boolean {
  const compact = label.toLowerCase()
  return !/semi[-\s]?final/.test(compact) && /(^|[·\s])final($|[\s—])/.test(compact)
}

function semifinalStageLabel(label: string): boolean {
  return /semi[-\s]?final/.test(label.toLowerCase())
}

export function neutralVenueForMatchLabel(mode: Mode, league: League, label: string): boolean {
  if (neutralVenueForCompetition(mode, league)) return true
  const key = seasonFixtureCompetition(label, league)
  if (key === 'worldCup') return true
  if (semifinalStageLabel(label)) {
    return mode === 'facup' || (key === 'domesticCup' && neutralVenueForClubFinal(seasonCompetitionsFor(league).domesticCup.mode, 'semifinals'))
  }
  if (!finalStageLabel(label)) return false
  if (key === 'domesticCup' || key === 'continental') return true
  return neutralVenueForClubFinal(mode, 'final')
}

export function neutralVenueForSeasonFixture(s: { mode: Mode; league: League }, f: { label: string }): boolean {
  return neutralVenueForMatchLabel(s.mode, s.league, f.label)
}

export function neutralVenueForPlayoffStage(s: { mode: Mode; league: League }, stage: Stage): boolean {
  return neutralVenueForCompetition(s.mode, s.league) || neutralVenueForClubFinal(s.mode, stage)
}

// ───────── Seeded group stage ─────────
// Seeded four-team groups shared by the World Cup, Euro and Libertadores formats.
// Libertadores: 32 clubs in 8 groups of 4, six mirrored ida-e-volta matchdays. Top 2 advance.
export interface WCGroup {
  teams: number[] // 4 global team indices
  table: TableRow[] // emptyTable(4): row.team is the LOCAL index 0..3 into `teams`
}
export interface GroupStage {
  groups: WCGroup[]
  userGroup: number // which group holds the user
  fixtures: Fixture[][] // LOCAL indices, shared by all groups
  round: number // next matchday to play
}

export interface SeasonCalendarFixture extends Fixture {
  label: string
  table: boolean
  tableKey?: SeasonCompetitionKey
  roundFixtures?: Fixture[]
  tieId?: string
  tieLeg?: 1 | 2
}

export interface PlayoffState {
  stage: Stage
  leg: 1 | 2
  ties: Tie[]
  seedOrder: number[] // ALL team indices by strength (strongest first) — global seeding for tiebreaks
  entrants?: Partial<Record<Stage, number[]>> // clubs that parachute in at the start of each stage (cup)
  bracketLock?: Stage // the round at which the field is fixed into a seeded bracket (played down after)
  rounds?: { stage: Stage; ties: Tie[] }[] // resolved rounds, in play order — drives the bracket tree
}

export type Phase = 'league' | 'playoffs' | 'champion' | 'eliminated' | 'failed'

export interface SeasonState {
  id: number // season identity (rematch = new id)
  mode: Mode
  league: League
  teams: TeamInfo[]
  xiByTeam: XIEntry[][] // nominal XI of each team (for attributing goals)
  // Hot/cold streaks for the user's players (keyed by name). Scoring lifts form,
  // droughts cool it; worth up to ±3 effective rating.
  playerForm: Record<string, number>
  // Easter egg bookkeeping (fantasy mode): the Flamengo 2009 keeper got arrested.
  brunoArrested?: boolean
  userIndex: number
  fixtures: Fixture[][]
  // The regular phase + knockout format this season plays, when its league row (or the caller)
  // gives one. Unset = the 2002 Brasileirão, and every other mode. Read the format here, not in the
  // league table: a season keeps the format it started with.
  regularPhase?: RegularPhaseFormat
  zones?: number[][] // two-zone formats: the team indices of each zone (the user is in zone 0)
  seasonSchedule?: SeasonCalendarFixture[]
  seasonTables?: Partial<Record<SeasonCompetitionKey, TableRow[]>>
  seasonCompetitionTeams?: Partial<Record<SeasonCompetitionKey, number[]>>
  seasonEliminated?: Partial<Record<SeasonCompetitionKey, boolean>>
  seasonTieScores?: Record<string, { key: SeasonCompetitionKey; gf: number; ga: number }>
  worldCupDeclined?: boolean
  round: number // next round to play (0-based)
  table: TableRow[]
  history: UserMatch[]
  phase: Phase
  playoffs?: PlayoffState
  groups?: GroupStage // Seeded group stage (phase 'league' until it resolves)
  worldCupDraftDone?: boolean // Season Mode: mid-calendar national-team call-up draft.
  worldCupTeam?: TeamInfo
  worldCupXI?: XIEntry[]
  worldCupDrafted?: string[] // The names of the call-up by drafted slot, when `worldCupXI` plays them in another order.
  clubPlayerFormBeforeWorldCup?: Record<string, number>
  worldCupPlayerForm?: Record<string, number>
  // Rankings for the whole championship. Key: "<teamIdx>|<name>".
  goals: Record<string, number>
  assists: Record<string, number>
  midSeasonDraftDone?: boolean // Manager Mode: one three-player reinforcement window per campaign.
}

export function managerMidSeasonDraftReady(s: SeasonState, fallbackCampaignTarget: number): boolean {
  if (s.midSeasonDraftDone) return false
  const leagueRound = leagueProfile(s.league).midSeasonDraftLeagueRound
  if (leagueRound !== undefined && s.mode === 'season') {
    const leagueMatches = s.history.filter((m) => seasonFixtureCompetition(m.label, s.league) === 'league').length
    return leagueMatches >= leagueRound
  }
  if (leagueRound !== undefined && s.mode === 'roundRobin') {
    return s.history.length >= leagueRound
  }
  return s.history.length >= Math.max(1, Math.floor(fallbackCampaignTarget / 2))
}

let seasonCounter = 0

export function createSeason(
  mode: Mode,
  league: League,
  user: TeamInfo,
  userXI: XIEntry[],
  opponents: { team: TeamInfo; xi: XIEntry[] }[],
  rng: Rng,
  // `regularPhase` plays the 'knockout2002' mode in that format instead of the one of the league row.
  options?: { regularPhase?: RegularPhaseFormat },
): SeasonState {
  const teams = [user, ...opponents.map((o) => o.team)]
  for (const t of teams) t.form = 0 // momentum resets every season
  const n = teams.length
  const regularPhase = mode === 'knockout2002' ? options?.regularPhase ?? leagueProfile(league).regularPhase : undefined
  const schedule = regularPhase ? regularPhaseSchedule(regularPhase, teams, rng) : undefined
  const zones = schedule?.zones
  // The pure cups (Copa do Brasil, FA Cup) have no league phase — straight into the knockout ladder.
  // National-team tournaments run their own group fixtures, not one all-team table.
  const fixtures =
    isCupMode(mode) || mode === 'worldcup' || mode === 'euro' || mode === 'copaamerica' || mode === 'clubworldcup' || mode === 'libertadores' || mode === 'sudamericana' || mode === 'champions' ? []
      : mode === 'roundRobin' ? doubleRoundRobin(n)
      : schedule ? schedule.fixtures // already shuffled, in the order of the format rules
      : singleRoundRobin(n)
  const scheduledFixtures =
    mode === 'roundRobin' || schedule ? fixtures : shuffle(fixtures, rng).map((round) => shuffle(round, rng))
  const s: SeasonState = {
    id: ++seasonCounter,
    mode,
    league,
    teams,
    xiByTeam: [userXI, ...opponents.map((o) => o.xi)],
    playerForm: {},
    userIndex: 0,
    fixtures: scheduledFixtures,
    round: 0,
    table: emptyTable(n, league),
    history: [],
    phase: 'league',
    goals: {},
    assists: {},
  }
  // Only a season with a format carries these keys: the state of every other season is unchanged.
  if (regularPhase) s.regularPhase = regularPhase
  if (zones) s.zones = zones
  if (mode === 'copadobrasil') startCup(s)
  else if (mode === 'facup') startFACup(s)
  else if (mode === 'worldcup' || mode === 'euro' || mode === 'copaamerica' || mode === 'clubworldcup' || mode === 'libertadores' || mode === 'sudamericana') startSeededGroupStage(s, rng)
  else if (mode === 'champions') startChampionsMode(s)
  else if (mode === 'season') startSeasonMode(s, rng)
  return s
}

// The zone draw of a two-zone format. The user is in zone 0. The other clubs are taken by strength:
// the strongest goes to zone 1, and of each following pair a coin flip sends one club to each zone,
// so the two zones are as strong as each other. One table has no zones.
function drawZones(format: RegularPhaseFormat, teams: TeamInfo[], rng: Rng): number[][] | undefined {
  regularPhaseShape(format) // throws on a format that cannot be played
  if (teams.length !== format.teams) {
    throw new Error(`the regular phase needs a field of ${format.teams} clubs (received ${teams.length})`)
  }
  if (format.zones === 1) return undefined
  const others = teams.map((_, index) => index).slice(1)
    .sort((x, y) => teams[y].ratings.overall - teams[x].ratings.overall)
  const zones: number[][] = [[0], [others[0]]]
  for (let i = 1; i + 1 < others.length; i += 2) {
    const first = rng() < 0.5 ? 0 : 1
    zones[first].push(others[i])
    zones[1 - first].push(others[i + 1])
  }
  return zones
}

// The rounds of the regular phase, before createSeason shuffles their order and the games of each.
function regularPhaseFixtures(format: RegularPhaseFormat, zones: number[][] | undefined, rng: Rng): Fixture[][] {
  if (!zones) return format.zoneLegs === 2 ? doubleRoundRobin(format.teams) : singleRoundRobin(format.teams)
  // The schedule pairs the zones by position (the rest games are A[i] v B[i]). The draw leaves the
  // user and the strongest club at position 0, so the positions are shuffled here: otherwise the
  // user would meet the strongest club of the other zone in every season.
  return twoZoneRoundRobin(shuffle(zones[0], rng), shuffle(zones[1], rng), format.zoneLegs, format.interzoneRounds)
}

// The zones and the scheduled rounds of the regular phase of a format, drawn for a field whose club 0
// goes to zone 0 (the user in a season, the first seat in a multiplayer room). rng is consumed in the
// order of the format rules: zone coin flips, zone positions, rounds, games of each round.
export function regularPhaseSchedule(format: RegularPhaseFormat, teams: TeamInfo[], rng: Rng): { zones?: number[][]; fixtures: Fixture[][] } {
  const zones = drawZones(format, teams, rng)
  const fixtures = shuffle(regularPhaseFixtures(format, zones, rng), rng).map((round) => shuffle(round, rng))
  return zones ? { zones, fixtures } : { fixtures }
}

// The standings of the league phase, one table per zone (a season without zones has one table).
// Each is sorted by the rule of the season's table.
export function zoneStandings(s: SeasonState): TableRow[][] {
  if (!s.zones) return [sortTable(s.table, s.league)]
  return s.zones.map((zone) => sortTable(zone.map((team) => s.table[team]), s.league))
}

function startSeasonMode(s: SeasonState, rng: Rng): void {
  s.phase = 'league'
  s.fixtures = []
  s.seasonSchedule = buildSeasonSchedule(s, rng)
  s.round = 0
}

function startChampionsMode(s: SeasonState): void {
  s.phase = 'league'
  s.fixtures = []
  s.seasonSchedule = buildChampionsSchedule(s)
  s.round = 0
}

function activeRows(table: TableRow[], teams?: number[]): TableRow[] {
  const allow = teams ? new Set(teams) : null
  return table.filter((row) => (allow ? allow.has(row.team) : true) && row.w + row.d + row.l > 0)
}

function seasonTable(s: SeasonState, key: SeasonCompetitionKey): TableRow[] | undefined {
  return key === 'league' ? s.table : s.seasonTables?.[key]
}

export function seasonCompetitionTable(s: SeasonState, key: SeasonCompetitionKey): TableRow[] {
  const table = seasonTable(s, key)
  if (!table) return []
  return sortTable(activeRows(table, s.seasonCompetitionTeams?.[key]), key === 'league' ? s.league : undefined)
}

function applyFixtureTables(s: SeasonState, f: SeasonCalendarFixture, home: number, away: number, score: MatchScore): void {
  if (f.table) applyResult(s.table, home, away, score)
  if (f.tableKey) {
    const table = seasonTable(s, f.tableKey)
    if (table) applyResult(table, home, away, score)
  }
}

function dropFutureCompetitionFixtures(s: SeasonState, key: SeasonCompetitionKey): void {
  if (!s.seasonSchedule) return
  s.seasonSchedule = s.seasonSchedule.filter((f, i) => i <= s.round || seasonFixtureCompetition(f.label, s.league) !== key)
}

function dropFutureCompetitionFixturesWhere(s: SeasonState, key: SeasonCompetitionKey, pred: (f: SeasonCalendarFixture) => boolean): void {
  if (!s.seasonSchedule) return
  s.seasonSchedule = s.seasonSchedule.filter((f, i) => i <= s.round || seasonFixtureCompetition(f.label, s.league) !== key || !pred(f))
}

export function declineSeasonWorldCup(s: SeasonState): void {
  s.worldCupDraftDone = true
  s.worldCupDeclined = true
  if (s.seasonSchedule) {
    s.seasonSchedule = s.seasonSchedule.filter((f, i) => i < s.round || seasonFixtureCompetition(f.label, s.league) !== 'worldCup')
  }
  if (s.seasonSchedule && s.round >= s.seasonSchedule.length) finishSeasonMode(s)
}

function seasonFixtureMode(s: SeasonState, f: SeasonCalendarFixture): Mode {
  const key = seasonFixtureCompetition(f.label, s.league)
  if (key === 'worldCup') return 'worldcup'
  if (key === 'domesticCup' || key === 'continental') return seasonCompetitionsFor(s.league)[key].mode
  return s.mode
}

function singleFixtureNeedsExtraTime(mode: Mode): boolean {
  return mode === 'worldcup' || mode === 'euro' || mode === 'copaamerica' || mode === 'clubworldcup' || mode === 'facup' || mode === 'libertadores' || mode === 'sudamericana' || mode === 'champions'
}

function applySeasonKnockoutOutcome(s: SeasonState, f: SeasonCalendarFixture, m: UserMatch, rng: Rng): void {
  if (!f.tieId || !f.tieLeg) return
  const key = seasonFixtureCompetition(f.label, s.league)
  const totals = scoreTotals(m)
  const prev = s.seasonTieScores?.[f.tieId] ?? { key, gf: 0, ga: 0 }
  const next = { key, gf: prev.gf + totals.gf, ga: prev.ga + totals.ga }
  s.seasonTieScores = { ...(s.seasonTieScores ?? {}), [f.tieId]: next }
  if (f.tieLeg !== 2) return
  const single = !f.label.includes('— ida') && !f.label.includes('— volta')
  if (next.gf === next.ga && !m.pens) {
    const mode = seasonFixtureMode(s, f)
    const aggregateNeedsExtraTime = !single && mode === 'champions'
    if ((single && singleFixtureNeedsExtraTime(mode)) || aggregateNeedsExtraTime) {
      const home = f.home
      const away = f.away
      const et = simExtraTime(fixtureTeam(s, home, f.label), fixtureTeam(s, away, f.label), rng, neutralVenueForSeasonFixture(s, f))
      const us = home === s.userIndex ? et.homeGoals : et.awayGoals
      const them = home === s.userIndex ? et.awayGoals : et.homeGoals
      const tie: Tie = { a: s.userIndex, b: m.opponent, g1: m.score, et: { a: us, b: them } }
      m.et = { us, them }
      foldExtraTime(s, m, tie, m.opponent, rng, f.label)
      next.gf += us
      next.ga += them
      s.seasonTieScores = { ...(s.seasonTieScores ?? {}), [f.tieId]: next }
    }
    if (next.gf === next.ga) {
      const shootout = runShootoutWithXI(
        s.userIndex,
        m.opponent,
        fixtureXI(s, s.userIndex, f.label),
        fixtureXI(s, m.opponent, f.label),
        rng,
      )
      m.pens = { won: shootout.winner === s.userIndex, us: shootout.a, them: shootout.b }
      m.shootout = shootout.kicks.map((k) => ({ side: k.side === 'a' ? 'us' : 'them', taker: k.taker, scored: k.scored }))
    }
  }
  const lost = next.gf < next.ga || (next.gf === next.ga && userMatchOutcome(m) === 'loss')
  if (!single) m.aggregate = { us: next.gf, them: next.ga }
  m.tieOutcome = lost ? 'eliminated' : f.label.includes('FINAL') ? 'champion' : 'advanced'
  if (!lost) return
  s.seasonEliminated = { ...(s.seasonEliminated ?? {}), [key]: true }
  dropFutureCompetitionFixtures(s, key)
}

function tablePosition(s: SeasonState, key: SeasonCompetitionKey): number {
  return seasonCompetitionTable(s, key).findIndex((row) => row.team === s.userIndex) + 1
}

function setSeasonFixtureOpponent(s: SeasonState, f: SeasonCalendarFixture, opponent: number): void {
  const userHome = f.home === s.userIndex
  f.home = userHome ? s.userIndex : opponent
  f.away = userHome ? opponent : s.userIndex
}

function adjacentPairsBySeedOrder(seedOrder: number[], winners: number[]): Tie[] {
  assertEvenUniqueField('adjacent knockout round', winners)
  const pos = (t: number) => seedOrder.indexOf(t)
  const ties: Tie[] = []
  for (let i = 0; i < winners.length; i += 2) {
    const [x, y] = [winners[i], winners[i + 1]]
    const a = pos(x) <= pos(y) ? x : y
    ties.push({ a, b: a === x ? y : x })
  }
  return ties
}

function simulateChampionsPathOpponents(s: SeasonState, seedOrder: number[], startStage: Stage, ties: Tie[], rng: Rng): { stage: Stage; opponent: number }[] {
  const path: { stage: Stage; opponent: number }[] = []
  let stage = startStage
  let current = ties
  while (true) {
    const winners: number[] = []
    for (const tie of current) {
      const hasUser = tie.a === s.userIndex || tie.b === s.userIndex
      if (hasUser) {
        path.push({ stage, opponent: tie.a === s.userIndex ? tie.b : tie.a })
        tie.winner = s.userIndex
        winners.push(s.userIndex)
      } else {
        winners.push(simulateNonUserTwoLegTie(s, tie, rng, 'champions', false))
      }
    }
    if (stage === 'final') return path
    const next = NEXT_STAGE[stage]
    current = stage === 'championsplayoff'
      ? championsRound16Ties(seedOrder, winners, rng)
      : adjacentPairsBySeedOrder(seedOrder, winners)
    stage = next
  }
}

function applySeasonChampionsDraw(s: SeasonState, rng: Rng): void {
  const seedOrder = seasonCompetitionTable(s, 'continental').map((row) => row.team)
  const position = seedOrder.indexOf(s.userIndex) + 1
  if (position <= 0 || position > 24) {
    s.seasonEliminated = { ...(s.seasonEliminated ?? {}), continental: true }
    dropFutureCompetitionFixtures(s, 'continental')
    return
  }

  const playoffTies = championsPlayoffTies(seedOrder, rng)
  const directRound16 = position <= 8
  const startStage: Stage = directRound16 ? 'round16' : 'championsplayoff'
  const path = directRound16
    ? simulateChampionsPathOpponents(
        s,
        seedOrder,
        'round16',
        championsRound16Ties(seedOrder, playoffTies.map((tie) => simulateNonUserTwoLegTie(s, tie, rng, 'champions', false)), rng),
        rng,
      )
    : simulateChampionsPathOpponents(s, seedOrder, startStage, playoffTies, rng)

  if (directRound16) dropFutureCompetitionFixturesWhere(s, 'continental', (fixture) => fixture.label.includes('play-off'))
  const labelForStage = (stage: Stage): string =>
    stage === 'championsplayoff' ? 'play-off'
      : stage === 'round16' ? 'oitavas'
        : stage === 'quarterfinals' ? 'quartas'
          : stage === 'semifinals' ? 'semifinal'
            : 'FINAL'
  for (const item of path) {
    const stageLabelText = labelForStage(item.stage)
    for (const f of s.seasonSchedule ?? []) {
      if (seasonFixtureCompetition(f.label, s.league) !== 'continental') continue
      if (stageLabelText === 'FINAL' ? f.label === 'Champions · FINAL' : f.label.includes(`Champions · ${stageLabelText}`)) {
        setSeasonFixtureOpponent(s, f, item.opponent)
      }
    }
  }
}

function applySeasonPhaseOutcome(s: SeasonState, f: SeasonCalendarFixture, m: UserMatch, rng: Rng): void {
  applySeasonKnockoutOutcome(s, f, m, rng)

  const key = seasonFixtureCompetition(f.label, s.league)
  // Only the leagues with a Season calendar of their own run these continental phases here.
  const continentalFormat = leagueProfile(s.league).season ? seasonCalendarCompetitionsFor(s.league).continental.format : undefined
  if (key === 'continental' && continentalFormat === 'groups' && f.label.includes('grupos')) {
    const played = s.history.filter((match) => seasonFixtureCompetition(match.label, s.league) === 'continental' && match.label.includes('grupos')).length
    if (played >= 6 && tablePosition(s, 'continental') > 2) {
      s.seasonEliminated = { ...(s.seasonEliminated ?? {}), continental: true }
      dropFutureCompetitionFixtures(s, 'continental')
    }
  }

  if (key === 'continental' && continentalFormat === 'leaguePhase' && f.label.includes('fase de liga')) {
    const played = s.history.filter((match) => seasonFixtureCompetition(match.label, s.league) === 'continental' && match.label.includes('fase de liga')).length
    if (played >= 8) {
      const pos = tablePosition(s, 'continental')
      if (pos <= 0 || pos > 24) {
        s.seasonEliminated = { ...(s.seasonEliminated ?? {}), continental: true }
        dropFutureCompetitionFixtures(s, 'continental')
      } else {
        applySeasonChampionsDraw(s, rng)
      }
    }
  }

  if (key === 'worldCup' && f.label.includes('grupos')) {
    const played = s.history.filter((match) => seasonFixtureCompetition(match.label, s.league) === 'worldCup' && match.label.includes('grupos')).length
    if (played >= 3 && tablePosition(s, 'worldCup') > 2) {
      s.seasonEliminated = { ...(s.seasonEliminated ?? {}), worldCup: true }
      dropFutureCompetitionFixtures(s, 'worldCup')
    }
  }
}

function championsParticipants(s: SeasonState, opponents: number[]): number[] {
  return [s.userIndex, ...strongFirst(s, opponents).slice(0, 35)]
}

function championsPots(s: SeasonState, participants: number[]): number[][] {
  const others = strongFirst(s, participants.filter((team) => team !== s.userIndex))
  return [
    [s.userIndex, ...others.slice(0, 8)],
    others.slice(8, 17),
    others.slice(17, 26),
    others.slice(26, 35),
  ]
}

// Valid 36-team league-phase blueprint. Indices address championsPots(...).flat(): four pots of
// nine teams. Across these eight perfect matchings every team has eight unique opponents, exactly
// two from every pot (including its own), one home and one away against each pot, hence 4H/4A.
// Keeping the blueprint independent of team ids lets standalone Champions and English Season share
// the exact same scheduling contract.
const CHAMPIONS_LEAGUE_PHASE_TEMPLATE: readonly (readonly number[])[] = [
  [7, 0, 6, 1, 2, 11, 5, 3, 8, 4, 9, 14, 22, 10, 12, 17, 13, 26, 21, 15, 18, 16, 23, 19, 20, 27, 24, 28, 25, 34, 29, 35, 30, 32, 33, 31],
  [0, 5, 1, 7, 18, 2, 11, 3, 4, 21, 6, 29, 17, 8, 34, 9, 16, 10, 12, 24, 23, 13, 35, 14, 32, 15, 19, 22, 28, 20, 30, 25, 31, 26, 27, 33],
  [0, 10, 1, 24, 2, 6, 3, 18, 30, 4, 5, 35, 29, 7, 8, 23, 15, 9, 17, 11, 14, 12, 13, 33, 16, 28, 19, 31, 20, 25, 21, 26, 32, 22, 34, 27],
  [34, 0, 1, 17, 2, 22, 3, 9, 10, 4, 31, 5, 6, 15, 25, 7, 8, 14, 19, 11, 12, 29, 13, 16, 24, 18, 26, 20, 27, 21, 33, 23, 32, 28, 35, 30],
  [14, 0, 9, 1, 2, 34, 3, 30, 19, 4, 13, 5, 24, 6, 7, 26, 8, 33, 10, 31, 11, 32, 28, 12, 15, 35, 27, 16, 20, 17, 18, 23, 25, 21, 22, 29],
  [0, 19, 1, 28, 4, 2, 3, 8, 5, 12, 6, 25, 16, 7, 9, 27, 10, 21, 11, 13, 14, 30, 15, 20, 17, 34, 18, 32, 22, 24, 23, 35, 26, 33, 31, 29],
  [0, 27, 23, 1, 15, 2, 26, 3, 4, 16, 5, 20, 12, 6, 7, 32, 21, 8, 24, 9, 33, 10, 11, 25, 30, 13, 14, 22, 31, 17, 35, 18, 29, 19, 28, 34],
  [20, 0, 33, 1, 32, 2, 35, 3, 4, 31, 22, 5, 27, 6, 7, 13, 28, 8, 9, 18, 10, 15, 29, 11, 25, 12, 26, 14, 16, 19, 17, 23, 21, 30, 34, 24],
]

function championsLeaguePhaseRounds(s: SeasonState, participants: number[]): Fixture[][] {
  const seeded = championsPots(s, participants).flat()
  if (seeded.length !== 36 || new Set(seeded).size !== 36) {
    throw new Error(`Champions league phase requires 36 unique participants (received ${new Set(seeded).size})`)
  }
  return CHAMPIONS_LEAGUE_PHASE_TEMPLATE.map((template) => {
    const fixtures: Fixture[] = []
    for (let i = 0; i < template.length; i += 2) {
      fixtures.push({ home: seeded[template[i]], away: seeded[template[i + 1]] })
    }
    return fixtures
  })
}

function buildChampionsSchedule(s: SeasonState): SeasonCalendarFixture[] {
  const opponents = s.teams.map((_, i) => i).filter((i) => i !== s.userIndex)
  const participants = championsParticipants(s, opponents)
  s.seasonTables = { ...(s.seasonTables ?? {}), continental: emptyTable(s.teams.length) }
  s.seasonCompetitionTeams = { ...(s.seasonCompetitionTeams ?? {}), continental: participants }
  const fixture = (opponent: number, home: boolean, label: string, tableKey?: SeasonCompetitionKey, roundFixtures?: Fixture[]): SeasonCalendarFixture => ({
    home: home ? s.userIndex : opponent,
    away: home ? opponent : s.userIndex,
    label,
    table: false,
    tableKey,
    roundFixtures,
  })
  return championsLeaguePhaseRounds(s, participants).map((roundFixtures, i) => {
    const userFixture = roundFixtures.find((f) => f.home === s.userIndex || f.away === s.userIndex)!
    const home = userFixture.home === s.userIndex
    const opponent = home ? userFixture.away : userFixture.home
    return fixture(
      opponent,
      home,
      `Champions · fase de liga · ${i + 1}ª rodada`,
      'continental',
      roundFixtures,
    )
  })
}

function championsDrawPair(seedOrder: number[], rng: Rng, seededPositions: [number, number], unseededPositions: [number, number]): [Tie, Tie] {
  const seeded = shuffle(seededPositions.map((pos) => seedOrder[pos - 1]), rng)
  const unseeded = shuffle(unseededPositions.map((pos) => seedOrder[pos - 1]), rng)
  return [
    { a: seeded[0], b: unseeded[0] },
    { a: seeded[1], b: unseeded[1] },
  ]
}

function championsPlayoffTies(seedOrder: number[], rng: Rng): Tie[] {
  const pairI = championsDrawPair(seedOrder, rng, [9, 10], [23, 24])
  const pairII = championsDrawPair(seedOrder, rng, [11, 12], [21, 22])
  const pairIII = championsDrawPair(seedOrder, rng, [13, 14], [19, 20])
  const pairIV = championsDrawPair(seedOrder, rng, [15, 16], [17, 18])
  return [
    pairIV[0], pairI[0], pairIII[0], pairII[0],
    pairIV[1], pairI[1], pairIII[1], pairII[1],
  ]
}

function championsRound16Ties(seedOrder: number[], playoffWinners: number[], rng: Rng): Tie[] {
  const ties: (Tie | undefined)[] = Array.from({ length: 8 })
  const placeSeededPair = (seededPositions: [number, number], slots: [number, number]) => {
    const seeded = shuffle(seededPositions.map((pos) => seedOrder[pos - 1]), rng)
    ties[slots[0]] = { a: seeded[0], b: playoffWinners[slots[0]] }
    ties[slots[1]] = { a: seeded[1], b: playoffWinners[slots[1]] }
  }
  placeSeededPair([1, 2], [0, 4]) // Pairing A: 1/2 vs winners of Pairing IV
  placeSeededPair([7, 8], [1, 5]) // Pairing D: 7/8 vs winners of Pairing I
  placeSeededPair([3, 4], [2, 6]) // Pairing B: 3/4 vs winners of Pairing III
  placeSeededPair([5, 6], [3, 7]) // Pairing C: 5/6 vs winners of Pairing II
  return ties.map((tie) => tie!)
}

function simulateNonUserTwoLegTie(s: SeasonState, tie: Tie, rng: Rng, mode: Mode = s.mode, record = true, neutral = false): number {
  const first = simMatch(s.teams[tie.b], s.teams[tie.a], rng, false, neutral)
  tie.g1 = first
  if (record) {
    updateForm(s, tie.b, tie.a, first)
    recordGoals(s, tie.b, first.homeGoals, rng)
    recordGoals(s, tie.a, first.awayGoals, rng)
  }

  const second = simMatch(s.teams[tie.a], s.teams[tie.b], rng, false, neutral)
  tie.g2 = second
  if (record) {
    updateForm(s, tie.a, tie.b, second)
    recordGoals(s, tie.a, second.homeGoals, rng)
    recordGoals(s, tie.b, second.awayGoals, rng)
  }

  decideTwoLeg(s, tie, rng, mode)
  return tie.winner!
}

function simulateNonUserSingleTie(s: SeasonState, tie: Tie, rng: Rng, mode: Mode = s.mode, record = true, neutral = false): number {
  const score = simMatch(s.teams[tie.b], s.teams[tie.a], rng, false, neutral)
  tie.g1 = score
  if (record) {
    updateForm(s, tie.b, tie.a, score)
    recordGoals(s, tie.b, score.homeGoals, rng)
    recordGoals(s, tie.a, score.awayGoals, rng)
  }
  decideSingle(s, tie, rng, mode, neutral)
  return tie.winner!
}

function finishChampionsLeaguePhase(s: SeasonState, rng: Rng): void {
  const seedOrder = seasonCompetitionTable(s, 'continental').map((row) => row.team)
  const position = seedOrder.indexOf(s.userIndex) + 1
  if (position <= 0 || position > 24) {
    s.phase = 'failed'
    return
  }

  const playoffTies = championsPlayoffTies(seedOrder, rng)
  s.phase = 'playoffs'

  if (position <= 8) {
    const playoffWinners = playoffTies.map((tie) => simulateNonUserTwoLegTie(s, tie, rng))
    s.playoffs = {
      stage: 'round16',
      leg: 1,
      seedOrder,
      entrants: {},
      bracketLock: 'round16',
      ties: championsRound16Ties(seedOrder, playoffWinners, rng),
      rounds: [{ stage: 'championsplayoff', ties: playoffTies.map((t) => ({ ...t })) }],
    }
    return
  }

  s.playoffs = {
    stage: 'championsplayoff',
    leg: 1,
    seedOrder,
    entrants: {},
    bracketLock: 'round16',
    ties: playoffTies,
  }
}

const uniqueIds = (ids: number[]): number[] => [...new Set(ids)]

function requireUniqueOpponents(label: string, ids: number[], required: number, userIndex: number): number[] {
  const unique = uniqueIds(ids.filter((id) => id !== userIndex))
  if (unique.length < required) {
    throw new Error(`${label} requires at least ${required} unique opponents (received ${unique.length})`)
  }
  return unique
}

function seasonDomesticCupField(s: SeasonState, opponents: number[]): number[] {
  const size = seasonCalendarFor(s.league).domesticCupFieldSize
  const primary = strongFirst(s, uniqueIds(opponents.filter((id) => id !== s.userIndex)))
  const primarySet = new Set(primary)
  const fallback = strongFirst(
    s,
    s.teams
      .map((_, i) => i)
      .filter((i) => i !== s.userIndex && !primarySet.has(i)),
  )
  return [s.userIndex, ...uniqueIds([...primary, ...fallback]).slice(0, size - 1)]
}

function seasonCupStageLabel(stage: Stage): string {
  return stage === 'phase5' ? '5ª fase'
    : stage === 'faround3' ? '3ª fase'
      : stage === 'faround4' ? '4ª fase'
        : stage === 'faround5' ? '5ª fase'
          : stage === 'round16' ? 'oitavas'
            : stage === 'quarterfinals' ? 'quartas'
              : stage === 'semifinals' ? 'semifinal'
                : 'FINAL'
}

function simulateSeasonDomesticCupPath(s: SeasonState, participants: number[], rng: Rng): { stage: Stage; opponent: number }[] {
  const mode = seasonCalendarCompetitionsFor(s.league).domesticCup.mode
  const seedOrder = s.teams.map((_, i) => i).sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall)
  const path: { stage: Stage; opponent: number }[] = []
  let stage: Stage = seasonCalendarFor(s.league).domesticCupEntryStage
  let current = buildFixedBracket(s, participants, rng)

  while (true) {
    const winners: number[] = []
    for (const tie of current) {
      const hasUser = tie.a === s.userIndex || tie.b === s.userIndex
      if (hasUser) {
        path.push({ stage, opponent: tie.a === s.userIndex ? tie.b : tie.a })
        tie.winner = s.userIndex
        winners.push(s.userIndex)
      } else {
        winners.push(singleLegStage(stage, mode)
          ? simulateNonUserSingleTie(s, tie, rng, mode, false, neutralVenueForClubFinal(mode, stage))
          : simulateNonUserTwoLegTie(s, tie, rng, mode, false))
      }
    }
    if (stage === 'final') return path
    stage = NEXT_STAGE[stage]
    current = adjacentPairsBySeedOrder(seedOrder, winners)
  }
}

function buildSeasonSchedule(s: SeasonState, rng: Rng): SeasonCalendarFixture[] {
  const isWorldCupTeam = (team: TeamInfo): boolean =>
    team.sourceLeague ? team.sourceLeague === 'wc2026' : team.id.startsWith('2026-')
  const allOpponents = s.teams
    .map((team, i) => ({ team, i }))
    .filter(({ i }) => i !== s.userIndex)
  const marked = (key: SeasonCompetitionKey): number[] =>
    allOpponents.filter(({ team }) => team.seasonCompetition === key).map(({ i }) => i)
  const clubOpponents = allOpponents
    .filter(({ team }) => !isWorldCupTeam(team))
    .map(({ i }) => i)
  const worldOpponents = allOpponents
    .filter(({ team }) => isWorldCupTeam(team))
    .map(({ i }) => i)
  const calendarProfile = seasonCalendarFor(s.league)
  // The same choice as the opponents drawn for this calendar (buildSeasonOpponents in dailyReplay.ts).
  const competitions = seasonCalendarCompetitionsFor(s.league)
  const leagueRivals = calendarProfile.leagueTeams - 1
  const fallbackLeagueOpponents = clubOpponents.slice(0, leagueRivals)
  const leagueOpponents = requireUniqueOpponents(
    'Season league calendar',
    marked('league').length ? marked('league') : fallbackLeagueOpponents,
    leagueRivals,
    s.userIndex,
  )
  // Opponents without a competition tag (old saves, the test harness): see SeasonCalendar.untaggedOpponents.
  const domesticOpponents = requireUniqueOpponents(
    'Season domestic cup field',
    marked('domesticCup').length
      ? marked('domesticCup')
      : calendarProfile.untaggedOpponents === 'split' ? clubOpponents.slice(0, calendarProfile.domesticCupOpponents) : clubOpponents,
    calendarProfile.domesticCupOpponents,
    s.userIndex,
  )
  const continentalOpponents = requireUniqueOpponents(
    'Season continental calendar',
    marked('continental').length
      ? marked('continental')
      : calendarProfile.untaggedOpponents === 'split' && clubOpponents.length > leagueRivals
        ? clubOpponents.slice(leagueRivals, leagueRivals + calendarProfile.continentalOpponents)
        : clubOpponents,
    calendarProfile.continentalOpponents,
    s.userIndex,
  )
  const seasonWorldOpponents = requireUniqueOpponents(
    'Season World Cup calendar',
    marked('worldCup').length ? marked('worldCup') : worldOpponents,
    8,
    s.userIndex,
  )
  const wrap = (ids: number[], i: number): number => ids[i % ids.length]
  let continentalCursor = 0
  let worldCursor = 0
  const takeContinental = () => wrap(continentalOpponents, continentalCursor++)
  const takeWorld = () => wrap(seasonWorldOpponents, worldCursor++)
  const fixture = (
    opponent: number,
    home: boolean,
    label: string,
    table = false,
    tableKey?: SeasonCompetitionKey,
    roundFixtures?: Fixture[],
    tieId?: string,
    tieLeg?: 1 | 2,
  ): SeasonCalendarFixture => ({
    home: home ? s.userIndex : opponent,
    away: home ? opponent : s.userIndex,
    label,
    table,
    tableKey,
    roundFixtures,
    tieId,
    tieLeg,
  })
  const leagueName = competitions.league.label
  const cupName = competitions.domesticCup.label
  const continentalName = competitions.continental.label
  const leaguePhase = competitions.continental.format === 'leaguePhase'
  s.seasonTables = {
    ...(s.seasonTables ?? {}),
    continental: emptyTable(s.teams.length),
    worldCup: emptyTable(s.teams.length),
  }
  const mapRound = (teams: number[], round: Fixture[]): Fixture[] =>
    round.map((x) => ({ home: teams[x.home], away: teams[x.away] }))
  const leagueTeams = [s.userIndex, ...leagueOpponents.slice(0, leagueRivals)]
  const league = doubleRoundRobin(calendarProfile.leagueTeams)
    .map((round, i) => {
      const roundFixtures = mapRound(leagueTeams, round)
      const f = roundFixtures.find((x) => x.home === s.userIndex || x.away === s.userIndex)!
      const home = f.home === s.userIndex
      return fixture(home ? f.away : f.home, home, `${leagueName} · ${i + 1}ª rodada`, true, undefined, roundFixtures)
    })
  const domesticCupTeams = seasonDomesticCupField(s, domesticOpponents)
  const cupMode = competitions.domesticCup.mode
  const cup = simulateSeasonDomesticCupPath(s, domesticCupTeams, rng).flatMap((item, idx) => {
    const stage = seasonCupStageLabel(item.stage)
    const tieId = `domestic-${idx}`
    return singleLegStage(item.stage, cupMode)
      ? [fixture(item.opponent, idx % 2 === 0, `${cupName} · ${stage}`, false, undefined, undefined, tieId, 2)]
      : [
          fixture(item.opponent, false, `${cupName} · ${stage} — ida`, false, undefined, undefined, tieId, 1),
          fixture(item.opponent, true, `${cupName} · ${stage} — volta`, false, undefined, undefined, tieId, 2),
        ]
  })
  const championsTeams = leaguePhase ? championsParticipants(s, continentalOpponents) : []
  const championsRounds = leaguePhase ? championsLeaguePhaseRounds(s, championsTeams) : []
  if (leaguePhase) {
    s.seasonCompetitionTeams = {
      ...(s.seasonCompetitionTeams ?? {}),
      league: uniqueIds([s.userIndex, ...leagueOpponents]),
      domesticCup: domesticCupTeams,
      continental: championsTeams,
      worldCup: uniqueIds([s.userIndex, ...seasonWorldOpponents]),
    }
  } else {
    s.seasonCompetitionTeams = {
      ...(s.seasonCompetitionTeams ?? {}),
      league: uniqueIds([s.userIndex, ...leagueOpponents]),
      domesticCup: domesticCupTeams,
      continental: uniqueIds([s.userIndex, ...continentalOpponents]),
      worldCup: uniqueIds([s.userIndex, ...seasonWorldOpponents]),
    }
  }
  const continental = leaguePhase
    ? [
        ...championsRounds.map((roundFixtures, i) => {
          const userFixture = roundFixtures.find((f) => f.home === s.userIndex || f.away === s.userIndex)!
          const home = userFixture.home === s.userIndex
          const opponent = home ? userFixture.away : userFixture.home
          return fixture(
            opponent,
            home,
            `${continentalName} · fase de liga · ${i + 1}ª rodada`,
            false,
            'continental',
            roundFixtures,
          )
        }),
        ...([
          ['play-off', 0], ['oitavas', 1], ['quartas', 2], ['semifinal', 3],
        ] as const).flatMap(([stage, idx]) => {
          const opponent = takeContinental()
          const tieId = `continental-${idx}`
          return [
            fixture(opponent, false, `${continentalName} · ${stage} — ida`, false, undefined, undefined, tieId, 1),
            fixture(opponent, true, `${continentalName} · ${stage} — volta`, false, undefined, undefined, tieId, 2),
          ]
        }),
        fixture(takeContinental(), true, `${continentalName} · FINAL`, false, undefined, undefined, 'continental-4', 2),
      ]
    : (() => {
        const groupOpp = [takeContinental(), takeContinental(), takeContinental()]
        const groupTeams = [s.userIndex, ...groupOpp]
        return [
          ...libertadoresGroupFixtures().map((round, i) => {
            const roundFixtures = mapRound(groupTeams, round)
            const f = roundFixtures.find((x) => x.home === s.userIndex || x.away === s.userIndex)!
            const home = f.home === s.userIndex
            return fixture(home ? f.away : f.home, home, `${continentalName} · grupos · ${i + 1}ª rodada`, false, 'continental', roundFixtures)
          }),
          ...([
            ['oitavas', 0], ['quartas', 1], ['semifinal', 2],
          ] as const).flatMap(([stage, idx]) => {
            const opponent = takeContinental()
            const tieId = `continental-${idx}`
            return [
              fixture(opponent, false, `${continentalName} · ${stage} — ida`, false, undefined, undefined, tieId, 1),
              fixture(opponent, true, `${continentalName} · ${stage} — volta`, false, undefined, undefined, tieId, 2),
            ]
          }),
          fixture(takeContinental(), true, `${continentalName} · FINAL`, false, undefined, undefined, 'continental-3', 2),
        ]
      })()
  const worldGroupOpp = [takeWorld(), takeWorld(), takeWorld()]
  const worldGroupTeams = [s.userIndex, ...worldGroupOpp]
  const worldCup = [
    ...singleRoundRobin(4).map((round, i) => {
      const roundFixtures = mapRound(worldGroupTeams, round)
      const f = roundFixtures.find((x) => x.home === s.userIndex || x.away === s.userIndex)!
      const home = f.home === s.userIndex
      return fixture(home ? f.away : f.home, home, `Copa do Mundo · grupos · ${i + 1}ª rodada`, false, 'worldCup', roundFixtures)
    }),
    ...[
      '16 avos', 'oitavas', 'quartas', 'semifinal', 'FINAL',
    ].map((stage, i) => fixture(takeWorld(), i % 2 === 0, `Copa do Mundo · ${stage}`, false, undefined, undefined, `worldCup-${i}`, 2)),
  ]

  const cupAt = new Map(calendarProfile.domesticCupAfterLeagueRound.map(([round, index]) => [round, index]))
  const contAt = new Map(calendarProfile.continentalAfterLeagueRound.map(([round, index]) => [round, index]))
  const worldCupAt = calendarProfile.worldCupAfterLeagueRound
  const calendar: SeasonCalendarFixture[] = []
  for (let i = 0; i < league.length; i++) {
    calendar.push(league[i])
    const c = cupAt.get(i)
    if (c !== undefined && cup[c]) calendar.push(cup[c])
    const k = contAt.get(i)
    if (k !== undefined) calendar.push(continental[k])
    if (worldCupAt === i) calendar.push(...worldCup)
  }
  if (worldCupAt === null) calendar.push(...worldCup)
  return calendar
}

// Shared four-pot seeded draw for World Cup, Euro and Libertadores. The national-team cups use a
// three-match single round-robin; Libertadores uses a six-match mirrored double round-robin
// (A, B, C, C, B, A for the user).
function startSeededGroupStage(s: SeasonState, rng: Rng): void {
  const n = s.teams.length
  const groupCount = n / 4
  const seedOrder = s.teams
    .map((_, i) => i)
    .sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall)
  // The user is ALWAYS a Pot 1 seed — a group head, just like a host nation at the real draw.
  // Pot 1 = the user + the strongest opponents needed to fill the group heads; Pots 2–4 = the rest.
  // Shuffle within each pot so the draw (and your group) varies every run.
  const others = seedOrder.filter((i) => i !== s.userIndex) // 47 opponents, strongest first
  const pots: number[][] = []
  for (let p = 0; p < 4; p++) {
    const slice = p === 0
      ? [s.userIndex, ...others.slice(0, groupCount - 1)]
      : others.slice(p * groupCount - 1, (p + 1) * groupCount - 1)
    pots.push(shuffle(slice, rng))
  }
  // Each group draws one team from every pot (so your group = you + one Pot 2 + one Pot 3 + one Pot 4).
  const groups: WCGroup[] = Array.from({ length: groupCount }, (_, g) => ({
    teams: [pots[0][g], pots[1][g], pots[2][g], pots[3][g]],
    table: emptyTable(4),
  }))
  const userGroup = groups.findIndex((grp) => grp.teams.includes(s.userIndex))
  s.phase = 'league'
  s.groups = {
    groups,
    userGroup,
    fixtures: s.mode === 'libertadores' || s.mode === 'sudamericana' ? libertadoresGroupFixtures() : singleRoundRobin(4),
    round: 0,
  }
}

// Copa do Brasil 2026: a 64-club staggered ladder faithful to the real format. Your team always
// enters in phase 1; weaker clubs fill the four single-match rounds, and the ELITE (the Série A
// heavyweights) parachute in EN MASSE at the 5th phase — the first two-legged round. The field is
// seeded by squad strength, so the giants land in phase 5 and you only meet them if you go deep.
//   phase1: 16 (incl. you) → 8   phases 2–4: +8 each (16 → 8)   phase5: +24 elite (32 → 16, 2 legs)
//   then a fixed 16-bracket: oitavas → quartas → semis (2 legs), and a one-off FINAL.
export const CUP_PHASE1 = 16 // clubs that open the cup, you included
export const CUP_MID = 8 // clubs joining at phases 2, 3 and 4
export const CUP_ELITE = 24 // heavyweights joining at the 5th phase

function startCup(s: SeasonState): void {
  // Global seeding (strongest first) — used for tiebreaks and for re-pairing in the latter rounds.
  const seedOrder = s.teams
    .map((_, i) => i)
    .sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall)
  // Opponents weakest-first; the user is forced into phase 1 no matter how strong its draft turned out.
  const opp = s.teams.map((_, i) => i).filter((i) => i !== s.userIndex)
    .sort((a, b) => s.teams[a].ratings.overall - s.teams[b].ratings.overall)
  // Slice the staggered tiers off the weakest-first list in order.
  let cursor = CUP_PHASE1 - 1
  const take = (n: number) => opp.slice(cursor, (cursor += n))
  const entrants: Partial<Record<Stage, number[]>> = {
    phase1: [s.userIndex, ...opp.slice(0, CUP_PHASE1 - 1)],
    phase2: take(CUP_MID),
    phase3: take(CUP_MID),
    phase4: take(CUP_MID),
    phase5: take(CUP_ELITE), // the strongest clubs — the Série A heavyweights
  }
  s.phase = 'playoffs'
  s.playoffs = {
    stage: 'phase1', leg: 1, seedOrder, entrants, bracketLock: 'round16',
    ties: pairPhase(s, entrants.phase1!, []),
  }
}

// The real FA Cup: a 112-club single-elimination knockout, single matches all the way. You enter
// in Round 1 with the lower-division minnows; rounds 1–2 thin them out, and the 48 top-flight
// GIANTS only parachute in at the 3rd Round (just like the real thing) — where the field locks
// into a seeded 64-bracket played down to a one-off Wembley final.
//   R1: 64 (incl. you) → 32   R2: 32 → 16   R3: +48 giants (64 → 32, bracket locks)
//   then R4 → R5 → quarters → semis → FINAL.
const FA_ROUND1 = 64 // clubs that open the cup, you included (lower divisions)
const FA_GIANTS = 48 // top-flight sides joining at the 3rd Round

function startFACup(s: SeasonState): void {
  const seedOrder = s.teams
    .map((_, i) => i)
    .sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall)
  // Opponents weakest-first; the user always enters in Round 1, however strong its draft turned out.
  const opp = s.teams.map((_, i) => i).filter((i) => i !== s.userIndex)
    .sort((a, b) => s.teams[a].ratings.overall - s.teams[b].ratings.overall)
  const entrants: Partial<Record<Stage, number[]>> = {
    faround1: [s.userIndex, ...opp.slice(0, FA_ROUND1 - 1)],
    faround3: opp.slice(FA_ROUND1 - 1, FA_ROUND1 - 1 + FA_GIANTS), // the strongest — the giants
  }
  s.phase = 'playoffs'
  s.playoffs = {
    stage: 'faround1', leg: 1, seedOrder, entrants, bracketLock: 'faround3',
    ties: pairPhase(s, entrants.faround1!, []),
  }
}

const strongFirst = (s: SeasonState, ids: number[]): number[] =>
  [...ids].sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall)

function assertEvenUniqueField(label: string, ids: number[]): void {
  if (ids.length < 2 || ids.length % 2 !== 0) {
    throw new Error(`${label} requires an even field of at least 2 teams (received ${ids.length})`)
  }
  const unique = new Set(ids)
  if (unique.size !== ids.length) {
    throw new Error(`${label} requires unique teams (received ${unique.size} unique of ${ids.length})`)
  }
}

// Standard bracket pairing: best seed vs worst, 2nd vs 2nd-worst… (top two only meet in the final).
function pairBySeed(ordered: number[]): Tie[] {
  assertEvenUniqueField('pairBySeed', ordered)
  const ties: Tie[] = []
  for (let i = 0; i < ordered.length / 2; i++) ties.push({ a: ordered[i], b: ordered[ordered.length - 1 - i] })
  return ties
}

// Builds one stage's ties from the surviving winners plus that stage's fresh entrants: merge the
// field and seed it best-vs-worst. The strongest newcomer draws the weakest survivor, so a club's
// path scales with its own strength — the parachuting giants meet the minnows, and a mid side like
// yours faces the weakest of the fresh entrants rather than being thrown straight at the top seed.
function pairPhase(s: SeasonState, fresh: number[], carry: number[]): Tie[] {
  return pairBySeed(strongFirst(s, [...fresh, ...carry]))
}

// Canonical seeded-bracket slot order (0-indexed seeds) for any power-of-2 size: keeps the top
// seeds in different quarters so they can only meet late — exactly like a real seeded draw.
// (For n=16 this yields [0,15,7,8,3,12,4,11,1,14,6,9,2,13,5,10].)
export function bracketSlots(n: number): number[] {
  let seeds = [1, 2]
  while (seeds.length < n) {
    const m = seeds.length * 2
    const next: number[] = []
    for (const sd of seeds) next.push(sd, m + 1 - sd)
    seeds = next
  }
  return seeds.map((sd) => sd - 1)
}

// The knockout draw: a FIXED bracket played down without reseeding, so the parachuting giants are
// spread out and knock each other out on their way up. Clubs are seeded by strength but shuffled
// within four strength bands, so the exact draw — and your path — varies every run. Works for any
// power-of-2 field (16 for the Copa do Brasil, 64 for the FA Cup).
function buildFixedBracket(s: SeasonState, ids: number[], rng: Rng): Tie[] {
  if (ids.length < 2 || (ids.length & (ids.length - 1)) !== 0) {
    throw new Error(`buildFixedBracket requires a power-of-two field of at least 2 teams (received ${ids.length})`)
  }
  if (new Set(ids).size !== ids.length) {
    throw new Error(`buildFixedBracket requires unique teams (received ${new Set(ids).size} unique of ${ids.length})`)
  }
  const ordered = strongFirst(s, ids)
  const band = Math.max(1, Math.ceil(ordered.length / 4))
  const banded: number[] = []
  for (let b = 0; b * band < ordered.length; b++) banded.push(...shuffle(ordered.slice(b * band, b * band + band), rng))
  const slots = bracketSlots(ordered.length).map((seed) => banded[seed])
  const ties: Tie[] = []
  for (let i = 0; i < slots.length; i += 2) ties.push({ a: slots[i], b: slots[i + 1] })
  return ties
}

// Latter rounds: adjacent bracket winners meet (the tree is preserved from the round-of-16 draw).
// The better-seeded survivor holds the home-leg / tiebreak advantage.
function adjacentPairs(s: SeasonState, winners: number[]): Tie[] {
  assertEvenUniqueField('adjacent knockout round', winners)
  const pos = (t: number) => s.playoffs!.seedOrder.indexOf(t)
  const ties: Tie[] = []
  for (let i = 0; i < winners.length; i += 2) {
    const [x, y] = [winners[i], winners[i + 1]]
    const a = pos(x) <= pos(y) ? x : y
    ties.push({ a, b: a === x ? y : x })
  }
  return ties
}

const NEXT_STAGE: Record<Stage, Stage> = {
  phase1: 'phase2', phase2: 'phase3', phase3: 'phase4', phase4: 'phase5', phase5: 'round16',
  faround1: 'faround2', faround2: 'faround3', faround3: 'faround4', faround4: 'faround5', faround5: 'quarterfinals',
  wcround32: 'round16', championsplayoff: 'round16', playoff: 'round16',
  round16: 'quarterfinals', quarterfinals: 'semifinals', semifinals: 'final', final: 'final',
}

// Linear order of every knockout stage (for "are we past the bracket-lock round?" comparisons).
const STAGE_ORDER: Record<Stage, number> = {
  phase1: 0, phase2: 1, phase3: 2, phase4: 3, phase5: 4,
  faround1: 0, faround2: 1, faround3: 2, faround4: 3, faround5: 4,
  wcround32: 4, championsplayoff: 4, playoff: 4,
  round16: 5, quarterfinals: 6, semifinals: 7, final: 8,
}

interface MatchGoals {
  scorers: string[]
  assists: (string | null)[]
}

interface PenaltyMatch {
  score: MatchScore
  homeScorers: string[]
  awayScorers: string[]
  events: GoalEvent[]
  incidents: MatchIncident[]
}

function isSeasonWorldCupFixture(s: SeasonState, label: string): boolean {
  return s.mode === 'season' && seasonFixtureCompetition(label, s.league) === 'worldCup'
}

function fixtureTeam(s: SeasonState, teamIdx: number, label: string): TeamInfo {
  return teamIdx === s.userIndex && isSeasonWorldCupFixture(s, label) && s.worldCupTeam
    ? s.worldCupTeam
    : s.teams[teamIdx]
}

function fixtureXI(s: SeasonState, teamIdx: number, label: string): XIEntry[] {
  return teamIdx === s.userIndex && isSeasonWorldCupFixture(s, label) && s.worldCupXI
    ? s.worldCupXI
    : s.xiByTeam[teamIdx]
}

function userXIForForm(s: SeasonState, label?: string): XIEntry[] {
  return label && isSeasonWorldCupFixture(s, label) && s.worldCupXI
    ? s.worldCupXI
    : s.xiByTeam[s.userIndex]
}

function enterSeasonWorldCupPlayerForm(s: SeasonState, label?: string): void {
  if (!label || !isSeasonWorldCupFixture(s, label) || s.clubPlayerFormBeforeWorldCup) return
  s.clubPlayerFormBeforeWorldCup = { ...s.playerForm }
  s.playerForm = { ...(s.worldCupPlayerForm ?? {}) }
}

function restoreClubPlayerFormAfterWorldCup(s: SeasonState): void {
  if (!s.clubPlayerFormBeforeWorldCup) return
  const next = s.mode === 'season' && s.phase === 'league' ? s.seasonSchedule?.[s.round] : undefined
  if (next && seasonFixtureCompetition(next.label, s.league) === 'worldCup') return
  s.worldCupPlayerForm = { ...s.playerForm }
  s.playerForm = { ...s.clubPlayerFormBeforeWorldCup }
  delete s.clubPlayerFormBeforeWorldCup
  applyUserForm(s)
}

// Generates a team's scorers + assisters for one game and adds them to the season rankings.
function recordGoals(s: SeasonState, teamIdx: number, goals: number, rng: Rng, xiOverride?: XIEntry[]): MatchGoals {
  const xi = xiOverride ?? s.xiByTeam[teamIdx]
  const scorers = pickScorers(xi, goals, rng)
  const assists = scorers.map((sc) => pickAssist(xi, sc, rng))
  for (const sc of scorers) {
    const k = `${teamIdx}|${sc}`
    s.goals[k] = (s.goals[k] ?? 0) + 1
  }
  for (const as of assists) {
    if (!as) continue
    const k = `${teamIdx}|${as}`
    s.assists[k] = (s.assists[k] ?? 0) + 1
  }
  return { scorers, assists }
}

function recordNamedGoal(s: SeasonState, teamIdx: number, scorer: string): void {
  const k = `${teamIdx}|${scorer}`
  s.goals[k] = (s.goals[k] ?? 0) + 1
}

// Updates both teams' momentum after a result (EMA with a half-life of ~2 games).
function updateForm(s: SeasonState, home: number, away: number, score: MatchScore, label?: string): void {
  const r = score.homeGoals > score.awayGoals ? 1 : score.homeGoals < score.awayGoals ? -1 : 0
  const homeTeam = label ? fixtureTeam(s, home, label) : s.teams[home]
  const awayTeam = label ? fixtureTeam(s, away, label) : s.teams[away]
  homeTeam.form = 0.7 * homeTeam.form + r
  awayTeam.form = 0.7 * awayTeam.form - r
}

// Effective form bonus shown/applied for a user player: ±3 rating, rounded.
export function formBonus(s: SeasonState, name: string): number {
  return Math.max(-3, Math.min(3, Math.round(s.playerForm[name] ?? 0)))
}

// Updates user players' form after their match: everyone decays toward neutral,
// goals/assists heat up, attackers who blank cool down a touch.
function updatePlayerForm(s: SeasonState, m: UserMatch, label?: string): void {
  const xi = userXIForForm(s, label)
  for (const p of xi) s.playerForm[p.name] = (s.playerForm[p.name] ?? 0) * 0.85
  const contributed = new Set<string>()
  for (const e of m.events) {
    if (e.team !== 'user') continue
    if (e.ownGoal) continue
    s.playerForm[e.scorer] = Math.min(4, (s.playerForm[e.scorer] ?? 0) + 1.2)
    contributed.add(e.scorer)
    if (e.assist) {
      s.playerForm[e.assist] = Math.min(4, (s.playerForm[e.assist] ?? 0) + 0.5)
      contributed.add(e.assist)
    }
  }
  for (const p of xi) {
    if (!contributed.has(p.name) && SECTOR[p.pos] === 'atk') {
      s.playerForm[p.name] = Math.max(-4, (s.playerForm[p.name] ?? 0) - 0.35)
    }
  }
}

// Re-rates the user team with form applied (fantasy mode; manager mode rebuilds
// its ratings from the lineup each kickoff and bakes form in there).
function applyUserForm(s: SeasonState, label?: string): void {
  const seasonWorldCup = label && isSeasonWorldCupFixture(s, label) && s.worldCupTeam
  const xi = userXIForForm(s, label).map((p) => ({
    ...p,
    overall: Math.max(20, p.overall + formBonus(s, p.name)),
  }))
  if (seasonWorldCup) s.worldCupTeam!.ratings = ratingsFromXI(xi)
  else s.teams[s.userIndex].ratings = ratingsFromXI(xi)
}

function settleUserForm(s: SeasonState, m: UserMatch, label?: string): void {
  enterSeasonWorldCupPlayerForm(s, label)
  updatePlayerForm(s, m, label)
  applyUserForm(s, label)
}

// Easter egg (fantasy mode): drafting Flamengo 2009's goalkeeper carries a legal risk.
// Mid-match the police take Bruno away; Marcelo Lomba (68) keeps goal for the REST of
// the season. Manager mode handles its own arrest via the live-match incident system.
function maybeArrestBruno(s: SeasonState, m: UserMatch, rng: Rng): void {
  if (s.brunoArrested) return
  const xi = s.xiByTeam[s.userIndex]
  const bruno = xi.find((p) => p.name === 'Bruno' && p.pos === 'GOL')
  if (!bruno || rng() >= 0.15) return
  s.brunoArrested = true
  const minute = 1 + Math.floor(rng() * 85)
  m.incidents = [
    ...(m.incidents ?? []),
    {
      minute, icon: '🚔',
      text: L(
        'INACREDITÁVEL: a polícia entra em campo e leva o goleiro Bruno PRESO em pleno jogo. Fora da temporada.',
        'UNBELIEVABLE: the police walk onto the pitch and ARREST goalkeeper Bruno mid-match. Out for the season.',
        'INCREÍBLE: la policía entra a la cancha y se lleva al portero Bruno DETENIDO a media cancha. Fuera de la temporada.',
      ),
    },
    {
      minute: minute + 2, icon: '🧤',
      text: L(
        'Entra Marcelo Lomba no gol — e fica com a camisa 1 pelo resto da campanha.',
        'Marcelo Lomba comes on in goal — and keeps the number 1 shirt for the rest of the campaign.',
        'Entra Marcelo Lomba al arco — y se queda con el dorsal 1 por el resto de la campaña.',
      ),
    },
  ].sort((a, b) => a.minute - b.minute)
  s.xiByTeam[s.userIndex] = xi.map((p) =>
    p === bruno ? { pos: 'GOL' as const, name: 'Marcelo Lomba', overall: 68 } : p,
  )
  applyUserForm(s)
}

function buildUserMatch(
  opponent: number,
  home: boolean,
  score: MatchScore,
  label: string,
  ours: MatchGoals,
  theirs: MatchGoals,
  rng: Rng,
  penalty?: PenaltyMatch,
): UserMatch {
  const blocked = new Set((penalty?.incidents ?? []).map((incident) => incident.minute))
  const eventMinute = (): number => {
    const candidate = 1 + Math.floor(rng() * 90)
    if (!blocked.has(candidate)) return candidate
    for (let offset = 1; offset <= 89; offset++) {
      const later = candidate + offset
      if (later <= 90 && !blocked.has(later)) return later
      const earlier = candidate - offset
      if (earlier >= 1 && !blocked.has(earlier)) return earlier
    }
    return candidate
  }
  const events: GoalEvent[] = [
    ...ours.scorers.map((name, i) => ({
      minute: eventMinute(), team: 'user' as const, scorer: name,
      assist: ours.assists[i] ?? undefined,
    })),
    ...theirs.scorers.map((name, i) => ({
      minute: eventMinute(), team: 'opp' as const, scorer: name,
      assist: theirs.assists[i] ?? undefined,
    })),
    ...(penalty?.events ?? []),
  ].sort((a, b) => a.minute - b.minute)
  return {
    opponent,
    home,
    score,
    scorers: [...ours.scorers, ...(penalty ? (home ? penalty.homeScorers : penalty.awayScorers) : [])],
    oppScorers: [...theirs.scorers, ...(penalty ? (home ? penalty.awayScorers : penalty.homeScorers) : [])],
    events,
    label,
    incidents: penalty?.incidents,
  }
}

function simulateUserMatchPenalties(
  s: SeasonState,
  home: number,
  away: number,
  score: MatchScore,
  rng: Rng,
  label?: string,
): PenaltyMatch | undefined {
  if (home !== s.userIndex && away !== s.userIndex) return undefined
  const userAtHome = home === s.userIndex
  const result = simulatePenaltyIncidents([
    { team: userAtHome ? 'user' : 'opp', xi: label ? fixtureXI(s, home, label) : s.xiByTeam[home], opponentXI: label ? fixtureXI(s, away, label) : s.xiByTeam[away] },
    { team: userAtHome ? 'opp' : 'user', xi: label ? fixtureXI(s, away, label) : s.xiByTeam[away], opponentXI: label ? fixtureXI(s, home, label) : s.xiByTeam[home] },
  ], 0, 90, rng)
  if (result.goals.length === 0 && result.incidents.length === 0) return undefined

  const homeScorers: string[] = []
  const awayScorers: string[] = []
  let homeGoals = 0
  let awayGoals = 0
  for (const goal of result.goals) {
    const forHome = goal.team === (userAtHome ? 'user' : 'opp')
    if (forHome) {
      homeGoals++
      homeScorers.push(goal.scorer)
      recordNamedGoal(s, home, goal.scorer)
    } else {
      awayGoals++
      awayScorers.push(goal.scorer)
      recordNamedGoal(s, away, goal.scorer)
    }
  }

  return {
    score: { homeGoals: score.homeGoals + homeGoals, awayGoals: score.awayGoals + awayGoals },
    homeScorers,
    awayScorers,
    events: result.goals,
    incidents: result.incidents,
  }
}

function specialBlockedMinutes(penalty?: PenaltyMatch): Set<number> {
  return new Set((penalty?.incidents ?? []).map((incident) => incident.minute))
}

function simulateUserMatchOwnGoals(
  s: SeasonState,
  home: number,
  away: number,
  score: MatchScore,
  rng: Rng,
  label?: string,
  blockedMinutes?: Set<number>,
): PenaltyMatch | undefined {
  if (home !== s.userIndex && away !== s.userIndex) return undefined
  const userAtHome = home === s.userIndex
  const events = simulateOwnGoalEvents([
    { team: userAtHome ? 'user' : 'opp', xi: label ? fixtureXI(s, home, label) : s.xiByTeam[home] },
    { team: userAtHome ? 'opp' : 'user', xi: label ? fixtureXI(s, away, label) : s.xiByTeam[away] },
  ], 1, 90, rng, blockedMinutes)
  if (events.length === 0) return undefined

  let homeGoals = 0
  let awayGoals = 0
  for (const goal of events) {
    const forHome = goal.team === (userAtHome ? 'user' : 'opp')
    if (forHome) homeGoals++
    else awayGoals++
  }
  return {
    score: { homeGoals: score.homeGoals + homeGoals, awayGoals: score.awayGoals + awayGoals },
    homeScorers: [],
    awayScorers: [],
    events,
    incidents: [],
  }
}

function mergeSpecialMatches(baseScore: MatchScore, ...parts: (PenaltyMatch | undefined)[]): PenaltyMatch | undefined {
  const used = parts.filter((part): part is PenaltyMatch => !!part)
  if (used.length === 0) return undefined
  const last = used[used.length - 1]
  return {
    score: last.score ?? baseScore,
    homeScorers: used.flatMap((part) => part.homeScorers),
    awayScorers: used.flatMap((part) => part.awayScorers),
    events: used.flatMap((part) => part.events).sort((a, b) => a.minute - b.minute),
    incidents: used.flatMap((part) => part.incidents).sort((a, b) => a.minute - b.minute),
  }
}

export function userRecord(s: SeasonState): { w: number; d: number; l: number } {
  let w = 0, d = 0, l = 0
  for (const m of s.history) {
    const outcome = userMatchOutcome(m)
    if (outcome === 'win') w++
    else if (outcome === 'draw') d++
    else l++
  }
  return { w, d, l }
}

function scoreTotals(m: UserMatch): { gf: number; ga: number } {
  return m.home
    ? { gf: m.score.homeGoals, ga: m.score.awayGoals }
    : { gf: m.score.awayGoals, ga: m.score.homeGoals }
}

export function requiredSeasonTrophies(s: SeasonState): number {
  return s.mode === 'champions' ? 1 : 4
}

export function seasonEliminationStage(label: string): string {
  const parts = label.split('·').map((p) => p.trim()).filter(Boolean)
  const stage = parts[1] ?? ''
  return displayStagePart(stage)
    .replace(/\s+—\s+(ida|volta|1st leg|2nd leg|vuelta)$/i, '')
    .replace(/\s+·\s+\d+ª rodada$/i, '')
    .trim()
}

export function seasonCompetitionSummaries(s: SeasonState): SeasonCompetitionSummary[] {
  const continentalLeaguePhase = seasonCompetitionsFor(s.league).continental.format === 'leaguePhase'
  const keys: SeasonCompetitionKey[] = ['league', 'domesticCup', 'continental', 'worldCup']
  const finalLabel = (key: SeasonCompetitionKey) =>
    key === 'league' ? '' : key === 'worldCup' ? 'Copa do Mundo · FINAL'
      : `${seasonCompetitionsFor(s.league)[key].label} · FINAL`
  const tablePosition = (() => {
    const row = s.table[s.userIndex]
    if (!row || row.w + row.d + row.l === 0) return undefined
    return sortTable(s.table, s.league).findIndex((r) => r.team === s.userIndex) + 1
  })()
  const continentalPosition = (() => {
    const row = s.seasonTables?.continental?.[s.userIndex]
    if (!row || row.w + row.d + row.l === 0) return undefined
    return seasonCompetitionTable(s, 'continental').findIndex((r) => r.team === s.userIndex) + 1
  })()

  return keys.map((key) => {
    const matches = s.history.filter((m) => seasonFixtureCompetition(m.label, s.league) === key)
    let w = 0, d = 0, l = 0, gf = 0, ga = 0
    for (const m of matches) {
      const totals = scoreTotals(m)
      gf += totals.gf
      ga += totals.ga
      const outcome = userMatchOutcome(m)
      if (outcome === 'win') w++
      else if (outcome === 'draw') d++
      else l++
    }
    const final = key === 'league' ? undefined : matches.find((m) => m.label === finalLabel(key))
    const position = key === 'league' ? tablePosition : key === 'continental' && continentalLeaguePhase ? continentalPosition : undefined
    const eliminated = !!s.seasonEliminated?.[key]
    const eliminatedStage = eliminated ? seasonEliminationStage(matches.at(-1)?.label ?? '') : ''
    const eliminatedStatus = eliminatedStage
      ? L(`Eliminado · ${eliminatedStage}`, `Eliminated · ${eliminatedStage}`, `Eliminado · ${eliminatedStage}`)
      : L('Eliminado', 'Eliminated', 'Eliminado')
    const declined = key === 'worldCup' && s.worldCupDeclined
    const continentalLeaguePhaseDone = key === 'continental' && continentalLeaguePhase
      ? (s.seasonTables?.continental?.[s.userIndex]?.w ?? 0) + (s.seasonTables?.continental?.[s.userIndex]?.d ?? 0) + (s.seasonTables?.continental?.[s.userIndex]?.l ?? 0) >= 8
      : false
    const trophy = key === 'league'
      ? matches.length >= (seasonCalendarFor(s.league).leagueTeams - 1) * 2 && position === 1
      : !!final && userMatchOutcome(final) === 'win'
    const lostFinal = !!final && !trophy
    const status = trophy
      ? L('Campeão', 'Champion', 'Campeón')
      : declined
        ? L('Recusada', 'Declined', 'Rechazada')
      : lostFinal
        ? L('Vice', 'Runner-up', 'Subcampeón')
      : eliminated
        ? eliminatedStatus
      : key === 'league'
        ? position ? L(`${position}º lugar`, `${position}${position === 1 ? 'st' : position === 2 ? 'nd' : position === 3 ? 'rd' : 'th'} place`, `${position}º puesto`) : L('Em disputa', 'In progress', 'En disputa')
        : key === 'continental' && continentalLeaguePhase && continentalLeaguePhaseDone && !final
          ? position && position <= 8
            ? L('Top 8 da fase de liga', 'Top 8 in the league phase', 'Top 8 de la fase de liga')
            : position && position <= 24
              ? L('Play-off da Champions', 'Champions play-off', 'Play-off de Champions')
              : L('Eliminado na fase de liga', 'Eliminated in the league phase', 'Eliminado en la fase de liga')
        : final
          ? L('Vice', 'Runner-up', 'Subcampeón')
          : matches.length > 0 ? L('Em disputa', 'In progress', 'En disputa') : L('A jogar', 'To play', 'Por jugar')
    return {
      key,
      name: seasonCompetitionName(s.league, key),
      played: matches.length,
      w,
      d,
      l,
      gf,
      ga,
      trophy,
      status,
      position,
    }
  })
}

export function seasonTrophyCount(s: SeasonState): number {
  return seasonCompetitionSummaries(s).filter((c) => c.trophy).length
}

export function playLeagueRound(s: SeasonState, rng: Rng): UserMatch {
  const fixtures = s.fixtures[s.round]
  let userMatch: UserMatch | null = null
  for (const f of fixtures) {
    const hasUser = f.home === s.userIndex || f.away === s.userIndex
    const baseScore = simMatch(s.teams[f.home], s.teams[f.away], rng, hasUser)
    const penalty = simulateUserMatchPenalties(s, f.home, f.away, baseScore, rng)
    const ownGoal = simulateUserMatchOwnGoals(s, f.home, f.away, penalty?.score ?? baseScore, rng, undefined, specialBlockedMinutes(penalty))
    const special = mergeSpecialMatches(baseScore, penalty, ownGoal)
    const score = special?.score ?? baseScore
    applyResult(s.table, f.home, f.away, score)
    updateForm(s, f.home, f.away, score)
    const homeGoals = recordGoals(s, f.home, baseScore.homeGoals, rng)
    const awayGoals = recordGoals(s, f.away, baseScore.awayGoals, rng)
    if (hasUser) {
      const home = f.home === s.userIndex
      userMatch = buildUserMatch(
        home ? f.away : f.home, home, score, roundLabel(s.round + 1),
        home ? homeGoals : awayGoals, home ? awayGoals : homeGoals, rng, special,
      )
      s.history.push(userMatch)
      settleUserForm(s, userMatch)
      maybeArrestBruno(s, userMatch, rng)
    }
  }
  s.round++
  if (s.round >= s.fixtures.length) {
    finishLeague(s)
  }
  return userMatch!
}

export function playSeasonRound(s: SeasonState, rng: Rng): UserMatch {
  const f = s.seasonSchedule![s.round]
  enterSeasonWorldCupPlayerForm(s, f.label)
  const neutral = neutralVenueForSeasonFixture(s, f)
  let userMatch: UserMatch | null = null
  for (const roundFixture of f.roundFixtures ?? [f]) {
    const hasUser = roundFixture.home === s.userIndex || roundFixture.away === s.userIndex
    const homeTeam = fixtureTeam(s, roundFixture.home, f.label)
    const awayTeam = fixtureTeam(s, roundFixture.away, f.label)
    const baseScore = simMatch(homeTeam, awayTeam, rng, hasUser, neutral)
    const penalty = simulateUserMatchPenalties(s, roundFixture.home, roundFixture.away, baseScore, rng, f.label)
    const ownGoal = simulateUserMatchOwnGoals(s, roundFixture.home, roundFixture.away, penalty?.score ?? baseScore, rng, f.label, specialBlockedMinutes(penalty))
    const special = mergeSpecialMatches(baseScore, penalty, ownGoal)
    const score = special?.score ?? baseScore
    applyFixtureTables(s, f, roundFixture.home, roundFixture.away, score)
    updateForm(s, roundFixture.home, roundFixture.away, score, f.label)
    const homeGoals = recordGoals(s, roundFixture.home, baseScore.homeGoals, rng, fixtureXI(s, roundFixture.home, f.label))
    const awayGoals = recordGoals(s, roundFixture.away, baseScore.awayGoals, rng, fixtureXI(s, roundFixture.away, f.label))
    if (hasUser) {
      const home = roundFixture.home === s.userIndex
      userMatch = buildUserMatch(
        home ? roundFixture.away : roundFixture.home, home, score, f.label,
        home ? homeGoals : awayGoals, home ? awayGoals : homeGoals, rng, special,
      )
    }
  }
  if (!userMatch) throw new Error(`season round without user fixture: ${f.label}`)
  s.history.push(userMatch)
  settleUserForm(s, userMatch, f.label)
  if (!isSeasonWorldCupFixture(s, f.label)) maybeArrestBruno(s, userMatch, rng)
  applySeasonPhaseOutcome(s, f, userMatch, rng)
  s.round++
  restoreClubPlayerFormAfterWorldCup(s)
  if (s.round >= s.seasonSchedule!.length) {
    if (s.mode === 'champions') finishChampionsLeaguePhase(s, rng)
    else finishSeasonMode(s)
  }
  return userMatch
}

function finishSeasonMode(s: SeasonState): void {
  s.phase = seasonTrophyCount(s) >= requiredSeasonTrophies(s) ? 'champion' : 'failed'
}

function finishLeague(s: SeasonState): void {
  const sorted = sortTable(s.table, s.league)
  if (s.mode === 'roundRobin') {
    s.phase = sorted[0].team === s.userIndex ? 'champion' : 'failed'
    return
  }
  if (s.regularPhase) {
    finishRegularPhase(s, s.regularPhase)
    return
  }
  // 2002 format: top 8 go to the knockout stage.
  const seedOrder = sorted.slice(0, 8).map((r) => r.team)
  if (!seedOrder.includes(s.userIndex)) {
    s.phase = 'failed'
    return
  }
  s.phase = 'playoffs'
  s.playoffs = {
    stage: 'quarterfinals',
    leg: 1,
    seedOrder,
    ties: [
      { a: seedOrder[0], b: seedOrder[7] },
      { a: seedOrder[1], b: seedOrder[6] },
      { a: seedOrder[2], b: seedOrder[5] },
      { a: seedOrder[3], b: seedOrder[4] },
    ],
  }
}

// The seeds of the knockout of a format: the clubs of the same place in each zone, place by place
// (A1, B1, A2, B2, ...). pairBySeed() then gives seed i the mirrored seed, and the order inside a
// place makes that a club of the other zone: in the upper half of the places the better record
// comes first, and a place of the lower half takes the zone order of the place it mirrors (with 8
// a zone: the 8th places follow the 1st places, so each zone winner meets the 8th of the other
// zone). One table is seeded by its standings.
function regularPhaseSeeds(s: SeasonState, format: RegularPhaseFormat): number[] {
  return regularPhaseSeedOrder(zoneStandings(s), format.qualifiersPerZone, (rows) => sortTable(rows, s.league))
}

// The seeds of the knockout from the sorted zone tables (one table without zones), with `sort` the
// rule of the table. A multiplayer room seeds its knockout with it too (src/multiplayerLive.ts).
export function regularPhaseSeedOrder(tables: TableRow[][], qualifiersPerZone: number, sort: (rows: TableRow[]) => TableRow[]): number[] {
  const places = qualifiersPerZone
  const zoneOrder: number[][] = []
  for (let place = 0; place < places; place++) {
    const mirrored = places - 1 - place
    zoneOrder.push(mirrored < place
      ? zoneOrder[mirrored]
      : sort(tables.map((table) => table[place])).map((row) => tables.findIndex((table) => table[place] === row)))
  }
  return zoneOrder.flatMap((zonesOfPlace, place) => zonesOfPlace.map((zone) => tables[zone][place].team))
}

// End of the regular phase of a format: the top `qualifiersPerZone` of each zone go to the knockout.
function finishRegularPhase(s: SeasonState, format: RegularPhaseFormat): void {
  const seedOrder = regularPhaseSeeds(s, format)
  if (!seedOrder.includes(s.userIndex)) {
    s.phase = 'failed'
    return
  }
  s.phase = 'playoffs'
  s.playoffs = { stage: regularPhaseShape(format).entryStage, leg: 1, seedOrder, ties: pairBySeed(seedOrder) }
}

const groupRoundLabel = (n: number): string =>
  L(`Grupos · ${n}ª rodada`, `Group Stage · Matchday ${n}`, `Grupos · Jornada ${n}`)

// Plays one group matchday across every group. Returns the user's group game. Once the final
// matchday is played, the qualifiers are resolved and the knockout is drawn.
export function playGroupRound(s: SeasonState, rng: Rng): UserMatch {
  const gs = s.groups!
  const neutral = neutralVenueForCompetition(s.mode, s.league)
  let userMatch: UserMatch | null = null
  for (const grp of gs.groups) {
    for (const f of gs.fixtures[gs.round]) {
      const home = grp.teams[f.home]
      const away = grp.teams[f.away]
      const hasUser = home === s.userIndex || away === s.userIndex
      const baseScore = simMatch(s.teams[home], s.teams[away], rng, hasUser, neutral)
      const penalty = simulateUserMatchPenalties(s, home, away, baseScore, rng)
      const ownGoal = simulateUserMatchOwnGoals(s, home, away, penalty?.score ?? baseScore, rng, undefined, specialBlockedMinutes(penalty))
      const special = mergeSpecialMatches(baseScore, penalty, ownGoal)
      const score = special?.score ?? baseScore
      applyResult(grp.table, f.home, f.away, score) // local indices into the 4-row group table
      updateForm(s, home, away, score)
      const homeGoals = recordGoals(s, home, baseScore.homeGoals, rng)
      const awayGoals = recordGoals(s, away, baseScore.awayGoals, rng)
      if (hasUser) {
        const isHome = home === s.userIndex
        userMatch = buildUserMatch(
          isHome ? away : home, isHome, score, groupRoundLabel(gs.round + 1),
          isHome ? homeGoals : awayGoals, isHome ? awayGoals : homeGoals, rng, special,
        )
        s.history.push(userMatch)
        settleUserForm(s, userMatch)
        maybeArrestBruno(s, userMatch, rng)
      }
    }
  }
  gs.round++
  if (gs.round >= gs.fixtures.length) finishGroups(s, rng)
  return userMatch!
}

function finishEuroGroups(s: SeasonState): void {
  const gs = s.groups!
  const rankedGroups = {} as Record<EuroGroupId, EuroRankedGroup<number>>
  const thirds: { groupId: EuroGroupId; team: number; row: TableRow; stableOrder: number }[] = []
  for (const [groupIndex, grp] of gs.groups.entries()) {
    const groupId = EURO_GROUP_IDS[groupIndex]
    if (!groupId) throw new Error(`Euro group index out of range: ${groupIndex}`)
    const sorted = sortTable(grp.table)
    const winner = grp.teams[sorted[0].team]
    const runnerUp = grp.teams[sorted[1].team]
    const third = grp.teams[sorted[2].team]
    rankedGroups[groupId] = { winner, runnerUp, third }
    thirds.push({
      groupId,
      team: third,
      row: sorted[2],
      stableOrder: groupIndex * s.teams.length + third,
    })
  }
  thirds.sort((a, b) => compareEuroThirdPlaceRows(
    { ...a.row, stableOrder: a.stableOrder },
    { ...b.row, stableOrder: b.stableOrder },
  ))
  const qualifyingThirdGroups = thirds.slice(0, 4).map(({ groupId }) => groupId)
  const pairs = euroRoundOf16Pairings(rankedGroups, qualifyingThirdGroups)
  const qualifiers = pairs.flatMap(([a, b]) => [a, b])
  if (qualifiers.length !== 16 || new Set(qualifiers).size !== 16) {
    throw new Error(`Euro round of 16 requires 16 unique teams (received ${new Set(qualifiers).size})`)
  }
  if (!qualifiers.includes(s.userIndex)) {
    s.phase = 'failed'
    return
  }
  const seedOrder = s.teams.map((_, i) => i).sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall)
  s.phase = 'playoffs'
  s.playoffs = {
    stage: 'round16',
    leg: 1,
    seedOrder,
    entrants: {},
    bracketLock: 'round16',
    ties: pairs.map(([a, b]) => ({ a, b })),
  }
}

// Copa Sudamericana (2023 format, with the group thirds in the place of the clubs that drop down from
// the Libertadores): each group winner goes straight to the round of 16; the runner-up of group k
// meets the third of group k+1 in a two-legged play-off (the runner-up hosts the second leg), and the
// winner of play-off k+4 meets the winner of group k in the round of 16, so no round of 16 tie
// repeats a group. Fourth place is out.
function sudamericanaRound16Ties(groupWinners: number[], playoffWinners: number[]): Tie[] {
  const n = groupWinners.length
  if (n !== playoffWinners.length) throw new Error(`Sudamericana round of 16 requires ${n} play-off winners (received ${playoffWinners.length})`)
  return groupWinners.map((winner, k) => ({ a: winner, b: playoffWinners[(k + n / 2) % n] }))
}

function finishSudamericanaGroups(s: SeasonState, rng: Rng): void {
  const gs = s.groups!
  const ranked = gs.groups.map((grp) => sortTable(grp.table).map((row) => grp.teams[row.team]))
  const n = ranked.length
  const userRank = ranked[gs.userGroup].indexOf(s.userIndex)
  if (userRank < 0 || userRank > 2) {
    s.phase = 'failed' // fourth in the group
    return
  }
  const groupWinners = ranked.map((rows) => rows[0])
  const playoffTies: Tie[] = ranked.map((rows, k) => ({ a: rows[1], b: ranked[(k + 1) % n][2] }))
  const seedOrder = s.teams.map((_, i) => i).sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall)
  s.phase = 'playoffs'
  if (userRank === 0) {
    // The group winner skips the play-off: the others play it out before the round of 16.
    const playoffWinners = playoffTies.map((tie) => simulateNonUserTwoLegTie(s, tie, rng))
    s.playoffs = {
      stage: 'round16', leg: 1, seedOrder,
      entrants: { round16: groupWinners },
      bracketLock: 'round16',
      ties: sudamericanaRound16Ties(groupWinners, playoffWinners),
      rounds: [{ stage: 'playoff', ties: playoffTies.map((t) => ({ ...t })) }],
    }
    return
  }
  s.playoffs = {
    stage: 'playoff', leg: 1, seedOrder,
    entrants: { round16: groupWinners },
    bracketLock: 'round16',
    ties: playoffTies,
  }
}

// Group stage over: competition-specific qualifiers advance into a fixed knockout bracket.
function finishGroups(s: SeasonState, rng: Rng): void {
  const gs = s.groups!
  if (s.mode === 'euro') {
    finishEuroGroups(s)
    return
  }
  if (s.mode === 'sudamericana') {
    finishSudamericanaGroups(s, rng)
    return
  }
  // Libertadores: only the top 2 of each of the 8 groups go through (16) — straight to the round of
  // 16. World Cup: the 12 winners + 12 runners-up + the 8 best third-placed sides (32) → round of 32.
  const lib = s.mode === 'libertadores'
  const pairedGroups = s.mode === 'copaamerica' || s.mode === 'clubworldcup'
  const topTwoOnly = lib || pairedGroups
  const qualifiers: number[] = []
  const thirds: { team: number; row: TableRow }[] = []
  for (const grp of gs.groups) {
    const sorted = sortTable(grp.table) // rows carry the LOCAL index in row.team
    qualifiers.push(grp.teams[sorted[0].team], grp.teams[sorted[1].team])
    if (!topTwoOnly) thirds.push({ team: grp.teams[sorted[2].team], row: sorted[2] })
  }
  if (!topTwoOnly) {
    // Best 8 of the 12 third-placed teams: by points, then goal difference, then goals for.
    thirds.sort((x, y) => y.row.pts - x.row.pts || (y.row.gf - y.row.ga) - (x.row.gf - x.row.ga) || y.row.gf - x.row.gf)
    for (let i = 0; i < 8; i++) qualifiers.push(thirds[i].team)
  }

  if (!qualifiers.includes(s.userIndex)) {
    s.phase = 'failed' // out in the group stage
    return
  }
  const seedOrder = s.teams.map((_, i) => i).sort((a, b) => s.teams[b].ratings.overall - s.teams[a].ratings.overall)
  const stage: Stage = s.mode === 'copaamerica' ? 'quarterfinals' : topTwoOnly ? 'round16' : 'wcround32'
  s.phase = 'playoffs'
  s.playoffs = {
    stage, leg: 1, seedOrder,
    entrants: {}, // truthy-but-empty: the qualifiers are already in, so advanceBracket keeps the FIXED tree
    bracketLock: stage,
    ties: pairedGroups
      ? Array.from({ length: qualifiers.length / 4 }, (_, i) => {
          const [a1, a2, b1, b2] = qualifiers.slice(i * 4, i * 4 + 4)
          return [{ a: a1, b: b2 }, { a: b1, b: a2 }]
        }).flat()
      : buildFixedBracket(s, qualifiers, rng),
  }
}

// Manager Mode group matchday: simulate the other games, leave the user's pending for the broadcast.
export function playGroupRoundPartial(s: SeasonState, rng: Rng): PendingUserFixture {
  const gs = s.groups!
  const neutral = neutralVenueForCompetition(s.mode, s.league)
  let pending: PendingUserFixture | null = null
  for (const grp of gs.groups) {
    for (const f of gs.fixtures[gs.round]) {
      const home = grp.teams[f.home]
      const away = grp.teams[f.away]
      if (home === s.userIndex || away === s.userIndex) {
        const isHome = home === s.userIndex
        pending = { opponent: isHome ? away : home, home: isHome, label: groupRoundLabel(gs.round + 1), neutral }
        continue
      }
      const score = simMatch(s.teams[home], s.teams[away], rng, false, neutral)
      applyResult(grp.table, f.home, f.away, score)
      updateForm(s, home, away, score)
      recordGoals(s, home, score.homeGoals, rng)
      recordGoals(s, away, score.awayGoals, rng)
    }
  }
  return pending!
}

export function commitUserGroupMatch(
  s: SeasonState,
  pending: PendingUserFixture,
  events: GoalEvent[],
  rng: Rng,
  incidents?: MatchIncident[],
): UserMatch {
  const gs = s.groups!
  const grp = gs.groups[gs.userGroup]
  const score = scoreFromEvents(events, pending.home)
  const userLocal = grp.teams.indexOf(s.userIndex)
  const oppLocal = grp.teams.indexOf(pending.opponent)
  const [hl, al] = pending.home ? [userLocal, oppLocal] : [oppLocal, userLocal]
  applyResult(grp.table, hl, al, score)
  const h = pending.home ? s.userIndex : pending.opponent
  const a = pending.home ? pending.opponent : s.userIndex
  updateForm(s, h, a, score)
  tallyFromEvents(s, pending.opponent, events)
  const m = buildCommittedMatch(pending, events, incidents, score)
  s.history.push(m)
  settleUserForm(s, m)
  gs.round++
  if (gs.round >= gs.fixtures.length) finishGroups(s, rng)
  return m
}

export const stageLabel = (stage: Stage): string =>
  stage === 'phase1' ? L('1ª fase', 'Round 1', 'Fase 1')
    : stage === 'phase2' ? L('2ª fase', 'Round 2', 'Fase 2')
    : stage === 'phase3' ? L('3ª fase', 'Round 3', 'Fase 3')
    : stage === 'phase4' ? L('4ª fase', 'Round 4', 'Fase 4')
    : stage === 'phase5' ? L('5ª fase', 'Round 5', 'Fase 5')
    : stage === 'championsplayoff' ? L('Champions · play-off', 'Champions · play-off', 'Champions · play-off')
    : stage === 'playoff' ? L('Repescagem', 'Knockout play-off', 'Repechaje')
    : stage === 'faround1' ? L('1ª fase', 'First Round', '1ª ronda')
    : stage === 'faround2' ? L('2ª fase', 'Second Round', '2ª ronda')
    : stage === 'faround3' ? L('3ª fase', 'Third Round', '3ª ronda')
    : stage === 'faround4' ? L('4ª fase', 'Fourth Round', '4ª ronda')
    : stage === 'faround5' ? L('5ª fase', 'Fifth Round', '5ª ronda')
    : stage === 'wcround32' ? L('16 avos', 'Round of 32', '16avos')
    : stage === 'round16' ? L('Oitavas', 'Round of 16', 'Octavos')
    : stage === 'quarterfinals' ? L('Quartas', 'Quarterfinal', 'Cuartos')
    : stage === 'semifinals' ? L('Semifinal', 'Semifinal', 'Semifinal')
    : L('FINAL', 'FINAL', 'FINAL')
const legLabel = (leg: number): string => (leg === 1 ? L('ida', '1st leg', 'ida') : L('volta', '2nd leg', 'vuelta'))
// Match label: single-leg phases have no "ida/volta"; two-legged ties do.
const tieLabel = (stage: Stage, leg: number, single: boolean): string =>
  single ? stageLabel(stage) : `${stageLabel(stage)} — ${legLabel(leg)}`

// A penalty shootout, kick by kick: best of five then sudden death, conversion leaning on each
// taker's quality. Returns the winner, the final score and the full sequence (for the live reveal).
export const MAX_SHOOTOUT_SUDDEN_DEATH_ROUNDS = 30

export function runShootoutWithXI(aTeam: number, bTeam: number, aXI: XIEntry[], bXI: XIEntry[], rng: Rng): { winner: number; a: number; b: number; kicks: Kick[] } {
  // Takers: a quality-leaning random order of the outfield players (stronger players tend to step up
  // earlier, but the exact order — and who takes the decisive kick — varies every shootout, no fixed
  // "always the same last man"), with the goalkeeper as the genuine last resort (only deep into
  // sudden death, once all ten outfielders have gone).
  const aT = weightedPenaltyOrder(aXI, rng), bT = weightedPenaltyOrder(bXI, rng)
  if (aT.length === 0 || bT.length === 0) throw new Error('shootout requires at least one taker per team')
  const pConv = (p: XIEntry) => Math.max(0.55, Math.min(0.92, 0.70 + (p.overall - 75) * 0.006))
  const kicks: Kick[] = []
  let ag = 0, bg = 0, ai = 0, bi = 0
  const decided = (): boolean => {
    const aRemaining = Math.max(0, 5 - ai)
    const bRemaining = Math.max(0, 5 - bi)
    return ag > bg + bRemaining || bg > ag + aRemaining
  }
  const take = (side: 'a' | 'b', list: XIEntry[], i: number): boolean => {
    const t = list[i % list.length]
    const scored = rng() < pConv(t)
    kicks.push({ side, taker: t.name, scored })
    return scored
  }
  for (let r = 0; r < 5; r++) { // best of five, with early stop once a side can't be caught
    if (take('a', aT, ai++)) ag++
    if (decided()) break
    if (take('b', bT, bi++)) bg++
    if (decided()) break
  }
  for (let round = 0; round < MAX_SHOOTOUT_SUDDEN_DEATH_ROUNDS && ag === bg; round++) {
    if (take('a', aT, ai++)) ag++
    if (take('b', bT, bi++)) bg++
  }
  if (ag === bg) {
    // A pathological RNG can make every kick match forever. After the hard cap, settle without
    // another random draw: stronger summed taker conversion wins; an exact tie favors side A, the
    // seeded side in every bracket call. Record the decisive pair so scores and kick logs agree.
    const aWeight = aT.reduce((sum, taker) => sum + pConv(taker), 0)
    const bWeight = bT.reduce((sum, taker) => sum + pConv(taker), 0)
    const aWins = aWeight >= bWeight
    const aTaker = aT[ai++ % aT.length]
    const bTaker = bT[bi++ % bT.length]
    kicks.push({ side: 'a', taker: aTaker.name, scored: aWins })
    kicks.push({ side: 'b', taker: bTaker.name, scored: !aWins })
    if (aWins) ag++
    else bg++
  }
  return { winner: ag > bg ? aTeam : bTeam, a: ag, b: bg, kicks }
}

export function runShootout(s: SeasonState, tie: Tie, rng: Rng): { winner: number; a: number; b: number; kicks: Kick[] } {
  return runShootoutWithXI(tie.a, tie.b, s.xiByTeam[tie.a], s.xiByTeam[tie.b], rng)
}

export interface TwoLegDecision {
  winner: 'a' | 'b'
  aggregate: { a: number; b: number }
  decidedByCampaign?: boolean
  decidedByPens?: boolean
  pens?: { a: number; b: number }
  shootout?: Kick[]
  et?: { a: number; b: number }
  aet?: boolean
}

export function decideTwoLegScores(
  g1: MatchScore,
  g2: MatchScore,
  aTeam: TeamInfo,
  bTeam: TeamInfo,
  aXI: XIEntry[],
  bXI: XIEntry[],
  rng: Rng,
  mode: Mode,
  neutral = false,
): TwoLegDecision {
  const baseA = g1.awayGoals + g2.homeGoals
  const baseB = g1.homeGoals + g2.awayGoals
  if (baseA > baseB) return { winner: 'a', aggregate: { a: baseA, b: baseB } }
  if (baseB > baseA) return { winner: 'b', aggregate: { a: baseA, b: baseB } }

  if (mode === 'champions') {
    const etScore = simExtraTime(aTeam, bTeam, rng, neutral)
    const et = { a: etScore.homeGoals, b: etScore.awayGoals }
    const aggregate = { a: baseA + et.a, b: baseB + et.b }
    if (aggregate.a > aggregate.b) return { winner: 'a', aggregate, et, aet: true }
    if (aggregate.b > aggregate.a) return { winner: 'b', aggregate, et, aet: true }
    const pens = runShootoutWithXI(0, 1, aXI, bXI, rng)
    return {
      winner: pens.winner === 0 ? 'a' : 'b',
      aggregate,
      et,
      decidedByPens: true,
      pens: { a: pens.a, b: pens.b },
      shootout: pens.kicks,
    }
  }

  if (mode === 'copadobrasil' || mode === 'libertadores' || mode === 'sudamericana') {
    const pens = runShootoutWithXI(0, 1, aXI, bXI, rng)
    return {
      winner: pens.winner === 0 ? 'a' : 'b',
      aggregate: { a: baseA, b: baseB },
      decidedByPens: true,
      pens: { a: pens.a, b: pens.b },
      shootout: pens.kicks,
    }
  }

  return {
    winner: 'a',
    aggregate: { a: baseA, b: baseB },
    decidedByCampaign: true,
  }
}

// Settles a drawn tie on penalties, recording the score AND the kick-by-kick sequence.
function settleOnPens(s: SeasonState, tie: Tie, rng: Rng): void {
  const r = runShootout(s, tie, rng)
  tie.winner = r.winner
  tie.decidedByPens = true
  tie.pens = { a: r.a, b: r.b }
  tie.shootout = r.kicks
}

// Maps a tie's (a, b) values to the user's (us, them) perspective.
function fromUser<T>(s: SeasonState, tie: Tie, a: T, b: T): { us: T; them: T } {
  return tie.a === s.userIndex ? { us: a, them: b } : { us: b, them: a }
}

// The user's view of a shootout (us/them + did we win), if this tie went to penalties.
function userPens(s: SeasonState, tie: Tie): UserMatch['pens'] {
  if (!tie.pens) return undefined
  return { won: tie.winner === s.userIndex, ...fromUser(s, tie, tie.pens.a, tie.pens.b) }
}

// The user's view of extra-time goals, if this tie went past 90' (may be 0-0 before a shootout).
function userEt(s: SeasonState, tie: Tie): UserMatch['et'] {
  if (!tie.et) return undefined
  return fromUser(s, tie, tie.et.a, tie.et.b)
}

function userAggregate(s: SeasonState, tie: Tie): UserMatch['aggregate'] {
  if (!tie.g1 || !tie.g2) return undefined
  const a = tie.g1.awayGoals + tie.g2.homeGoals + (tie.et?.a ?? 0)
  const b = tie.g1.homeGoals + tie.g2.awayGoals + (tie.et?.b ?? 0)
  return fromUser(s, tie, a, b)
}

// The shootout sequence from the user's point of view (us/them per kick), for the live reveal.
function userShootout(s: SeasonState, tie: Tie): UserMatch['shootout'] {
  if (!tie.shootout) return undefined
  const me = s.userIndex === tie.a ? 'a' : 'b'
  return tie.shootout.map((k) => ({ side: k.side === me ? 'us' : 'them', taker: k.taker, scored: k.scored }))
}

// Plays the user's extra time out as live events (minutes 91–120) and folds the goals into the
// match — so the broadcast keeps simulating through ET instead of cutting to a banner. The score
// becomes the full 120' score; `m.et` stays as the "went to extra time" marker.
function foldExtraTime(s: SeasonState, m: UserMatch, tie: Tie, opponent: number, rng: Rng, label?: string): void {
  if (!tie.et) return
  const { us, them } = userEt(s, tie)!
  const ours = recordGoals(s, s.userIndex, us, rng, label ? fixtureXI(s, s.userIndex, label) : undefined)
  const theirs = recordGoals(s, opponent, them, rng, label ? fixtureXI(s, opponent, label) : undefined)
  const etMinute = () => 91 + Math.floor(rng() * 30) // somewhere in the 30 added minutes
  for (let i = 0; i < ours.scorers.length; i++) m.events.push({ minute: etMinute(), team: 'user', scorer: ours.scorers[i], assist: ours.assists[i] ?? undefined })
  for (let i = 0; i < theirs.scorers.length; i++) m.events.push({ minute: etMinute(), team: 'opp', scorer: theirs.scorers[i], assist: theirs.assists[i] ?? undefined })
  m.events.sort((a, b) => a.minute - b.minute)
  m.scorers = [...m.scorers, ...ours.scorers]
  m.oppScorers = [...m.oppScorers, ...theirs.scorers]
  const gu = m.events.filter((e) => e.team === 'user').length
  const go = m.events.length - gu
  m.score = m.home ? { homeGoals: gu, awayGoals: go } : { homeGoals: go, awayGoals: gu }
}

// Two-legged tie settled on aggregate. Level aggregate: domestic/Libertadores go to penalties;
// Champions plays extra time first; the 2002-style knockout keeps the "best campaign" rule.
export function decideTwoLeg(s: SeasonState, tie: Tie, rng: Rng, mode: Mode = s.mode): void {
  const decision = decideTwoLegScores(
    tie.g1!,
    tie.g2!,
    s.teams[tie.a],
    s.teams[tie.b],
    s.xiByTeam[tie.a],
    s.xiByTeam[tie.b],
    rng,
    mode,
  )
  tie.winner = decision.winner === 'a' ? tie.a : tie.b
  tie.decidedByCampaign = decision.decidedByCampaign
  tie.decidedByPens = decision.decidedByPens
  tie.pens = decision.pens
  tie.shootout = decision.shootout
  tie.et = decision.et
  tie.aet = decision.aet
}

// Single-match phase settled by the one game; a draw goes to penalties (always, in every cup phase).
function decideSingle(s: SeasonState, tie: Tie, rng: Rng, mode: Mode = s.mode, neutral = false, seedHosts = false): void {
  // b hosts the single match, unless the format gives it to the better seed (seedHostsSingleLeg).
  const { a: aGoals, b: bGoals } = singleLegGoals(tie, seedHosts)!
  if (aGoals > bGoals) { tie.winner = tie.a; return }
  if (bGoals > aGoals) { tie.winner = tie.b; return }
  // Level after 90': the World Cup and FA Cup play EXTRA TIME first (a goal there settles it); the
  // Copa do Brasil goes straight to the shootout.
  if (singleFixtureNeedsExtraTime(mode)) {
    const et = seedHosts
      ? simExtraTime(s.teams[tie.a], s.teams[tie.b], rng, neutral)
      : simExtraTime(s.teams[tie.b], s.teams[tie.a], rng, neutral)
    tie.et = seedHosts ? { a: et.homeGoals, b: et.awayGoals } : { a: et.awayGoals, b: et.homeGoals }
    if (tie.et.a > tie.et.b) { tie.winner = tie.a; tie.aet = true; return }
    if (tie.et.b > tie.et.a) { tie.winner = tie.b; tie.aet = true; return }
  }
  settleOnPens(s, tie, rng)
}
const roundLabel = (n: number): string => L(`Rodada ${n}`, `Round ${n}`, `Jornada ${n}`)

// [home, away] of a knockout leg. The weaker side (b) hosts the one-off games and the first leg;
// the seed (a) hosts the second leg, and the one-off games of a format where seedHostsSingleLeg().
function playoffLegSides(tie: Tie, single: boolean, leg: 1 | 2, seedHosts: boolean): [number, number] {
  return (single ? !seedHosts : leg === 1) ? [tie.b, tie.a] : [tie.a, tie.b]
}

// Plays one knockout leg for every tie. Returns the user's match (if still alive).
export function playPlayoffLeg(s: SeasonState, rng: Rng): UserMatch | null {
  const po = s.playoffs!
  const single = singleLegStage(po.stage, s.mode, s.regularPhase)
  const seedHosts = seedHostsSingleLeg(s.mode, s.regularPhase)
  const neutral = neutralVenueForPlayoffStage(s, po.stage)
  let userMatch: UserMatch | null = null
  for (const tie of po.ties) {
    if (tie.winner !== undefined) continue
    const [home, away] = playoffLegSides(tie, single, po.leg, seedHosts)
    const hasUser = home === s.userIndex || away === s.userIndex
    const baseScore = simMatch(s.teams[home], s.teams[away], rng, hasUser, neutral)
    const penalty = simulateUserMatchPenalties(s, home, away, baseScore, rng)
    const ownGoal = simulateUserMatchOwnGoals(s, home, away, penalty?.score ?? baseScore, rng, undefined, specialBlockedMinutes(penalty))
    const special = mergeSpecialMatches(baseScore, penalty, ownGoal)
    const score = special?.score ?? baseScore
    updateForm(s, home, away, score)
    const homeGoals = recordGoals(s, home, baseScore.homeGoals, rng)
    const awayGoals = recordGoals(s, away, baseScore.awayGoals, rng)
    if (single || po.leg === 1) tie.g1 = score
    else tie.g2 = score
    if (single) decideSingle(s, tie, rng, s.mode, neutral, seedHosts)
    else if (po.leg === 2) decideTwoLeg(s, tie, rng)
    if (hasUser) {
      const isHome = home === s.userIndex
      userMatch = buildUserMatch(
        isHome ? away : home,
        isHome,
        score,
        tieLabel(po.stage, po.leg, single),
        isHome ? homeGoals : awayGoals,
        isHome ? awayGoals : homeGoals,
        rng,
        special,
      )
      userMatch.et = userEt(s, tie)
      foldExtraTime(s, userMatch, tie, userMatch.opponent, rng)
      userMatch.pens = userPens(s, tie)
      userMatch.shootout = userShootout(s, tie)
      if (!single && po.leg === 2) userMatch.aggregate = userAggregate(s, tie)
      if (single || po.leg === 2) {
        userMatch.tieOutcome = tie.winner === s.userIndex
          ? po.stage === 'final' ? 'champion' : 'advanced'
          : 'eliminated'
      }
      s.history.push(userMatch)
      settleUserForm(s, userMatch)
      maybeArrestBruno(s, userMatch, rng)
    }
  }

  if (!single && po.leg === 1) {
    po.leg = 2
    return userMatch
  }
  advanceBracket(s, rng)
  return userMatch
}

// A stage resolved for every tie: builds the next stage (or finishes the cup).
function advanceBracket(s: SeasonState, rng: Rng): void {
  const po = s.playoffs!
  // Archive the round we just resolved before `ties` is overwritten (or the run ends), so the UI can
  // draw the whole tree. This is the single choke point, so each round is recorded exactly once —
  // including the final and the user's losing round (both early-return below).
  ;(po.rounds ??= []).push({ stage: po.stage, ties: po.ties.map((t) => ({ ...t })) })
  const winners = po.ties.map((t) => t.winner!)
  if (!winners.includes(s.userIndex)) {
    s.phase = 'eliminated'
    return
  }
  if (po.stage === 'final') {
    s.phase = 'champion'
    return
  }
  const next = NEXT_STAGE[po.stage]
  const fresh = po.entrants?.[next] ?? []
  po.stage = next
  po.leg = 1
  if (!po.entrants) {
    // 2002 Mata-Mata (no staggered entry): re-seed the survivors by strength each round.
    po.ties = pairBySeed([...winners].sort((x, y) => po.seedOrder.indexOf(x) - po.seedOrder.indexOf(y)))
  } else if (next === po.bracketLock) {
    // The field is set: survivors + any clubs entering now are drawn into a FIXED bracket, played
    // down to the final without reseeding (Copa do Brasil R16 = 16; FA Cup R3 = 64).
    po.ties = s.mode === 'champions'
      ? championsRound16Ties(po.seedOrder, winners, rng)
      : s.mode === 'sudamericana'
        ? sudamericanaRound16Ties(fresh, winners)
        : buildFixedBracket(s, [...winners, ...fresh], rng)
  } else if (po.bracketLock && STAGE_ORDER[next] > STAGE_ORDER[po.bracketLock]) {
    // Inside the locked bracket: adjacent winners meet (the tree is preserved).
    po.ties = adjacentPairs(s, winners)
  } else {
    // Feeder / staggered rounds before the lock: merge survivors with any fresh entrants and re-seed.
    po.ties = pairPhase(s, fresh, winners)
  }
}

// ───────── Interactive match (Manager Mode): the round runs in two steps ─────────
// 1) partial: plays all the OTHER games; yours stays pending.
// 2) commit: at the broadcast's final whistle, applies your result and advances the round/stage.

export interface PendingUserFixture {
  opponent: number
  home: boolean
  label: string
  neutral?: boolean
}

function tallyFromEvents(s: SeasonState, opponent: number, events: GoalEvent[]): void {
  for (const e of events) {
    if (e.ownGoal) continue
    const idx = e.team === 'user' ? s.userIndex : opponent
    const k = `${idx}|${e.scorer}`
    s.goals[k] = (s.goals[k] ?? 0) + 1
    if (e.assist) {
      const ka = `${idx}|${e.assist}`
      s.assists[ka] = (s.assists[ka] ?? 0) + 1
    }
  }
}

function scoreFromEvents(events: GoalEvent[], home: boolean): MatchScore {
  const gu = events.filter((e) => e.team === 'user').length
  const go = events.length - gu
  return home ? { homeGoals: gu, awayGoals: go } : { homeGoals: go, awayGoals: gu }
}

function buildCommittedMatch(
  pending: PendingUserFixture,
  events: GoalEvent[],
  incidents: MatchIncident[] | undefined,
  score: MatchScore,
): UserMatch {
  return {
    opponent: pending.opponent,
    home: pending.home,
    score,
    scorers: events.filter((e) => e.team === 'user' && !e.ownGoal).map((e) => e.scorer),
    oppScorers: events.filter((e) => e.team === 'opp' && !e.ownGoal).map((e) => e.scorer),
    events,
    label: pending.label,
    incidents,
  }
}

export function playLeagueRoundPartial(s: SeasonState, rng: Rng): PendingUserFixture {
  const fixtures = s.fixtures[s.round]
  let pending: PendingUserFixture | null = null
  for (const f of fixtures) {
    if (f.home === s.userIndex || f.away === s.userIndex) {
      const home = f.home === s.userIndex
      pending = { opponent: home ? f.away : f.home, home, label: roundLabel(s.round + 1) }
      continue
    }
    const score = simMatch(s.teams[f.home], s.teams[f.away], rng)
    applyResult(s.table, f.home, f.away, score)
    updateForm(s, f.home, f.away, score)
    recordGoals(s, f.home, score.homeGoals, rng)
    recordGoals(s, f.away, score.awayGoals, rng)
  }
  return pending!
}

export function playSeasonRoundPartial(s: SeasonState, rng: Rng): PendingUserFixture {
  const f = s.seasonSchedule![s.round]
  enterSeasonWorldCupPlayerForm(s, f.label)
  const neutral = neutralVenueForSeasonFixture(s, f)
  let pending: PendingUserFixture | null = null
  for (const roundFixture of f.roundFixtures ?? [f]) {
    if (roundFixture.home === s.userIndex || roundFixture.away === s.userIndex) {
      const home = roundFixture.home === s.userIndex
      pending = { opponent: home ? roundFixture.away : roundFixture.home, home, label: f.label, neutral }
      continue
    }
    const score = simMatch(s.teams[roundFixture.home], s.teams[roundFixture.away], rng, false, neutral)
    applyFixtureTables(s, f, roundFixture.home, roundFixture.away, score)
    updateForm(s, roundFixture.home, roundFixture.away, score, f.label)
    recordGoals(s, roundFixture.home, score.homeGoals, rng)
    recordGoals(s, roundFixture.away, score.awayGoals, rng)
  }
  if (!pending) throw new Error(`season round without user fixture: ${f.label}`)
  return pending
}

export function commitUserSeasonMatch(
  s: SeasonState,
  pending: PendingUserFixture,
  events: GoalEvent[],
  incidents: MatchIncident[] | undefined,
  rng: Rng,
): UserMatch {
  const f = s.seasonSchedule![s.round]
  const score = scoreFromEvents(events, pending.home)
  const h = pending.home ? s.userIndex : pending.opponent
  const a = pending.home ? pending.opponent : s.userIndex
  applyFixtureTables(s, f, h, a, score)
  updateForm(s, h, a, score, f.label)
  tallyFromEvents(s, pending.opponent, events)
  const m = buildCommittedMatch(pending, events, incidents, score)
  s.history.push(m)
  settleUserForm(s, m, f.label)
  applySeasonPhaseOutcome(s, f, m, rng)
  if (isSeasonWorldCupFixture(s, f.label)) {
    s.round++
    restoreClubPlayerFormAfterWorldCup(s)
    if (s.round >= s.seasonSchedule!.length) finishSeasonMode(s)
    return m
  }
  s.round++
  restoreClubPlayerFormAfterWorldCup(s)
  if (s.round >= s.seasonSchedule!.length) {
    if (s.mode === 'champions') finishChampionsLeaguePhase(s, rng)
    else finishSeasonMode(s)
  }
  return m
}

export function commitUserLeagueMatch(
  s: SeasonState,
  pending: PendingUserFixture,
  events: GoalEvent[],
  incidents?: MatchIncident[],
): UserMatch {
  const score = scoreFromEvents(events, pending.home)
  const h = pending.home ? s.userIndex : pending.opponent
  const a = pending.home ? pending.opponent : s.userIndex
  applyResult(s.table, h, a, score)
  updateForm(s, h, a, score)
  tallyFromEvents(s, pending.opponent, events)
  const m = buildCommittedMatch(pending, events, incidents, score)
  s.history.push(m)
  settleUserForm(s, m)
  s.round++
  if (s.round >= s.fixtures.length) finishLeague(s)
  return m
}

export function playPlayoffLegPartial(s: SeasonState, rng: Rng): PendingUserFixture {
  const po = s.playoffs!
  const single = singleLegStage(po.stage, s.mode, s.regularPhase)
  const seedHosts = seedHostsSingleLeg(s.mode, s.regularPhase)
  const neutral = neutralVenueForPlayoffStage(s, po.stage)
  let pending: PendingUserFixture | null = null
  for (const tie of po.ties) {
    if (tie.winner !== undefined) continue
    const [home, away] = playoffLegSides(tie, single, po.leg, seedHosts)
    if (home === s.userIndex || away === s.userIndex) {
      const isHome = home === s.userIndex
      pending = {
        opponent: isHome ? away : home,
        home: isHome,
        label: tieLabel(po.stage, po.leg, single),
        neutral,
      }
      continue
    }
    const score = simMatch(s.teams[home], s.teams[away], rng, false, neutral)
    updateForm(s, home, away, score)
    recordGoals(s, home, score.homeGoals, rng)
    recordGoals(s, away, score.awayGoals, rng)
    if (single || po.leg === 1) tie.g1 = score
    else tie.g2 = score
    if (single) decideSingle(s, tie, rng, s.mode, neutral, seedHosts)
    else if (po.leg === 2) decideTwoLeg(s, tie, rng)
  }
  return pending!
}

export function commitUserPlayoffMatch(
  s: SeasonState,
  pending: PendingUserFixture,
  events: GoalEvent[],
  rng: Rng,
  incidents?: MatchIncident[],
): UserMatch {
  const po = s.playoffs!
  const single = singleLegStage(po.stage, s.mode, s.regularPhase)
  const tie = po.ties.find((t) => t.winner === undefined && (t.a === s.userIndex || t.b === s.userIndex))!
  const score = scoreFromEvents(events, pending.home)
  const h = pending.home ? s.userIndex : pending.opponent
  const a = pending.home ? pending.opponent : s.userIndex
  updateForm(s, h, a, score)
  tallyFromEvents(s, pending.opponent, events)
  if (single || po.leg === 1) tie.g1 = score
  else tie.g2 = score
  const m = buildCommittedMatch(pending, events, incidents, score)
  s.history.push(m)
  settleUserForm(s, m)
  if (!single && po.leg === 1) {
    po.leg = 2
    return m
  }
  if (single) decideSingle(s, tie, rng, s.mode, neutralVenueForPlayoffStage(s, po.stage), seedHostsSingleLeg(s.mode, s.regularPhase))
  else decideTwoLeg(s, tie, rng)
  m.et = userEt(s, tie)
  foldExtraTime(s, m, tie, m.opponent, rng)
  m.pens = userPens(s, tie)
  m.shootout = userShootout(s, tie)
  if (!single && po.leg === 2) m.aggregate = userAggregate(s, tie)
  m.tieOutcome = tie.winner === s.userIndex
    ? po.stage === 'final' ? 'champion' : 'advanced'
    : 'eliminated'
  advanceBracket(s, rng)
  return m
}
