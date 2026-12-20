import type { League } from '../data/types'
import type { DailyGroup } from './daily'
import type { Stage } from './season'
import type { Mode } from './sim'

// The league table of the engine: every per-league decision lives in one row here instead of an
// `league === 'english' ? … : …` branch at each call site. A new league is a new row; the Record
// keyed by League makes a missing row a compile error.
//
// Nothing here may change a result by itself: the values are the ones the call sites used before the
// table existed. Fixture labels (`label`) are stored in saves and replay traces and parsed back, so
// they stay byte-identical and are never translated; `name` is what the screen shows.

export type LocalizedNames = { pt: string; en: string; es: string }

export interface CompetitionProfile {
  label: string // stored fixture label prefix ("Copa do Brasil · 5ª fase")
  name: LocalizedNames
  // Other spellings of the label that the display helper recognises (case-insensitive).
  aliases?: readonly string[]
}

export interface CupProfile extends CompetitionProfile {
  mode: Mode
}

export interface ContinentalProfile extends CupProfile {
  league: League // the pool the Season Mode continental opponents come from
  // 'groups' = four-club groups + two-legged knockouts (Libertadores);
  // 'leaguePhase' = one 36-club table + play-off + knockouts (Champions).
  format: 'groups' | 'leaguePhase'
  // When set, only squads of this league or with this title type play the continental cup in a
  // Season (the Libertadores pool also holds every Brazilian side).
  seasonTitleType?: string
}

// The three club competitions a Season Mode calendar is built from.
export interface SeasonCompetitions {
  league: CompetitionProfile
  domesticCup: CupProfile
  continental: ContinentalProfile
}

// The full Season Mode calendar of a domestic league (league + domestic cup + continental cup +
// the World Cup break).
export interface SeasonCalendar {
  league: League // the pool the league and cup opponents come from
  name: LocalizedNames // "Temporada Brasileira"
  blurb: LocalizedNames
  fieldSize: number // every club and national team the calendar can meet (the user included)
  leagueTeams: number
  domesticCupFieldSize: number // clubs in the domestic-cup bracket the user enters (the user included)
  domesticCupEntryStage: Stage
  domesticCupOpponents: number
  continentalOpponents: number
  // Club opponents without a competition tag: 'all' = every competition draws from all of them;
  // 'split' = the cup takes the first ones and the continental cup the ones after the league rivals.
  untaggedOpponents: 'all' | 'split'
  domesticCupPotOrder: readonly number[]
  continentalPotOrder: readonly number[]
  // [league round index, cup fixture index]: a cup fixture is played right after that league round.
  domesticCupAfterLeagueRound: readonly (readonly [number, number])[]
  continentalAfterLeagueRound: readonly (readonly [number, number])[]
  // The World Cup break: right after this league round index, or null = after the whole league.
  worldCupAfterLeagueRound: number | null
}

// A league phase followed by a knockout: the shape of the 'knockout2002' mode. A league row without
// one plays the 2002 Brasileirão through the code path that existed before the format became a
// parameter, so its fixtures and results do not move.
export interface RegularPhaseFormat {
  teams: number             // clubs in the field, the user included
  zones: 1 | 2              // 2 = two zones of teams / 2 clubs each
  zoneLegs: 1 | 2           // meetings with each club of the own zone (or of the single table)
  interzoneRounds: number   // extra full rounds against the other zone (0 when zones = 1)
  qualifiersPerZone: number // 8: one table -> quarter-finals; two zones -> a round of 16
  knockoutLegs: 1 | 2       // legs of every knockout tie, the final included
}

