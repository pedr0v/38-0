import type { League, Pos } from '../data/types'
import { poisson, type Rng } from './rng'
import type { TeamInfo } from './team'
import type { Formation } from './formations'
import { SECTOR } from './formations'
import { L } from '../i18n'
import { openPlayXgAfterPenaltyDebit } from './penalties'
import { BR_WINS_TIEBREAK_FROM_ENGINE_VERSION, ENGINE_VERSION } from './engineVersion'
import { leagueProfile, regularPhaseShape, seasonCalendarFor, type LocalizedNames } from './leagues'
import { usesBundesligaHistoryCatalog, usesPositionCatalog, usesSudamericanaExpansionCatalog } from './positionCatalog'

export type Mode = 'knockout2002' | 'roundRobin' | 'copadobrasil' | 'facup' | 'worldcup' | 'euro' | 'libertadores' | 'season' | 'champions' | 'copaamerica' | 'clubworldcup' | 'sudamericana'
export type { League } from '../data/types'
export type PlayStyle = 'defensive' | 'balanced' | 'offensive'

// Format-level facts: field size and the games-to-perfection.
// copadobrasil = staggered 64-club cup (real 2026 ladder): 4 single-match phases, then the 5th
// phase + oitavas + quartas + semis two-legged, and a one-off final — 13 games to the title.
// facup = the real FA Cup: a 112-club single-elimination cup, single matches all the way (the
// top-flight giants only enter in the 3rd round), a one-off final — 8 games to the title.
// worldcup = the 2026 World Cup format: 48 teams in 12 groups of 4 (you play 3 group games), then a
// 32-team single-elimination knockout (round of 32 → final) — 8 games to lift the trophy.
export const MODE_CONFIG = {
  knockout2002: { teams: 26, label: 'Mata-Mata', maxGames: 31 },
  // Default size of a round-robin league: each league sets its own in src/engine/leagues.ts, and
  // teamsFor()/maxGamesFor() read it from there.
  roundRobin: { teams: 20, label: 'Pontos Corridos', maxGames: 38 },
  copadobrasil: { teams: 64, label: 'Copa do Brasil', maxGames: 13 },
  facup: { teams: 112, label: 'FA Cup', maxGames: 8 },
  worldcup: { teams: 48, label: 'Copa do Mundo', maxGames: 8 },
  copaamerica: { teams: 16, label: 'Copa América', maxGames: 6 },
  clubworldcup: { teams: 32, label: 'Copa do Mundo de Clubes', maxGames: 7 },
  // Euro 2024: 24 teams in six groups of four, then round of 16 through the final.
  euro: { teams: 24, label: 'Eurocopa', maxGames: 7 },
  // libertadores = the continental club format: 32 clubs in 8 groups of 4 (you play 6 group games),
  // then a 16-team knockout (round of 16 → final), TWO-LEGGED up to the semis + a one-off final —
  // 13 games to lift the cup unbeaten: 13-0.
  libertadores: { teams: 32, label: 'Libertadores', maxGames: 13 },
  // sudamericana = 32 clubs in 8 groups of 4 (6 group games). The group winner goes to the round of
  // 16 (13 games to the cup); the runner-up and the third play a two-legged play-off first (15,
  // the widest path, which is what maxGames holds). A perfect run wins its group: 13-0.
  sudamericana: { teams: 32, label: 'Copa Sul-Americana', maxGames: 15 },
  champions: { teams: 36, label: 'Champions League', maxGames: 17 },
  // English Season is the longest calendar at 69 matches (Brazilian Season has 68).
  season: { teams: 80, label: 'Temporada', maxGames: 69 },
} as const

// Cup competitions need the lower-division fodder chunk (Copa do Brasil ∪ cup, FA Cup ∪ englishcup).
// The World Cup pools are a single chunk each, so it is NOT a "cup mode" in that loader sense.
export function isCupMode(mode: Mode): boolean {
  return mode === 'copadobrasil' || mode === 'facup' || mode === 'season'
}

// Which formats each league offers (Copa do Brasil is Brazil-only; the FA Cup is England-only;
// the national-team pools only run the World Cup). The list lives in the league table.
export function modesForLeague(league: League): Mode[] {
  return [...leagueProfile(league).modes]
}

