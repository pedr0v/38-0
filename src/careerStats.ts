import { competitionName } from './engine/sim'
import type { League, Mode } from './engine/sim'
import { L } from './i18n'
import { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionLabel, type MultiplayerCompetition } from './multiplayer'
import type { MultiplayerMedalAward } from './multiplayerMedals'
import type { MultiplayerHeadToHeadRow } from './overallRanking'
import {
  campaignScore,
  isTitleOutcome,
  recordCareerKey,
  recordKind,
  type CareerStats,
  type RecordEntry,
  type RecordKind,
} from './records'

// The career statistics of an account, built only from data the app already has: the trophy room
// (the career counters of src/records.ts and the campaign cards it keeps, synced through
// trophy_room), the medals of multiplayer_my_medals and the head-to-head of multiplayer_head_to_head.
// Display only: nothing here is saved, sent or scored.

/**
 * Share of the points won, in whole percent: 3 per win and 1 per draw, out of 3 per game. Null when
 * there is no game. The trophy room, the career statistics and the head-to-head print this number.
 */
export function pointsShare(wins: number, draws: number, games: number): number | null {
  if (!(games > 0)) return null
  return Math.round(((wins * 3 + draws) / (games * 3)) * 100)
}

/** Titles over campaigns, in whole percent. Null when there is no campaign. */
export function titleShare(titles: number, played: number): number | null {
  if (!(played > 0)) return null
  return Math.round((Math.min(titles, played) / played) * 100)
}

export interface CareerCompetition {
  key: string
  kind: RecordKind
  league: League
  mode: Mode
}

/**
 * The competition a career key names. Keys are "<kind>|<league>|<mode>"; the oldest ones have no
 * kind and are solo campaigns ("<league>|<mode>").
 */
export function careerCompetition(key: string): CareerCompetition | null {
  const parts = key.split('|')
  const hasKind = parts[0] === 'single' || parts[0] === 'multiplayer'
  const kind = (hasKind ? parts[0] : 'single') as RecordKind
  const league = (hasKind ? parts[1] : parts[0]) as League
  const mode = (hasKind ? parts[2] : parts[1]) as Mode
  if (!league || !mode) return null
  return { key: `${kind}|${league}|${mode}`, kind, league, mode }
}

/** The name of a career competition, as the trophy room prints it. */
export function careerCompetitionName(competition: Pick<CareerCompetition, 'kind' | 'league' | 'mode'>): string {
  const baseName = competitionName(competition.league, competition.mode)
  return competition.kind === 'multiplayer' ? `${baseName} · ${L('Multiplayer', 'Multiplayer', 'Multijugador')}` : baseName
}

/** The room competition of a multiplayer card. Cards from before that field only have the mode and the league. */
function recordRoomCompetition(record: RecordEntry): MultiplayerCompetition {
  if (typeof record.competition === 'string' && Object.hasOwn(MULTIPLAYER_ROOM_SIZES, record.competition)) {
    return record.competition as MultiplayerCompetition
  }
  if (record.mode === 'euro') return 'euro'
  if (record.mode === 'champions') return 'champions'
  if (record.mode === 'libertadores') return 'libertadores'
  if (record.mode === 'sudamericana') return 'sudamericana'
  if (record.league === 'wc2026') return 'worldcup2026'
  if (record.league === 'selecoes') return 'worldcup'
  if (record.league === 'brasileirao2026') return 'brasileirao2026'
  if (record.league === 'english') return 'english'
  return 'brasileirao'
}

/**
 * The competition of a campaign card. A room card names its room competition (any room the lobby
 * can open) and, with `withRoom`, its room code.
 */
export function recordCompetitionLabel(record: RecordEntry, withRoom = true): string {
  if (recordKind(record) !== 'multiplayer') {
    return competitionName((record.league ?? 'brasileirao') as League, record.mode as Mode)
  }
  const comp = multiplayerCompetitionLabel(recordRoomCompetition(record))
  return withRoom && record.roomCode ? `${comp} · ${record.roomCode}` : comp
}

/** The stamp class of a campaign outcome on the trophy wall: perfect, title, unbeaten or out. */
export function outcomeStampClass(outcome: string): string {
  if (outcome === 'PERFEITO') return 'stamp-perfect'
  if (isTitleOutcome(outcome)) return 'stamp-title'
  return outcome === 'INVICTO SEM TAÇA' ? 'stamp-good' : 'stamp-out'
}