export interface LeagueProfile {
  modes: readonly Mode[]
  // Clubs in a round-robin league ('roundRobin' mode). Unset = MODE_CONFIG.roundRobin.teams.
  roundRobinTeams?: number
  // League phase + knockout of the 'knockout2002' mode. Unset = the 2002 Brasileirão: 26 clubs,
  // 25 rounds, top 8, two-legged quarter-finals, semi-finals and final.
  regularPhase?: RegularPhaseFormat
  // Display name and picker blurb of the league formats; unset = the generic Pontos Corridos /
  // Mata-Mata names of the original pool.
  leagueName?: LocalizedNames
  leagueBlurb?: LocalizedNames
  // Wins before goal difference in the table (CBF rule, gated by ENGINE_VERSION in sim.ts).
  winsTiebreak: boolean
  dailyGroup: DailyGroup
  // Solo difficulty: rating points every opponent gets in the games against the user (the user team
  // carries them as TeamInfo.rivalEdge), one value for the classic draft and one for the Stars draft.
  // Unset = none. Multiplayer rooms have no user team, so they never read it.
  // The rule of the leagues that have one: a drafter who always takes the best-rated player on offer
  // wins the title in 8% to 13% of the seasons, and never in more than 15% (twice the Premier
  // League's 7.5%), in each draft. The rows quote the title rate without and with the value, over
  // 600 seeds on 20 Nov 2026 (the bands are in tests/engine.test.ts).
  rivalEdge?: { classic?: number; stars?: number }
  // false = the pool has no Stars draft (read it with starsAllowedFor). Unset = it has one.
  starsDraft?: false
  // Manager Mode reinforcement window: after this many league rounds. Unset = half the campaign.
  midSeasonDraftLeagueRound?: number
  // Competition names and labels of the Season-style calendars. Unset = the default league's.
  seasonCompetitions?: SeasonCompetitions
  season?: SeasonCalendar
}

const n = (pt: string, en: string, es: string): LocalizedNames => ({ pt, en, es })

// The formats of the leagues that play a regular phase + knockout. Each one is the `regularPhase` of
// its league row: `ligamx`, `mls` and `argentina`.

// Liga MX: one table of 18, 17 rounds, then the liguilla of the top 8 over two legs (quarter-finals,
// semi-finals and final): 17 + 6 = 23 games to the title.
export const LIGA_MX_FORMAT: RegularPhaseFormat = { teams: 18, zones: 1, zoneLegs: 1, interzoneRounds: 0, qualifiersPerZone: 8, knockoutLegs: 2 }

// MLS: two conferences of 15. Home and away inside the conference (30 rounds, the two rest rounds
// are interconference games) plus 4 interconference rounds: 34 rounds. The top 8 of each conference
// play a round of 16 of single games: 34 + 4 = 38 games to the title.
export const MLS_FORMAT: RegularPhaseFormat = { teams: 30, zones: 2, zoneLegs: 2, interzoneRounds: 4, qualifiersPerZone: 8, knockoutLegs: 1 }

// Argentina: two zones of 15. One meeting inside the zone (15 rounds, the rest round is an interzone
// game) plus 1 interzone round: 16 rounds. The top 8 of each zone play a round of 16 of single
// games: 16 + 4 = 20 games to the title.
export const ARGENTINA_FORMAT: RegularPhaseFormat = { teams: 30, zones: 2, zoneLegs: 1, interzoneRounds: 1, qualifiersPerZone: 8, knockoutLegs: 1 }

// The first knockout stage of a field of qualifiers. Typed as plain strings so this file keeps its
// type-only link to season.ts.
const KNOCKOUT_ENTRY_STAGES = { 2: 'final', 4: 'semifinals', 8: 'quarterfinals', 16: 'round16' } as const satisfies Record<number, Stage>

export interface RegularPhaseShape {
  rounds: number         // rounds of the regular phase (every club plays in every one)
  qualifiers: number     // clubs in the knockout
  entryStage: Stage      // the first knockout stage
  knockoutRounds: number // stages from the entry stage to the final
  maxGames: number       // games to the title: every round plus every knockout leg
}

// The numbers a format implies. Throws on a format the schedule or the bracket cannot play, so a
// bad league row fails when its season is created instead of in the middle of one.
export function regularPhaseShape(format: RegularPhaseFormat): RegularPhaseShape {
  const { teams, zones, zoneLegs, interzoneRounds, qualifiersPerZone, knockoutLegs } = format
  const zoneSize = teams / zones
  const fail = (reason: string): never => {
    throw new Error(`invalid regular phase format (${reason}): ${JSON.stringify(format)}`)
  }
  if (!Number.isInteger(teams) || teams < 2 || teams % 2 !== 0) fail('the field must be an even number of clubs')
  if (zones !== 1 && zones !== 2) fail('one or two zones')
  if (zoneLegs !== 1 && zoneLegs !== 2) fail('one or two meetings inside the zone')
  if (knockoutLegs !== 1 && knockoutLegs !== 2) fail('one or two legs in the knockout')
  if (!Number.isInteger(interzoneRounds) || interzoneRounds < 0) fail('interzone rounds must be a count')
  if (zones === 1 && interzoneRounds !== 0) fail('one table has no interzone rounds')
  // An odd zone rests one club a round, and the two resting clubs meet: with an even zone nobody
  // rests and there is no such game.
  if (zones === 2 && zoneSize % 2 !== 1) fail('a zone must have an odd number of clubs')
  // Every interzone game is a different pairing: the rest rounds use `zoneLegs` of the zone's
  // shifts and the interzone rounds one each.
  if (zones === 2 && zoneLegs + interzoneRounds > zoneSize) fail('more interzone games than clubs in the other zone')
  const qualifiers = qualifiersPerZone * zones
  if (!Number.isInteger(qualifiersPerZone) || qualifiersPerZone > zoneSize || !Object.hasOwn(KNOCKOUT_ENTRY_STAGES, qualifiers)) {
    fail('the knockout takes 2, 4, 8 or 16 clubs')
  }
  const entryStage = KNOCKOUT_ENTRY_STAGES[qualifiers as keyof typeof KNOCKOUT_ENTRY_STAGES]
  const rounds = zones === 1 ? (teams - 1) * zoneLegs : zoneSize * zoneLegs + interzoneRounds
  const knockoutRounds = Math.log2(qualifiers)
  return { rounds, qualifiers, entryStage, knockoutRounds, maxGames: rounds + knockoutRounds * knockoutLegs }
}