// Clubs in the field of a format. Round-robin leagues size their own table (src/engine/leagues.ts),
// and so does a league whose row gives the 'knockout2002' mode a regular phase of its own; every
// other format has one size. Season Mode sizes its calendar in the league table too.
export function teamsFor(league: League, mode: Mode): number {
  if (mode === 'roundRobin') return leagueProfile(league).roundRobinTeams ?? MODE_CONFIG.roundRobin.teams
  if (mode === 'season') return seasonCalendarFor(league).fieldSize
  if (mode === 'knockout2002') return leagueProfile(league).regularPhase?.teams ?? MODE_CONFIG.knockout2002.teams
  return MODE_CONFIG[mode].teams
}

// Games to the title without a defeat: a double round-robin plays every other club twice; a
// regular phase + knockout plays every round and every knockout leg.
export function maxGamesFor(league: League, mode: Mode): number {
  if (mode === 'roundRobin') return (teamsFor(league, mode) - 1) * 2
  const regularPhase = mode === 'knockout2002' ? leagueProfile(league).regularPhase : undefined
  return regularPhase ? regularPhaseShape(regularPhase).maxGames : MODE_CONFIG[mode].maxGames
}

const localized = (names: LocalizedNames): string => L(names.pt, names.en, names.es)

// The competition name depends on league AND format:
// Brazil → Mata-Mata / Pontos Corridos / Copa do Brasil · England → FA Cup / Premier League ·
// national teams → Classic World Cup (historical pool) / World Cup 2026 (the 48-team field).
export function competitionName(league: League, mode: Mode): string {
  if (mode === 'copaamerica') return L('Copa América', 'Copa América', 'Copa América')
  if (mode === 'clubworldcup') return L('Copa do Mundo de Clubes', 'Club World Cup', 'Copa Mundial de Clubes')
  if (mode === 'euro') return L('Eurocopa', 'UEFA Euro', 'Eurocopa')
  if (mode === 'worldcup') {
    return league === 'wc2026'
      ? L('Copa do Mundo 2026', 'World Cup 2026', 'Copa del Mundo 2026')
      : L('Copa do Mundo Clássica', 'Classic World Cup', 'Copa del Mundo Clásica')
  }
  if (mode === 'libertadores') return L('Copa Libertadores', 'Copa Libertadores', 'Copa Libertadores')
  if (mode === 'sudamericana') return L('Copa Sul-Americana', 'Copa Sudamericana', 'Copa Sudamericana')
  if (mode === 'champions') return L('Champions League', 'Champions League', 'Champions League')
  if (mode === 'season') return localized(seasonCalendarFor(league).name)
  if (mode === 'copadobrasil') return L('Copa do Brasil', 'Copa do Brasil', 'Copa do Brasil')
  if (mode === 'facup') return L('FA Cup', 'FA Cup', 'FA Cup')
  const leagueName = leagueProfile(league).leagueName
  if (leagueName) return localized(leagueName)
  return mode === 'knockout2002' ? L('Mata-Mata', 'Mata-Mata', 'Mata-Mata') : L('Pontos Corridos', 'Pontos Corridos', 'Pontos Corridos')
}