/** The name of the career statistics screen, its menu row and its perk. */
export function careerStatsTitle(): string {
  return L('Estatísticas de carreira', 'Career stats', 'Estadísticas de carrera')
}

/** The four sections of the screen, in order. The locked screen lists them too. */
export function careerStatsSections(): { id: 'competitions' | 'drafts' | 'titles' | 'opponents'; title: string; detail: string }[] {
  return [
    {
      id: 'competitions',
      title: L('Aproveitamento por competição', 'Points won per competition', 'Rendimiento por competición'),
      detail: L('Campanhas, títulos e pontos ganhos em cada competição, solo e multiplayer.', 'Campaigns, titles and points won in each competition, solo and multiplayer.', 'Campañas, títulos y puntos ganados en cada competición, solo y multijugador.'),
    },
    {
      id: 'drafts',
      title: L('Melhores drafts', 'Best drafts', 'Mejores drafts'),
      detail: L('Os cinco times que você montou e foram mais longe.', 'The five squads you drafted that went furthest.', 'Los cinco equipos que armaste y llegaron más lejos.'),
    },
    {
      id: 'titles',
      title: L('Histórico de títulos', 'Title history', 'Historial de títulos'),
      detail: L('Suas taças e medalhas de campeão, com data.', 'Your trophies and champion medals, with dates.', 'Tus trofeos y medallas de campeón, con fecha.'),
    },
    {
      id: 'opponents',
      title: L('Confrontos contra amigos', 'Head-to-head with friends', 'Enfrentamientos con amigos'),
      detail: L('Seu retrospecto contra quem você mais enfrentou no multiplayer.', 'Your record against the players you met most in multiplayer.', 'Tu historial contra quienes más enfrentaste en multijugador.'),
    },
  ]
}

// ───────────── Aproveitamento por competição ─────────────

export interface CompetitionPerformance extends CareerCompetition {
  /** Campaigns of the whole career (trophy room counters, with the server recount applied). */
  played: number
  titles: number
  /** titles / played, whole percent. */
  titleShare: number | null
  /** Campaign cards the trophy room keeps for this competition (its best 20 of each kind). */
  cards: number
  wins: number
  draws: number
  losses: number
  /** Points won / points possible over those cards, whole percent. Null without a game. */
  pointsShare: number | null
}

/**
 * One row per competition. Campaigns and titles come from the career counters, which count every
 * campaign; the trophy room keeps W-D-L only on its cards, so the points share reads the cards of
 * that competition. A competition that only has cards (an old device without counters) counts the
 * cards. Order: most campaigns, then most titles, then the key, so equal rows never swap.
 */
