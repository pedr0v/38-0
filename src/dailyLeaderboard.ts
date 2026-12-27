import { getSupabase, type RpcAnswer } from './lib/supabase'
import {
  challengeDayFromNumber,
  challengeDayIndex,
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  dailyChallengeFor,
  dailyExtraChallengeFor,
  extraChallengeDayIndex,
  type DailyDuelSide,
  type DailyGroup,
} from './engine/daily'
import { ENGINE_VERSION } from './engine/engineVersion'
import { ENGINE_FINGERPRINT } from './engine/engineFingerprint.generated'
import { CLIENT_BUILD_ID } from './clientBuild'
import type { League, Mode, PlayStyle } from './engine/sim'
import {
  cachedDailyHomeAttempts,
  cachedDailyHomeDuelResult,
  cachedDailyHomeLeaderboard,
  dailyHomeAgendaEtag,
  invalidateDailyHomeSnapshot,
} from './dailyHome'
import { dailyAgendaEtag } from './dailyAgenda'
import { draftTraceSwapsLeft } from './draftTraceSwaps'
import { noteServerEngineSchedule } from './engineSchedule'
import { noteServerEngine } from './engineSkew'
import { functionErrorMessage } from './functionError'
import { reconcileDailyAttempts } from './persistence'
import { serverMoment, serverNow } from './serverClock'
import { activeStorageUser, scopedStorageKey, type StorageScope } from './storageScope'

export const DAILY_LEADERBOARD_COLLAPSED_LIMIT = 3
export const DAILY_LEADERBOARD_PAGE_SIZE = 10
export const DAILY_LEADERBOARD_LIMIT = DAILY_LEADERBOARD_PAGE_SIZE
/**
 * How many days before the current one the server still takes a ranked run, in both slots, each on
 * its own clock. `daily-challenge-submit` keeps the same number and refuses an older day with
 * `invalid-challenge` (tests/daily-challenge-submit-behavior.test.ts runs it against this one).
 */
export const DAILY_RANKED_DAYS_BACK = 2
const TABLE = 'daily_challenge_scores'
const DAY_MS = 24 * 3_600_000
const ROLLOVER_MS = 3 * 3_600_000
const PENDING_SUBMISSIONS_KEY = '38-0:daily-submissions-pending'
const PENDING_SUBMISSIONS_VERSION = 1
const MAX_PENDING_SUBMISSIONS = 12
const MAX_PENDING_PER_CHALLENGE = 3
const PENDING_TTL_MS = 3 * DAY_MS
const MAX_PENDING_ENTRY_BYTES = 64 * 1024
const PENDING_TRACE_KEYS = new Set(['v', 'f', 's', 'a', 'e', 'u', 'd', 'w'])
// Mirrors VALID_FORMATIONS in daily-challenge-submit. A formation missing here silently drops the
// queued submission when the outbox is re-read, so it must never lag the server's set.
const PENDING_FORMATIONS = new Set([
  '4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '4-2-4', '4-3-2-1', '5-3-2', '5-4-1', '3-4-3',
])
const submissionFlights = new Map<string, Promise<DailyChallengeSubmitResult>>()
/** The last word of the server on each submission of this page: accepted, or refused for good. */
const settledSubmissions = new Map<string, DailyChallengeSubmitResult>()

// ['r'] = re-roll, ['p', playerIndex, slotIndex] = signing, ['s', fromSlot, toSlot] = a signed
// player moved to another slot (the rule is src/engine/draftSwap.ts). Same ops as a room's draft
// (MultiplayerDraftTraceOp in src/multiplayer.ts): the server replays both with the same code.
export type DailyTraceDraftOp = ['r'] | ['p', number, number] | ['s', number, number]
export type DailyTraceWorldCup = 'decline' | DailyTraceDraftOp[]
export type DailyTraceStage = 'draft' | 'worldCup'

export interface DailyChallengeTrace {
  v: 1
  f: string
  s: PlayStyle
  a?: number
  e?: 1
  /** Daily Duel side. Omitted on pre-cutover traces to preserve their byte shape. */
  u?: DailyDuelSide
  /** Draft-snapshot-only marker while the opening A/B offer is awaiting a pick. */
  q?: 1
  d: DailyTraceDraftOp[]
  w?: DailyTraceWorldCup
}

export interface DailyChallengeIdentity {
  challengeDate: string
  challengeKey: string
  pool: DailyGroup
  dailyNumber: number
  league: League
  mode: Mode
  /** Omitted for main so existing saves/outbox entries keep their exact meaning. */
  slot?: 'extra'
}

export type DailyChallengeSlot = 'main' | 'extra'

export interface DailyChallengeScoreFields {
  points: number
  wins: number
  draws: number
  losses: number
  goalDifference: number
  finalPosition: number | null
  wonTitle: boolean
  isPerfect: boolean
}

export interface DailyChallengeScoreSubmission extends DailyChallengeIdentity, DailyChallengeScoreFields {
  submissionId: string
  userId: string
  displayName: string
  isMember: boolean
  /** Public submission field; when omitted it is derived from trace.u. */
  duelSide?: DailyDuelSide | null
  trace?: DailyChallengeTrace | null
}

export interface DailyChallengeScoreRow {
  challenge_date: string
  challenge_key: string
  pool: DailyGroup
  daily_number: number
  league: League
  mode: Mode
  user_id: string
  display_name: string
  points: number
  wins: number
  draws: number
  losses: number
  goal_difference: number
  final_position: number | null
  won_title: boolean
  is_perfect: boolean
  is_member: boolean
  duel_side?: DailyDuelSide | null
  verified?: boolean | null
  created_at: string
  updated_at?: string
}

export interface DailyChallengeLeaderboardResult {
  ok: boolean
  rows: DailyChallengeScoreRow[]
  ownRow: DailyChallengeScoreRow | null
  error?: string
}

export interface DailyChallengeLeaderboardFetchOptions {
  limit?: number
  offset?: number
  includeOwnRow?: boolean
}

export interface DailyChallengeSubmitResult {
  ok: boolean
  skipped?: boolean
  row?: DailyChallengeScoreRow | null
  error?: string
}

export interface DailyDuelResultRow {
  side: DailyDuelSide
  players: number
  total_wins: number
  avg_points: number
  win_share: number
  top_display_name: string | null
  top_points: number | null
  top_side: DailyDuelSide | null
}