// One-line description for the competition picker.
export function competitionBlurb(league: League, mode: Mode): string {
  if (mode === 'euro') {
    return L(
      'Formato de 2024: 24 seleções, 6 grupos de 4, os 4 melhores terceiros nas oitavas e mata-mata em jogo único até a final.',
      'The 2024 format: 24 teams, six groups of four, the four best third-placed teams in the round of 16, then single-match knockouts to the final.',
      'Formato de 2024: 24 selecciones, 6 grupos de 4, los 4 mejores terceros en octavos y eliminatorias a partido único hasta la final.',
    )
  }
  if (mode === 'worldcup') {
    return league === 'wc2026'
      ? L('As 48 seleções da Copa de 2026, formato real: fase de grupos + mata-mata. Você joga 3 na fase de grupos e 5 no mata-mata. Erga a taça invicto: 38-0.', 'All 48 nations of the 2026 World Cup, the real format: group stage + knockouts. You play 3 group games and 5 in the knockout. Lift the trophy unbeaten: 38-0.', 'Las 48 selecciones del Mundial 2026, formato real: fase de grupos + eliminatorias. Juegas 3 en grupos y 5 en la fase final. Levanta la copa invicto: 38-0.')
      : L('As seleções lendárias da história — campeãs, vices e as grandes campanhas. Fase de grupos + mata-mata. Seja campeão do mundo invicto: 38-0.', 'The legendary national teams of history — champions, runners-up and the great campaigns. Group stage + knockouts. Be world champion unbeaten: 38-0.', 'Las selecciones legendarias de la historia — campeonas, subcampeonas y las grandes campañas. Grupos + eliminatorias. Sé campeón del mundo invicto: 38-0.')
  }
  if (mode === 'libertadores') {
    return L('Os grandes campeões da América: 32 clubes em 8 grupos de 4 (você joga 6 na fase de grupos), depois mata-mata ida e volta até a semi e final em jogo único. Erga a Glória Eterna invicto: 13-0.', 'The great champions of South America: 32 clubs in 8 groups of 4 (you play 6 group games), then a two-legged knockout up to the semis and a one-off final. Lift the cup unbeaten: 13-0.', 'Los grandes campeones de América: 32 clubes en 8 grupos de 4 (juegas 6 en la fase de grupos), luego eliminatoria ida y vuelta hasta la semi y final a partido único. Levanta la Gloria Eterna invicto: 13-0.')
  }
  if (mode === 'sudamericana') {
    return L('Campeões e vices da Copa Sul-Americana: 32 clubes em 8 grupos de 4 (6 jogos). O 1º vai direto às oitavas, o 2º e o 3º disputam a repescagem. Ida e volta até a semi, final em jogo único.', 'Copa Sudamericana champions and runners-up: 32 clubs in 8 groups of 4 (6 games). The winner goes straight to the round of 16, the runner-up and the third play a knockout play-off. Two legs up to the semis, a one-off final.', 'Campeones y subcampeones de la Copa Sudamericana: 32 clubes en 8 grupos de 4 (6 partidos). El 1º va directo a octavos, el 2º y el 3º juegan el repechaje. Ida y vuelta hasta la semi, final a partido único.')
  }
  if (mode === 'champions') {
    return L('Champions no modelo moderno: 36 clubes, 8 jogos de fase de liga, play-off e mata-mata até a final. Pool com campeões, vices, campeões da Europa League e convidados históricos.', 'Champions in the modern model: 36 clubs, 8 league-phase matches, play-off and knockouts to the final. Pool with champions, runners-up, Europa League winners and historic guests.', 'Champions en el modelo moderno: 36 clubes, 8 partidos de fase de liga, play-off y eliminatorias hasta la final. Pool con campeones, subcampeones, campeones de Europa League e invitados históricos.')
  }
  if (mode === 'season') return localized(seasonCalendarFor(league).blurb)
  if (mode === 'copadobrasil') {
    return L('Formato 2026: você entra na 1ª fase (jogo único), e os gigantes da Série A entram em peso na 5ª fase. Ida e volta até a semi, final em jogo único. Erga a taça.', 'The 2026 format: you enter in round 1 (single matches), and the Série A giants pile in at the 5th phase. Two legs up to the semis, a one-off final. Lift the trophy.', 'Formato 2026: entras en la Fase 1 (partido único), y los gigantes de la Série A entran en masa en la Fase 5. Ida y vuelta hasta la semifinal, final a partido único. Levanta el trofeo.')
  }
  if (mode === 'facup') {
    return L('Mata-mata puro: você entra na 1ª fase com a rapaziada das divisões inferiores, e os gigantes só entram na 3ª fase. Jogo único sempre, empate nos pênaltis, final em Wembley. A magia da Copa.', 'A pure knockout: you enter in Round 1 with the lower-division lot, and the giants only enter in the 3rd Round. Single matches throughout, draws on penalties, the final at Wembley. The magic of the Cup.', 'Eliminatoria pura: entras en la 1ª ronda con los equipos de divisiones inferiores, y los gigantes solo entran en la 3ª ronda. Partido único siempre, empate a penales, final en Wembley. La magia de la Copa.')
  }
  const leagueBlurb = leagueProfile(league).leagueBlurb
  if (leagueBlurb) return localized(leagueBlurb)
  return mode === 'knockout2002'
    ? L('26 clubes, 25 rodadas e mata-mata com ida e volta. Perfeição = 31-0.', '26 clubs, 25 rounds and two-legged knockouts. Perfection = 31-0.', '26 clubes, 25 jornadas y eliminatorias a ida y vuelta. La perfección = 31-0.')
    : L('20 clubes, turno e returno. O lendário 38-0 literal.', '20 clubs, home and away. The legendary literal 38-0.', '20 clubes, ida y vuelta. El legendario 38-0 literal.')
}

