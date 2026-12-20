import { LifetimePromoNotice } from '../components/LifetimePromoNotice'
import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { loadPool } from '../data/squads'
import { activeEngineVersion, dailyEngineVersion } from '../engineSchedule'
import { FORMATIONS } from '../engine/formations'
import {
  modesForLeague, competitionName, competitionBlurb, isCupMode,
  type PlayStyle, type Mode, type League,
} from '../engine/sim'
import { starsAllowedFor } from '../engine/leagues'
import { loadRecords, RECORDS_CHANGED } from '../records'
import {
  applyExtraDailyAmnesty20260718,
  loadDailyStreak,
  loadMenuPrefs,
  reconcileDailyAttempts,
  saveMenuPrefs,
  saveSummary,
} from '../persistence'
import { dailyAttemptState, type DailyAttemptState } from '../dailyAttempts'
import { useAuth } from '../authContext'
import { useAppShellPhone, useAppShellRail, useShellPageUnits } from '../appShell'
import {
  dailyChampionMonthName,
  dailyClubLabel,
  type DailyChallengeClubRankingRow,
  type DailyChallengeMonthChampionRow,
} from '../overallRanking'
import { fmtNum, L, getLang } from '../i18n'
import { MembershipBadge } from '../components/MembershipBadge'
import { membershipBadgeTier } from '../components/membershipBadgeTier'
import {
  dailyChallengeFor,
  dailyExtraChallengeFor,
  dailyEncyclopediaForChallenge,
  extraChallengeDayIndex,
  groupForDaily,
  msUntilExtraUnlock,
  msUntilNextChallenge,
  msUntilNextExtraChallenge,
  nextExtraChallengeFor,
  DAILY_DUEL_EXTRA_FIRST_DAY_INDEX,
  todaysChallenge,
  type DailyChallenge,
} from '../engine/daily'
import type { ChallengePayload } from '../engine/challenge'
import {
  DAILY_LEADERBOARD_COLLAPSED_LIMIT,
  DAILY_LEADERBOARD_PAGE_SIZE,
  dailyChallengeDateIso,
  dailyChallengeIdentity,
  fetchDailyChallengeLeaderboard,
  fetchDailyAttemptsUsed,
  fetchDailyDuelResult,
  type DailyChallengeSlot,
  type DailyChallengeScoreRow,
  type DailyDuelResultRow,
} from '../dailyLeaderboard'
import {
  dailyHomeAgendaConflict,
  dailyHomeAgendaEtag,
  dailyHomeSnapshot,
  loadDailyHomeSnapshot,
  projectDailyHomeDuelResult,
  projectDailyHomeLeaderboard,
} from '../dailyHome'
import { dailyAgendaConflict } from '../dailyAgenda'
import {
  loadDailyDuelNames,
  scheduledDailyDuelNames,
  scheduledDuelNames,
  tabledDailyDuelNames,
  type DailyDuelNames,
} from '../dailyDuelNames'
import { DAILY_DUEL_NAMES_TABLE } from '../dailyDuelNamesTable'
import { dailyDuelPlanIsEqualized } from '../data/dailyDuels'
import {
  BR2026_READY, PLAY_MAP,
} from '../libertadores'
import { trackEvent } from '../analytics'
import { competitionAccess, dailyChallengeAccess } from '../entitlements'
import { dailyRetryCallCopy, soloCompetitionUpsellSurface } from '../membershipCopy'
import { isNativeApp, isNativeExperience } from '../native'
import { nativeBillingUnavailable } from '../nativeBillingUnavailable'
import { useCompetitionLaunch } from '../useCompetitionLaunch'
import { adsAllowedOnHost } from '../ads'
import { RankingExplainer } from '../components/RankingExplainer'
import { CampaignCard, type CampaignChip } from '../components/home/CampaignCard'
import { CompetitionsGrid, type HomeCompetitionCard } from '../components/home/CompetitionsGrid'
import { HomeAd } from '../components/home/HomeAd'
import { homeAdLayoutAtMount, homeAdPlacements } from '../components/home/homeAdLayout'
import { HomeFooter } from '../components/home/HomeFooter'
import { MemberBand } from '../components/home/MemberBand'
import type { MemberUpsell } from '../memberCallPrice'
import { MultiplayerCard } from '../components/home/MultiplayerCard'
import { SQUAD_COLLECTION } from '../data/poolStats'
import { soloCompetitions, type SoloCompetition } from '../soloCompetitions'
import type { WeekendPoolKind } from '../weekendRotation'
import { freeDraftName } from '../practiceRun'
import { HomeJogar } from './HomeJogar'
import type { CareerCompetition, CareerCompetitionResult } from '../career/types'
import { jogarStreak } from './jogarData'
import { usePageScrollLock } from '../pageScrollLock'
import type { DailyRematchRun, DailyReplayKind } from '../dailyReplayRun'
import './Home.css'

// Opened by a click on its row: the Home needs none of it to paint.
const FreeDraftEntry = lazy(() => import('../components/FreeDraftEntry').then(({ FreeDraftEntry }) => ({ default: FreeDraftEntry })))

export interface GameConfig {
  weekendPool?: boolean
  // Weekend rotation rooms: the whole Weekend pool, clubs only or national teams only.
  weekendPoolKind?: WeekendPoolKind
  league: League
  mode: Mode
  formationId: string
  style: PlayStyle
  teamName: string
  encyclopedia: boolean
  manager: boolean
  stars: boolean // ⭐ Stars mode: draft and face heavyweights only (no zebras)
  paid?: boolean // membership snapshot for in-season drafts that reuse normal reroll rules
  // Daily Challenge: a fixed seed makes the draft/draw identical, and traced clients derive match
  // randomness from seed + player decisions. `daily` flags the game-by-game run.
  seed?: number
  daily?: number // the challenge number (#N) when this is a Daily Challenge run
  dailyAttempt?: number
  dailySlot?: 'x'
  // A Daily played again outside its day (src/dailyReplayRun.ts): the same deal, and nothing of it
  // counts. Absent on the ranked Daily of the day.
  dailyReplay?: DailyReplayKind
  // The rematch a `rematch` replay answers (src/dailyRematch.ts). Absent on every other run.
  dailyRematch?: DailyRematchRun
  // "Challenge a friend": this run is a replay of a shared result. `challenge` flags it (so the seed
  // fixes the draft + draw exactly like a Daily, but it doesn't touch the daily one-shot lock);
  // `challengeOrigin` is the original result, kept so the final screen can compare against it.
  challenge?: boolean
  challengeOrigin?: ChallengePayload
  // The engine version the game plays (src/engineSchedule.ts), stamped when it starts and kept by
  // its saves: squads, draft identity and Daily submission all follow it. Missing on a game saved
  // before engine v8, which is a v7 game (storedEngineVersion).
  engineVersion?: number
  // Immutable v8 catalog for future pool reads. Historic v8 saves without a pin use v8-legacy.
  catalogRevision?: string
  /** Prototype career id; only present on a solo Manager Mode season. */
  careerId?: string
  careerCompetition?: CareerCompetition
  careerResults?: CareerCompetitionResult[]
  // A practice run of the Patrono (src/practiceRun.ts): the XI is hand-picked (no draw) and the
  // campaign counts for nothing. Its saves keep the flag, so a resumed run is still a practice run.
  practice?: true
}

/** A Home section that the menu can open. */
export type HomeSection = 'daily' | 'solo'

interface Props {
  onStart: (config: GameConfig) => void
  onContinue: () => void
  resumeDraft?: Pick<GameConfig, 'league' | 'mode' | 'teamName'> | null
  onTrophies: () => void
  onMultiplayer?: (code?: string) => void // open the lobby; a room code joins that room
  onQuickPlay?: () => void // "Jogar agora": the lobby enters the single queue
  onFriends?: () => void
  friendsUnread?: number
  onRanking?: () => void
  onDailyRanking?: () => void // the ranking screen on the Daily Challenge, whatever ranking the player saw last
  onSquadBank?: () => void
  onUpsell?: MemberUpsell // open the membership/benefits screen with the CTA surface (e.g. tapping the members-only Libertadores)
  onSignIn?: () => void // open the account modal from the Daily Challenge ranking prompt
  onDailyArchive?: () => void // open the archive of past Daily Challenges
  // The menu asks the Home to scroll to a section once. Home reports back when it has done so.
  focusSection?: { section: HomeSection; nonce: number } | null
  onFocusSectionHandled?: () => void
  // The first open (onboarding_v1) starts today's Daily from here once per request; the Home says
  // whether it started (false: the Daily of today cannot be played now).
  dailyRequest?: number | null
  onDailyRequestHandled?: (started: boolean) => void
}

type LeaderboardState = {
  scope: string
  status: 'loading' | 'ready' | 'error'
  pages: Record<number, DailyChallengeScoreRow[]>
  ownRow: DailyChallengeScoreRow | null
  loadingPage: number | null
  errorPage: number | null
}

type DailyDuelResultSummary = DailyDuelNames & {
  shareA: number
  shareB: number
  bestName: string
  bestPoints: number
}

function duelSideTag(names: DailyDuelNames | null, side: 'A' | 'B' | null | undefined): string | null {
  if (!names || (side !== 'A' && side !== 'B')) return null
  const full = side === 'A' ? names.A : names.B
  const parts = full.trim().split(/\s+/)
  if (parts.length <= 1) return full
  // Flag emoji rides on the outer edge of each name; keep it plus the surname for a compact tag.
  const flag = /\p{RI}\p{RI}/u.test(parts[0]) ? parts[0] : /\p{RI}\p{RI}/u.test(parts[parts.length - 1]) ? parts[parts.length - 1] : null
  const words = parts.filter((w) => w !== flag)
  const surname = words[words.length - 1] ?? full
  return flag ? `${flag} ${surname}` : surname
}

function summarizeDailyDuelResult(
  names: DailyDuelNames,
  rows: DailyDuelResultRow[],
): DailyDuelResultSummary | null {
  const sideA = rows.find((row) => row.side === 'A')
  const sideB = rows.find((row) => row.side === 'B')
  const best = rows.find((row) => row.top_display_name !== null && row.top_points !== null)
  if (!sideA || !sideB || sideA.players + sideB.players <= 0 || !best?.top_display_name || best.top_points === null) return null
  const shareA = Number(sideA.win_share)
  const shareB = Number(sideB.win_share)
  if (!Number.isFinite(shareA) || !Number.isFinite(shareB)) return null
  return {
    ...names,
    shareA: Math.round(Math.max(0, Math.min(1, shareA)) * 100),
    shareB: Math.round(Math.max(0, Math.min(1, shareB)) * 100),
    bestName: best.top_display_name,
    bestPoints: best.top_points,
  }
}

interface DuelScoreboardSide { name: string; players: number; avgPoints: number; winPct: number }
interface DuelScoreboard { dayIndex: number; slot: DailyChallengeSlot; A: DuelScoreboardSide; B: DuelScoreboardSide; leader: 'A' | 'B' | null }

// The head-to-head tally for a duel day: how each duelist's pickers are doing in aggregate.
function summarizeDuelScoreboard(
  names: DailyDuelNames,
  rows: DailyDuelResultRow[],
): DuelScoreboard | null {
  const sideA = rows.find((row) => row.side === 'A')
  const sideB = rows.find((row) => row.side === 'B')
  if (!sideA || !sideB || sideA.players + sideB.players <= 0) return null
  const side = (row: DailyDuelResultRow, name: string): DuelScoreboardSide => ({
    name,
    players: row.players,
    avgPoints: Math.round(Number(row.avg_points) || 0),
    winPct: Math.round(Math.max(0, Math.min(1, Number(row.win_share) || 0)) * 100),
  })
  const A = side(sideA, names.A)
  const B = side(sideB, names.B)
  // Rank the duelists by their pickers' average points, tie-broken by win share.
  const leader = A.avgPoints === B.avgPoints
    ? (A.winPct === B.winPct ? null : A.winPct > B.winPct ? 'A' : 'B')
    : A.avgPoints > B.avgPoints ? 'A' : 'B'
  return { dayIndex: names.dayIndex, slot: names.slot, A, B, leader }
}