export interface DailyDuelResult {
  ok: boolean
  rows: DailyDuelResultRow[]
  error?: string
}

// Keep this version and its entry/row validators together. v2 adds the Daily slot to the key and
// payload, invalidating v1 so a main tally can never be reused for the extra tab.
const DAILY_DUEL_RESULT_CACHE_VERSION = 2
const DAILY_DUEL_RESULT_CACHE_PREFIX = `38-0:duel-result:v${DAILY_DUEL_RESULT_CACHE_VERSION}:`
const DAILY_DUEL_RESULT_TODAY_TTL_MS = 120_000
const DAILY_DUEL_RESULT_PAST_TTL_MS = 6 * 3_600_000

interface DailyDuelResultCacheEntry {
  v: typeof DAILY_DUEL_RESULT_CACHE_VERSION
  dayIndex: number
  slot: DailyChallengeSlot
  fetchedAt: number
  rows: DailyDuelResultRow[]
}

const dailyDuelResultCache = new Map<string, DailyDuelResultCacheEntry>()

function validDailyDuelSide(value: unknown): value is DailyDuelSide {
  return value === 'A' || value === 'B'
}

function validDailyDuelResultRow(value: unknown): value is DailyDuelResultRow {
  return isRecord(value) && validDailyDuelSide(value.side) &&
    typeof value.players === 'number' && Number.isFinite(value.players) &&
    typeof value.total_wins === 'number' && Number.isFinite(value.total_wins) &&
    typeof value.avg_points === 'number' && Number.isFinite(value.avg_points) &&
    typeof value.win_share === 'number' && Number.isFinite(value.win_share) &&
    (value.top_display_name === null || typeof value.top_display_name === 'string') &&
    (value.top_points === null || (typeof value.top_points === 'number' && Number.isFinite(value.top_points))) &&
    (value.top_side === null || validDailyDuelSide(value.top_side))
}

function validDailyDuelResultRows(value: unknown): value is DailyDuelResultRow[] {
  return Array.isArray(value) && value.every(validDailyDuelResultRow)
}

function validDailyDuelResultCacheEntry(
  value: unknown,
  dayIndex: number,
  slot: DailyChallengeSlot,
  now: number,
): value is DailyDuelResultCacheEntry {
  return isRecord(value) && value.v === DAILY_DUEL_RESULT_CACHE_VERSION &&
    value.dayIndex === dayIndex && value.slot === slot && typeof value.fetchedAt === 'number' &&
    Number.isFinite(value.fetchedAt) && value.fetchedAt >= 0 && value.fetchedAt <= now &&
    validDailyDuelResultRows(value.rows)
}

function dailyDuelResultCacheKey(dayIndex: number, slot: DailyChallengeSlot): string {
  return `${DAILY_DUEL_RESULT_CACHE_PREFIX}${dayIndex}:${slot}`
}

function invalidateDailyDuelResultCache(dayIndex: number, slot: DailyChallengeSlot): void {
  dailyDuelResultCache.delete(dailyDuelResultCacheKey(dayIndex, slot))
  try {
    localStorage.removeItem(dailyDuelResultCacheKey(dayIndex, slot))
  } catch {
    // Unavailable storage must never turn an accepted score submission into a client error.
  }
}

function dailyDuelResultCacheTtl(dayIndex: number, slot: DailyChallengeSlot, now: number): number {
  const serverTime = serverMoment(now)
  const activeDayIndex = slot === 'extra' ? extraChallengeDayIndex(serverTime) : challengeDayIndex(serverTime)
  return dayIndex < activeDayIndex
    ? DAILY_DUEL_RESULT_PAST_TTL_MS
    : DAILY_DUEL_RESULT_TODAY_TTL_MS
}

function cloneDailyDuelResultRows(rows: DailyDuelResultRow[]): DailyDuelResultRow[] {
  return rows.map((row) => ({ ...row }))
}

function freshDailyDuelResultCacheEntry(entry: DailyDuelResultCacheEntry, now: number): boolean {
  return now - entry.fetchedAt < dailyDuelResultCacheTtl(entry.dayIndex, entry.slot, now)
}

function readDailyDuelResultCache(dayIndex: number, slot: DailyChallengeSlot, now: number): DailyDuelResultRow[] | null {
  const key = dailyDuelResultCacheKey(dayIndex, slot)
  const memoryEntry = dailyDuelResultCache.get(key)
  if (validDailyDuelResultCacheEntry(memoryEntry, dayIndex, slot, now) &&
      freshDailyDuelResultCacheEntry(memoryEntry, now)) {
    return cloneDailyDuelResultRows(memoryEntry.rows)
  }
  dailyDuelResultCache.delete(key)

  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return null
    const stored: unknown = JSON.parse(raw)
    if (!validDailyDuelResultCacheEntry(stored, dayIndex, slot, now) ||
        !freshDailyDuelResultCacheEntry(stored, now)) {
      localStorage.removeItem(key)
      return null
    }
    const entry = { ...stored, rows: cloneDailyDuelResultRows(stored.rows) }
    dailyDuelResultCache.set(key, entry)
    return cloneDailyDuelResultRows(entry.rows)
  } catch {
    try { localStorage.removeItem(key) } catch { /* localStorage may be unavailable */ }
    return null
  }
}

function pruneDailyDuelResultStorage(currentKey: string, now: number): void {
  const oldestKeptDay = challengeDayIndex(serverMoment(now)) - 1
  for (let index = localStorage.length - 1; index >= 0; index--) {
    const key = localStorage.key(index)
    if (!key?.startsWith(DAILY_DUEL_RESULT_CACHE_PREFIX) || key === currentKey) continue
    const suffix = key.slice(DAILY_DUEL_RESULT_CACHE_PREFIX.length)
    const match = /^(\d+):(main|extra)$/.exec(suffix)
    const storedDay = match ? Number(match[1]) : Number.NaN
    if (!Number.isSafeInteger(storedDay) || storedDay < oldestKeptDay) localStorage.removeItem(key)
  }
}