// Goal multipliers: own = goals YOU create; opp = goals you CONCEDE.
export interface Mods {
  own: number
  opp: number
}

export const NEUTRAL_MODS: Mods = { own: 1, opp: 1 }

export const STYLE_MODS: Record<PlayStyle, Mods> = {
  // Defensive: locks the game down — you score less but concede far less (more 0-0s, fewer losses).
  defensive: { own: 0.86, opp: 0.78 },
  balanced: { own: 1, opp: 1 },
  // Offensive: open game — you score more but stay exposed to the counter-attack.
  offensive: { own: 1.16, opp: 1.12 },
}

// Formation effect, derived from sector counts vs. the 4-3-3 baseline (4 def / 3 mid / 3 atk).
// More forwards = more goals created; more defenders = fewer conceded; a thin midfield exposes the defense.
export function formationMods(f: Formation): Mods {
  const count = { def: 0, mid: 0, atk: 0 }
  for (const s of f.slots) if (s.pos !== 'GOL') count[SECTOR[s.pos]]++
  return {
    own: 1 + 0.055 * (count.atk - 3) + 0.02 * (count.mid - 3),
    opp: 1 - 0.045 * (count.def - 3 - 1) - 0.03 * (count.mid - 3),
  }
}

export function combineMods(a: Mods, b: Mods): Mods {
  return { own: a.own * b.own, opp: a.opp * b.opp }
}

export interface MatchScore {
  homeGoals: number
  awayGoals: number
}

// Expected goals via Poisson — football's "randomness factor" lives here:
// the expected-goals floor guarantees even the worst attack scores once in a while
// (upsets exist), and the cap prevents endless blowouts. Practical result:
// not even the perfect squad exceeds ~98% win probability per game.
// Two regimes: AI-vs-AI keeps the TABLE honest (real-Brasileirão scorelines, the
// bottom sides don't ship 100 goals); the user's matches keep the original calibrated
// difficulty curve — smashing a minnow 6x0 with a galactic squad is the game's fantasy.
// `hard` is the ceiling AFTER day form (which may stretch past the cap, never absurdly).
const BOUNDS = {
  ai: { min: 0.45, max: 2.3, hard: 2.7 },
  user: { min: 0.3, max: 2.6, hard: 3.0 },
}
const boundsFor = (a: TeamInfo, b: TeamInfo) => (a.isUser || b.isUser ? BOUNDS.user : BOUNDS.ai)

// Gap stretch (engine v5): past an 8-point squad gap the user-regime caps widen, so extra
// quality keeps buying probability instead of saturating (95-vs-75 used to equal 85-vs-75).
const GAP_STRETCH = { start: 8, full: 24, maxBonus: 0.5, minCut: 0.35, hardBonus: 0.4 }

function gapStretch(a: TeamInfo, b: TeamInfo): number {
  if (a.isUser === b.isUser) return 0
  if ((a.cupEdge ?? 0) > 0 || (b.cupEdge ?? 0) > 0) return 0
  const user = a.isUser ? a : b
  const ai = a.isUser ? b : a
  const gap = user.ratings.overall - ai.ratings.overall
  if (gap <= 0) return 0
  return Math.min(1, Math.max(0, (gap - GAP_STRETCH.start) / (GAP_STRETCH.full - GAP_STRETCH.start)))
}

export function hardCaps(homeT: TeamInfo, awayT: TeamInfo): { home: number; away: number } {
  const { hard } = boundsFor(homeT, awayT)
  const stretch = GAP_STRETCH.hardBonus * gapStretch(homeT, awayT)
  return {
    home: hard + (homeT.isUser ? stretch : 0),
    away: hard + (awayT.isUser ? stretch : 0),
  }
}

// "Game of their lives": against your squad of stars, every champion plays inspired —
// and the more galactic your team, the bigger the opponent's motivation.
// Applied only to the user's games; the table among opponents stays honest.
function edgeVs(user: TeamInfo): number {
  return Math.min(3.5, Math.max(1, 1.2 + 0.18 * (user.ratings.overall - 84))) + (user.rivalEdge ?? 0)
}

