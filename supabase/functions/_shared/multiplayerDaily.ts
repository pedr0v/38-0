import { multiplayerPassportFamily, type LeagueRoomMultiplayerCompetition } from './multiplayerEuropeanLeagues.ts'

export const MULTIPLAYER_DAILY_LAUNCH_DATE = '2026-08-06'
export const MULTIPLAYER_DAILY_ROLLOVER_MS = 3 * 60 * 60 * 1000
export const MULTIPLAYER_DAILY_MIN_HUMANS = 4
export const MULTIPLAYER_DAILY_ATTEMPT_LIMIT = 3
export const MULTIPLAYER_DAILY_MEMBER_ATTEMPT_LIMIT = 5

export const MULTIPLAYER_DAILY_COMPETITIONS = [
  'worldcup',
  'brasileirao',
  'champions',
  'worldcup2026',
  'english',
  'libertadores',
  'brasileirao2026',
  'euro',
] as const

export type MultiplayerDailyCompetition = typeof MULTIPLAYER_DAILY_COMPETITIONS[number]
export type MultiplayerDailyPlayStyle = 'defensive' | 'balanced' | 'offensive'
export type MultiplayerPassportFamily = 'worldcup' | 'brasileirao' | 'english' | 'champions' | 'libertadores' | 'euro' | 'copaamerica' | 'clubworldcup' | LeagueRoomMultiplayerCompetition

export function multiplayerDailyAttemptLimit(isMember: boolean): number {
  return isMember ? MULTIPLAYER_DAILY_MEMBER_ATTEMPT_LIMIT : MULTIPLAYER_DAILY_ATTEMPT_LIMIT
}

export function isMultiplayerDailyCompetition(value: unknown): value is MultiplayerDailyCompetition {
  return typeof value === 'string'
    && (MULTIPLAYER_DAILY_COMPETITIONS as readonly string[]).includes(value)
}

export interface MultiplayerDailyChallenge {
  key: string
  date: string
  number: number
  competition: MultiplayerDailyCompetition
  family: MultiplayerPassportFamily
  capacity: number
  formationId: string
  playStyle: MultiplayerDailyPlayStyle
  stars: boolean
  minimumHumans: typeof MULTIPLAYER_DAILY_MIN_HUMANS
  attemptLimit: typeof MULTIPLAYER_DAILY_ATTEMPT_LIMIT
}

const ROOM_CAPACITY: Record<MultiplayerDailyCompetition, number> = {
  worldcup: 48,
  worldcup2026: 48,
  brasileirao: 20,
  brasileirao2026: 20,
  english: 20,
  champions: 36,
  libertadores: 32,
  euro: 24,
}

const FORMATIONS = ['4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '4-2-4', '4-3-2-1', '5-3-2', '5-4-1', '3-4-3'] as const
const PLAY_STYLES: MultiplayerDailyPlayStyle[] = ['balanced', 'offensive', 'defensive']
const DAY_MS = 24 * 60 * 60 * 1000

function utcDayNumber(date: string): number {
  const [year, month, day] = date.split('-').map(Number)
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS)
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor
}

export function multiplayerDailyDate(nowMs = Date.now()): string {
  return new Date(nowMs - MULTIPLAYER_DAILY_ROLLOVER_MS).toISOString().slice(0, 10)
}

export function multiplayerCompetitionFamily(competition: MultiplayerDailyCompetition | 'copaamerica' | 'clubworldcup' | LeagueRoomMultiplayerCompetition): MultiplayerPassportFamily {
  if (competition === 'worldcup' || competition === 'worldcup2026') return 'worldcup'
  if (competition === 'brasileirao' || competition === 'brasileirao2026') return 'brasileirao'
  // Every other competition, the six league rooms included, is its own family.
  return multiplayerPassportFamily(competition)
}