function writeDailyDuelResultCache(
  dayIndex: number,
  slot: DailyChallengeSlot,
  fetchedAt: number,
  rows: DailyDuelResultRow[],
): void {
  const entry: DailyDuelResultCacheEntry = {
    v: DAILY_DUEL_RESULT_CACHE_VERSION,
    dayIndex,
    slot,
    fetchedAt,
    rows: cloneDailyDuelResultRows(rows),
  }
  dailyDuelResultCache.set(dailyDuelResultCacheKey(dayIndex, slot), entry)

  try {
    const key = dailyDuelResultCacheKey(dayIndex, slot)
    pruneDailyDuelResultStorage(key, fetchedAt)
    localStorage.setItem(key, JSON.stringify(entry))
  } catch {
    // Quota, privacy mode, and unavailable storage must never block the in-memory cache or the UI.
  }
}

interface PendingDailySubmission {
  v: typeof PENDING_SUBMISSIONS_VERSION
  engineVersion: number
  /** Absent on legacy entries so their original server idempotency hash remains unchanged. */
  engineFingerprint?: string
  /** The etag of the first send, null when it had none. Absent on entries of older builds. */
  agendaEtag?: string | null
  /** The last send did not reach the server, so it is due as soon as the connection is back. */
  offline?: boolean
  savedAt: number
  nextAttemptAt: number
  submission: DailyChallengeScoreSubmission
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function validSubmissionId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function validSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

function validPendingTrace(value: unknown): value is DailyChallengeTrace {
  if (!isRecord(value) || Object.keys(value).some((key) => !PENDING_TRACE_KEYS.has(key)) ||
      value.v !== 1 || typeof value.f !== 'string' || !PENDING_FORMATIONS.has(value.f) ||
      !['defensive', 'balanced', 'offensive'].includes(String(value.s)) || !Array.isArray(value.d) || value.d.length > 80) return false
  const validOps = (ops: unknown[]) => ops.every((op) => Array.isArray(op) && (
    (op.length === 1 && op[0] === 'r') ||
    (op.length === 3 && op[0] === 'p' && Number.isInteger(op[1]) && Number(op[1]) >= 0 && Number(op[1]) <= 63 &&
      Number.isInteger(op[2]) && Number(op[2]) >= 0 && Number(op[2]) <= 10) ||
    // Mirrors validTraceOps in daily-challenge-submit, like the signing above.
    (op.length === 3 && op[0] === 's' && Number.isInteger(op[1]) && Number(op[1]) >= 0 && Number(op[1]) <= 10 &&
      Number.isInteger(op[2]) && Number(op[2]) >= 0 && Number(op[2]) <= 10)
  ))
  if (!validOps(value.d)) return false
  if (value.w !== undefined && value.w !== 'decline' && (!Array.isArray(value.w) || value.w.length > 80 || !validOps(value.w))) return false
  return (value.a === undefined || (Number.isInteger(value.a) && Number(value.a) >= 1 && Number(value.a) <= 2)) &&
    (value.e === undefined || value.e === 1) &&
    (value.u === undefined || value.u === 'A' || value.u === 'B')
}

function validPendingSubmission(value: unknown, userId: string): value is DailyChallengeScoreSubmission {
  const slot = value && typeof value === 'object' && 'slot' in value && value.slot === 'extra' ? 'extra' : 'main'
  if (!isRecord(value) || value.userId !== userId || !validSubmissionId(value.submissionId) ||
      typeof value.challengeDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.challengeDate) ||
      (value.slot !== undefined && value.slot !== 'extra') ||
      typeof value.challengeKey !== 'string' || value.challengeKey !== `${value.challengeDate}:${String(value.pool)}${slot === 'extra' ? ':x' : ''}` ||
      !['br', 'en', 'wc', 'lib', 'ch', 'euro', 'season'].includes(String(value.pool)) ||
      typeof value.league !== 'string' || typeof value.mode !== 'string' || !Number.isInteger(value.dailyNumber) || Number(value.dailyNumber) < 1 ||
      typeof value.displayName !== 'string' || typeof value.isMember !== 'boolean' || !validPendingTrace(value.trace)) return false
  const traceSide = (value.trace as DailyChallengeTrace).u
  if (value.duelSide !== undefined && value.duelSide !== null && value.duelSide !== 'A' && value.duelSide !== 'B') return false
  if (value.duelSide && traceSide && value.duelSide !== traceSide) return false
  const duelSide = value.duelSide ?? traceSide ?? null
  const isDailyDuel = challengeDayFromNumber(Number(value.dailyNumber)) >= DAILY_DUEL_CUTOVER_DAY_INDEX
  if ((isDailyDuel && (!traceSide || !duelSide)) || (!isDailyDuel && duelSide !== null)) return false
  const competitionOkay = (
    (value.pool === 'br' && (
      (value.league === 'brasileirao' && ['knockout2002', 'roundRobin', 'copadobrasil'].includes(value.mode as string)) ||
      (value.league === 'brasileirao2026' && value.mode === 'roundRobin')
    )) ||
    (value.pool === 'en' && value.league === 'english' && ['roundRobin', 'facup'].includes(value.mode as string)) ||
    (value.pool === 'wc' && ['selecoes', 'wc2026'].includes(value.league as string) && value.mode === 'worldcup') ||
    (value.pool === 'lib' && value.league === 'libertadores' && value.mode === 'libertadores') ||
    (value.pool === 'ch' && value.league === 'champions' && value.mode === 'champions') ||
    (value.pool === 'euro' && value.league === 'euro' && value.mode === 'euro') ||
    (value.pool === 'season' && ['brasileirao', 'english'].includes(value.league as string) && value.mode === 'season')
  )
  return competitionOkay && ['points', 'wins', 'draws', 'losses', 'goalDifference'].every((key) => Number.isInteger(value[key])) &&
    Number(value.points) === 3 * Number(value.wins) + Number(value.draws) &&
    Number(value.wins) >= 0 && Number(value.draws) >= 0 && Number(value.losses) >= 0 &&
    Number(value.wins) + Number(value.draws) + Number(value.losses) <= 84 &&
    Number(value.goalDifference) >= -1000 && Number(value.goalDifference) <= 1000 &&
    (value.finalPosition === null || (Number.isInteger(value.finalPosition) && Number(value.finalPosition) >= 1)) &&
    typeof value.wonTitle === 'boolean' && typeof value.isPerfect === 'boolean'
}