const COPA_DO_BRASIL: CupProfile = { mode: 'copadobrasil', label: 'Copa do Brasil', name: n('Copa do Brasil', 'Copa do Brasil', 'Copa do Brasil') }
const FA_CUP: CupProfile = { mode: 'facup', label: 'FA Cup', name: n('FA Cup', 'FA Cup', 'FA Cup') }
const LIBERTADORES: ContinentalProfile = {
  mode: 'libertadores', league: 'libertadores', format: 'groups', seasonTitleType: 'libertadores',
  label: 'Libertadores', name: n('Libertadores', 'Copa Libertadores', 'Libertadores'),
}
const CHAMPIONS: ContinentalProfile = {
  mode: 'champions', league: 'champions', format: 'leaguePhase',
  label: 'Champions', name: n('Champions', 'Champions League', 'Champions'),
}

const BRAZILIAN_SEASON_COMPETITIONS: SeasonCompetitions = {
  league: { label: 'Brasileirão', name: n('Brasileirão', 'Brasileirão', 'Brasileirão'), aliases: ['Brasileirao'] },
  domesticCup: COPA_DO_BRASIL,
  continental: LIBERTADORES,
}

const ENGLISH_SEASON_COMPETITIONS: SeasonCompetitions = {
  league: { label: 'Premier League', name: n('Premier League', 'Premier League', 'Premier League') },
  domesticCup: FA_CUP,
  continental: CHAMPIONS,
}

const repeat = (count: number, pot: number): number[] => Array<number>(count).fill(pot)

