import type {
  DailyChallengeIdentity,
  DailyChallengeLeaderboardResult,
  DailyChallengeScoreRow,
  DailyChallengeSlot,
  DailyDuelResult,
  DailyDuelResultRow,
} from './dailyLeaderboard'
import {
  parseDailyClubRankingRows,
  parseDailyMonthChampion,
  type DailyChallengeClassicChampionResult,
  type DailyChallengeClassicChampionRow,
  type DailyChallengeClubRankingRow,
  type DailyChallengeMonthChampionRow,
} from './overallRanking'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import { scalarText } from './scalarText'
import { serverNow } from './serverClock'

const DAY_MS = 24 * 3_600_000
const ROLLOVER_MS = 3 * 3_600_000

export interface DailyHomeAgendaEntry {
  slot: DailyChallengeSlot
  challengeDate: string
  dayIndex: number
  dailyNumber: number
  pool: string
  league: string
  mode: string
  formationId: string
  style: string
  seed: number
  stars: boolean
  encyclopedia: boolean | null
  duel: unknown
  etag: string
}

export interface DailyHomeSlotSnapshot {
  challengeKey: string | null
  attemptsUsed: number | null
  rows: DailyChallengeScoreRow[]
  ownRow: DailyChallengeScoreRow | null
}

export interface DailyHomeTrophyRow {
  records?: unknown
  career?: unknown
  daily_streak?: unknown
  daily_played?: unknown
  // Server-written recount of the multiplayer counters (migration 0176); src/cloud.ts reads it.
  career_recount?: unknown
}

export interface DailyHomeSnapshot {
  ok: boolean
  userId: string | null
  dayKey: string
  agenda: DailyHomeAgendaEntry[]
  classicChampion: DailyChallengeClassicChampionRow | null
  /** The #1 player of the previous calendar month. */
  monthChampion: DailyChallengeMonthChampionRow | null
  /** Today's top 3 favorite clubs. */
  clubTop: DailyChallengeClubRankingRow[]
  duelResults: {
    yesterday: DailyDuelResultRow[]
    main: DailyDuelResultRow[]
    extra: DailyDuelResultRow[]
  }
  slots: Record<DailyChallengeSlot, DailyHomeSlotSnapshot>
  trophyRoom: DailyHomeTrophyRow | null
  error?: string
}

type Row = Record<string, unknown>

const snapshots = new Map<string, DailyHomeSnapshot>()
const flights = new Map<string, Promise<DailyHomeSnapshot>>()
let latestSnapshot: DailyHomeSnapshot | null = null

function record(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function snapshotKey(userId: string | null, dayKey: string): string {
  return `${userId ?? 'anonymous'}:${dayKey}`
}

function emptySlot(): DailyHomeSlotSnapshot {
  return { challengeKey: null, attemptsUsed: null, rows: [], ownRow: null }
}

export function emptyDailyHomeSnapshot(
  userId: string | null,
  dayKey: string,
  error?: string,
): DailyHomeSnapshot {
  return {
    ok: !error,
    userId,
    dayKey,
    agenda: [],
    classicChampion: null,
    monthChampion: null,
    clubTop: [],
    duelResults: { yesterday: [], main: [], extra: [] },
    slots: { main: emptySlot(), extra: emptySlot() },
    trophyRoom: null,
    ...(error ? { error } : {}),
  }
}

function parseAgendaEntry(value: unknown): DailyHomeAgendaEntry | null {
  const row = record(value)
  const slot = row.slot === 'main' || row.slot === 'extra' ? row.slot : null
  const challengeDate = stringValue(row.challenge_date)
  const dayIndex = numberValue(row.day_index)
  const dailyNumber = numberValue(row.daily_number)
  const etag = stringValue(row.etag)
  if (
    !slot || !challengeDate || !Number.isSafeInteger(dayIndex) || !Number.isSafeInteger(dailyNumber) ||
    !etag || !/^[0-9a-f]{64}$/.test(etag)
  ) return null
  return {
    slot,
    challengeDate,
    dayIndex: Number(dayIndex),
    dailyNumber: Number(dailyNumber),
    pool: scalarText(row.pool) ?? '',
    league: scalarText(row.league) ?? '',
    mode: scalarText(row.mode) ?? '',
    formationId: scalarText(row.formation_id) ?? '',
    style: scalarText(row.style) ?? '',
    seed: Number(row.seed),
    stars: row.stars === true,
    encyclopedia: row.encyclopedia == null ? null : row.encyclopedia === true,
    duel: row.duel ?? null,
    etag,
  }
}

function rows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? value.filter((item) => item && typeof item === 'object' && !Array.isArray(item)) as T[]
    : []
}