function readPendingSubmissions(userId: string): PendingDailySubmission[] {
  try {
    const prefix = `${scopedStorageKey(PENDING_SUBMISSIONS_KEY, userId)}:`
    const oldest = Date.now() - PENDING_TTL_MS
    const entries: PendingDailySubmission[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(prefix)) continue
      const raw = localStorage.getItem(key) ?? ''
      if (raw.length === 0 || raw.length > MAX_PENDING_ENTRY_BYTES) {
        localStorage.removeItem(key)
        i -= 1
        continue
      }
      let entry: unknown
      try {
        entry = JSON.parse(raw)
      } catch {
        localStorage.removeItem(key)
        i -= 1
        continue
      }
      if (isRecord(entry) && entry.v === PENDING_SUBMISSIONS_VERSION && Number.isInteger(entry.engineVersion) &&
          typeof entry.savedAt === 'number' && entry.savedAt >= oldest && typeof entry.nextAttemptAt === 'number' &&
          validPendingSubmission(entry.submission, userId)) {
        // Fingerprint metadata can only make replay judgement stricter. Corrupt or pre-feature
        // metadata therefore degrades to omission instead of deleting an otherwise valid score.
        if (entry.engineFingerprint !== undefined && !validSha256(entry.engineFingerprint)) {
          delete entry.engineFingerprint
        }
        if (entry.agendaEtag !== undefined && entry.agendaEtag !== null && !validSha256(entry.agendaEtag)) {
          delete entry.agendaEtag
        }
        entries.push(entry as unknown as PendingDailySubmission)
      } else {
        localStorage.removeItem(key)
        i -= 1
      }
    }
    return entries.sort((left, right) => left.savedAt - right.savedAt).slice(-MAX_PENDING_SUBMISSIONS)
  } catch {
    return []
  }
}

function pendingSubmissionKey(userId: string, submissionId: string): string {
  return `${scopedStorageKey(PENDING_SUBMISSIONS_KEY, userId)}:${submissionId}`
}

function writePendingSubmission(entry: PendingDailySubmission): boolean {
  try {
    localStorage.setItem(
      pendingSubmissionKey(entry.submission.userId, entry.submission.submissionId),
      JSON.stringify(entry),
    )
    return true
  } catch {
    return false
  }
}

export function pendingDailySubmissions(userId: string): DailyChallengeScoreSubmission[] {
  return readPendingSubmissions(userId).map((entry) => entry.submission)
}

export function nextPendingDailyRecoveryDelay(userId: string, now = Date.now()): number | null {
  const due = readPendingSubmissions(userId)
    .map((entry) => Math.max(0, entry.nextAttemptAt - now))
  return due.length ? Math.min(...due) : null
}

// `engineVersion`/`engineFingerprint`: the version the run was played on (its GameConfig stamp),
// kept with the entry so that a retry after the switch to the next version still says which pool
// the trace was drafted on.
export function queuePendingDailySubmission(
  input: DailyChallengeScoreSubmission,
  engineVersion: number = ENGINE_VERSION,
  engineFingerprint: string | null = ENGINE_FINGERPRINT,
): boolean {
  if (!validPendingSubmission(input, input.userId)) return false
  const existing = readPendingSubmissions(input.userId)
  const duplicate = existing.find((entry) => entry.submission.submissionId === input.submissionId)
  if (duplicate) return true
  const sameChallenge = existing.filter((entry) => entry.submission.challengeKey === input.challengeKey)
  let kept = existing
  if (sameChallenge.length >= MAX_PENDING_PER_CHALLENGE) {
    removePendingDailySubmission(input.userId, sameChallenge[0].submission.submissionId)
    kept = kept.filter((entry) => entry !== sameChallenge[0])
  }
  if (kept.length >= MAX_PENDING_SUBMISSIONS) {
    removePendingDailySubmission(input.userId, kept[0].submission.submissionId)
  }
  return writePendingSubmission({
    v: PENDING_SUBMISSIONS_VERSION,
    engineVersion,
    ...(engineFingerprint ? { engineFingerprint } : {}),
    agendaEtag: firstAgendaEtag(input),
    savedAt: Date.now(),
    nextAttemptAt: 0,
    // The server derives profile/member fields; avoid persisting unnecessary display data.
    submission: {
      ...input,
      displayName: '',
      isMember: false,
      duelSide: input.duelSide ?? input.trace?.u ?? null,
    },
  })
}

function removePendingDailySubmission(userId: string, submissionId: string): void {
  try {
    localStorage.removeItem(pendingSubmissionKey(userId, submissionId))
  } catch { /* keep for the next recovery */ }
}

const deferredListeners = new Set<(userId: string) => void>()

/** Calls `listener` each time a send fails and its result stays in the outbox for later. */
export function onDailySubmissionDeferred(listener: (userId: string) => void): () => void {
  deferredListeners.add(listener)
  return () => { deferredListeners.delete(listener) }
}

function deferPendingDailySubmission(userId: string, submissionId: string, delayMs: number, offline: boolean): void {
  const entry = readPendingSubmissions(userId).find((candidate) => candidate.submission.submissionId === submissionId)
  if (!entry || !writePendingSubmission({ ...entry, offline, nextAttemptAt: Date.now() + delayMs })) return
  for (const listener of [...deferredListeners]) listener(userId)
}

/** The connection is back: the results that failed for lack of it no longer wait for their time. */
export function releaseOfflineDailySubmissions(userId: string): void {
  for (const entry of readPendingSubmissions(userId)) {
    if (entry.offline === true && entry.nextAttemptAt > 0) writePendingSubmission({ ...entry, nextAttemptAt: 0 })
  }
}

export function createDailyChallengeTrace(input: {
  formationId: string
  style: PlayStyle
  attempt?: number
  encyclopedia?: boolean
  duelSide?: DailyDuelSide
}): DailyChallengeTrace {
  const encyclopedia = input.encyclopedia === true
  return {
    v: 1,
    f: input.formationId,
    s: input.style,
    ...(input.attempt && input.attempt > 0 ? { a: input.attempt } : {}),
    ...(encyclopedia ? { e: 1 as const } : {}),
    ...(input.duelSide ? { u: input.duelSide } : {}),
    d: [],
  }
}