export const LEAGUES: Record<League, LeagueProfile> = {
  brasileirao: {
    modes: ['season', 'knockout2002', 'roundRobin', 'copadobrasil'],
    roundRobinTeams: 20,
    winsTiebreak: true,
    dailyGroup: 'br',
    midSeasonDraftLeagueRound: 19,
    seasonCompetitions: BRAZILIAN_SEASON_COMPETITIONS,
    season: {
      league: 'brasileirao',
      name: n('Temporada Brasileira', 'Brazilian Season', 'Temporada Brasileña'),
      blurb: n(
        'Calendário brasileiro sem estaduais: Brasileirão, Copa do Brasil, Libertadores e pausa de Copa do Mundo intercalados. Mesmo draft e mesmas configurações dos modos normais.',
        'A Brazilian calendar with no state leagues: Brasileirão, Copa do Brasil, Libertadores and a World Cup break interleaved. Same draft and same settings as the normal modes.',
        'Calendario brasileño sin estaduales: Brasileirão, Copa de Brasil, Libertadores y pausa de Mundial intercalados. Mismo draft y mismas configuraciones de los modos normales.',
      ),
      fieldSize: 66,
      leagueTeams: 20,
      domesticCupFieldSize: 32,
      domesticCupEntryStage: 'phase5',
      domesticCupOpponents: 31,
      continentalOpponents: 7,
      untaggedOpponents: 'all',
      domesticCupPotOrder: [...repeat(7, 2), ...repeat(24, 3)],
      continentalPotOrder: [1, 1, 2, 2, 3, 3, 3],
      domesticCupAfterLeagueRound: [[3, 0], [6, 1], [10, 2], [13, 3], [20, 4], [23, 5], [29, 6], [32, 7], [37, 8]],
      continentalAfterLeagueRound: [[1, 0], [5, 1], [9, 2], [14, 3], [17, 4], [19, 5], [22, 6], [25, 7], [28, 8], [31, 9], [34, 10], [36, 11], [37, 12]],
      worldCupAfterLeagueRound: 18,
    },
  },
  brasileirao2026: {
    modes: ['roundRobin'],
    roundRobinTeams: 20,
    leagueName: n('Brasileirão 2026', 'Brasileirão 2026', 'Brasileirão 2026'),
    leagueBlurb: n(
      'Os 20 clubes do Brasileirão 2026, turno e returno. O 38-0 literal com mando de campo normal.',
      'The 20 clubs of Brasileirão 2026, home and away. The literal 38-0 with normal home advantage.',
      'Los 20 clubes del Brasileirão 2026, ida y vuelta. El 38-0 literal con localía normal.',
    ),
    winsTiebreak: true,
    dailyGroup: 'br',
    starsDraft: false,
  },
  english: {
    modes: ['season', 'facup', 'roundRobin'],
    roundRobinTeams: 20,
    leagueName: n('Premier League', 'Premier League', 'Premier League'),
    leagueBlurb: n(
      '20 clubes, turno e returno. O sonhado 38-0 inglês.',
      '20 clubs, home and away. The dream 38-0 unbeaten season.',
      '20 clubes, ida y vuelta. La soñada temporada invicta 38-0.',
    ),
    winsTiebreak: false,
    dailyGroup: 'en',
    seasonCompetitions: ENGLISH_SEASON_COMPETITIONS,
    season: {
      league: 'english',
      name: n('Temporada Inglesa', 'English Season', 'Temporada Inglesa'),
      blurb: n(
        'Calendário longo: liga inglesa, FA Cup e Champions no modelo moderno: 36 clubes, 8 jogos de fase de liga, playoff e mata-mata. Mesmo draft e mesmas configurações dos modos normais.',
        'A long calendar: English league, FA Cup and the modern Champions model: 36 clubs, 8 league-phase games, play-off and knockouts. Same draft and same settings as the normal modes.',
        'Calendario largo: liga inglesa, FA Cup y Champions en el modelo moderno: 36 clubes, 8 partidos de fase de liga, play-off y eliminatorias. Mismo draft y mismas configuraciones de los modos normales.',
      ),
      fieldSize: 126,
      leagueTeams: 20,
      domesticCupFieldSize: 64,
      domesticCupEntryStage: 'faround3',
      domesticCupOpponents: 63,
      continentalOpponents: 35,
      untaggedOpponents: 'split',
      domesticCupPotOrder: [...repeat(15, 0), ...repeat(48, 3)],
      continentalPotOrder: Array.from({ length: 35 }, (_, index) => Math.min(3, Math.floor((index / 35) * 4))),
      domesticCupAfterLeagueRound: [[3, 0], [8, 1], [13, 2], [20, 3], [26, 4], [32, 5]],
      continentalAfterLeagueRound: [[1, 0], [3, 1], [5, 2], [8, 3], [11, 4], [14, 5], [17, 6], [19, 7], [21, 8], [23, 9], [25, 10], [27, 11], [29, 12], [31, 13], [33, 14], [35, 15], [37, 16]],
      worldCupAfterLeagueRound: null,
    },
  },
  selecoes: { modes: ['worldcup'], winsTiebreak: false, dailyGroup: 'wc' },
  wc2026: { modes: ['worldcup'], winsTiebreak: false, dailyGroup: 'wc', starsDraft: false },
  euro: { modes: ['euro'], winsTiebreak: false, dailyGroup: 'euro' },
  libertadores: { modes: ['libertadores'], winsTiebreak: false, dailyGroup: 'lib' },
  // The Champions mode runs on the Season calendar machinery: its continental cup is the Champions.
  champions: {
    modes: ['champions'],
    winsTiebreak: false,
    dailyGroup: 'ch',
    seasonCompetitions: { ...BRAZILIAN_SEASON_COMPETITIONS, continental: CHAMPIONS },
  },
  copaamerica: { modes: ['copaamerica'], winsTiebreak: false, dailyGroup: 'wc' },
  // The European leagues of the club-season pipeline (data-sources/<chunk>): one round-robin league
  // of the champions and runners-up of each season. The Bundesliga and today's Ligue 1 have 18 clubs
  // (34 rounds), Serie A has 20 (38 rounds).
  bundesliga: {
    modes: ['roundRobin'],
    roundRobinTeams: 18,
    leagueName: n('Bundesliga', 'Bundesliga', 'Bundesliga'),
    leagueBlurb: n(
      '18 clubes, turno e returno: 34 rodadas da liga alemã.',
      '18 clubs, home and away: 34 rounds of the German league.',
      '18 clubes, ida y vuelta: 34 fechas de la liga alemana.',
    ),
    // Classic 8.7%: no value. Stars 32.2% -> 10.0%.
    rivalEdge: { stars: 1.5 },
    winsTiebreak: false,
    dailyGroup: 'ch',
  },
  seriea: {
    modes: ['roundRobin'],
    roundRobinTeams: 20,
    leagueName: n('Serie A', 'Serie A', 'Serie A'),
    leagueBlurb: n(
      '20 clubes, turno e returno: 38 rodadas da liga italiana.',
      '20 clubs, home and away: 38 rounds of the Italian league.',
      '20 clubes, ida y vuelta: 38 fechas de la liga italiana.',
    ),
    // Classic 27.5% -> 12.2%. Stars 61.8% -> 8.5%.
    rivalEdge: { classic: 1, stars: 2 },
    winsTiebreak: false,
    dailyGroup: 'ch',
  },
  ligue1: {
    modes: ['roundRobin'],
    roundRobinTeams: 18,
    leagueName: n('Ligue 1', 'Ligue 1', 'Ligue 1'),
    leagueBlurb: n(
      '18 clubes, turno e returno: 34 rodadas da liga francesa.',
      '18 clubs, home and away: 34 rounds of the French league.',
      '18 clubes, ida y vuelta: 34 fechas de la liga francesa.',
    ),
    // Classic 12.3%: no value. Stars 51.5% -> 9.0%.
    rivalEdge: { stars: 1.75 },
    winsTiebreak: false,
    dailyGroup: 'ch',
  },
  clubworldcup: { modes: ['clubworldcup'], winsTiebreak: false, dailyGroup: 'wc' },
  // MLS: two conferences of 15, home and away inside the conference plus interconference games (34
  // rounds); the top 8 of each conference play single-game play-offs, from the round of 16 to the
  // final: 38 games to the title. Wins are the first tiebreaker in MLS. The pool is the MLS Cup
  // finalists (data-sources/mls). The MLS is no Daily: the pool rotations and the calendar of
  // src/data/dailyDuels.ts do not list it. Its `dailyGroup` is only the group the Home hands to the
  // Daily card while the MLS is the selected competition.
  mls: {
    modes: ['knockout2002'],
    regularPhase: MLS_FORMAT,
    leagueName: n('MLS', 'MLS', 'MLS'),
    leagueBlurb: n(
      '30 clubes em duas conferências, 34 rodadas e mata-mata em jogo único com os 8 melhores de cada uma. Perfeição = 38-0.',
      '30 clubs in two conferences, 34 rounds and single-game play-offs for the top 8 of each. Perfection = 38-0.',
      '30 clubes en dos conferencias, 34 fechas y eliminatorias a partido único con los 8 mejores de cada una. La perfección = 38-0.',
    ),
    // Classic 21.7% -> 9.3%. Stars 27.3% -> 10.3%.
    rivalEdge: { classic: 1.25, stars: 2.5 },
    winsTiebreak: true,
    dailyGroup: 'lib',
  },
  // Liga MX: one table of 18 and a single round robin (17 rounds); the top 8 play the liguilla over
  // two legs, from the quarter-finals to the final: 23 games to the title. The pool is the
  // champions and runners-up of the league (data-sources/ligamx) plus the Mexican squads of the
  // Libertadores chunk (src/data/americasLeagues.ts). Liga MX is no Daily: the pool rotations and
  // the calendar of src/data/dailyDuels.ts do not list it. Its `dailyGroup` is only the group the
  // Home hands to the Daily card while Liga MX is the selected competition.
  ligamx: {
    modes: ['knockout2002'],
    regularPhase: LIGA_MX_FORMAT,
    leagueName: n('Liga MX', 'Liga MX', 'Liga MX'),
    leagueBlurb: n(
      '18 clubes, turno único de 17 rodadas e liguilla em ida e volta com os 8 melhores. Perfeição = 23-0.',
      '18 clubs, a single round robin of 17 rounds and two-legged play-offs for the top 8. Perfection = 23-0.',
      '18 clubes, una sola vuelta de 17 fechas y liguilla a ida y vuelta con los 8 mejores. La perfección = 23-0.',
    ),
    // Classic 19.2% -> 9.2%. Stars 30.3% -> 12.5%.
    rivalEdge: { classic: 0.75, stars: 1.5 },
    winsTiebreak: false,
    dailyGroup: 'lib',
  },
  // Argentina: two zones of 15, one meeting inside the zone plus interzone games (16 rounds); the
  // top 8 of each zone play single-game play-offs, from the round of 16 to the final: 20 games to
  // the title. The pool is the champions and runners-up of the league (data-sources/argentina) plus
  // the Argentine squads of the Libertadores chunk (src/data/americasLeagues.ts). The Argentine
  // league is no Daily: the pool rotations and the calendar of src/data/dailyDuels.ts do not list
  // it. Its `dailyGroup` is only the group the Home hands to the Daily card while the league is the
  // selected competition.
  argentina: {
    modes: ['knockout2002'],
    regularPhase: ARGENTINA_FORMAT,
    leagueName: n('Campeonato Argentino', 'Argentine League', 'Campeonato Argentino'),
    leagueBlurb: n(
      '30 clubes em duas zonas, 16 rodadas e mata-mata em jogo único com os 8 melhores de cada uma. Perfeição = 20-0.',
      '30 clubs in two zones, 16 rounds and single-game play-offs for the top 8 of each. Perfection = 20-0.',
      '30 clubes en dos zonas, 16 fechas y eliminatorias a partido único con los 8 mejores de cada una. La perfección = 20-0.',
    ),
    // Classic 5.8%: no value. Stars 27.5% -> 8.8%.
    rivalEdge: { stars: 1.5 },
    winsTiebreak: false,
    dailyGroup: 'lib',
  },
  // Copa Sudamericana: every squad of the pool is a finalist of the cup, so the field is level (the
  // top eleven of most squads is worth about 76) while the user drafts the best player of eleven of
  // them (about 82). Left alone, the user lifts the cup in 40% of the runs, against 6% in the
  // Libertadores and about 15% in the other cups. A rivalEdge of 2 brings the title to about 13% of
  // the runs (3 would make it 4%).
  sudamericana: { modes: ['sudamericana'], rivalEdge: { classic: 2, stars: 2 }, winsTiebreak: false, dailyGroup: 'lib' },
}