// Calibrated on the reviewed lineups with seeds 0–2399; legacy league rows stay unchanged.
// The revised title rates land between 8.0% and 12.3% (both draft modes across the six leagues).
const POSITION_CATALOG_RIVAL_EDGE: Partial<Record<League, { classic?: number; stars?: number }>> = {
  bundesliga: { classic: 0.25, stars: 1.75 },
  seriea: { stars: 1.25 },
  ligue1: { classic: 0.4 },
  mls: { classic: 1.75, stars: 2.1 },
  ligamx: { classic: 0.5, stars: 1.25 },
}

// Revision C (the German history pool) has its own Bundesliga values, part of its rules: A and B
// never read them. Classic has none: B's 0.25 gives 4.8% titles in seeds 0-2399 and 2.0% in the
// 150 seeds of tests/engine.test.ts, below the band; without it, 7.5% and 7.3%. Stars plays C's own
// field (dailyReplay.ts, bundesligaHistoryStarsField), where B's 1.75 gives 3.7%: 1.25 gives 7.8%
// (docs/bundesliga-history-rollout.md has the scan; tests/bundesliga-history-sweep.test.ts reruns it).
export const BUNDESLIGA_HISTORY_RIVAL_EDGE: { classic?: number; stars?: number } = { stars: 1.25 }

// Revision D (the expanded Sudamericana pool, 117 campaigns) has its own values, part of its rules:
// A, B and C never read them, and A keeps its row's 2/2. They reproduce, on D's pool, with the same
// drafter and seeds (0-2399), the title rate A measures with 2/2: Classic A 13.50%, D 13.50% at 1.5
// (9.88% at 2); Stars A 27.29%, D 28.13% at 1.25 (30.04% at the 1.0 of the first trial, 19.63% at 2).
// docs/sudamericana-pool-cutover.md has the paired measure; tests/sudamericana-sweep.test.ts reruns it.
export const SUDAMERICANA_EXPANSION_RIVAL_EDGE: { classic?: number; stars?: number } = { classic: 1.5, stars: 1.25 }

export function rivalEdgeFor(league: League, stars: boolean, catalogRevision?: string, engineVersion?: number): number | undefined {
  const kind = stars ? 'stars' : 'classic'
  if (league === 'bundesliga' && usesBundesligaHistoryCatalog(catalogRevision, engineVersion)) return BUNDESLIGA_HISTORY_RIVAL_EDGE[kind]
  if (league === 'sudamericana' && usesSudamericanaExpansionCatalog(catalogRevision, engineVersion)) return SUDAMERICANA_EXPANSION_RIVAL_EDGE[kind]
  const override = usesPositionCatalog(catalogRevision, engineVersion) ? POSITION_CATALOG_RIVAL_EDGE[league]?.[kind] : undefined
  return override ?? leagueProfile(league).rivalEdge?.[kind]
}

// Momentum: recent form (EMA of league results) becomes a ±13% multiplier.
// A team on a roll plays better; a team in crisis feels the weight of the shirt.
function formMult(team: TeamInfo): number {
  const f = Math.max(-3.3, Math.min(3.3, team.form))
  return 1 + 0.04 * f
}

const HOME_BASE_XG = 1.5
const AWAY_BASE_XG = 1.08
const NEUTRAL_BASE_XG = HOME_BASE_XG // neutral ground: BOTH sides get the home xG (owner call — finals/WC stay lively)

function lambda(team: TeamInfo, opp: TeamInfo, home: boolean, neutral = false): number {
  let effAtk = 0.72 * team.ratings.atk + 0.28 * team.ratings.mid
  let effDef = 0.78 * opp.ratings.def + 0.22 * opp.ratings.mid
  // Copa do Brasil: the user is the plucky underdog, not the feared juggernaut. Cup magic lifts
  // the user's attack and tightens its defence; the "game of their lives" edge is switched off.
  const cup = (team.cupEdge ?? opp.cupEdge ?? 0) > 0
  if (!team.isUser && opp.isUser) effAtk += cup ? 0 : edgeVs(opp)
  if (team.isUser && !opp.isUser) effDef += cup ? 0 : edgeVs(team)
  // Cup magic is mostly DEFENSIVE: the underdog parks the bus and nicks it 1-0, rather than
  // outscoring the giants (which felt fake — a 75-rated side hammering Flamengo). A small attack
  // share keeps you from being toothless, but wins are meant to be tight smash-and-grabs.
  if (team.isUser && team.cupEdge) effAtk += team.cupEdge * 0.2
  if (opp.isUser && opp.cupEdge) effDef += opp.cupEdge
  const factor = Math.pow(10, (effAtk - effDef) / 12)
  // Home advantage calibrated on the real Brasileirão: ~2.6 goals/game, home side wins ~50% vs ~24%.
  const base = (neutral ? NEUTRAL_BASE_XG : home ? HOME_BASE_XG : AWAY_BASE_XG) * factor
  let { min, max } = boundsFor(team, opp)
  const stretch = gapStretch(team, opp)
  if (team.isUser) max += GAP_STRETCH.maxBonus * stretch
  else min = Math.max(0.12, min * (1 - GAP_STRETCH.minCut * stretch))
  return Math.min(max, Math.max(min, base * team.mods.own * opp.mods.opp * formMult(team)))
}