export function competitionPerformance(career: CareerStats, records: readonly RecordEntry[]): CompetitionPerformance[] {
  const rows = new Map<string, CompetitionPerformance>()
  const row = (key: string): CompetitionPerformance | null => {
    const competition = careerCompetition(key)
    if (!competition) return null
    let current = rows.get(competition.key)
    if (!current) {
      current = { ...competition, played: 0, titles: 0, titleShare: null, cards: 0, wins: 0, draws: 0, losses: 0, pointsShare: null }
      rows.set(competition.key, current)
    }
    return current
  }
  for (const [key, stats] of Object.entries(career.byComp)) {
    if (!stats || !(stats.played > 0)) continue
    const current = row(key)
    if (!current) continue
    // An old key without the kind and its newer twin are different campaigns: they add up.
    current.played += stats.played
    current.titles += stats.titles
  }
  const cardTitles = new Map<string, number>()
  for (const record of records) {
    const current = row(recordCareerKey(record))
    if (!current) continue
    current.cards += 1
    current.wins += record.w
    current.draws += record.d
    current.losses += record.l
    if (isTitleOutcome(record.outcome)) cardTitles.set(current.key, (cardTitles.get(current.key) ?? 0) + 1)
  }
  for (const current of rows.values()) {
    current.played = Math.max(current.played, current.cards)
    current.titles = Math.min(Math.max(current.titles, cardTitles.get(current.key) ?? 0), current.played)
    current.titleShare = titleShare(current.titles, current.played)
    current.pointsShare = pointsShare(current.wins, current.draws, current.wins + current.draws + current.losses)
  }
  return [...rows.values()].sort((a, b) => b.played - a.played || b.titles - a.titles || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

// ───────────── Melhores drafts ─────────────

export interface BestDraft {
  record: RecordEntry
  /** The order of the trophy wall (`campaignScore`). */
  score: number
  pointsShare: number | null
}

export const BEST_DRAFTS_SHOWN = 5

/**
 * The best campaigns of the trophy room, by the order of its wall (`campaignScore`: wins, an
 * unbeaten bonus and a perfect bonus). Ties go to the higher points share, then to the newer date,
 * then to the team name.
 */
export function bestDrafts(records: readonly RecordEntry[], limit = BEST_DRAFTS_SHOWN): BestDraft[] {
  return records
    .map((record) => ({ record, score: campaignScore(record), pointsShare: pointsShare(record.w, record.d, record.w + record.d + record.l) }))
    .sort((a, b) => b.score - a.score
      || (b.pointsShare ?? -1) - (a.pointsShare ?? -1)
      || (a.record.date < b.record.date ? 1 : a.record.date > b.record.date ? -1 : 0)
      || a.record.teamName.localeCompare(b.record.teamName))
    .slice(0, Math.max(0, limit))
}

// ───────────── Histórico de títulos ─────────────

export type CareerTitle =
  | { source: 'campaign'; date: string; record: RecordEntry }
  | { source: 'medal'; date: string; medal: MultiplayerMedalAward }

/** A date as YYYY-MM-DD, or '' when it is not one. */
function dayOf(value: string): string {
  const day = value.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : ''
}

/**
 * Every title the account has a date for, newest first: the champion cards of the trophy room
 * (solo and rooms) and the multiplayer medals of a first place (`finalRank` 1: a season, a série,
 * the Arena, a Weekend League edition). Same day: medals after cards, then by the name, so the
 * order never changes between two reads.
 */
export function careerTitles(records: readonly RecordEntry[], medals: readonly MultiplayerMedalAward[] = []): CareerTitle[] {
  const titles: CareerTitle[] = [
    ...records.filter((record) => isTitleOutcome(record.outcome)).map((record) => ({ source: 'campaign' as const, date: dayOf(record.date), record })),
    ...medals.filter((medal) => medal.finalRank === 1).map((medal) => ({ source: 'medal' as const, date: dayOf(medal.awardedAt), medal })),
  ]
  const name = (title: CareerTitle) => title.source === 'campaign' ? `${title.record.teamName}|${title.record.mode}` : title.medal.medalKey
  return titles.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)
    || (a.source === b.source ? 0 : a.source === 'campaign' ? -1 : 1)
    || name(a).localeCompare(name(b)))
}

// ───────────── Confrontos ─────────────

export const CAREER_OPPONENTS_SHOWN = 8

/** The points share of the account against one opponent (3 per win, 1 per draw). */
export function headToHeadPointsShare(row: Pick<MultiplayerHeadToHeadRow, 'wins' | 'draws' | 'encounters'>): number | null {
  return pointsShare(row.wins, row.draws, row.encounters)
}

/**
 * The opponents the account met most. The server already orders them (most matches, then the
 * latest); this keeps that order for the rows it receives and the first `limit`.
 */
export function topOpponents(rows: readonly MultiplayerHeadToHeadRow[], limit = CAREER_OPPONENTS_SHOWN): MultiplayerHeadToHeadRow[] {
  return [...rows]
    .filter((row) => row.encounters > 0)
    .sort((a, b) => b.encounters - a.encounters
      || (a.last_played_at < b.last_played_at ? 1 : a.last_played_at > b.last_played_at ? -1 : 0)
      || a.display_name.localeCompare(b.display_name))
    .slice(0, Math.max(0, limit))
}

/** A YYYY-MM-DD (or ISO) date in the language of the page, e.g. 20/11/2026. The raw text when it is not a date. */
export function careerDateLabel(value: string): string {
  const day = dayOf(value)
  if (!day) return value
  const date = new Date(`${day}T12:00:00Z`)
  return date.toLocaleDateString(L('pt-BR', 'en-US', 'es-ES'), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' })
}