export function multiplayerDailyChallengeForDate(date: string): MultiplayerDailyChallenge {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('invalid-multiplayer-daily-date')
  const dayIndex = utcDayNumber(date) - utcDayNumber(MULTIPLAYER_DAILY_LAUNCH_DATE)
  const competition = MULTIPLAYER_DAILY_COMPETITIONS[
    positiveModulo(dayIndex, MULTIPLAYER_DAILY_COMPETITIONS.length)
  ]
  return {
    key: `multi-daily:${date}`,
    date,
    number: dayIndex + 1,
    competition,
    family: multiplayerCompetitionFamily(competition),
    capacity: ROOM_CAPACITY[competition],
    formationId: FORMATIONS[positiveModulo(dayIndex * 5, FORMATIONS.length)],
    playStyle: PLAY_STYLES[positiveModulo(dayIndex * 2 + 1, PLAY_STYLES.length)],
    stars: positiveModulo(dayIndex, 3) === 1,
    minimumHumans: MULTIPLAYER_DAILY_MIN_HUMANS,
    attemptLimit: MULTIPLAYER_DAILY_ATTEMPT_LIMIT,
  }
}

export function multiplayerDailyChallenge(nowMs = Date.now()): MultiplayerDailyChallenge {
  return multiplayerDailyChallengeForDate(multiplayerDailyDate(nowMs))
}

export function isCurrentMultiplayerDailyKey(key: unknown, nowMs = Date.now()): boolean {
  return typeof key === 'string' && key === multiplayerDailyChallenge(nowMs).key
}

// The Arena accepts new entries only in these windows, in Brasília hours (start inclusive, end exclusive).
// Brazil has no daylight saving time, so Brasília time is always UTC−03:00.
// The daily key also rolls over at 00:00 Brasília time (03:00 UTC).
export const MULTIPLAYER_DAILY_WINDOWS = [[9, 10], [12, 13], [17, 18], [20, 21]] as const
const HOUR_MS = 60 * 60 * 1000
export const MULTIPLAYER_DAILY_TIME_ZONE_OFFSET_MS = -3 * HOUR_MS

export interface MultiplayerDailyWindow {
  startHour: number
  endHour: number
  start: number
  end: number
}

export interface MultiplayerDailyWindowState {
  open: boolean
  current?: MultiplayerDailyWindow
  currentEnd?: number
  next: MultiplayerDailyWindow
  nextStart: number
  windows: MultiplayerDailyWindow[]
}

function brasiliaDayStartMs(nowMs: number): number {
  const localMs = nowMs + MULTIPLAYER_DAILY_TIME_ZONE_OFFSET_MS
  return Math.floor(localMs / DAY_MS) * DAY_MS - MULTIPLAYER_DAILY_TIME_ZONE_OFFSET_MS
}

function dailyWindowsFrom(dayStartMs: number): MultiplayerDailyWindow[] {
  return MULTIPLAYER_DAILY_WINDOWS.map(([startHour, endHour]) => ({
    startHour,
    endHour,
    start: dayStartMs + startHour * HOUR_MS,
    end: dayStartMs + endHour * HOUR_MS,
  }))
}

// `windows` holds the windows of the current Brasília day. `next` is the first window that starts after `nowMs`.
export function multiplayerDailyWindowState(nowMs = Date.now()): MultiplayerDailyWindowState {
  const dayStart = brasiliaDayStartMs(nowMs)
  const windows = dailyWindowsFrom(dayStart)
  const current = windows.find((slot) => nowMs >= slot.start && nowMs < slot.end)
  const next = [...windows, ...dailyWindowsFrom(dayStart + DAY_MS)].find((slot) => slot.start > nowMs)!
  return {
    open: !!current,
    ...(current ? { current, currentEnd: current.end } : {}),
    next,
    nextStart: next.start,
    windows,
  }
}

export function isMultiplayerDailyWindowOpen(nowMs = Date.now()): boolean {
  return multiplayerDailyWindowState(nowMs).open
}

export type MultiplayerDailyLabelLang = 'pt' | 'en' | 'es'

export function multiplayerDailyHourLabel(hour: number, lang: MultiplayerDailyLabelLang = 'pt'): string {
  return lang === 'en' ? `${hour}:00` : `${hour}h`
}

export function multiplayerDailyScheduleLabel(lang: MultiplayerDailyLabelLang = 'pt'): string {
  return MULTIPLAYER_DAILY_WINDOWS
    .map(([startHour, endHour]) => `${multiplayerDailyHourLabel(startHour, lang)}–${multiplayerDailyHourLabel(endHour, lang)}`)
    .join(' · ')
}

// The countdown rounds up to the next minute, so it never shows "0 min" before the window opens.
export function multiplayerDailyCountdownLabel(msLeft: number): string {
  const minutes = Math.max(1, Math.ceil(msLeft / 60_000))
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`
}