// A value outside the League union (an old save, a hand-edited URL) reads the answers the engine
// gave such a value before the table existed: the English formats, no wins tiebreak, the World Cup
// Daily group, the default Season calendar.
const UNKNOWN_LEAGUE: LeagueProfile = { modes: ['season', 'facup', 'roundRobin'], winsTiebreak: false, dailyGroup: 'wc' }

export function leagueProfile(league: League): LeagueProfile {
  return Object.hasOwn(LEAGUES, league) ? LEAGUES[league] : UNKNOWN_LEAGUE
}

// Whether the pool has a Stars draft. The single-edition 2026 pools have no historical elite tier:
// Stars draws the opponents from the two strongest quarters of the pool, and the 20 clubs of the
// Brasileirão 2026 have 10 squads there for a field of 19. The one rule of the Home picker, of the
// Daily roll and of the challenge links (decodeChallenge refuses Stars where it does not exist).
export function starsAllowedFor(league: League): boolean {
  return leagueProfile(league).starsDraft !== false
}

// Leagues without Season-style competitions of their own read the original pool's.
const DEFAULT_SEASON_LEAGUE = 'brasileirao' satisfies League

export function seasonCompetitionsFor(league: League): SeasonCompetitions {
  return leagueProfile(league).seasonCompetitions ?? LEAGUES[DEFAULT_SEASON_LEAGUE].seasonCompetitions!
}

// Only leagues listed with a 'season' mode reach the Season calendar; any other league reads the
// default calendar, as the engine always did.
export function seasonCalendarFor(league: League): SeasonCalendar {
  return leagueProfile(league).season ?? LEAGUES[DEFAULT_SEASON_LEAGUE].season!
}

// The competitions a Season calendar is built from are the ones of the league the calendar comes
// from. The schedule (season.ts) and the opponents drawn for it (dailyReplay.ts) both read them
// here: a league that falls back to the default calendar plays the default competitions with it,
// whatever competitions its own row names.
export function seasonCalendarCompetitionsFor(league: League): SeasonCompetitions {
  return seasonCompetitionsFor(seasonCalendarFor(league).league)
}

// Every Season-style competition of the table, for the label parser and the display helper.
export function allSeasonCompetitions(): SeasonCompetitions[] {
  return Object.values(LEAGUES).flatMap((profile) => profile.seasonCompetitions ? [profile.seasonCompetitions] : [])
}