function LiveDailyCountdown({ targetMs, onElapsed }: { targetMs: number; onElapsed: () => void }) {
  const [now, setNow] = useState(() => Date.now())
  const elapsedTarget = useRef<number | null>(null)
  useEffect(() => {
    const tick = () => {
      const next = Date.now()
      setNow(next)
      if (next >= targetMs && elapsedTarget.current !== targetMs) {
        elapsedTarget.current = targetMs
        onElapsed()
      }
    }
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [targetMs, onElapsed])
  const seconds = Math.max(0, Math.floor((targetMs - now) / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  return <>{pad(Math.floor(seconds / 3600))}:{pad(Math.floor((seconds % 3600) / 60))}:{pad(seconds % 60)}</>
}

function signedGoalDiff(n: number): string {
  return n > 0 ? `+${n}` : String(n)
}

function ordinal(n: number): string {
  const english = n % 100 >= 11 && n % 100 <= 13
    ? 'th'
    : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'
  return L(`${n}ª`, `${n}${english}`, `${n}º`)
}

// The attempt line next to the Daily button: "1 tentativa hoje", "★ 2 tentativas hoje" or, for a
// member who already played once, "★ 2ª tentativa disponível".
function dailyAttemptsLine(slot: DailyChallengeSlot, paid: boolean, attempts: DailyAttemptState): string {
  const star = paid ? '★ ' : ''
  if (paid && attempts.used > 0 && attempts.left > 0) {
    const next = ordinal(attempts.used + 1)
    return slot === 'extra'
      ? L(`★ ${next} tentativa do extra disponível`, `★ ${next} extra attempt available`, `★ ${next} intento del extra disponible`)
      : L(`★ ${next} tentativa disponível`, `★ ${next} attempt available`, `★ ${next} intento disponible`)
  }
  const count = attempts.left
  const text = count === 1 ? L('1 tentativa', '1 attempt', '1 intento') : L(`${count} tentativas`, `${count} attempts`, `${count} intentos`)
  const when = slot === 'extra' ? L('neste extra', 'in this extra', 'en este extra') : L('hoje', 'today', 'hoy')
  return `${star}${text} ${when}`
}

function dailyRecordText(row: DailyChallengeScoreRow): string {
  return L(
    `${row.wins}V ${row.draws}E ${row.losses}D · ${row.points} pts`,
    `${row.wins}W ${row.draws}D ${row.losses}L · ${row.points} pts`,
    `${row.wins}G ${row.draws}E ${row.losses}P · ${row.points} pts`,
  )
}

// The paper's date line: the long local date, in the player's language.
function editionDate(now: number): string {
  const locale = getLang() === 'pt' ? 'pt-BR' : getLang() === 'es' ? 'es-MX' : 'en-US'
  return new Date(now).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}

// "1.200+ elencos · 1916–2026": the collection size, rounded down to the hundred.
function collectionLine(): string {
  const rounded = Math.floor(SQUAD_COLLECTION.squads / 100) * 100
  const years = `${SQUAD_COLLECTION.firstYear}–${SQUAD_COLLECTION.lastYear}`
  return L(
    `${fmtNum(rounded)}+ elencos · ${years}`,
    `${fmtNum(rounded)}+ squads · ${years}`,
    `${fmtNum(rounded)}+ plantillas · ${years}`,
  )
}

function DailyLeaderboardEntry({
  row, rank, isCurrentUser, duelNames,
}: {
  row: DailyChallengeScoreRow
  rank: number | null
  isCurrentUser: boolean
  duelNames?: DailyDuelNames | null
}) {
  const sideTag = duelSideTag(duelNames ?? null, row.duel_side)
  const result = row.won_title
    ? '🏆'
    : row.final_position
      ? `${row.final_position}º`
      : row.is_perfect
        ? L('perfeito', 'perfect', 'perfecto')
        : ''
  return (
    <li className={`daily-ranking-row ${isCurrentUser ? 'is-current-user' : ''} ${row.is_member ? 'is-member' : ''}`}>
      <span className="daily-ranking-pos">{rank ? `#${rank}` : L('você', 'you', 'tú')}</span>
      <span className="daily-ranking-name">
        {row.display_name}
        {sideTag && <span className={`daily-ranking-side is-${row.duel_side === 'A' ? 'a' : 'b'}`}>{sideTag}</span>}
        {isCurrentUser && <span className="daily-ranking-you">{L('você', 'you', 'tú')}</span>}
        {/* daily_challenge_scores rows carry is_member only; is_patron is missing there. */}
        <MembershipBadge tier={membershipBadgeTier(row)} className="daily-ranking-member" crown />
      </span>
      <span className="daily-ranking-score">
        <strong>{row.points}</strong> {L('pts', 'pts', 'pts')} · {signedGoalDiff(row.goal_difference)} {L('saldo', 'GD', 'dif.')} · {row.wins}-{row.draws}-{row.losses}
      </span>
      {result && <span className="daily-ranking-result">{result}</span>}
    </li>
  )
}

function DailyTopEntry({ row, rank, duelNames }: { row: DailyChallengeScoreRow; rank: number; duelNames?: DailyDuelNames | null }) {
  const sideTag = duelSideTag(duelNames ?? null, row.duel_side)
  return (
    <li className={`daily-ranking-row daily-ranking-top-row ${row.is_member ? 'is-member' : ''}`}>
      <span className="daily-ranking-pos">#{rank}</span>
      <span className="daily-ranking-name">
        {row.display_name}
        {sideTag && <span className={`daily-ranking-side is-${row.duel_side === 'A' ? 'a' : 'b'}`}>{sideTag}</span>}
        {/* daily_challenge_scores rows carry is_member only; is_patron is missing there. */}
        <MembershipBadge tier={membershipBadgeTier(row)} className="daily-ranking-member" crown />
      </span>
      <span className="daily-ranking-score">
        — <strong>{row.points}</strong> {L('pts', 'pts', 'pts')} · {signedGoalDiff(row.goal_difference)} {L('saldo', 'GD', 'dif.')} · {row.wins}-{row.draws}-{row.losses}
      </span>
    </li>
  )
}

const styleOptions = (): { id: PlayStyle; name: string; desc: string }[] => [
  { id: 'defensive', name: L('Defensivo', 'Defensive', 'Defensivo'), desc: L('Sofre menos, marca menos.', 'Concede less, score less.', 'Recibe menos, anota menos.') },
  { id: 'balanced', name: L('Equilibrado', 'Balanced', 'Equilibrado'), desc: L('Joga o que o elenco permite.', 'Plays to its squad level.', 'Juega al nivel de su plantilla.') },
  { id: 'offensive', name: L('Ofensivo', 'Offensive', 'Ofensivo'), desc: L('Goleia mais, fica exposto.', 'More goals, more exposed.', 'Más goles, más expuesto.') },
]

// Cold homepage default. Deep links and the user's saved menu preference still win.
const domainLeague: League = 'selecoes'

const launchVisibleLeague = (lg: League): League => {
  if (BR2026_READY) return lg
  if (lg === 'brasileirao2026') return 'brasileirao'
  if (lg === 'wc2026') return 'selecoes'
  return lg
}
const launchVisibleDailyChallenge = (challenge: DailyChallenge): DailyChallenge =>
  BR2026_READY ? challenge : { ...challenge, league: launchVisibleLeague(challenge.league) }
// Landing pages deep-link into a specific competition via ?play=<key>, so a "/draft-copa-do-mundo"
// CTA opens the World Cup regardless of the domain default. Resolved at every Home MOUNT, not at
// module load: the menu mirrors the current selection back into ?play= (see the replaceState
// effect below), so a link captured once at module scope goes stale and would override the
// player's saved preference on every return Home — that's how the Copa 2026 era snapped back to
// Classic after a game. Timed-release links are honored only once the mode is public; permanent
// member-season links remain selected in their locked state so the intended upsell is preserved.
// A click asks the clock itself; the cards of a render answer for the `now` they were drawn with.
function competitionAccessOnClick(league: League, mode: Mode, paid: boolean) {
  return competitionAccess(league, mode, paid, Date.now())
}

function currentDeepLink(now: number, paid: boolean): { league: League; mode: Mode } | undefined {
  const raw: { league: League; mode: Mode } | undefined =
    typeof location !== 'undefined' ? PLAY_MAP[new URLSearchParams(location.search).get('play') ?? ''] : undefined
  if (!raw) return undefined
  const link = { ...raw, league: launchVisibleLeague(raw.league) }
  const access = competitionAccess(link.league, link.mode, paid, now)
  // Permanent member benefits keep their deep-link intent so Home can
  // render the selected, locked campaign and its upsell. Timed releases preserve the older URL
  // contract: their links become selectable only at public launch, even for early-access members.
  if (access.publicAt !== null && access.phase !== 'public') return undefined
  if (!access.canEnter && !access.shouldUpsell) return undefined
  return link
}
// The reverse: which ?play= key matches a (league, mode) — used to reflect the menu in the URL.
const playKeyFor = (lg: League, m: Mode): string | undefined =>
  Object.keys(PLAY_MAP).find((k) => PLAY_MAP[k].league === lg && PLAY_MAP[k].mode === m)

/**
 * The "Jogar" block has two columns from 901px up (Home.css). Read once, at mount, like the ad
 * layout: a browser without matchMedia gets the desktop answer.
 */
function playBlockHasTwoColumnsAtMount(): boolean {
  try {
    return typeof window === 'undefined' || !window.matchMedia('(max-width: 900px)').matches
  } catch {
    return true
  }
}

function formationLabel(name: string): string {
  return name.includes('(raiz)') ? name.replace('(raiz)', L('(raiz)', '(old-school)', '(clásico)')) : name
}

function validModeForLeague(lg: League, mode?: Mode): Mode {
  const modes = modesForLeague(lg)
  if (mode && modes.includes(mode)) return mode
  return modes.includes('roundRobin') ? 'roundRobin' : modes[0]
}

function competitionFamilyName(league: League): string {
  if (league === 'selecoes' || league === 'wc2026') return L('Copa do Mundo', 'World Cup', 'Copa del Mundo')
  if (league === 'copaamerica') return L('América do Sul', 'South America', 'Sudamérica')
  if (league === 'clubworldcup') return L('Copa do Mundo de Clubes', 'Club World Cup', 'Copa Mundial de Clubes')
  if (league === 'english') return L('Inglaterra', 'England', 'Inglaterra')
  if (league === 'bundesliga') return L('Alemanha', 'Germany', 'Alemania')
  if (league === 'seriea') return L('Itália', 'Italy', 'Italia')
  if (league === 'ligue1') return L('França', 'France', 'Francia')
  if (league === 'mls') return L('Estados Unidos e Canadá', 'United States and Canada', 'Estados Unidos y Canadá')
  if (league === 'ligamx') return L('México', 'Mexico', 'México')
  if (league === 'argentina') return L('Argentina', 'Argentina', 'Argentina')
  if (league === 'libertadores' || league === 'sudamericana') return L('América', 'South America', 'América')
  if (league === 'champions' || league === 'euro') return L('Europa', 'Europe', 'Europa')
  return L('Brasileirão', 'Brasileirão', 'Brasileirão')
}

function homeCompetitionBlurb(league: League, mode: Mode): string {
  if (mode === 'copaamerica') return L('16 seleções, 4 grupos + mata-mata', '16 teams, four groups + knockouts', '16 selecciones, 4 grupos + eliminatorias')
  if (mode === 'clubworldcup') return L('32 clubes, 8 grupos + mata-mata', '32 clubs, eight groups + knockouts', '32 clubes, 8 grupos + eliminatorias')
  return competitionBlurb(league, mode)
}

type BrazilEraLeague = 'brasileirao' | 'brasileirao2026'

const isBrazilEraLeague = (lg: League): lg is BrazilEraLeague =>
  lg === 'brasileirao' || lg === 'brasileirao2026'

// The pools without a Stars draft (today the two 2026 pools), by the league table.
const hasNoStarsDraft = (lg: League): boolean => !starsAllowedFor(lg)

function brasileiraoEraName(lg: BrazilEraLeague): string {
  return lg === 'brasileirao2026'
    ? L('Brasileirão 2026', 'Brasileirão 2026', 'Brasileirão 2026')
    : L('Brasileirão Clássico', 'Classic Brasileirão', 'Brasileirão Clásico')
}

function brasileiraoEraDesc(lg: BrazilEraLeague): string {
  return lg === 'brasileirao2026'
    ? L('Os 20 clubes de 2026, turno e returno.', 'The 20 clubs of 2026, home and away.', 'Los 20 clubes de 2026, ida y vuelta.')
    : L('Elencos históricos, 3 formatos.', 'Historic squads, 3 formats.', 'Plantillas históricas, 3 formatos.')
}

// Legacy default team names shouldn't pre-fill the input (they should show as a placeholder
// and re-resolve to the current language at kickoff).
const DEFAULT_NAMES = ['MEU ESQUADRÃO', 'MY SQUAD']
const SEASON_DEFAULTS = {
  formationId: '4-3-3',
  style: 'balanced' as PlayStyle,
  encyclopedia: false,
  manager: false,
  stars: false,
}

export function Home({
  onStart,
  onContinue,
  resumeDraft,
  onTrophies,
  onMultiplayer,
  onQuickPlay,
  onFriends,
  friendsUnread,
  onRanking,
  onDailyRanking,
  onUpsell,
  onSignIn,
  onDailyArchive,
  focusSection,
  onFocusSectionHandled,
  dailyRequest = null,
  onDailyRequestHandled,
}: Props) {
  const nativeExperience = isNativeExperience()
  // A native bundle without a store sells nothing: the Home makes no member call there (the member
  // line, the second attempt, the unlock button of a members-only Daily). The ★ of a members-only
  // card stays, and a tap on one opens the offer, which lists no plan in that bundle.
  const memberCalls = !nativeBillingUnavailable()
  const auth = useAuth()
  // The solo grid gains the cards of a competition at the moment it opens (soloCompetitions).
  const competitionLaunch = useCompetitionLaunch()
  const language = getLang()
  const [last] = useState(() => loadMenuPrefs(auth.userId))
  // Set when the published agenda disagrees with the one this build derived, so the Daily card can
  // say why it refused instead of appearing to do nothing.
  const [dailyAgendaBlocked, setDailyAgendaBlocked] = useState(false)
  const { paid } = auth
  const shellRail = useAppShellRail()
  // The app shell of a phone draws the Jogar tab of the mobile rework (HomeJogar) from this same state.
  const shellPhone = useAppShellPhone()
  const [adLayout] = useState(() => homeAdLayoutAtMount(shellRail))
  // On the site the shell follows the width of the window, and each side has a page of its own: the
  // Jogar tab of a phone (up to 640px), the page of the site, and the Jogar tab in two columns
  // beside the side rail (from 1024px, desktop rework D3). A phone turned on its side, or a window
  // that crosses 1024px, swaps the pages below. The ad units are the ones of the page that mounted:
  // the other pages request none (`useShellPageUnits`).
  const pageUnits = useShellPageUnits()
  // The Jogar tab of the app shell: on a phone, and in two columns beside the rail of a desktop.
  const shellJogar = shellPhone || shellRail
  // Two columns: the Daily card is as tall as the two rows next to it, and its top 3 fills that
  // height. In one column the accordion stays folded, so the three ways to play stay close.
  const [dailyMoreOpenAtMount] = useState(playBlockHasTwoColumnsAtMount)
  const adPlacements = homeAdPlacements(adLayout)
  // No ad slot (and no rail column) on a website domain without AdSense approval (38nil.fun).
  // The store app decides its shell after the Home is up (under the boot loader), and no unit of the
  // app is a request: the swap takes nothing away there.
  const showAds = !paid && (nativeExperience || (adsAllowedOnHost() && pageUnits))
  const [initialNow] = useState(() => Date.now())
  const [deepLink] = useState(() => currentDeepLink(initialNow, paid))
  // A landing-page deep link wins over the saved preference: the player clicked through for that mode.
  // The deep link is already libertadores-gated above; this also catches a returning user whose SAVED
  // preference is libertadores, falling them back to the Brasileirão whenever they can't enter it yet
  // (pre-launch, or a non-member during the members-only window).
  const wanted = launchVisibleLeague(deepLink?.league ?? last.league ?? domainLeague)
  const wantedMode = deepLink?.mode ?? validModeForLeague(wanted, last.modeByLeague?.[wanted])
  const wantedAccess = competitionAccess(wanted, wantedMode, paid, initialNow)
  // A remembered member mode stays selected after membership lapses so its campaign and Daily cards
  // can explain the lock. Truly unreleased modes still fall back to the public World Cup.
  const wantedCanDisplay = wantedAccess.canEnter || wantedAccess.shouldUpsell
  const initialLeague: League = wantedCanDisplay ? wanted : domainLeague
  const initialMode: Mode = wantedCanDisplay ? wantedMode : 'worldcup'
  const [league, setLeague] = useState<League>(initialLeague)
  // Per-league memory of the chosen format; flagship (roundRobin) is the first-time default.
  const [modeByLeague, setModeByLeague] = useState<Partial<Record<League, Mode>>>(last.modeByLeague ?? {})
  // Restore the league's last mode only if it's valid for that league. Default to roundRobin (the
  // flagship) where it exists, else the league's only/first mode (the World Cup pools = 'worldcup').
  const startsInSeason = initialMode === 'season'
  const [mode, setMode] = useState<Mode>(initialMode)
  const [formationId, setFormationId] = useState(startsInSeason ? SEASON_DEFAULTS.formationId : last.formationId ?? SEASON_DEFAULTS.formationId)
  const [style, setStyle] = useState<PlayStyle>(startsInSeason ? SEASON_DEFAULTS.style : last.style ?? SEASON_DEFAULTS.style)
  const [teamName, setTeamName] = useState(DEFAULT_NAMES.includes(last.teamName ?? '') ? '' : (last.teamName ?? ''))
  // Team naming is a signed-in perk (owner, 16/07): logged out the squad stays MEU ESQUADRÃO and
  // the field nudges login; signed in, the typed name wins and the account nick is the default.
  const nickTeamName = (auth.displayName ?? '').trim().slice(0, 24)
  const effectiveTeamName = auth.isRegistered ? (teamName.trim() || nickTeamName) : ''
  const [encyclopedia, setEncyclopedia] = useState(last.encyclopedia ?? SEASON_DEFAULTS.encyclopedia)
  const [manager, setManager] = useState(startsInSeason ? SEASON_DEFAULTS.manager : last.manager ?? SEASON_DEFAULTS.manager)
  const [stars, setStars] = useState(startsInSeason || hasNoStarsDraft(initialLeague) ? SEASON_DEFAULTS.stars : last.stars ?? SEASON_DEFAULTS.stars)
  // The single "World Cup" league button opens one of the two WC pools — remember the last choice.
  const [wcVariant, setWcVariant] = useState<League>(BR2026_READY && initialLeague === 'wc2026' ? 'wc2026' : 'selecoes')
  const [brVariant, setBrVariant] = useState<BrazilEraLeague>(BR2026_READY && initialLeague === 'brasileirao2026' ? 'brasileirao2026' : 'brasileirao')
  const [localProgress, setLocalProgress] = useState(() => ({ records: loadRecords(auth.userId), save: saveSummary(auth.userId) }))
  const { records } = localProgress
  const save = resumeDraft
    ? { ...resumeDraft, detail: L('Draft salvo', 'Saved draft', 'Draft guardado') }
    : localProgress.save
  useEffect(() => {
    const refresh = () => setLocalProgress({ records: loadRecords(auth.userId), save: saveSummary(auth.userId) })
    refresh()
    window.addEventListener(RECORDS_CHANGED, refresh)
    return () => window.removeEventListener(RECORDS_CHANGED, refresh)
  }, [auth.userId, language])
  const [mobileConfigOpen, setMobileConfigOpen] = useState(false)
  usePageScrollLock(mobileConfigOpen)
  const [configFocus, setConfigFocus] = useState<'format' | 'formation' | 'role' | 'edition'>('format')
  const [configMoreOpen, setConfigMoreOpen] = useState(false)
  const configSheetRef = useRef<HTMLElement | null>(null)
  const configReturnFocusRef = useRef<HTMLElement | null>(null)

  // Competition phases only need a coarse refresh. The per-second Daily countdown is isolated in a
  // tiny child component so it does not re-render the full Home tree or re-read local persistence.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])
  // A competition that opens brings its cards in at once, and each card asks competitionAccess with
  // `now`: move it at that moment too, or the new cards stay closed until the next minute.
  const seenCompetitionLaunch = useRef(competitionLaunch)
  useEffect(() => {
    if (seenCompetitionLaunch.current === competitionLaunch) return
    seenCompetitionLaunch.current = competitionLaunch
    setNow(Date.now())
  }, [competitionLaunch])
  // The menu opens the Daily card or the solo grid: scroll there once per request, then report back.
  const scheduleFocusSection = useEffectEvent((): number | null => {
    if (!focusSection) return null
    return window.requestAnimationFrame(() => {
      const target = document.getElementById(focusSection.section === 'daily' ? 'home-daily' : 'campeonatos')
      if (target) {
        if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ behavior: 'smooth', block: 'start' })
        target.focus({ preventScroll: true })
      }
      onFocusSectionHandled?.()
    })
  })
  const focusNonce = focusSection?.nonce
  useEffect(() => {
    const frame = scheduleFocusSection()
    if (frame == null) return
    return () => window.cancelAnimationFrame(frame)
  }, [focusNonce])
  const dailyGroup = groupForDaily(league, mode)
  const mainChallenge = launchVisibleDailyChallenge(todaysChallenge(dailyGroup, now))
  const extraDayIndex = extraChallengeDayIndex(now)
  useEffect(() => {
    applyExtraDailyAmnesty20260718(extraDayIndex, auth.userId)
  }, [auth.userId, extraDayIndex])
  const activeExtraChallenge = dailyExtraChallengeFor(extraDayIndex)
  const upcomingExtraChallenge = nextExtraChallengeFor(now)
  const extraChallenge = activeExtraChallenge ?? upcomingExtraChallenge
  const showExtraTab = mainChallenge.dayIndex >= DAILY_DUEL_EXTRA_FIRST_DAY_INDEX && extraChallenge !== null
  const [selectedDailySlot, setSelectedDailySlot] = useState<DailyChallengeSlot>('main')
  const dailySlot: DailyChallengeSlot = selectedDailySlot === 'extra' && showExtraTab ? 'extra' : 'main'
  const challenge = dailySlot === 'extra' && extraChallenge
    ? launchVisibleDailyChallenge(extraChallenge)
    : mainChallenge
  const extraTimeLocked = dailySlot === 'extra' && activeExtraChallenge === null
  const yesterdayChallenge = useMemo(
    () => dailyChallengeFor(dailyGroup, mainChallenge.dayIndex - 1),
    [mainChallenge.dayIndex, dailyGroup],
  )
  const leaderboardIdentity = useMemo(() => dailyChallengeIdentity({
    dayIndex: challenge.dayIndex,
    pool: dailyGroup,
    dailyNumber: challenge.number,
    league: challenge.league,
    mode: challenge.mode,
    slot: dailySlot,
  }), [challenge.dayIndex, challenge.league, challenge.mode, challenge.number, dailyGroup, dailySlot])
  const leaderboardScope = useMemo(
    () => `${leaderboardIdentity.challengeKey}:${auth.userId ?? 'anon'}`,
    [auth.userId, leaderboardIdentity.challengeKey],
  )
  const [leaderboard, setLeaderboard] = useState<LeaderboardState>({
    scope: '',
    status: 'loading',
    pages: {},
    ownRow: null,
    loadingPage: null,
    errorPage: null,
  })
  const [leaderboardExpanded, setLeaderboardExpanded] = useState(false)
  // The daily card congratulates the #1 player of the previous calendar month. The snapshot sends
  // the month, so the banner changes on the first day of each month without a code change.
  const [periodChampion, setPeriodChampion] = useState<DailyChallengeMonthChampionRow | null>(null)
  // Today's top 3 favorite clubs, from the same snapshot.
  const [clubTop, setClubTop] = useState<DailyChallengeClubRankingRow[]>([])
  const [leaderboardPage, setLeaderboardPage] = useState(0)
  const leaderboardRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (leaderboardExpanded) leaderboardRef.current?.scrollIntoView?.({ block: 'start', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [leaderboardExpanded])
  const selectDailyChallengeSlot = (slot: DailyChallengeSlot) => {
    if (slot === dailySlot) return
    setSelectedDailySlot(slot)
    setLeaderboardExpanded(false)
    setLeaderboardPage(0)
    setLeaderboard({ scope: '', status: 'loading', pages: {}, ownRow: null, loadingPage: null, errorPage: null })
  }
  // The Daily is global from the Duel cutover on: its pool is fixed by the day, not by the league
  // the player has selected. Attempt tracking, the reconcile and playDaily's guard must all key off
  // the challenge's own group — using the selected league's group here made the card show fresh
  // attempts while the (correctly gated) button did nothing (owner, 17/07).
  const challengeGroup = challenge.group
  const dailyAttemptInfo = dailyAttemptState(challenge, dailySlot, paid, auth.userId)
  const dailyAttempts = dailyAttemptInfo.used
  const dailyPerfect = dailyAttemptInfo.perfect
  const dailyDone = dailyAttemptInfo.done // out of attempts for today
  const dailyAccess = dailyChallengeAccess(challenge.league, challenge.mode, paid, now)
  const dailyLocked = extraTimeLocked || !dailyAccess.canEnter
  const nextDailyAt = dailySlot === 'extra'
    ? now + (extraTimeLocked
        ? msUntilExtraUnlock(challenge.dayIndex, now)
        : msUntilNextExtraChallenge(now))
    : now + msUntilNextChallenge(now)
  const scheduledDuel = challenge.duel?.scheduled
  const challengeDayIndex = challenge.dayIndex
  const scheduledTodayDuelNames = useMemo(
    () => scheduledDuelNames(scheduledDuel, challengeDayIndex, dailySlot),
    [scheduledDuel, challengeDayIndex, dailySlot],
  )
  const [loadedTodayDuelNames, setLoadedTodayDuelNames] = useState<DailyDuelNames | null>(null)
  const [failedTodayDuelNames, setFailedTodayDuelNames] = useState<{ dayIndex: number; slot: DailyChallengeSlot } | null>(null)
  // The build writes the pool-read names of the coming days into this chunk (dailyDuelNamesTable),
  // so the title has its final text, and its final number of lines, on the first render. A day the
  // table does not cover (an old bundle, an app that has not updated) has none.
  const hasDuel = challenge.duel !== undefined
  const tabledTodayDuelNames = useMemo(
    () => (hasDuel ? tabledDailyDuelNames(DAILY_DUEL_NAMES_TABLE, challenge.dayIndex, dailySlot) : null),
    [challenge.dayIndex, dailySlot, hasDuel],
  )
  // The squad pool is still the source of the names: once it lands, its answer replaces the table's.
  const todayDuelNames = useMemo(
    () => scheduledTodayDuelNames ?? (
      loadedTodayDuelNames?.dayIndex === challenge.dayIndex && loadedTodayDuelNames.slot === dailySlot
        ? loadedTodayDuelNames
        : tabledTodayDuelNames
    ),
    [challenge.dayIndex, dailySlot, loadedTodayDuelNames, scheduledTodayDuelNames, tabledTodayDuelNames],
  )
  // An unscheduled duel takes its names from the squad pool, a lazy chunk that is only requested
  // after mount. The card has the duel's shape from the first render (duel-sized title, competition
  // in the meta line), so the names land in a box that is already there. Without the table two bars
  // hold the title until then; if the pool then fails to load, the competition takes the place of
  // the names in that same box, so the card does not shrink back.
  const todayDuelNamesFailed = failedTodayDuelNames?.dayIndex === challenge.dayIndex && failedTodayDuelNames.slot === dailySlot
  const todayDuelNamesPending = hasDuel && !todayDuelNames && !todayDuelNamesFailed
  const todayDuelNamesMissing = hasDuel && !todayDuelNames && todayDuelNamesFailed
  const todayDuelIsEqualized = challenge.duel
    ? dailyDuelPlanIsEqualized(challenge.duel)
    : true
  const [yesterdayDuelResult, setYesterdayDuelResult] = useState<DailyDuelResultSummary | null>(null)
  const visibleYesterdayDuelResult = dailySlot === 'main' && yesterdayDuelResult?.dayIndex === yesterdayChallenge.dayIndex
    ? yesterdayDuelResult
    : null
  // The tally rows arrive with the leaderboard, but an unscheduled duel's names come from the squad
  // pool, a lazy chunk that can land later. Join them here, so late names never reload (and collapse)
  // the leaderboard.
  const [todayDuelRows, setTodayDuelRows] = useState<{ dayIndex: number; slot: DailyChallengeSlot; rows: DailyDuelResultRow[] } | null>(null)
  const visibleDuelScore = useMemo(
    () => todayDuelNames && todayDuelRows?.dayIndex === challenge.dayIndex && todayDuelRows.slot === dailySlot
      ? summarizeDuelScoreboard(todayDuelNames, todayDuelRows.rows)
      : null,
    [challenge.dayIndex, dailySlot, todayDuelNames, todayDuelRows],
  )
  // "N jogaram" needs the tally only, so it comes with the leaderboard and not with the late names.
  const todayDuelPlayers = useMemo(() => {
    if (todayDuelRows?.dayIndex !== challenge.dayIndex || todayDuelRows.slot !== dailySlot) return null
    const sideA = todayDuelRows.rows.find((row) => row.side === 'A')
    const sideB = todayDuelRows.rows.find((row) => row.side === 'B')
    return sideA && sideB && sideA.players + sideB.players > 0 ? sideA.players + sideB.players : null
  }, [challenge.dayIndex, dailySlot, todayDuelRows])

  // `challenge` is a new object every minute: the duel's own fields below decide when to load again.
  const loadTodayDuelNames = useEffectEvent(() => loadDailyDuelNames(challenge, dailySlot))
  const unscheduledDuel = hasDuel && !scheduledDuel
  useEffect(() => {
    let active = true
    if (!unscheduledDuel) {
      setLoadedTodayDuelNames(null)
      setFailedTodayDuelNames(null)
      return () => { active = false }
    }
    setLoadedTodayDuelNames(null)
    setFailedTodayDuelNames(null)
    const failed = { dayIndex: challengeDayIndex, slot: dailySlot }
    void loadTodayDuelNames()
      .then((names) => {
        if (!active) return
        setLoadedTodayDuelNames(names)
        if (!names) setFailedTodayDuelNames(failed)
      })
      .catch(() => {
        if (!active) return
        setLoadedTodayDuelNames(null)
        setFailedTodayDuelNames(failed)
      })
    return () => { active = false }
  }, [challengeDayIndex, challenge.duel?.pool, challenge.duel?.source, challenge.mode, dailySlot, unscheduledDuel])

  // Reuse the snapshot when available. Read missing slots through the existing Daily queries.
  useEffect(() => {
    let active = true
    const scope = leaderboardScope
    setLeaderboardExpanded(false)
    setLeaderboardPage(0)
    setLeaderboard({ scope, status: 'loading', pages: {}, ownRow: null, loadingPage: null, errorPage: null })
    setYesterdayDuelResult(null)
    setTodayDuelRows(null)
    if (!auth.cloudEnabled) {
      setLeaderboard({ scope, status: 'ready', pages: { 0: [] }, ownRow: null, loadingPage: null, errorPage: null })
      return () => { active = false }
    }

    const yesterdayNames = yesterdayChallenge.duel
      ? loadDailyDuelNames(yesterdayChallenge, 'main').catch(() => null)
      : Promise.resolve(null)
    void loadDailyHomeSnapshot(auth.userId, dailyChallengeIdentity({
      dayIndex: mainChallenge.dayIndex,
      pool: mainChallenge.group,
      dailyNumber: mainChallenge.number,
      league: mainChallenge.league,
      mode: mainChallenge.mode,
      slot: 'main',
    }).challengeDate).then(async (snapshot) => {
      if (!active) return
      setPeriodChampion(snapshot.monthChampion)
      setClubTop(snapshot.clubTop)

      const [used, yesterday, today, result] = await Promise.all([
        auth.isRegistered && !extraTimeLocked
          ? fetchDailyAttemptsUsed(leaderboardIdentity.challengeKey, auth.userId)
          : Promise.resolve(null),
        fetchDailyDuelResult(yesterdayChallenge.dayIndex),
        extraTimeLocked
          ? Promise.resolve(projectDailyHomeDuelResult(snapshot, challenge.dayIndex, dailySlot))
          : fetchDailyDuelResult(challenge.dayIndex, dailySlot),
        extraTimeLocked
          ? Promise.resolve(projectDailyHomeLeaderboard(snapshot, leaderboardIdentity))
          : fetchDailyChallengeLeaderboard(leaderboardIdentity, auth.userId),
      ])
      if (!active) return
      if (auth.isRegistered && typeof used === 'number') {
        reconcileDailyAttempts(challengeGroup, challenge.dayIndex, used, auth.userId ?? undefined, dailySlot)
      }

      void yesterdayNames.then((names) => {
        if (active && names && yesterday.ok) {
          setYesterdayDuelResult(summarizeDailyDuelResult(names, yesterday.rows))
        }
      })
      if (today.ok) setTodayDuelRows({ dayIndex: challenge.dayIndex, slot: dailySlot, rows: today.rows })

      setLeaderboard(result.ok || result.error === 'cloud-disabled'
        ? {
            scope,
            status: 'ready',
            pages: { 0: result.rows },
            ownRow: result.ownRow,
            loadingPage: null,
            errorPage: null,
          }
        : { scope, status: 'error', pages: {}, ownRow: null, loadingPage: null, errorPage: null })
    }).catch(() => {
      if (active) setLeaderboard({ scope, status: 'error', pages: {}, ownRow: null, loadingPage: null, errorPage: null })
    })
    return () => { active = false }
  }, [
    auth.cloudEnabled,
    auth.isRegistered,
    auth.userId,
    challenge.dayIndex,
    challengeGroup,
    dailySlot,
    leaderboardIdentity,
    leaderboardScope,
    extraTimeLocked,
    mainChallenge.dayIndex,
    mainChallenge.group,
    mainChallenge.league,
    mainChallenge.mode,
    mainChallenge.number,
    yesterdayChallenge,
  ])

  const loadLeaderboardPage = (pageIndex: number) => {
    if (pageIndex < 0 || leaderboard.status !== 'ready') return
    setLeaderboardExpanded(true)
    setLeaderboardPage(pageIndex)
    if (leaderboard.pages[pageIndex] || leaderboard.loadingPage === pageIndex) return

    const scope = leaderboardScope
    setLeaderboard((prev) => (
      prev.scope === scope
        ? { ...prev, loadingPage: pageIndex, errorPage: null }
        : prev
    ))
    void fetchDailyChallengeLeaderboard(leaderboardIdentity, auth.userId, {
      limit: DAILY_LEADERBOARD_PAGE_SIZE,
      offset: pageIndex * DAILY_LEADERBOARD_PAGE_SIZE,
      includeOwnRow: false,
    })
      .then((result) => {
        setLeaderboard((prev) => {
          if (prev.scope !== scope) return prev
          if (result.ok || result.error === 'cloud-disabled') {
            return {
              ...prev,
              pages: { ...prev.pages, [pageIndex]: result.rows },
              loadingPage: null,
              errorPage: null,
            }
          }
          return { ...prev, loadingPage: null, errorPage: pageIndex }
        })
      })
      .catch(() => {
        setLeaderboard((prev) => (
          prev.scope === scope ? { ...prev, loadingPage: null, errorPage: pageIndex } : prev
        ))
      })
  }
  // Every Home CTA of the membership logs its surface and opens the App-level member offer.
  // The member line also hands over the price it printed; a CTA without a price hands over nothing.
  const openMembershipUpsell = (...call: Parameters<MemberUpsell>) => {
    trackEvent('membership_cta_clicked', { surface: call[0] })
    onUpsell?.(...call)
  }
  // One-click launch: always the simple Armchair Boss role (draft a fixed XI — "signing 1/11" — and
  // watch it unfold), with the day's seed so everyone gets the same competition, setup, modifiers,
  // draft and draw. Before the modifier gate, the legacy #25 Encyclopedia/menu rule still applies.
  // Replayable and verifier-friendly: traced clients derive match RNG from the seed + draft choices.
  const playDaily = (slot: DailyChallengeSlot = dailySlot): boolean => {
    const clickNow = Date.now()
    const liveChallenge = slot === 'extra'
      ? dailyExtraChallengeFor(extraChallengeDayIndex(clickNow))
      : todaysChallenge(groupForDaily(league, mode), clickNow)
    if (!liveChallenge) {
      setNow(clickNow)
      return false
    }
    const ch = launchVisibleDailyChallenge(liveChallenge)
    // The server published a different challenge for today than this build derives. Starting would
    // burn an attempt on a run whose score cannot be ranked, so refuse before the draft rather than
    // after the season. Only a KNOWN disagreement blocks: not-yet-loaded and offline both fall
    // through, because unverified is not the same as wrong.
    const agendaSlot = slot === 'extra' ? 'extra' : 'main'
    const localAgenda = {
      dayIndex: ch.dayIndex, pool: ch.group, league: ch.league, mode: ch.mode,
    }
    const agendaConflict = dailyHomeAgendaEtag(agendaSlot, ch.dayIndex) !== null
      ? dailyHomeAgendaConflict(agendaSlot, localAgenda)
      : dailyAgendaConflict(agendaSlot, localAgenda)
    if (agendaConflict) {
      setDailyAgendaBlocked(true)
      return false
    }
    const access = dailyChallengeAccess(ch.league, ch.mode, paid, clickNow)
    if (!access.canEnter) {
      if (access.shouldUpsell) openMembershipUpsell('daily')
      return false
    }
    // A perfect run or a used-up quota closes the day for this slot.
    const attempts = dailyAttemptState(ch, slot, paid, auth.userId)
    if (attempts.done) return false
    const dailyEncyclopedia = dailyEncyclopediaForChallenge(ch, encyclopedia)
    onStart({
      league: ch.league, mode: ch.mode, formationId: ch.formationId, style: ch.style,
      teamName: effectiveTeamName, encyclopedia: dailyEncyclopedia, manager: false, stars: ch.stars,
      seed: ch.seed, daily: ch.number,
      dailyAttempt: attempts.used + 1,
      ...(slot === 'extra' ? { dailySlot: 'x' as const } : {}),
    })
    return true
  }
  // The first open asks for today's Daily (the main one) once per request.
  const handledDailyRequest = useRef<number | null>(null)
  const startRequestedDaily = useEffectEvent(() => { onDailyRequestHandled?.(playDaily('main')) })
  useEffect(() => {
    if (dailyRequest == null || handledDailyRequest.current === dailyRequest) return
    handledDailyRequest.current = dailyRequest
    startRequestedDaily()
  }, [dailyRequest])

  // Choosing a format records it for the current league.
  const pickMode = (m: Mode) => {
    setMode(m)
    setModeByLeague((prev) => ({ ...prev, [league]: m }))
  }
  // World Cup: picking Classic vs 2026 switches the underlying pool (league) and is remembered.
  const pickWcLeague = (lg: League) => {
    const next = launchVisibleLeague(lg)
    setWcVariant(next === 'wc2026' ? 'wc2026' : 'selecoes')
    setLeague(next)
    setMode('worldcup')
    setModeByLeague((prev) => ({ ...prev, [next]: 'worldcup' }))
  }
  const pickBaseLeague = (lg: 'brasileirao' | 'brasileirao2026' | 'english') => {
    const next = !BR2026_READY && lg === 'brasileirao2026' ? 'brasileirao' : lg
    if (hasNoStarsDraft(next)) setStars(false)
    if (isBrazilEraLeague(next)) setBrVariant(next)
    setLeague(next)
    const remembered = modeByLeague[next]
    const modes = modesForLeague(next).filter((m) => m !== 'season')
    setMode(remembered && remembered !== 'season' && modes.includes(remembered) ? remembered : (next === 'english' ? 'roundRobin' : 'roundRobin'))
  }
  const pickBrazilLeague = (lg: BrazilEraLeague) => pickBaseLeague(lg)
  const applySeasonDefaults = () => {
    setFormationId(SEASON_DEFAULTS.formationId)
    setStyle(SEASON_DEFAULTS.style)
    setManager(SEASON_DEFAULTS.manager)
    setStars(SEASON_DEFAULTS.stars)
  }
  const pickSeasonLeague = (lg: 'brasileirao' | 'english') => {
    applySeasonDefaults()
    setLeague(lg)
    setMode('season')
    setModeByLeague((prev) => ({ ...prev, [lg]: 'season' }))
  }
  const pickChampions = () => {
    setLeague('champions')
    setMode('champions')
    setModeByLeague((prev) => ({ ...prev, champions: 'champions' }))
  }
  const pickLibertadores = () => {
    setLeague('libertadores')
    setMode('libertadores')
    setModeByLeague((prev) => ({ ...prev, libertadores: 'libertadores' }))
  }
  // The format is always in view; the other chips open the sheet with "Mais opções" unfolded, and so
  // does the options row of the Jogar tab, from the top of the sheet.
  const openConfigAt = (focus: 'format' | 'formation' | 'role' | 'edition', moreOpen = focus !== 'format') => {
    configReturnFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    setConfigFocus(focus)
    setConfigMoreOpen(moreOpen)
    setMobileConfigOpen(true)
  }
  // `openSheet`: the cards of the site open the setup sheet at once; the chips of the app shell only
  // choose, and the sheet has its own row there.
  const chooseCompetition = (nextLeague: League, nextMode: Mode, openSheet = true) => {
    const access = competitionAccessOnClick(nextLeague, nextMode, paid)
    if (!access.canEnter) {
      if (access.shouldUpsell) openMembershipUpsell(soloCompetitionUpsellSurface(nextLeague, nextMode))
      return
    }
    if (nextMode === 'season' && (nextLeague === 'brasileirao' || nextLeague === 'english')) {
      pickSeasonLeague(nextLeague)
    } else if (nextMode === 'worldcup') {
      pickWcLeague(nextLeague)
    } else if (nextMode === 'champions') {
      pickChampions()
    } else if (nextMode === 'libertadores') {
      pickLibertadores()
    } else {
      if (hasNoStarsDraft(nextLeague)) setStars(false)
      if (isBrazilEraLeague(nextLeague)) setBrVariant(nextLeague)
      setLeague(nextLeague)
      setMode(nextMode)
      setModeByLeague((prev) => ({ ...prev, [nextLeague]: nextMode }))
    }
    if (openSheet) openConfigAt('format')
  }
  useEffect(() => {
    if (!mobileConfigOpen) return
    const frame = window.requestAnimationFrame(() => {
      const node = document.getElementById(`home-config-${configFocus}`)
      if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'start' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [configFocus, mobileConfigOpen])
  useEffect(() => {
    if (!mobileConfigOpen) return
    const sheet = configSheetRef.current
    if (!sheet) return
    const returnFocus = configReturnFocusRef.current
    const focusFrame = window.requestAnimationFrame(() => {
      sheet.querySelector<HTMLElement>('.close-paper')?.focus()
    })
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMobileConfigOpen(false)
        return
      }
      if (event.key !== 'Tab') return
      const focusable = Array.from(sheet.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
      ))
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) return
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.cancelAnimationFrame(focusFrame)
      document.removeEventListener('keydown', onKeyDown)
      if (returnFocus?.isConnected) returnFocus.focus()
    }
  }, [mobileConfigOpen])
  const selectedLeagueHasNoStars = hasNoStarsDraft(league)
  const effectiveStars = selectedLeagueHasNoStars ? false : stars

  // Persist every menu choice the moment it changes, so returning Home restores it exactly.
  useEffect(() => {
    saveMenuPrefs({
      league,
      modeByLeague: { ...modeByLeague, [league]: mode },
      formationId,
      style,
      teamName,
      encyclopedia,
      manager,
      stars: effectiveStars,
    }, auth.userId)
  }, [league, mode, modeByLeague, formationId, style, teamName, encyclopedia, manager, effectiveStars, auth.userId])

  // Reflect the chosen competition in the URL (no reload — replaceState), so a player can share or
  // bookmark a specific mode. Mirrors the landing-page ?play= deep link.
  useEffect(() => {
    if (typeof history === 'undefined') return
    const key = playKeyFor(league, mode)
    history.replaceState(null, '', key ? `${location.pathname}?play=${key}` : location.pathname)
  }, [league, mode])

  // Keep Home lightweight: squad chunks load only when a player shows intent to start.
  const isCup = isCupMode(mode)
  const preloadSelectedPool = () => { void loadPool(league, isCup, activeEngineVersion()) }
  const preloadDailyPool = () => { void loadPool(challenge.league, isCupMode(challenge.mode), dailyEngineVersion(challenge.dayIndex)) }

  const firstLeaderboardPage = leaderboard.pages[0] ?? []
  const topLeaderboardRows = firstLeaderboardPage.slice(0, DAILY_LEADERBOARD_COLLAPSED_LIMIT)
  const currentLeaderboardRows = leaderboard.pages[leaderboardPage] ?? []
  const leaderboardPageLoading = leaderboard.status === 'ready' && leaderboard.loadingPage === leaderboardPage
  const leaderboardPageError = leaderboard.status === 'ready' && leaderboard.errorPage === leaderboardPage
  const ownRowInPage = !!auth.userId && currentLeaderboardRows.some((row) => row.user_id === auth.userId)
  const ownRowOutsideView = leaderboardExpanded && leaderboard.status === 'ready' && !leaderboardPageLoading && !leaderboardPageError && leaderboard.ownRow && !ownRowInPage
    ? leaderboard.ownRow
    : null
  const leaderboardCanGoPrevious = leaderboardExpanded && leaderboardPage > 0 && !leaderboardPageLoading
  const leaderboardCanGoNext = leaderboardExpanded && !leaderboardPageLoading && !leaderboardPageError && currentLeaderboardRows.length >= DAILY_LEADERBOARD_PAGE_SIZE

  const isWC = league === 'selecoes' || league === 'wc2026'
  const showWorldCupEraPicker = BR2026_READY && isWC
  const isBrazilMenuActive = isBrazilEraLeague(league) && mode !== 'season'
  const showBrazilEraPicker = BR2026_READY && isBrazilMenuActive
  const isLib = league === 'libertadores'
  const isChampions = league === 'champions' || mode === 'champions'
  const isEuro = league === 'euro' || mode === 'euro'
  const isSeason = mode === 'season' && (league === 'brasileirao' || league === 'english')

  const fichaName = (effectiveTeamName || L('MEU ESQUADRÃO', 'MY SQUAD', 'MI ESCUADRA')).toUpperCase()
  const ficha = [
    competitionName(league, mode),
    formationId,
    styleOptions().find((option) => option.id === style)!.name,
    manager ? L('Técnico', 'Manager', 'Entrenador') : L('Cartola', 'Armchair', 'Aficionado'),
    effectiveStars ? L('Estrelas', 'Stars', 'Estrellas') : L('Completo', 'Full pool', 'Plantel completo'),
    encyclopedia ? L('Enciclopédia', 'Encyclopedia', 'Enciclopedia') : L('Clássico', 'Classic', 'Clásico'),
  ].join(' · ')

  // The "Mais opções" line names the choices it keeps, so the defaults read without opening it.
  const configMoreSummary = [
    formationLabel(FORMATIONS.find((item) => item.id === formationId)?.name ?? formationId),
    styleOptions().find((option) => option.id === style)!.name,
    ...(selectedLeagueHasNoStars ? [] : [effectiveStars ? L('Estrelas', 'Stars', 'Estrellas') : L('Completo', 'Full pool', 'Plantel completo')]),
    manager ? L('Técnico', 'Manager', 'Entrenador') : L('Cartola', 'Armchair', 'Aficionado'),
    encyclopedia ? L('Enciclopédia', 'Encyclopedia', 'Enciclopedia') : L('Clássico', 'Classic', 'Clásico'),
  ].join(' · ')

  const memberBadge = { label: L('MEMBRO', 'MEMBER', 'MIEMBRO'), tone: 'member' as const }
  const newBadge = { label: L('NOVO', 'NEW', 'NUEVO'), tone: 'new' as const }

  const rememberedBrazilHubMode = modeByLeague.brasileirao
  const brazilHubMode: Mode = brVariant === 'brasileirao2026'
    ? 'roundRobin'
    : rememberedBrazilHubMode === 'roundRobin' || rememberedBrazilHubMode === 'knockout2002'
      ? rememberedBrazilHubMode
      : 'roundRobin'

  const soloSelected = (id: SoloCompetition['id']): boolean => {
    switch (id) {
      case 'brasileirao': return isBrazilEraLeague(league) && mode !== 'season' && mode !== 'copadobrasil'
      case 'copa-do-brasil': return league === 'brasileirao' && mode === 'copadobrasil'
      case 'temporada-brasileira': return league === 'brasileirao' && mode === 'season'
      case 'libertadores': return isLib
      case 'copa-america': return league === 'copaamerica'
      case 'premier-league': return league === 'english' && mode === 'roundRobin'
      case 'bundesliga': return league === 'bundesliga'
      case 'serie-a': return league === 'seriea'
      case 'ligue-1': return league === 'ligue1'
      case 'mls': return league === 'mls'
      case 'liga-mx': return league === 'ligamx'
      case 'argentina': return league === 'argentina'
      case 'fa-cup': return league === 'english' && mode === 'facup'
      case 'champions-league': return isChampions
      case 'eurocopa': return isEuro
      case 'temporada-inglesa': return league === 'english' && mode === 'season'
      case 'copa-do-mundo': return isWC
      case 'mundial-de-clubes': return league === 'clubworldcup'
      case 'sul-americana': return league === 'sudamericana'
    }
  }
  // The Brasileirão and World Cup cards reopen the era and format the player chose last.
  const soloSelect = (entry: SoloCompetition, openSheet = true) => {
    if (entry.id === 'brasileirao') chooseCompetition(brVariant, brazilHubMode, openSheet)
    else if (entry.id === 'copa-do-mundo') chooseCompetition(wcVariant, 'worldcup', openSheet)
    else chooseCompetition(entry.league, entry.mode, openSheet)
  }
  // A member-only card stays visible and clickable for a free player: the ★ badge marks the lock
  // and the click opens the member offer (chooseCompetition). A member sees no lock.
  const soloCards: HomeCompetitionCard[] = soloCompetitions().map((entry) => {
    const access = competitionAccess(entry.league, entry.mode, paid, now)
    return {
      id: entry.id,
      name: entry.name,
      description: entry.description,
      badges: [...(access.shouldUpsell ? [memberBadge] : []), ...(entry.isNew ? [newBadge] : [])],
      selected: soloSelected(entry.id),
      disabled: access.disabled,
      onSelect: () => soloSelect(entry),
    }
  })
  const selectedCompetitionCard = soloCards.find((card) => card.selected)
  const configSheetCompetitionName = selectedCompetitionCard?.id === 'brasileirao' && isBrazilEraLeague(league)
    ? brasileiraoEraName(league)
    : selectedCompetitionCard?.name ?? competitionName(league, mode)

  const campaignChipLabels: Record<CampaignChip['id'], string> = {
    format: competitionName(league, mode),
    formation: formationLabel(FORMATIONS.find((item) => item.id === formationId)?.name ?? formationId),
    role: manager ? L('Técnico', 'Manager', 'Entrenador') : L('Cartola', 'Armchair boss', 'Aficionado'),
    edition: encyclopedia ? L('Enciclopédia', 'Encyclopedia', 'Enciclopedia') : L('Clássico', 'Classic', 'Clásico'),
  }
  const campaignChips: CampaignChip[] = [
    { id: 'format', label: campaignChipLabels.format, onClick: () => openConfigAt('format') },
    { id: 'formation', label: campaignChipLabels.formation, onClick: () => openConfigAt('formation') },
    { id: 'role', label: campaignChipLabels.role, onClick: () => openConfigAt('role') },
    { id: 'edition', label: campaignChipLabels.edition, onClick: () => openConfigAt('edition') },
  ]

  const startCurrentGame = () => {
    const access = competitionAccessOnClick(league, mode, paid)
    if (!access.canEnter) {
      if (access.shouldUpsell) openMembershipUpsell(soloCompetitionUpsellSurface(league, mode))
      return
    }
    onStart({ league, mode, formationId, style, teamName: effectiveTeamName, encyclopedia, manager, stars: effectiveStars })
  }

  const openRemoveAds = () => openMembershipUpsell('ad_slot')

  // The practice run of the Patrono. The row is the same for everybody, so nothing moves when the
  // account resolves; what it opens depends on the tier (FreeDraftEntry).
  const [freeDraftOpen, setFreeDraftOpen] = useState(false)

  // The other Daily slot rides in the strip at the foot of the card: a direct "Jogar →" for the
  // extra (or the main one, while the extra is on view). The tabs still switch the whole card.
  const otherSlot: DailyChallengeSlot = dailySlot === 'main' ? 'extra' : 'main'
  const otherChallenge = !showExtraTab
    ? null
    : otherSlot === 'extra'
      ? (extraChallenge ? launchVisibleDailyChallenge(extraChallenge) : null)
      : mainChallenge
  const otherTimeLocked = otherSlot === 'extra' && activeExtraChallenge === null
  const otherAttempts = otherChallenge ? dailyAttemptState(otherChallenge, otherSlot, paid, auth.userId) : null
  const otherAccess = otherChallenge ? dailyChallengeAccess(otherChallenge.league, otherChallenge.mode, paid, now) : null
  const otherDuelNames = otherChallenge ? scheduledDailyDuelNames(otherChallenge, otherSlot) : null
  // The leader comes from the Home snapshot that the card already loaded: no new request.
  const homeSnapshot = dailyHomeSnapshot(auth.userId, dailyChallengeDateIso(mainChallenge.dayIndex))
  const otherLeader = otherChallenge && homeSnapshot && !otherTimeLocked
    ? projectDailyHomeLeaderboard(homeSnapshot, dailyChallengeIdentity({
        dayIndex: otherChallenge.dayIndex,
        pool: otherChallenge.group,
        dailyNumber: otherChallenge.number,
        league: otherChallenge.league,
        mode: otherChallenge.mode,
        slot: otherSlot,
      })).rows[0] ?? null
    : null
  const ownDailyRow = leaderboard.scope === leaderboardScope ? leaderboard.ownRow : null
  const dailySlotName = (slot: DailyChallengeSlot) => (slot === 'extra'
    ? L('Desafio extra', 'Extra challenge', 'Desafío extra')
    : L('Desafio do dia', 'Daily challenge', 'Desafío del día'))
  const dailyKickerName = (slot: DailyChallengeSlot) => dailySlotName(slot).toUpperCase()

  // Why the Daily refused to start: the published agenda is not the one of this build.
  const dailyAgendaBlockedText = isNativeApp()
    ? L(
        'O desafio de hoje mudou. Baixando a atualização — tente de novo em instantes.',
        "Today's challenge changed. Downloading the update — try again in a moment.",
        'El desafío de hoy cambió. Descargando la actualización — inténtalo de nuevo en un momento.',
      )
    : L(
        'O desafio de hoje mudou. Recarregue a página para jogar a versão certa.',
        "Today's challenge changed. Reload the page to play the right one.",
        'El desafío de hoy cambió. Recarga la página para jugar la versión correcta.',
      )

  // The setup of the challenge on view: the meta line of the Daily card.
  const dailySetupLine = (
    <>
      {hasDuel && <>{competitionName(challenge.league, challenge.mode)} · </>}
      {L('Cartola', 'Armchair boss', 'Aficionado')} · {formationLabel(FORMATIONS.find((item) => item.id === challenge.formationId)?.name ?? challenge.formationId)} · {styleOptions().find((option) => option.id === challenge.style)?.name}
      {challenge.mode === 'season' && <> · {L(
        '38 rodadas + copas',
        '38 rounds + cups',
        '38 jornadas + copas',
      )}</>}
      {challenge.stars && <> · ⭐ {L('Estrelas', 'Stars', 'Estrellas')}</>}
      {challenge.encyclopedia !== null && <> · {challenge.encyclopedia
        ? <>📖 {L('Enciclopédia', 'Encyclopedia', 'Enciclopedia')}</>
        : L('Clássico', 'Classic', 'Clásico')}</>}
      {dailyAccess.shouldUpsell && <> · ★ {L('só pra membros', 'members only', 'solo para miembros')}</>}
    </>
  )

  // The Daily's top 3, full ranking and details: the content of its accordion on the site, and of
  // the row under the hero card in the app shell of a phone.
  const dailyMoreContent = (
      <div className="h1a-daily-more-content">
        <div className="daily-leaderboard h1a-daily-board" aria-live="polite">
          <div className="daily-leaderboard-head">
            <h2>{dailySlot === 'extra'
              ? L('TOP 3 DO EXTRA', 'EXTRA TOP 3', 'TOP 3 DEL EXTRA')
              : L('TOP 3 DE HOJE', "TODAY'S TOP 3", 'TOP 3 DE HOY')}</h2>
            {todayDuelPlayers !== null && (
              <span className="h1a-daily-played">
                {L(
                  `${fmtNum(todayDuelPlayers)} jogaram`,
                  `${fmtNum(todayDuelPlayers)} played`,
                  `${fmtNum(todayDuelPlayers)} jugaron`,
                )}
              </span>
            )}
            <RankingExplainer />
            {/* In the two-column Home the button has a row of its own (Home.css), so the head keeps
                its height whatever else is in it ("N jogaram" arrives with the duel tally). While
                the leaderboard loads the button takes its room, out of sight and out of reach. */}
            {leaderboard.status !== 'error' && !leaderboardExpanded && (
              <span className="h1a-daily-expand-row">
                <button
                  type="button"
                  className={`daily-ranking-action daily-ranking-expand ${leaderboard.status === 'loading' ? 'is-pending' : ''}`}
                  aria-expanded="false"
                  aria-hidden={leaderboard.status === 'loading' || undefined}
                  disabled={leaderboard.status === 'loading'}
                  onClick={() => { setLeaderboardExpanded(true); setLeaderboardPage(0) }}
                >
                  {L('ver ranking completo', 'view full leaderboard', 'ver ranking completo')} →
                </button>
              </span>
            )}
          </div>

          {leaderboard.status === 'loading' && (
            <p className="h1a-sr">{L('Carregando ranking...', 'Loading leaderboard...', 'Cargando ranking...')}</p>
          )}
          {leaderboard.status === 'error' ? (
            <p className="daily-ranking-note">{L('Ranking indisponível agora.', 'Leaderboard unavailable right now.', 'Ranking no disponible ahora.')}</p>
          ) : (
            // Loading draws the three empty rows of a leaderboard without results, so the card
            // has its final height before the rows arrive. Those placeholders are for the
            // eye only: a screen reader gets the "loading" line above, not "#1 — —" three times.
            <ol className="daily-ranking-list daily-ranking-top-list" aria-busy={leaderboard.status === 'loading'}>
              {Array.from({ length: DAILY_LEADERBOARD_COLLAPSED_LIMIT }, (_, index) => {
                const row = topLeaderboardRows[index]
                return row ? (
                  <DailyTopEntry key={row.user_id} row={row} rank={index + 1} duelNames={todayDuelNames} />
                ) : (
                  <li
                    key={`empty-${index + 1}`}
                    className="daily-ranking-row daily-ranking-top-row is-empty"
                    aria-hidden={leaderboard.status === 'loading' || undefined}
                  >
                    <span className="daily-ranking-pos">#{index + 1}</span>
                    <span className="daily-ranking-name">—</span>
                    <span className="daily-ranking-score">—</span>
                  </li>
                )
              })}
            </ol>
          )}
        </div>

    <div ref={leaderboardRef} className="h1a-daily-full-ranking">
          {leaderboardExpanded && (
            <div className="daily-ranking-expander">
              <div className="daily-ranking-expander-head">
                <strong>{L('RANKING COMPLETO', 'FULL LEADERBOARD', 'RANKING COMPLETO')}</strong>
                <span>{L(`${DAILY_LEADERBOARD_PAGE_SIZE} por página`, `${DAILY_LEADERBOARD_PAGE_SIZE} per page`, `${DAILY_LEADERBOARD_PAGE_SIZE} por página`)}</span>
              </div>

              {leaderboardPageLoading ? (
                <p className="daily-ranking-note">{L('Carregando ranking...', 'Loading leaderboard...', 'Cargando ranking...')}</p>
              ) : leaderboardPageError ? (
                <p className="daily-ranking-note">{L('Ranking indisponível agora.', 'Leaderboard unavailable right now.', 'Ranking no disponible ahora.')}</p>
              ) : currentLeaderboardRows.length > 0 ? (
                <ol className="daily-ranking-list">
                  {currentLeaderboardRows.map((row, index) => (
                    <DailyLeaderboardEntry
                      key={row.user_id}
                      duelNames={todayDuelNames}
                      row={row}
                      rank={leaderboardPage * DAILY_LEADERBOARD_PAGE_SIZE + index + 1}
                      isCurrentUser={row.user_id === auth.userId}
                    />
                  ))}
                </ol>
              ) : (
                <p className="daily-ranking-note">{L('Ninguém entrou no ranking ainda.', 'No one is ranked yet.', 'Nadie entró al ranking todavía.')}</p>
              )}

              {ownRowOutsideView && (
                <div className="daily-ranking-own">
                  <span>{L('Sua melhor campanha', 'Your best run', 'Tu mejor campaña')}</span>
                  <DailyLeaderboardEntry row={ownRowOutsideView} rank={null} isCurrentUser duelNames={todayDuelNames} />
                </div>
              )}

              {auth.cloudEnabled && !auth.isRegistered && (
                <button
                  type="button"
                  className="link-btn daily-ranking-signin"
                  onClick={() => { auth.wakeAuth(); onSignIn?.() }}
                >
                  {L(
                    'Entre para aparecer no ranking depois da sua campanha.',
                    'Sign in to appear in the leaderboard after your run.',
                    'Entra para aparecer en el ranking después de tu campaña.',
                  )}
                </button>
              )}

              <div className="daily-ranking-controls">
                <button
                  type="button"
                  className="daily-ranking-action"
                  onClick={() => loadLeaderboardPage(leaderboardPage - 1)}
                  disabled={!leaderboardCanGoPrevious}
                >
                  {L('← anterior', '← previous', '← anterior')}
                </button>
                <span className="daily-ranking-page">
                  {L(`página ${leaderboardPage + 1}`, `page ${leaderboardPage + 1}`, `página ${leaderboardPage + 1}`)}
                </span>
                <button
                  type="button"
                  className="daily-ranking-action"
                  onClick={() => loadLeaderboardPage(leaderboardPage + 1)}
                  disabled={!leaderboardCanGoNext}
                >
                  {L('próxima →', 'next →', 'siguiente →')}
                </button>
                {onRanking && (
                  <button type="button" className="daily-ranking-action daily-overall-link" onClick={onRanking}>
                    {L('ranking geral →', 'overall ranking →', 'ranking general →')}
                  </button>
                )}
                <button
                  type="button"
                  className="daily-ranking-action daily-ranking-collapse"
                  onClick={() => { setLeaderboardExpanded(false); setLeaderboardPage(0) }}
                >
                  {L('fechar ranking', 'close leaderboard', 'cerrar ranking')}
                </button>
              </div>
            </div>
          )}
    </div>

        {/* The duel and club extras load late: they stay folded, so they never stretch the card. */}
        <details className="h1a-daily-details">
          <summary>{L('Detalhes e placares do desafio', 'Challenge details and scores', 'Detalles y marcadores del desafío')}</summary>
          <div className="h1a-daily-details-content">
              {todayDuelNames && (
                <p className="home-daily-duel-explainer">
                  {todayDuelIsEqualized
                    ? L(
                        'escolha seu lado no draft — os dois entram com o mesmo overall',
                        'pick your side in the draft — both enter with the same overall',
                        'elige tu lado en el sorteo — ambos entran con el mismo overall',
                      )
                    : L(
                        'escolha seu lado no draft — cada um entra com o overall dele',
                        'pick your side in the draft — each enters with his own overall',
                        'elige tu lado en el sorteo — cada uno entra con su propio overall',
                      )}
                </p>
              )}

              {visibleYesterdayDuelResult && (
                <p className="daily-meta home-daily-duel-result">
                  {L(
                    `ontem: ${visibleYesterdayDuelResult.A} ${visibleYesterdayDuelResult.shareA}% × ${visibleYesterdayDuelResult.shareB}% ${visibleYesterdayDuelResult.B} · melhor: ${visibleYesterdayDuelResult.bestName} ${visibleYesterdayDuelResult.bestPoints} pts`,
                    `yesterday: ${visibleYesterdayDuelResult.A} ${visibleYesterdayDuelResult.shareA}% × ${visibleYesterdayDuelResult.shareB}% ${visibleYesterdayDuelResult.B} · best: ${visibleYesterdayDuelResult.bestName} ${visibleYesterdayDuelResult.bestPoints} pts`,
                    `ayer: ${visibleYesterdayDuelResult.A} ${visibleYesterdayDuelResult.shareA}% × ${visibleYesterdayDuelResult.shareB}% ${visibleYesterdayDuelResult.B} · mejor: ${visibleYesterdayDuelResult.bestName} ${visibleYesterdayDuelResult.bestPoints} pts`,
                  )}
                </p>
              )}

                {dailySlot === 'main' && periodChampion && (
                  <p className="daily-champion-note">
                    🎉 {L(
                      `Parabéns ${periodChampion.display_name} pela vitória em ${dailyChampionMonthName(periodChampion.monthStart)}!`,
                      `Congratulations ${periodChampion.display_name} on winning ${dailyChampionMonthName(periodChampion.monthStart)}!`,
                      `¡Felicitaciones ${periodChampion.display_name} por la victoria en ${dailyChampionMonthName(periodChampion.monthStart)}!`,
                    )}
                  </p>
                )}

              {visibleDuelScore && (
                <div className="daily-duel-board" aria-label={L('Placar do duelo', 'Duel scoreboard', 'Marcador del duelo')}>
                  <span className="daily-duel-board-title">{L('⚔️ PLACAR DO DUELO', '⚔️ DUEL SCOREBOARD', '⚔️ MARCADOR DEL DUELO')}</span>
                  {(['A', 'B'] as const).map((side) => {
                    const s = visibleDuelScore[side]
                    return (
                      <div key={side} className={`daily-duel-board-row is-${side === 'A' ? 'a' : 'b'} ${visibleDuelScore.leader === side ? 'is-leader' : ''}`}>
                        <span className="daily-duel-board-name">{visibleDuelScore.leader === side ? '👑 ' : ''}{s.name}</span>
                        <span className="daily-duel-board-stat">
                          <strong>{s.avgPoints}</strong> {L('pts méd', 'avg pts', 'pts méd')} · {s.winPct}% {L('vitórias', 'wins', 'victorias')} · {s.players} {L('jogadores', 'players', 'jugadores')}
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}

              {dailySlot === 'main' && clubTop.length > 0 && (
                <div className="daily-club-top">
                  <h3 className="daily-club-top-title">
                    🛡️ {L('TOP 3 TIMES DE HOJE', "TODAY'S TOP 3 CLUBS", 'TOP 3 EQUIPOS DE HOY')}
                  </h3>
                  <ol className="daily-ranking-list daily-ranking-top-list daily-club-top-list">
                    {clubTop.slice(0, DAILY_LEADERBOARD_COLLAPSED_LIMIT).map((club) => (
                      <li key={club.club_id} className="daily-ranking-row daily-ranking-top-row daily-club-top-row">
                        <span className="daily-ranking-pos">#{club.rank}</span>
                        <span className="daily-ranking-name">{dailyClubLabel(club.club_id)}</span>
                        <span className="daily-ranking-score">
                          — <strong>{fmtNum(club.total_points)}</strong> {L('pts', 'pts', 'pts')} · {L(
                            `${fmtNum(club.players)} ${club.players === 1 ? 'torcedor' : 'torcedores'}`,
                            `${fmtNum(club.players)} ${club.players === 1 ? 'fan' : 'fans'}`,
                            `${fmtNum(club.players)} ${club.players === 1 ? 'hincha' : 'hinchas'}`,
                          )}
                        </span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

          </div>
        </details>
      </div>
  )

  // What the hero card of the app shell reads from the leaderboard of the challenge on view.
  const jogarBoard = leaderboard.scope === leaderboardScope ? leaderboard.status : 'loading'
  const jogarLeader = jogarBoard === 'ready' ? topLeaderboardRows[0] ?? null : null

  return (
    // In the app shell the page is the Jogar tab (HomeJogar); the setup sheet is the same.
    <div className={`home-screen home-dashboard-screen home-1a ${shellJogar ? 'app-page jogar-page ' : ''}${mobileConfigOpen ? 'mobile-config-open' : ''}`}>
      {shellJogar ? (
        <HomeJogar
          userId={auth.userId}
          playerName={auth.displayName}
          daily={{
            kicker: `${dailySlotName(dailySlot)} #${challenge.number}`,
            timerLabel: extraTimeLocked ? L('libera em', 'unlocks in', 'se abre en') : L('novo em', 'new in', 'nuevo en'),
            countdown: <LiveDailyCountdown targetMs={nextDailyAt} onElapsed={() => setNow(Date.now())} />,
            duel: todayDuelNames ? { a: todayDuelNames.A, b: todayDuelNames.B } : null,
            competition: competitionName(challenge.league, challenge.mode),
            namesPending: todayDuelNamesPending,
            board: jogarBoard,
            played: todayDuelPlayers,
            leader: jogarLeader ? { name: jogarLeader.display_name, points: jogarLeader.points } : null,
            top: jogarBoard === 'ready' ? topLeaderboardRows.map((row) => ({ name: row.display_name, points: row.points })) : [],
            streak: jogarStreak(loadDailyStreak(auth.userId), mainChallenge.dayIndex, now),
            state: extraTimeLocked ? 'time' : dailyLocked ? (dailyAccess.shouldUpsell ? 'member' : 'soon') : dailyDone ? 'done' : 'play',
            extra: dailySlot === 'extra',
            perfect: dailyPerfect,
            attemptsUsed: dailyAttempts,
            attemptsLine: dailyAttemptsLine(dailySlot, paid, dailyAttemptInfo),
            ownPoints: ownDailyRow ? ownDailyRow.points : null,
            retryOffer: memberCalls && !paid && !dailyPerfect,
            agendaBlocked: dailyAgendaBlocked ? dailyAgendaBlockedText : null,
            setup: dailySetupLine,
            more: dailyMoreContent,
          }}
          onDailyPlay={() => playDaily()}
          onDailyPreload={preloadDailyPool}
          onDailyUnlock={memberCalls ? () => openMembershipUpsell('daily') : undefined}
          onDailyRetryOffer={() => openMembershipUpsell('daily_retry_home')}
          onRanking={onDailyRanking ?? onRanking}
          otherDaily={otherChallenge && otherAttempts && otherAccess ? {
            title: `${dailySlotName(otherSlot)} #${otherChallenge.number}`,
            detail: [
              otherDuelNames ? `${otherDuelNames.A} × ${otherDuelNames.B}` : competitionName(otherChallenge.league, otherChallenge.mode),
              ...(otherLeader ? [`${L('líder', 'leader', 'líder')} ${otherLeader.display_name} ${otherLeader.points} pts`] : []),
            ].join(' · '),
            state: otherTimeLocked ? 'time' : !otherAccess.canEnter ? (otherAccess.shouldUpsell ? 'member' : 'soon') : otherAttempts.done ? 'done' : 'open',
          } : null}
          onOtherDaily={() => selectDailyChallengeSlot(otherSlot)}
          onDailyArchive={onDailyArchive}
          onMultiplayer={(code) => onMultiplayer?.(code)}
          onQuickPlay={onQuickPlay}
          save={save ? { competition: competitionName(save.league, save.mode), teamName: save.teamName, detail: save.detail } : null}
          onContinue={onContinue}
          competitions={soloCompetitions().map((entry) => {
            const card = soloCards.find((item) => item.id === entry.id)
            return {
              id: entry.id,
              name: entry.name,
              description: entry.description,
              member: (card?.badges ?? []).some((badge) => badge.tone === 'member'),
              isNew: entry.isNew,
              selected: !!card?.selected,
            }
          })}
          onPickCompetition={(id) => {
            const entry = soloCompetitions().find((item) => item.id === id)
            if (entry) soloSelect(entry, false)
          }}
          campaign={{
            format: campaignChipLabels.format,
            options: [campaignChipLabels.formation, campaignChipLabels.role, campaignChipLabels.edition].join(' · '),
          }}
          onCampaignOptions={() => openConfigAt('format', true)}
          onCampaignPreload={preloadSelectedPool}
          onCampaignStart={startCurrentGame}
          onFreeDraft={() => setFreeDraftOpen(true)}
          edition={shellRail ? (
            <>
              <span>{editionDate(now)} · {L(`edição nº ${mainChallenge.number}`, `edition no. ${mainChallenge.number}`, `edición n.º ${mainChallenge.number}`)}</span>
              <span>{collectionLine()}</span>
            </>
          ) : undefined}
          // Beside the rail (desktop rework, D3): the band in the first screen and the half page at
          // the right of "Nova campanha", the sizes of the mount (homeAdLayoutAtMount).
          band={shellRail && showAds ? <HomeAd placement={adPlacements.band} onRemoveAds={openRemoveAds} /> : undefined}
          aside={shellRail && showAds && adPlacements.rail ? <HomeAd placement="rail" onRemoveAds={openRemoveAds} /> : undefined}
          >
          {shellRail ? (
            <>
              {/* The third unit of the page: the band again, at its end. */}
              {showAds && adPlacements.lower && <HomeAd placement={adPlacements.lower} className="is-end" onRemoveAds={openRemoveAds} />}
              <HomeFooter nativeExperience={false} />
              {paid && <div className="h1a-member-lifetime is-member"><LifetimePromoNotice /></div>}
            </>
          ) : (
            <>
              {/* The site keeps its folded row of guides and game modes, which search engines read. */}
              {!nativeExperience && <HomeFooter nativeExperience={false} />}
              {paid && <div className="h1a-member-lifetime is-member"><LifetimePromoNotice /></div>}
              {/* One ad slot, at the end of the tab (the phone shell has no member band and no second unit):
                  the rectangle of a phone, whatever the width of the screen was when the Home mounted. */}
              {showAds && <HomeAd placement="rectangleLower" onRemoveAds={openRemoveAds} />}
            </>
          )}
        </HomeJogar>
      ) : (
      <main className="h1a-page">
        <p className="h1a-edition">
          <span>{editionDate(now)}</span>
          <span>{L(`Edição nº ${mainChallenge.number}`, `Edition no. ${mainChallenge.number}`, `Edición n.º ${mainChallenge.number}`)}</span>
          <span>{collectionLine()}</span>
        </p>

        {/* The three ways to play, right under the header and above the first ad (owner, 17/11): the
            Daily, the last solo setup and the Multiplayer, each with its button in the first fold of
            a phone. The Daily's top 3, full ranking and scoring rules wait in its accordion. */}
        <section className="h1a-play" aria-labelledby="home-play-title">
          <header className="h1a-play-head">
            <h2 id="home-play-title" className="h1a-play-title">{L('Jogar', 'Play', 'Jugar')}</h2>
            {save && (
              <button type="button" className="home-continue h1a-continue" onClick={onContinue} title={save.detail}>
                {L('Continuar:', 'Continue:', 'Continuar:')} <b>{save.teamName} · {save.detail}</b> <span aria-hidden="true">→</span>
              </button>
            )}
          </header>
          <div className="h1a-play-grid">
          <section
            id="home-daily"
            tabIndex={-1}
            className={`home-daily-card h1a-daily h1a-anchor ${dailyDone ? 'is-done' : ''} ${dailyLocked ? 'is-locked' : ''}`}
            aria-labelledby="home-daily-title"
          >
            <div className="h1a-daily-main">
              <div className="home-daily-strip h1a-daily-top">
                <p className="h1a-daily-kicker">
                  <span className="daily-badge">{dailyKickerName(dailySlot)} #{challenge.number}</span>
                  {showExtraTab && (
                    <span className="home-daily-tabs h1a-daily-tabs" role="tablist" aria-label={L('Desafios diários', 'Daily challenges', 'Desafíos diarios')}>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={dailySlot === 'main'}
                        className={dailySlot === 'main' ? 'is-active' : ''}
                        onClick={() => selectDailyChallengeSlot('main')}
                      >
                        {L('Principal', 'Main', 'Principal')}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={dailySlot === 'extra'}
                        className={dailySlot === 'extra' ? 'is-active' : ''}
                        onClick={() => selectDailyChallengeSlot('extra')}
                      >
                        {activeExtraChallenge === null ? '🔒 ' : ''}{L('Extra · 12h', 'Extra · 12:00', 'Extra · 12h')}
                      </button>
                    </span>
                  )}
                </p>
                <span className="daily-timer" title={dailySlot === 'extra'
                  ? L('Troca todos os dias às 15h UTC (12h de Brasília).', 'Changes every day at 15:00 UTC (12:00 Brasília).', 'Cambia todos los días a las 15 UTC (12 de Brasilia).')
                  : L('Troca todos os dias às 3h UTC.', 'Changes every day at 3am UTC.', 'Cambia todos los días a las 3 UTC.')}>
                  {extraTimeLocked
                    ? L('libera em', 'unlocks in', 'se abre en')
                    : L('novo em', 'new in', 'nuevo en')}{' '}
                  <b><LiveDailyCountdown targetMs={nextDailyAt} onElapsed={() => setNow(Date.now())} /></b>
                </span>
              </div>

              <h1 id="home-daily-title" className={`daily-comp ${hasDuel ? 'is-duel' : ''} ${todayDuelNamesPending ? 'is-pending' : todayDuelNamesMissing ? 'is-unnamed' : ''}`}>
                {todayDuelNames
                  ? `${todayDuelNames.A} × ${todayDuelNames.B}`
                  : hasDuel
                    ? (
                        <>
                          {/* Read out while the names are pending; shown when they will not come. */}
                          <span className={todayDuelNamesPending ? 'h1a-sr' : undefined}>{competitionName(challenge.league, challenge.mode)}</span>
                          <span className="daily-duel-pending" aria-hidden="true"><i /> × <i /></span>
                        </>
                      )
                    : competitionName(challenge.league, challenge.mode)}
              </h1>
              <p className="h1a-daily-shared">
                {L('Mesmo sorteio pra todo mundo.', 'Same draw for everyone.', 'El mismo sorteo para todos.')}
                {/* The way into the archive of past Dailies, for every tier: the screen holds the
                    Patrono lock. It sits in this line, so the card keeps its height. */}
                {onDailyArchive && (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="link-btn h1a-daily-archive"
                      onClick={onDailyArchive}
                      aria-label={L('Arquivo de Desafios: os Desafios antigos', 'Challenge archive: the past Challenges', 'Archivo de Desafíos: los Desafíos anteriores')}
                    >
                      {L('Antigos', 'Past ones', 'Anteriores')} <span aria-hidden="true">→</span>
                    </button>
                  </>
                )}
              </p>
              <p className={`daily-meta ${hasDuel ? 'has-duel' : ''}`}>
                {dailySetupLine}
              </p>

              <div className="home-daily-actions h1a-daily-actions">
                {extraTimeLocked ? (
                  <span className="daily-done">🔒 {L(
                    'LIBERA ÀS 12H DE BRASÍLIA',
                    'UNLOCKS AT 12:00 BRASÍLIA',
                    'SE ABRE A LAS 12H DE BRASILIA',
                  )}</span>
                ) : dailyLocked ? (
                  dailyAccess.shouldUpsell ? (
                    memberCalls ? (
                      <button className="btn daily-play h1a-daily-unlock" type="button" onClick={() => openMembershipUpsell('daily')}>
                        ★ {L('LIBERAR DESAFIO →', 'UNLOCK CHALLENGE →', 'LIBERAR DESAFÍO →')}
                      </button>
                    ) : (
                      <span className="daily-done">★ {L('SÓ PRA MEMBROS', 'MEMBERS ONLY', 'SOLO PARA MIEMBROS')}</span>
                    )
                  ) : (
                    <span className="daily-done">{L('EM BREVE', 'COMING SOON', 'PRÓXIMAMENTE')}</span>
                  )
                ) : dailyDone ? (
                  memberCalls && !paid && !dailyPerfect ? (
                    // A free player who used the attempt meets the second-attempt offer here.
                    <div className="h1a-daily-retry">
                      <div className="h1a-daily-retry-copy">
                        <span className="daily-done">✓ {dailySlot === 'extra'
                          ? L('extra feito — volta às 12h', 'extra done — come back at 12:00', 'extra hecho — vuelve a las 12h')
                          : L('feito hoje — volta amanhã', 'done today — come back tomorrow', 'hecho hoy — vuelve mañana')}</span>
                        <p className="h1a-daily-retry-title">
                          {ownDailyRow
                            ? L(
                                `Você fez ${dailyRecordText(ownDailyRow)}. Dá pra fazer melhor.`,
                                `You made ${dailyRecordText(ownDailyRow)}. You can do better.`,
                                `Hiciste ${dailyRecordText(ownDailyRow)}. Puedes hacerlo mejor.`,
                              )
                            : L('Dá pra fazer melhor.', 'You can do better.', 'Puedes hacerlo mejor.')}
                        </p>
                        <p className="h1a-daily-retry-sub">
                          {dailyRetryCallCopy()}
                        </p>
                      </div>
                      <button type="button" className="h1a-daily-retry-cta" onClick={() => openMembershipUpsell('daily_retry_home')}>
                        <span aria-hidden="true">★ </span>{L('2ª tentativa', '2nd attempt', '2º intento')}
                      </button>
                    </div>
                  ) : (
                    <span className="daily-done">✓ {dailyPerfect
                      ? dailySlot === 'extra'
                        ? L('extra perfeito — volta às 12h', 'perfect extra — come back at 12:00', 'extra perfecto — vuelve a las 12h')
                        : L('perfeito hoje — volta amanhã', 'perfect today — come back tomorrow', 'perfecto hoy — vuelve mañana')
                      : dailySlot === 'extra'
                        ? L('extra feito — volta às 12h', 'extra done — come back at 12:00', 'extra hecho — vuelve a las 12h')
                        : L('feito hoje — volta amanhã', 'done today — come back tomorrow', 'hecho hoy — vuelve mañana')}</span>
                  )
                ) : (
                  <>
                    <button
                      className="btn green daily-play h1a-daily-play"
                      type="button"
                      onPointerEnter={preloadDailyPool}
                      onFocus={preloadDailyPool}
                      onClick={() => playDaily()}
                    >
                      {dailyAttempts > 0
                        ? L('JOGAR DE NOVO →', 'PLAY AGAIN →', 'JUGAR DE NUEVO →')
                        : L('JOGAR O DESAFIO →', 'PLAY THE CHALLENGE →', 'JUGAR EL DESAFÍO →')}
                    </button>
                    <span className="h1a-daily-attempts">{dailyAttemptsLine(dailySlot, paid, dailyAttemptInfo)}</span>
                  </>
                )}
              </div>

              {dailyLocked && !extraTimeLocked && dailyAccess.shouldUpsell && (
                <p className="daily-explain">
                  {L(
                    'Temporadas completas são exclusivas pra membros.',
                    'Complete seasons are exclusive to members.',
                    'Las temporadas completas son exclusivas para miembros.',
                  )}
                </p>
              )}

              {dailyAgendaBlocked && (
                <p className="daily-explain" role="alert">
                  {dailyAgendaBlockedText}
                </p>
              )}

              <details className="h1a-daily-more" open={dailyMoreOpenAtMount}>
                <summary>{L('Top 3, ranking e como funciona', 'Top 3, leaderboard and how it works', 'Top 3, ranking y cómo funciona')}</summary>
                {dailyMoreContent}
              </details>
            </div>

            {otherChallenge && otherAttempts && otherAccess && (
              <div className="h1a-daily-other">
                <button
                  type="button"
                  className="h1a-daily-other-info"
                  onClick={() => selectDailyChallengeSlot(otherSlot)}
                  aria-label={otherSlot === 'extra'
                    ? L('Ver o desafio extra', 'View the extra challenge', 'Ver el desafío extra')
                    : L('Ver o desafio principal', 'View the main challenge', 'Ver el desafío principal')}
                >
                  <span className="h1a-daily-other-kicker">{dailyKickerName(otherSlot)} #{otherChallenge.number}</span>
                  <span className="h1a-daily-other-title">
                    {otherDuelNames ? `${otherDuelNames.A} × ${otherDuelNames.B}` : competitionName(otherChallenge.league, otherChallenge.mode)}
                    <span className="h1a-daily-other-meta">
                      {' · '}
                      {otherDuelNames && <>{competitionName(otherChallenge.league, otherChallenge.mode)} · </>}
                      {formationLabel(FORMATIONS.find((item) => item.id === otherChallenge.formationId)?.name ?? otherChallenge.formationId)}
                      {otherLeader && <> · {L('líder', 'leader', 'líder')} {otherLeader.display_name} {otherLeader.points} pts</>}
                    </span>
                  </span>
                </button>
                {otherTimeLocked ? (
                  <span className="h1a-daily-other-status">🔒 {L('12h', '12:00', '12h')}</span>
                ) : !otherAccess.canEnter ? (
                  otherAccess.shouldUpsell ? (
                    memberCalls ? (
                      <button
                        type="button"
                        className="h1a-daily-other-play is-member"
                        onClick={() => openMembershipUpsell('daily')}
                        aria-label={L('Liberar o desafio com Membro', 'Unlock the challenge with Member', 'Liberar el desafío con Miembro')}
                      >
                        ★ <span className="h1a-daily-other-long">{L('Liberar', 'Unlock', 'Liberar')} </span>→
                      </button>
                    ) : (
                      <span className="h1a-daily-other-status">★ {L('membros', 'members', 'miembros')}</span>
                    )
                  ) : (
                    <span className="h1a-daily-other-status">{L('em breve', 'soon', 'pronto')}</span>
                  )
                ) : otherAttempts.done ? (
                  <span className="h1a-daily-other-status">✓ {L('feito', 'done', 'hecho')}</span>
                ) : (
                  <button
                    type="button"
                    className="h1a-daily-other-play"
                    onPointerEnter={() => { void loadPool(otherChallenge.league, isCupMode(otherChallenge.mode), dailyEngineVersion(otherChallenge.dayIndex)) }}
                    onClick={() => playDaily(otherSlot)}
                    aria-label={otherSlot === 'extra'
                      ? L('Jogar o extra', 'Play the extra', 'Jugar el extra')
                      : L('Jogar o principal', 'Play the main one', 'Jugar el principal')}
                  >
                    <span className="h1a-daily-other-long">{L('Jogar', 'Play', 'Jugar')} </span>→
                  </button>
                )}
              </div>
            )}
          </section>

          <CampaignCard
            teamName={fichaName}
            competitionFamily={competitionFamilyName(league)}
            chips={campaignChips}
            bestRecord={records[0] ?? null}
            onPreload={preloadSelectedPool}
            onStart={startCurrentGame}
            onTrophies={onTrophies}
          />

          <MultiplayerCard
            paid={paid}
            onMultiplayer={(code) => onMultiplayer?.(code)}
            onQuickPlay={onQuickPlay ? () => onQuickPlay() : undefined}
            onUpsell={(surface) => openMembershipUpsell(surface)}
            onFriends={onFriends}
            friendsUnread={friendsUnread}
          />
          </div>
        </section>

        {showAds && <HomeAd placement={adPlacements.band} onRemoveAds={openRemoveAds} />}

        <div className={`h1a-lower${showAds && adPlacements.rail ? ' has-rail' : ''}`}>
          <div className="h1a-lower-main">
            <section id="campeonatos" tabIndex={-1} className="h1a-solo h1a-anchor" aria-labelledby="home-solo-title">
              <header className="h1a-solo-head">
                <h2 id="home-solo-title">{L('Jogar sozinho', 'Play solo', 'Jugar solo')}</h2>
                <p>{L('Escolha o campeonato', 'Pick the competition', 'Elige el campeonato')}</p>
              </header>

              <CompetitionsGrid cards={soloCards} />

              <button type="button" className="h1a-free-draft" aria-haspopup="dialog" onClick={() => setFreeDraftOpen(true)}>
                <strong>{freeDraftName()}</strong>
                <MembershipBadge tier="patron" />
                <span className="h1a-free-draft-desc">{L('monte qualquer time, sem sorteio', 'build any team, no draw', 'arma cualquier equipo, sin sorteo')}</span>
                <span className="h1a-free-draft-go" aria-hidden="true">→</span>
              </button>
            </section>

            {showAds && adPlacements.lead && <HomeAd placement={adPlacements.lead} onRemoveAds={openRemoveAds} />}

            {!paid && <MemberBand onSubscribe={(promised) => openMembershipUpsell('home_member_band', promised)} />}
            {paid && <div className="h1a-member-lifetime is-member"><LifetimePromoNotice /></div>}
          </div>

          {showAds && adPlacements.rail && (
            <aside className="h1a-rail" aria-label={L('Publicidade', 'Advertisement', 'Publicidad')}>
              <HomeAd placement="rail" onRemoveAds={openRemoveAds} />
            </aside>
          )}
        </div>

        {showAds && adPlacements.lower && <HomeAd placement={adPlacements.lower} onRemoveAds={openRemoveAds} />}

        <HomeFooter nativeExperience={nativeExperience} />
      </main>
      )}

      {freeDraftOpen && (
        <Suspense fallback={null}>
          <FreeDraftEntry
            ticket={{ league, mode, formationId, style, teamName: effectiveTeamName }}
            formations={FORMATIONS.map((formation) => ({ id: formation.id, label: formationLabel(formation.name) }))}
            onStart={onStart}
            onUpsell={onUpsell ? (surface) => onUpsell(surface) : undefined}
            onClose={() => setFreeDraftOpen(false)}
          />
        </Suspense>
      )}

      {mobileConfigOpen && (
        <section
          ref={configSheetRef}
          className={`new-game-sheet home-config-sheet is-focus-${configFocus}${configMoreOpen ? ' is-more-open' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label={L('Ficha da campanha', 'Campaign ticket', 'Ficha de campaña')}
        >
          <div className="new-game-sheet-grip" aria-hidden="true" />
          <div className="new-game-sheet-head">
            <div>
              <p>{L('FICHA DA CAMPANHA', 'CAMPAIGN TICKET', 'FICHA DE CAMPAÑA')}</p>
              <h2>{configSheetCompetitionName}</h2>
            </div>
            <button className="close-paper" type="button" onClick={() => setMobileConfigOpen(false)}>
              {L('Fechar', 'Close', 'Cerrar')}
            </button>
          </div>

          {/* In view: the format and the start button. Everything else keeps its current (default)
              choice behind "Mais opções" (owner, 17/11); a chip of the campaign card opens it there. */}
          <div className={`config-grid home-config-grid${configMoreOpen ? ' is-more-open' : ''}`}>
            <div className="block home-config-step is-format">
              <h3>{L('Formato', 'Format', 'Formato')}</h3>

              <div id="home-config-format" className="home-config-anchor">
                {showWorldCupEraPicker ? (
                  <>
                    <h4>{L('Edição da competição', 'Competition edition', 'Edición de la competición')}</h4>
                    {(['selecoes', 'wc2026'] as League[]).map((itemLeague) => (
                      <button
                        key={itemLeague}
                        type="button"
                        className={`option ${league === itemLeague ? 'active' : ''}`}
                        onClick={() => pickWcLeague(itemLeague)}
                      >
                        <span className="title">{competitionName(itemLeague, 'worldcup')}</span>
                        <span className="desc">{homeCompetitionBlurb(itemLeague, 'worldcup')}</span>
                      </button>
                    ))}
                  </>
                ) : showBrazilEraPicker ? (
                  <>
                    <h4>{L('Edição da competição', 'Competition edition', 'Edición de la competición')}</h4>
                    {(['brasileirao2026', 'brasileirao'] as BrazilEraLeague[]).map((itemLeague) => (
                      <button
                        key={itemLeague}
                        type="button"
                        className={`option ${league === itemLeague ? 'active' : ''}`}
                        onClick={() => pickBrazilLeague(itemLeague)}
                      >
                        <span className="title">{brasileiraoEraName(itemLeague)}</span>
                        <span className="desc">{brasileiraoEraDesc(itemLeague)}</span>
                      </button>
                    ))}
                    {league === 'brasileirao' && (
                      <>
                        <h4>{L('Formato da campanha', 'Campaign format', 'Formato de campaña')}</h4>
                        {modesForLeague(league).filter((itemMode) => itemMode !== 'season').map((itemMode) => (
                          <button
                            key={itemMode}
                            type="button"
                            className={`option ${mode === itemMode ? 'active' : ''}`}
                            onClick={() => pickMode(itemMode)}
                          >
                            <span className="title">{competitionName(league, itemMode)}</span>
                            <span className="desc">{homeCompetitionBlurb(league, itemMode)}</span>
                          </button>
                        ))}
                      </>
                    )}
                  </>
                ) : isSeason || isChampions || isLib ? (
                  <button type="button" className="option active">
                    <span className="title">{competitionName(league, mode)}</span>
                    <span className="desc">{homeCompetitionBlurb(league, mode)}</span>
                  </button>
                ) : (
                  modesForLeague(league).filter((itemMode) => itemMode !== 'season').map((itemMode) => (
                    <button
                      key={itemMode}
                      type="button"
                      className={`option ${mode === itemMode ? 'active' : ''}`}
                      onClick={() => pickMode(itemMode)}
                    >
                      <span className="title">{competitionName(league, itemMode)}</span>
                      <span className="desc">{homeCompetitionBlurb(league, itemMode)}</span>
                    </button>
                  ))
                )}
              </div>
            </div>

            <button
              type="button"
              className="home-config-more-toggle"
              aria-expanded={configMoreOpen}
              aria-controls="home-config-more"
              onClick={() => setConfigMoreOpen((open) => !open)}
            >
              <span className="home-config-more-label">
                {configMoreOpen ? L('Menos opções', 'Fewer options', 'Menos opciones') : L('Mais opções', 'More options', 'Más opciones')}
              </span>
              <span className="home-config-more-summary">{configMoreSummary}</span>
              <span className="home-config-more-icon" aria-hidden="true">{configMoreOpen ? '−' : '+'}</span>
            </button>

            <div id="home-config-more" className="home-config-more" hidden={!configMoreOpen}>
              <div className="block home-config-step">
                <h3>{L('Draft', 'Draft', 'Draft')}</h3>

                <div id="home-config-edition" className="home-config-anchor">
                  <h4>{L('Edição do draft', 'Draft edition', 'Edición del draft')}</h4>
                  <button type="button" className={`option ${!encyclopedia ? 'active' : ''}`} onClick={() => setEncyclopedia(false)}>
                    <span className="title">{L('Clássico', 'Classic', 'Clásico')}</span>
                    <span className="desc">{L('Notas e probabilidades à vista.', 'Ratings and odds in view.', 'Notas y probabilidades a la vista.')}</span>
                  </button>
                  <button type="button" className={`option ${encyclopedia ? 'active' : ''}`} onClick={() => setEncyclopedia(true)}>
                    <span className="title">{L('Enciclopédia 🧠', 'Encyclopedia 🧠', 'Enciclopedia 🧠')}</span>
                    <span className="desc">{L('Sem notas nem ajuda: escale de memória.', 'No ratings, no help: pick from memory.', 'Sin notas ni ayuda: elige de memoria.')}</span>
                  </button>
                </div>

                {!selectedLeagueHasNoStars && (
                  <>
                    <h4>{L('Elenco', 'Squad', 'Plantilla')}</h4>
                    <button type="button" className={`option ${!effectiveStars ? 'active' : ''}`} onClick={() => setStars(false)}>
                      <span className="title">{L('Completo', 'Full pool', 'Plantel completo')}</span>
                      <span className="desc">{L('Das zebras aos gigantes.', 'Minnows to giants.', 'De los chicos a los gigantes.')}</span>
                    </button>
                    <button type="button" className={`option ${effectiveStars ? 'active' : ''}`} onClick={() => setStars(true)}>
                      <span className="title">{L('Estrelas ⭐', 'Stars ⭐', 'Estrellas ⭐')}</span>
                      <span className="desc">{L('Só craques e adversários fortes.', 'Only stars and strong opponents.', 'Solo estrellas y rivales fuertes.')}</span>
                    </button>
                  </>
                )}
              </div>

              <div className="block home-config-step">
                <h3>{L('Tática', 'Tactics', 'Táctica')}</h3>

                <div id="home-config-formation" className="home-config-anchor">
                  <h4>{L('Esquema tático', 'Formation', 'Formación')}</h4>
                  <div className="formation-chips">
                    {FORMATIONS.map((formation) => (
                      <button
                        key={formation.id}
                        type="button"
                        className={`chip ${formationId === formation.id ? 'active' : ''}`}
                        onClick={() => setFormationId(formation.id)}
                      >
                        {formationLabel(formation.name)}
                      </button>
                    ))}
                  </div>
                </div>

                <h4>{L('Estilo de jogo', 'Play style', 'Estilo de juego')}</h4>
                {styleOptions().map((option) => (
                  <button key={option.id} type="button" className={`option ${style === option.id ? 'active' : ''}`} onClick={() => setStyle(option.id)}>
                    <span className="title">{option.name}</span>
                    <span className="desc">{option.desc}</span>
                  </button>
                ))}
              </div>

              <div className="block home-config-step">
                <h3>{L('Cargo', 'Role', 'Cargo')}</h3>

                <label className="home-team-label">
                  {L('Seu time', 'Your team', 'Tu equipo')}
                  <input
                    className="name-input"
                    placeholder={!auth.isRegistered
                      ? L('FAÇA LOGIN PRA PERSONALIZAR', 'SIGN IN TO CUSTOMIZE', 'INICIA SESIÓN PARA PERSONALIZAR')
                      : nickTeamName
                        ? nickTeamName.toUpperCase()
                        : L('NOME DO TIME (OPCIONAL)', 'TEAM NAME (OPTIONAL)', 'NOMBRE DEL EQUIPO (OPCIONAL)')}
                    maxLength={24}
                    value={auth.isRegistered ? teamName : ''}
                    disabled={!auth.isRegistered}
                    onChange={(event) => setTeamName(event.target.value)}
                  />
                </label>

                <div id="home-config-role" className="home-config-anchor">
                  <button type="button" className={`option ${!manager ? 'active' : ''}`} onClick={() => setManager(false)}>
                    <span className="title">{L('Cartola', 'Armchair boss', 'Aficionado de sillón')}</span>
                    <span className="desc">{L('Escala 11 fixos e assiste à campanha.', 'Pick a fixed XI and watch.', 'Elige un XI fijo y mira.')}</span>
                  </button>
                  <button type="button" className={`option ${manager ? 'active' : ''}`} onClick={() => setManager(true)}>
                    <span className="title">{L('Técnico', 'Manager', 'Entrenador')}</span>
                    <span className="desc">{L('Elenco de 22, lesões e cartões.', 'You deal with injuries, bookings and red cards.', 'Con lesiones, amarillas y expulsiones.')}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="home-config-actions">
            <span>{fichaName} · {ficha}</span>
            <button
              type="button"
              className="btn green"
              onPointerEnter={preloadSelectedPool}
              onFocus={preloadSelectedPool}
              onClick={startCurrentGame}
            >
              {L('ROLAR O SORTEIO →', 'ROLL THE DRAFT →', 'TIRAR EL SORTEO →')}
            </button>
          </div>
        </section>
      )}

    </div>
  )
}