// Expected goals for the matchup (without day form) — used by the Manager Mode interactive match.
export function matchLambdas(homeT: TeamInfo, awayT: TeamInfo, neutral = false): { home: number; away: number } {
  return { home: lambda(homeT, awayT, true, neutral), away: lambda(awayT, homeT, false, neutral) }
}

// A knockout drawn after 90' goes to extra time: a tense, low-scoring 30 minutes (~a third of a
// match) where one goal can settle it before penalties.
export function simExtraTime(homeT: TeamInfo, awayT: TeamInfo, rng: Rng, neutral = false): MatchScore {
  const lam = matchLambdas(homeT, awayT, neutral)
  const frac = 1 / 3 // 30 of 90 minutes
  const formH = Math.exp((rng() - 0.5) * 0.5)
  const formA = Math.exp((rng() - 0.5) * 0.5)
  return {
    homeGoals: poisson(lam.home * frac * formH, rng),
    awayGoals: poisson(lam.away * frac * formA, rng),
  }
}

// Even in a rout the winner eases off, but only lightly: past 6 goals, each
// extra one still counts 75% of the time. The xG caps already control blowouts
// at the source (7+ lands ~1/37, 8+ ~1/130 with a maxed attack), so this brake
// exists only to shave the far tail without strangling the big scorelines.
export function easeOff(goals: number, rng: Rng): number {
  if (goals <= 6) return goals
  let g = 6
  for (let i = 6; i < goals; i++) if (rng() < 0.75) g++
  return g
}

export function simMatch(homeT: TeamInfo, awayT: TeamInfo, rng: Rng, debitPenaltyXg = false, neutral = false): MatchScore {
  // Day form: each team swings ~±25% per match. This is the box of surprises —
  // an inspired day for the opponent + an apathetic day for the favorite = upset.
  const formH = Math.exp((rng() - 0.5) * 0.5)
  const formA = Math.exp((rng() - 0.5) * 0.5)
  const caps = hardCaps(homeT, awayT)
  const homeXg = Math.min(caps.home, lambda(homeT, awayT, true, neutral) * formH)
  const awayXg = Math.min(caps.away, lambda(awayT, homeT, false, neutral) * formA)
  return {
    homeGoals: easeOff(poisson(debitPenaltyXg ? openPlayXgAfterPenaltyDebit(homeXg) : homeXg, rng), rng),
    awayGoals: easeOff(poisson(debitPenaltyXg ? openPlayXgAfterPenaltyDebit(awayXg) : awayXg, rng), rng),
  }
}

// Exact probabilities (P(win/draw/loss)) for the UI — sum of Poissons.
export function matchOdds(a: TeamInfo, b: TeamInfo, aHome: boolean, neutral = false): { w: number; d: number; l: number } {
  const la = lambda(a, b, aHome, neutral)
  const lb = lambda(b, a, !aHome, neutral)
  const pa = poissonDist(la, 12)
  const pb = poissonDist(lb, 12)
  let w = 0, d = 0, l = 0
  for (let i = 0; i < pa.length; i++) {
    for (let j = 0; j < pb.length; j++) {
      const p = pa[i] * pb[j]
      if (i > j) w += p
      else if (i === j) d += p
      else l += p
    }
  }
  return { w, d, l }
}