function parseChampion(value: unknown): DailyChallengeClassicChampionRow | null {
  const row = record(value)
  const displayName = stringValue(row.display_name)
  const totalPoints = numberValue(row.total_points)
  if (!displayName || totalPoints === null) return null
  return {
    userKey: stringValue(row.user_key),
    display_name: displayName,
    total_points: totalPoints,
  }
}

function parseSlot(value: unknown): DailyHomeSlotSnapshot {
  const row = record(value)
  const board = record(row.board)
  const own = record(board.own_row)
  return {
    challengeKey: stringValue(row.challenge_key),
    attemptsUsed: numberValue(row.attempts_used),
    rows: rows<DailyChallengeScoreRow>(board.rows),
    ownRow: Object.keys(own).length ? own as unknown as DailyChallengeScoreRow : null,
  }
}

function parseSnapshot(value: unknown, userId: string | null, dayKey: string): DailyHomeSnapshot {
  const row = record(value)
  const duel = record(row.duel_results)
  const slotRows = record(row.slots)
  const trophyRoom = record(row.trophy_room)
  return {
    ok: true,
    userId,
    dayKey,
    agenda: rows<unknown>(row.agenda).map(parseAgendaEntry).filter((entry): entry is DailyHomeAgendaEntry => !!entry),
    classicChampion: parseChampion(row.classic_champion),
    monthChampion: parseDailyMonthChampion(row.month_champion),
    clubTop: parseDailyClubRankingRows(row.club_top),
    duelResults: {
      yesterday: rows<DailyDuelResultRow>(duel.yesterday),
      main: rows<DailyDuelResultRow>(duel.main),
      extra: rows<DailyDuelResultRow>(duel.extra),
    },
    slots: {
      main: parseSlot(slotRows.main),
      extra: parseSlot(slotRows.extra),
    },
    trophyRoom: Object.keys(trophyRoom).length ? trophyRoom : null,
  }
}

export function currentDailyHomeDayKey(now = serverNow()): string {
  const dayIndex = Math.floor((now - ROLLOVER_MS) / DAY_MS)
  return new Date(dayIndex * DAY_MS + ROLLOVER_MS).toISOString().slice(0, 10)
}

export async function loadDailyHomeSnapshot(
  userId: string | null,
  dayKey: string,
): Promise<DailyHomeSnapshot> {
  const key = snapshotKey(userId, dayKey)
  const cached = snapshots.get(key)
  if (cached) return cached
  const active = flights.get(key)
  if (active) return active

  const flight = (async () => {
    const supabase = await getSupabase()
    if (!supabase) return emptyDailyHomeSnapshot(userId, dayKey, 'cloud-disabled')
    try {
      const answer: RpcAnswer = await supabase.rpc('daily_home_snapshot', {
        p_user: userId,
        p_day_key: dayKey,
      })
      if (answer.error) return emptyDailyHomeSnapshot(userId, dayKey, answer.error.message)
      const snapshot = parseSnapshot(answer.data, userId, dayKey)
      snapshots.set(key, snapshot)
      latestSnapshot = snapshot
      return snapshot
    } catch (error) {
      return emptyDailyHomeSnapshot(
        userId,
        dayKey,
        error instanceof Error ? error.message : 'daily-home-failed',
      )
    }
  })().finally(() => flights.delete(key))

  flights.set(key, flight)
  return flight
}

export function dailyHomeSnapshot(userId: string | null, dayKey: string): DailyHomeSnapshot | null {
  return snapshots.get(snapshotKey(userId, dayKey)) ?? null
}

export function invalidateDailyHomeSnapshot(userId: string | null): void {
  for (const [key, snapshot] of snapshots) {
    if (snapshot.userId === userId) snapshots.delete(key)
  }
  if (latestSnapshot?.userId === userId) latestSnapshot = null
}

function agendaEntry(slot: DailyChallengeSlot, dayIndex: number): DailyHomeAgendaEntry | null {
  const candidates = latestSnapshot ? [latestSnapshot, ...snapshots.values()] : [...snapshots.values()]
  for (const snapshot of candidates) {
    const found = snapshot.agenda.find((entry) => entry.slot === slot && entry.dayIndex === dayIndex)
    if (found) return found
  }
  return null
}