/** Records the pre-draft Daily Duel choice without disturbing the existing draft op stream. */
export function setDailyTraceDuelSide(trace: DailyChallengeTrace, side: DailyDuelSide): DailyChallengeTrace {
  if (trace.u === side && trace.q === undefined) return trace
  const ready = { ...trace }
  delete ready.q
  return { ...ready, u: side }
}

/**
 * Marks the shared trace object before the Daily Duel draft is persisted. The in-place update is
 * intentional: App owns this object and the fenced start-flow API cannot replace App's state value.
 */
export function markDailyTraceDuelChoicePending(trace: DailyChallengeTrace): DailyChallengeTrace {
  if (!trace.u) trace.q = 1
  return trace
}

export function createDailySubmissionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'))
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`
}

export function appendDailyTraceReroll(trace: DailyChallengeTrace, stage: DailyTraceStage = 'draft'): DailyChallengeTrace {
  if (stage === 'worldCup') {
    return { ...trace, w: [...(Array.isArray(trace.w) ? trace.w : []), ['r']] }
  }
  return { ...trace, d: [...trace.d, ['r']] }
}

export function appendDailyTracePick(
  trace: DailyChallengeTrace,
  playerIndex: number,
  slotIndex: number,
  stage: DailyTraceStage = 'draft',
): DailyChallengeTrace {
  const op: DailyTraceDraftOp = ['p', playerIndex, slotIndex]
  if (stage === 'worldCup') {
    return { ...trace, w: [...(Array.isArray(trace.w) ? trace.w : []), op] }
  }
  if (trace.q === 1 && !trace.d.some((draftOp) => draftOp[0] === 'p')) {
    const side: DailyDuelSide | undefined = playerIndex === 0 ? 'A' : playerIndex === 1 ? 'B' : undefined
    if (side) {
      const ready = { ...trace }
      delete ready.q
      return { ...ready, u: side, d: [...trace.d, op] }
    }
  }
  return { ...trace, d: [...trace.d, op] }
}

/**
 * Records the move of a signed player to another slot. Call it only for a move the draft applied
 * (`swapDraftSlots` returned a new state): the server replays the trace with the same rule and
 * refuses a move it would not have offered.
 */
export function appendDailyTraceSwap(
  trace: DailyChallengeTrace,
  fromSlot: number,
  toSlot: number,
  stage: DailyTraceStage = 'draft',
): DailyChallengeTrace {
  const op: DailyTraceDraftOp = ['s', fromSlot, toSlot]
  if (stage === 'worldCup') {
    return { ...trace, w: [...(Array.isArray(trace.w) ? trace.w : []), op] }
  }
  return { ...trace, d: [...trace.d, op] }
}

/**
 * Whether the draft screen may still take a move in this stage of a Daily run: the trace keeps
 * room for the signings and the re-rolls that are left (DRAFT_TRACE_SWAPS_MAX). A run without a
 * trace (null) has no server replay and no cap. At `false` the screen refuses the move and says why.
 */
export function dailyTraceAllowsSwap(trace: DailyChallengeTrace | null | undefined, stage: DailyTraceStage = 'draft'): boolean {
  if (!trace) return true
  const ops = stage === 'worldCup' ? (Array.isArray(trace.w) ? trace.w : []) : trace.d
  return draftTraceSwapsLeft(ops) > 0
}

export function markDailyTraceWorldCupDeclined(trace: DailyChallengeTrace): DailyChallengeTrace {
  return { ...trace, w: 'decline' }
}

export function dailyChallengeDateIso(dayIndex: number): string {
  return new Date(dayIndex * DAY_MS + ROLLOVER_MS).toISOString().slice(0, 10)
}

export function dailyChallengeKey(
  dayIndex: number,
  pool: DailyGroup,
  slot: DailyChallengeSlot = 'main',
): string {
  return `${dailyChallengeDateIso(dayIndex)}:${pool}${slot === 'extra' ? ':x' : ''}`
}

export function dailyChallengeIdentity(args: {
  dayIndex: number
  pool: DailyGroup
  dailyNumber: number
  league: League
  mode: Mode
  slot?: DailyChallengeSlot
}): DailyChallengeIdentity {
  // Home still supplies the selected legacy tab here. From the Duel cutover onward the pool is a
  // property of the day, so canonicalize it at the identity boundary without changing old keys.
  const slot = args.slot ?? 'main'
  const canonicalChallenge = slot === 'extra'
    ? dailyExtraChallengeFor(args.dayIndex)
    : dailyChallengeFor(args.pool, args.dayIndex)
  const pool = args.dayIndex >= DAILY_DUEL_CUTOVER_DAY_INDEX && canonicalChallenge
    ? canonicalChallenge.group
    : args.pool
  return {
    challengeDate: dailyChallengeDateIso(args.dayIndex),
    challengeKey: dailyChallengeKey(args.dayIndex, pool, slot),
    pool,
    dailyNumber: args.dailyNumber,
    league: args.league,
    mode: args.mode,
    ...(slot === 'extra' ? { slot: 'extra' as const } : {}),
  }
}

function positionScore(position: number | null): number {
  return position && position > 0 ? 1000 - position : 0
}

function comparable(score: DailyChallengeScoreFields): number[] {
  return [
    score.points,
    score.goalDifference,
    score.wins,
    score.wonTitle ? 1 : 0,
    score.isPerfect ? 1 : 0,
    positionScore(score.finalPosition),
    -score.losses,
    -score.draws,
  ]
}

function fieldsFromRow(row: DailyChallengeScoreRow): DailyChallengeScoreFields {
  return {
    points: row.points,
    wins: row.wins,
    draws: row.draws,
    losses: row.losses,
    goalDifference: row.goal_difference,
    finalPosition: row.final_position,
    wonTitle: row.won_title,
    isPerfect: row.is_perfect,
  }
}

export function compareDailyChallengeScores(a: DailyChallengeScoreFields, b: DailyChallengeScoreFields): number {
  const left = comparable(a)
  const right = comparable(b)
  for (let i = 0; i < left.length; i++) {
    const diff = left[i] - right[i]
    if (diff !== 0) return diff
  }
  return 0
}

export function shouldReplaceDailyChallengeScore(candidate: DailyChallengeScoreFields, current: DailyChallengeScoreFields): boolean {
  return compareDailyChallengeScores(candidate, current) > 0
}

export function sortDailyChallengeRows(rows: DailyChallengeScoreRow[]): DailyChallengeScoreRow[] {
  return [...rows].sort((a, b) => {
    const score = compareDailyChallengeScores(fieldsFromRow(b), fieldsFromRow(a))
    if (score !== 0) return score
    return a.created_at.localeCompare(b.created_at) || a.display_name.localeCompare(b.display_name)
  })
}

export async function fetchDailyChallengeLeaderboard(
  identity: DailyChallengeIdentity,
  userId: string | null,
  options: DailyChallengeLeaderboardFetchOptions = {},
): Promise<DailyChallengeLeaderboardResult> {
  const limit = options.limit ?? DAILY_LEADERBOARD_PAGE_SIZE
  const offset = options.offset ?? 0
  const includeOwnRow = options.includeOwnRow ?? true
  if (offset === 0 && limit <= DAILY_LEADERBOARD_PAGE_SIZE && includeOwnRow) {
    const snapshot = cachedDailyHomeLeaderboard(identity, userId)
    if (snapshot) {
      return { ...snapshot, rows: snapshot.rows.slice(0, limit) }
    }
  }
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, rows: [], ownRow: null, error: 'cloud-disabled' }

  const topQuery = supabase
    .from(TABLE)
    .select('*')
    .eq('challenge_key', identity.challengeKey)
    .or('verified.is.null,verified.eq.true')
    .order('points', { ascending: false })
    .order('goal_difference', { ascending: false })
    .order('wins', { ascending: false })
    .order('won_title', { ascending: false })
    .order('is_perfect', { ascending: false })
    .order('final_position', { ascending: true, nullsFirst: false })
    .order('losses', { ascending: true })
    .order('draws', { ascending: true })
    .order('created_at', { ascending: true })
    .range(offset, offset + limit - 1)

  const ownQuery = userId && includeOwnRow
    ? supabase.from(TABLE).select('*').eq('challenge_key', identity.challengeKey).eq('user_id', userId).or('verified.is.null,verified.eq.true').maybeSingle()
    : Promise.resolve({ data: null, error: null })

  const [top, own] = await Promise.all([topQuery, ownQuery])
  if (top.error) return { ok: false, rows: [], ownRow: null, error: top.error.message }
  if (own.error) return { ok: false, rows: [], ownRow: null, error: own.error.message }

  return {
    ok: true,
    rows: sortDailyChallengeRows((top.data ?? []) as DailyChallengeScoreRow[]),
    ownRow: (own.data ?? null) as DailyChallengeScoreRow | null,
  }
}

function dailyAttemptTarget(challengeKey: string): {
  group: DailyGroup
  dayIndex: number
  slot: DailyChallengeSlot
} | null {
  const match = /^(\d{4}-\d{2}-\d{2}):(br|en|wc|lib|ch|euro|season|sbr|sen)(:x)?$/.exec(challengeKey)
  if (!match) return null
  const timestamp = Date.parse(`${match[1]}T12:00:00.000Z`)
  if (!Number.isFinite(timestamp)) return null
  const dayIndex = challengeDayIndex(timestamp)
  const group = match[2] as DailyGroup
  const slot: DailyChallengeSlot = match[3] ? 'extra' : 'main'
  return dailyChallengeKey(dayIndex, group, slot) === challengeKey ? { group, dayIndex, slot } : null
}

// Reconciliation read: the authoritative "attempts used today" from the server submission quota.
// Reconcile here as well as at Home's positive-count call so an authoritative zero can restore a
// first rejected attempt. The persistence seam keeps raises unconditional and guards every lower.
export async function fetchDailyAttemptsUsed(
  challengeKey: string,
  scope?: StorageScope,
): Promise<number | null> {
  const capturedScope = scope === undefined ? activeStorageUser() : scope
  const cached = cachedDailyHomeAttempts(challengeKey, capturedScope)
  if (cached !== undefined) {
    const target = dailyAttemptTarget(challengeKey)
    if (target && capturedScope && typeof cached === 'number') {
      reconcileDailyAttempts(target.group, target.dayIndex, cached, capturedScope, target.slot)
    }
    return cached
  }
  const supabase = await getSupabase()
  if (!supabase) return null
  if (scope !== undefined && scope !== null) {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
    if (sessionError || sessionData.session?.user.id !== scope) return null
  }
  const answer: RpcAnswer = await supabase.rpc('daily_challenge_attempts_used', { p_challenge_key: challengeKey })
  const { data, error } = answer
  if (error || typeof data !== 'number') return null
  const target = dailyAttemptTarget(challengeKey)
  const scopeStillCurrent = scope !== undefined || activeStorageUser() === capturedScope
  if (target && capturedScope && scopeStillCurrent) {
    reconcileDailyAttempts(target.group, target.dayIndex, data, capturedScope, target.slot)
  }
  return data
}

export async function fetchDailyDuelResult(
  dayIndex: number,
  slot: DailyChallengeSlot = 'main',
): Promise<DailyDuelResult> {
  if (!Number.isSafeInteger(dayIndex) || dayIndex < 0) {
    return { ok: false, rows: [], error: 'invalid-day-index' }
  }
  const now = Date.now()
  const snapshot = cachedDailyHomeDuelResult(dayIndex, slot)
  if (snapshot) return snapshot
  const cachedRows = readDailyDuelResultCache(dayIndex, slot, now)
  if (cachedRows) return { ok: true, rows: cachedRows }

  const supabase = await getSupabase()
  if (!supabase) return { ok: false, rows: [], error: 'cloud-disabled' }

  const params = slot === 'extra'
    ? { p_day_index: dayIndex, p_slot: 'extra' }
    : { p_day_index: dayIndex }
  const answer: RpcAnswer = await supabase.rpc('daily_duel_result', params)
  const { data, error } = answer
  if (error) return { ok: false, rows: [], error: error.message }
  const rows: unknown = data ?? []
  if (!validDailyDuelResultRows(rows)) return { ok: false, rows: [], error: 'invalid-response' }
  writeDailyDuelResultCache(dayIndex, slot, now, rows)
  return { ok: true, rows }
}

/**
 * Which published agenda this score was played against, when we can prove it.
 *
 * Keyed on THIS submission's own day, not on "is it fresh". A recovered outbox entry is replayed
 * with its original payload, so asking for today's etag would attach today's agenda to an older
 * challenge_date; the server would read that as skew and downgrade an honest, fully replayable
 * score to permanently unverified. Both agenda caches return null unless the published row is for
 * this exact day, so a stale entry sends nothing.
 */
function publishedAgendaEtag(input: DailyChallengeScoreSubmission): string | null {
  const slot = input.slot === 'extra' ? 'extra' : 'main'
  const dayIndex = challengeDayFromNumber(input.dailyNumber)
  return dailyHomeAgendaEtag(slot, dayIndex) ?? dailyAgendaEtag(slot, dayIndex)
}

/** The etag each submission of this page was sent with, for when the outbox cannot be written. */
const sentAgendaEtags = new Map<string, string | null>()

function firstAgendaEtag(input: DailyChallengeScoreSubmission): string | null {
  const sent = sentAgendaEtags.get(submissionKey(input))
  return sent === undefined ? publishedAgendaEtag(input) : sent
}

/**
 * The etag every send of this submission carries. The server hashes it into the idempotency key of
 * the submission id, so a resend with another etag is refused as a reused id and the result is lost.
 */
function pinnedAgendaEtag(input: DailyChallengeScoreSubmission): string | null {
  const entry = readPendingSubmissions(input.userId)
    .find((candidate) => candidate.submission.submissionId === input.submissionId)
  const etag = entry?.agendaEtag === undefined ? firstAgendaEtag(input) : entry.agendaEtag
  sentAgendaEtags.set(submissionKey(input), etag)
  if (entry && entry.agendaEtag === undefined) writePendingSubmission({ ...entry, agendaEtag: etag })
  return etag
}

export async function submitDailyChallengeScore(
  input: DailyChallengeScoreSubmission,
  engineVersion: number = ENGINE_VERSION,
  engineFingerprint: string | null = ENGINE_FINGERPRINT,
  etag: string | null = publishedAgendaEtag(input),
): Promise<DailyChallengeSubmitResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }

  if (!input.trace) return { ok: false, error: 'missing-replay-trace' }
  const duelSide = input.duelSide ?? input.trace.u ?? null
  if (input.duelSide && input.trace.u && input.duelSide !== input.trace.u) {
    return { ok: false, error: 'invalid-duel-side' }
  }
  const isDailyDuel = challengeDayFromNumber(input.dailyNumber) >= DAILY_DUEL_CUTOVER_DAY_INDEX
  if (isDailyDuel && (!duelSide || !input.trace.u)) return { ok: false, error: 'missing-duel-side' }
  if (!isDailyDuel && duelSide) return { ok: false, error: 'invalid-duel-side' }
  // `getSession` is local/cache-backed. Checking before every retry avoids sending account A's
  // completion with account B's freshly swapped bearer; the Edge Function repeats this check.
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
  if (sessionError || sessionData.session?.user.id !== input.userId) {
    return { ok: false, error: 'auth-session-changed' }
  }
  const answer: { data: unknown; error: unknown } = await supabase.functions.invoke('daily-challenge-submit', {
    body: {
      submissionId: input.submissionId,
      expectedUserId: input.userId,
      challengeKey: input.challengeKey,
      challengeDate: input.challengeDate,
      pool: input.pool,
      dailyNumber: input.dailyNumber,
      league: input.league,
      mode: input.mode,
      points: input.points,
      wins: input.wins,
      draws: input.draws,
      losses: input.losses,
      goalDifference: input.goalDifference,
      finalPosition: input.finalPosition,
      wonTitle: input.wonTitle,
      isPerfect: input.isPerfect,
      duelSide,
      trace: input.trace,
      clientBuildId: CLIENT_BUILD_ID,
      // A recovered outbox entry keeps the engine version that recorded its trace; the server
      // accepts stale versions fail-open instead of replaying them under the wrong engine.
      engineVersion,
      // Legacy outbox entries omit this field so their already-established idempotency hash does
      // not change during recovery. New completions bind the exact engine content that played them.
      ...(engineFingerprint ? { engineFingerprint } : {}),
      ...(etag ? { agendaEtag: etag } : {}),
    },
  })
  const { data, error } = answer
  const response = data && typeof data === 'object'
    ? data as {
        ok?: boolean
        row?: DailyChallengeScoreRow | null
        error?: string
        engineVersion?: unknown
        engineFingerprint?: unknown
        clientBuildId?: unknown
        engineSchedule?: unknown
      }
    : null
  // The server answers a run of a compatible older build with the fingerprint that run declares, not
  // with its own. For a run recovered from the outbox that is neither this build's nor the server's,
  // so it says nothing about what the server runs now.
  const echoesOlderRun = engineFingerprint !== null && engineFingerprint !== ENGINE_FINGERPRINT
    && response?.engineFingerprint === engineFingerprint
  if (echoesOlderRun) noteServerEngineSchedule(response?.engineSchedule)
  else noteServerEngine(response?.engineVersion, response?.engineFingerprint, response?.clientBuildId, undefined, response?.engineSchedule)
  if (error) return { ok: false, error: await functionErrorMessage(error) }
  if (!response?.ok) return { ok: false, error: response?.error ?? 'daily-submit-failed' }
  invalidateDailyHomeSnapshot(input.userId)
  invalidateDailyDuelResultCache(
    challengeDayFromNumber(input.dailyNumber),
    input.slot === 'extra' ? 'extra' : 'main',
  )
  return { ok: true, row: response.row ?? null }
}

function retryableDailySubmitError(error?: string): boolean {
  if (!error || error === 'cloud-disabled' || error === 'missing-replay-trace') return false
  const lower = error.toLowerCase()
  if (['attempt-limit', 'quota', 'rate-limit', '429', 'unauthorized', 'forbidden', 'invalid', 'mismatch', 'unsupported'].some((marker) => lower.includes(marker))) return false
  return ['network', 'fetch', 'failed to send', 'timeout', 'temporar', 'unavailable', 'non-2xx', '503', 'compute'].some((marker) => lower.includes(marker))
}

/** The words of supabase-js, and of each browser engine, for a request that got no answer. */
function neverReachedServer(error: string): boolean {
  return ['failed to send', 'failed to fetch', 'load failed', 'network'].some((marker) => error.includes(marker))
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// Exact server rejection codes that deterministically refuse this immutable payload: a proven
// replay contradiction or a structurally impossible request our own client never produces.
// Everything else — network failures, 5xx, auth blips ("Invalid JWT"), engine-version skew,
// clock skew around the daily rollover ('invalid-challenge', unless the day has closed for good:
// refusedForGood) — is retained for a deferred retry so a legitimate result is never silently
// discarded (anticheat is fail-open).
const TERMINAL_DAILY_SUBMIT_ERRORS = new Set([
  'replay-mismatch', 'invalid-trace', 'invalid-score', 'invalid-challenge-competition',
  'invalid-duel-side', 'missing-duel-side',
  'invalid-submission-id', 'invalid-json', 'request-too-large',
  'missing-replay-trace', 'method-not-allowed',
])

// `invalid-challenge` is also what a clock ahead of the server gets just before the rollover, and
// that run is taken minutes later. Only a day that has left the window can never be taken.
function refusedForGood(input: DailyChallengeScoreSubmission, error: string): boolean {
  if (TERMINAL_DAILY_SUBMIT_ERRORS.has(error)) return true
  if (error !== 'invalid-challenge') return false
  const now = serverNow()
  const currentDayIndex = input.slot === 'extra' ? extraChallengeDayIndex(now) : challengeDayIndex(now)
  return challengeDayFromNumber(input.dailyNumber) < currentDayIndex - DAILY_RANKED_DAYS_BACK
}

const submissionKey = ({ userId, submissionId }: Pick<DailyChallengeScoreSubmission, 'userId' | 'submissionId'>) => `${userId}:${submissionId}`

/** What the server already answered to this submission, or undefined while it still has to be sent. */
export function settledDailySubmission(userId: string, submissionId: string): DailyChallengeSubmitResult | undefined {
  return settledSubmissions.get(submissionKey({ userId, submissionId }))
}

async function settlePendingSubmission(
  input: DailyChallengeScoreSubmission,
  result: DailyChallengeSubmitResult,
): Promise<void> {
  if (result.ok) {
    settledSubmissions.set(submissionKey(input), result)
    removePendingDailySubmission(input.userId, input.submissionId)
    return
  }
  const lower = (result.error ?? '').trim().toLowerCase()
  const terminal = refusedForGood(input, lower) ||
    lower.includes('submission id reused') || lower.includes('submission quota exceeded') ||
    lower.includes('attempt-limit')
  if (terminal) {
    settledSubmissions.set(submissionKey(input), result)
    removePendingDailySubmission(input.userId, input.submissionId)
    if (lower === 'replay-mismatch') {
      try {
        await fetchDailyAttemptsUsed(input.challengeKey, input.userId)
      } catch { /* the next Home reconciliation will retry the authoritative read */ }
    }
    return
  }
  const retryDelay = lower.includes('replay-rate-limit') ? 60 * 60_000
    : lower.includes('auth') || lower.includes('account-mismatch') || lower.includes('unauthorized') ? 30_000
      : 5 * 60_000
  deferPendingDailySubmission(input.userId, input.submissionId, retryDelay, neverReachedServer(lower))
}

async function runDailyChallengeScoreWithRetry(
  input: DailyChallengeScoreSubmission,
  retryDelaysMs: readonly number[] = [1_000, 3_000, 10_000],
  engineVersion: number = ENGINE_VERSION,
  engineFingerprint: string | null = ENGINE_FINGERPRINT,
): Promise<DailyChallengeSubmitResult> {
  // Best-effort durability: when the outbox write fails (storage quota, private mode) the network
  // submission still runs — losing the local retry safety net is bad, silently losing the result
  // without ever contacting the server would be worse.
  queuePendingDailySubmission(input, engineVersion, engineFingerprint)
  const etag = pinnedAgendaEtag(input)
  let result: DailyChallengeSubmitResult
  try {
    result = await submitDailyChallengeScore(input, engineVersion, engineFingerprint, etag)
  } catch (error) {
    result = { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  for (const delay of retryDelaysMs) {
    if (result.ok || !retryableDailySubmitError(result.error)) {
      await settlePendingSubmission(input, result)
      return result
    }
    await wait(delay)
    try {
      result = await submitDailyChallengeScore(input, engineVersion, engineFingerprint, etag)
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  await settlePendingSubmission(input, result)
  return result
}

export function submitDailyChallengeScoreWithRetry(
  input: DailyChallengeScoreSubmission,
  retryDelaysMs: readonly number[] = [1_000, 3_000, 10_000],
  engineVersion: number = ENGINE_VERSION,
  engineFingerprint: string | null = ENGINE_FINGERPRINT,
): Promise<DailyChallengeSubmitResult> {
  const key = submissionKey(input)
  const existing = submissionFlights.get(key)
  if (existing) return existing
  const flight = runDailyChallengeScoreWithRetry(input, retryDelaysMs, engineVersion, engineFingerprint)
    .finally(() => submissionFlights.delete(key))
  submissionFlights.set(key, flight)
  return flight
}

export async function recoverPendingDailySubmission(userId: string): Promise<DailyChallengeSubmitResult> {
  let lastResult: DailyChallengeSubmitResult = { ok: true, skipped: true }
  for (let recovered = 0; recovered < MAX_PENDING_PER_CHALLENGE; recovered++) {
    const entries = readPendingSubmissions(userId)
    const pending = entries.find((entry) => entry.nextAttemptAt <= Date.now())
    if (!pending) return lastResult
    // Each completion already had its in-session retry window. Recovery drains at most three due
    // UUIDs with one call apiece and stops at the first retained failure, keeping boot load bounded.
    // Entries recorded by an older build are flushed with their original engine version; the server
    // accepts them fail-open (verified = null) instead of replaying under the wrong engine.
    lastResult = await submitDailyChallengeScoreWithRetry(
      pending.submission,
      [],
      pending.engineVersion,
      pending.engineFingerprint ?? null,
    )
    if (!lastResult.ok) {
      const retained = readPendingSubmissions(userId)
        .some((entry) => entry.submission.submissionId === pending.submission.submissionId)
      if (retained) return lastResult
    }
  }
  return lastResult
}