function poissonDist(lambdaV: number, max: number): number[] {
  const dist: number[] = []
  let p = Math.exp(-lambdaV)
  dist.push(p)
  for (let k = 1; k <= max; k++) {
    p = (p * lambdaV) / k
    dist.push(p)
  }
  return dist
}

const SCORER_WEIGHT: Record<Pos, number> = {
  CA: 4, PE: 2.8, PD: 2.8, MEI: 2, VOL: 0.7, ZAG: 0.45, LD: 0.6, LE: 0.6, GOL: 0, // keepers don't score from open play
}

export interface XIEntry {
  pos: Pos
  name: string
  overall: number
}

export function pickScorers(xi: XIEntry[], goals: number, rng: Rng): string[] {
  const weights = xi.map((p) => SCORER_WEIGHT[p.pos] * Math.pow(p.overall / 80, 3))
  const total = weights.reduce((a, b) => a + b, 0)
  const scorers: string[] = []
  for (let g = 0; g < goals; g++) {
    let r = rng() * total
    for (let i = 0; i < xi.length; i++) {
      r -= weights[i]
      if (r <= 0) {
        scorers.push(xi[i].name)
        break
      }
    }
  }
  return scorers
}

const ASSIST_WEIGHT: Record<Pos, number> = {
  MEI: 3, PE: 2.4, PD: 2.4, CA: 1.6, LD: 1.4, LE: 1.4, VOL: 1.1, ZAG: 0.3, GOL: 0, // keepers don't get assists
}

// ~72% of goals have an assist (the rest are solo goals, free kicks, penalties...).
export function pickAssist(xi: XIEntry[], scorer: string, rng: Rng): string | null {
  if (rng() > 0.72) return null
  const cands = xi.filter((p) => p.name !== scorer)
  const weights = cands.map((p) => ASSIST_WEIGHT[p.pos] * Math.pow(p.overall / 80, 2))
  const total = weights.reduce((a, b) => a + b, 0)
  if (total <= 0) return null
  let r = rng() * total
  for (let i = 0; i < cands.length; i++) {
    r -= weights[i]
    if (r <= 0) return cands[i].name
  }
  return null
}

export interface TableRow {
  team: number
  pts: number
  w: number
  d: number
  l: number
  gf: number
  ga: number
  // Written only for tables created after the gated cutover. Absence permanently means the legacy
  // GD-first rule, so loading an in-flight pre-cutover season cannot change its standings.
  tieBreak?: 'br-wins-v1'
}

export function leagueUsesWinsTiebreak(league: League, engineVersion: number): boolean {
  return engineVersion >= BR_WINS_TIEBREAK_FROM_ENGINE_VERSION && leagueProfile(league).winsTiebreak
}

export function emptyTable(n: number, league?: League, engineVersion = ENGINE_VERSION): TableRow[] {
  const tieBreak = league && leagueUsesWinsTiebreak(league, engineVersion) ? 'br-wins-v1' as const : undefined
  return Array.from({ length: n }, (_, i) => ({
    team: i,
    pts: 0,
    w: 0,
    d: 0,
    l: 0,
    gf: 0,
    ga: 0,
    ...(tieBreak ? { tieBreak } : {}),
  }))
}

export function applyResult(table: TableRow[], home: number, away: number, s: MatchScore): void {
  const h = table[home]
  const a = table[away]
  h.gf += s.homeGoals
  h.ga += s.awayGoals
  a.gf += s.awayGoals
  a.ga += s.homeGoals
  if (s.homeGoals > s.awayGoals) {
    h.w++; h.pts += 3; a.l++
  } else if (s.homeGoals < s.awayGoals) {
    a.w++; a.pts += 3; h.l++
  } else {
    h.d++; a.d++; h.pts++; a.pts++
  }
}

export function sortTable(table: TableRow[], league?: League, engineVersion?: number): TableRow[] {
  // Engine-owned tables persist their choice. The explicit version parameter is for room-stable
  // multiplayer tables and focused tests; merely loading new code must not migrate an old season.
  const winsFirst = table.some((row) => row.tieBreak === 'br-wins-v1') ||
    (league !== undefined && engineVersion !== undefined && leagueUsesWinsTiebreak(league, engineVersion))
  return [...table].sort(
    (x, y) => y.pts - x.pts
      || (winsFirst ? y.w - x.w : 0)
      || (y.gf - y.ga) - (x.gf - x.ga)
      || y.gf - x.gf
      || x.team - y.team,
  )
}