export function dailyHomeAgendaEtag(slot: DailyChallengeSlot, dayIndex: number): string | null {
  return agendaEntry(slot, dayIndex)?.etag ?? null
}

export function dailyHomeAgendaConflict(
  slot: DailyChallengeSlot,
  local: { dayIndex: number; pool: string; league: string; mode: string },
): boolean {
  const published = agendaEntry(slot, local.dayIndex)
  return !!published && (
    published.pool !== local.pool || published.league !== local.league || published.mode !== local.mode
  )
}

function slotForChallenge(snapshot: DailyHomeSnapshot, challengeKey: string): DailyHomeSlotSnapshot | null {
  if (snapshot.slots.main.challengeKey === challengeKey) return snapshot.slots.main
  if (snapshot.slots.extra.challengeKey === challengeKey) return snapshot.slots.extra
  return null
}

export function projectDailyHomeLeaderboard(
  snapshot: DailyHomeSnapshot,
  identity: Pick<DailyChallengeIdentity, 'challengeKey'>,
): DailyChallengeLeaderboardResult {
  const slot = slotForChallenge(snapshot, identity.challengeKey)
  if (!slot) return { ok: snapshot.ok, rows: [], ownRow: null, ...(snapshot.error ? { error: snapshot.error } : {}) }
  return { ok: snapshot.ok, rows: slot.rows, ownRow: slot.ownRow, ...(snapshot.error ? { error: snapshot.error } : {}) }
}

export function projectDailyHomeAttempts(snapshot: DailyHomeSnapshot, challengeKey: string): number | null {
  return slotForChallenge(snapshot, challengeKey)?.attemptsUsed ?? null
}

export function projectDailyHomeDuelResult(
  snapshot: DailyHomeSnapshot,
  dayIndex: number,
  slot: DailyChallengeSlot = 'main',
): DailyDuelResult {
  const entry = snapshot.agenda.find((candidate) => candidate.slot === slot && candidate.dayIndex === dayIndex)
  const resultRows = entry?.slot === 'extra'
    ? snapshot.duelResults.extra
    : entry?.challengeDate === snapshot.dayKey
      ? snapshot.duelResults.main
      : entry ? snapshot.duelResults.yesterday : []
  return { ok: snapshot.ok, rows: resultRows, ...(snapshot.error ? { error: snapshot.error } : {}) }
}

export function cachedDailyHomeLeaderboard(
  identity: Pick<DailyChallengeIdentity, 'challengeKey'>,
  userId: string | null,
): DailyChallengeLeaderboardResult | null {
  for (const snapshot of snapshots.values()) {
    if (snapshot.userId === userId && slotForChallenge(snapshot, identity.challengeKey)) {
      return projectDailyHomeLeaderboard(snapshot, identity)
    }
  }
  return null
}

export function cachedDailyHomeAttempts(
  challengeKey: string,
  userId: string | null,
): number | null | undefined {
  for (const snapshot of snapshots.values()) {
    if (snapshot.userId !== userId) continue
    const slot = slotForChallenge(snapshot, challengeKey)
    if (slot) return slot.attemptsUsed
  }
  return undefined
}

export function cachedDailyHomeDuelResult(
  dayIndex: number,
  slot: DailyChallengeSlot = 'main',
): DailyDuelResult | null {
  for (const snapshot of snapshots.values()) {
    if (snapshot.agenda.some((entry) => entry.slot === slot && entry.dayIndex === dayIndex)) {
      return projectDailyHomeDuelResult(snapshot, dayIndex, slot)
    }
  }
  return null
}

export function projectDailyHomeClassicChampion(
  snapshot: DailyHomeSnapshot,
): DailyChallengeClassicChampionResult {
  return {
    ok: snapshot.ok,
    champion: snapshot.classicChampion,
    ...(snapshot.error ? { error: snapshot.error } : {}),
  }
}

export async function fetchDailyHomeClassicChampion(
  userId: string | null,
  dayKey = currentDailyHomeDayKey(),
): Promise<DailyChallengeClassicChampionResult> {
  return projectDailyHomeClassicChampion(await loadDailyHomeSnapshot(userId, dayKey))
}

export function cacheDailyHomeSnapshotForTests(snapshot: DailyHomeSnapshot): void {
  snapshots.set(snapshotKey(snapshot.userId, snapshot.dayKey), snapshot)
  latestSnapshot = snapshot
}

export function resetDailyHomeForTests(): void {
  snapshots.clear()
  flights.clear()
  latestSnapshot = null
}
