export declare function challengeDayIndex(nowMs: number): number;
export const ENGINE_VERSION: number
// src/engine/engineVersion.ts: the version before ENGINE_VERSION, still played by rooms, Dailies and
// saved games that started on it, and the moment ENGINE_VERSION goes live (the fallback of the
// database's engine_version_starts_at).
export const PREVIOUS_ENGINE_VERSION: number
export const SUPPORTED_ENGINE_VERSIONS: readonly number[]
export const ENGINE_VERSION_STARTS_AT: string
export function isSupportedEngineVersion(value: unknown): value is number
export function engineVersionAt(atMs: number, startsAtMs?: number): number
export function engineVersionForDailyDay(dayIndex: number, startsAtMs?: number): number

// sha256 over the engine module graph plus src/data/squads/**. Finer-grained than ENGINE_VERSION:
// it catches result-affecting edits that nobody remembered to bump the integer for.
export const ENGINE_FINGERPRINT: string
export const MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS: readonly string[]
export function multiplayerRolloutFingerprintCompatible(fingerprint: unknown): fingerprint is string

export const MULTIPLAYER_SCORER_ROWS_MAX: number
export const MULTIPLAYER_ASSIST_ROWS_MAX: number

export interface ReplayPoolData {
  engineVersion?: number
  pool?: string
  generatedAt?: string
  pools: Record<string, unknown[]>
}

// The day's published challenge. Supplying it makes the verifier validate against the SERVER's
// agenda instead of recomputing one from whatever code this bundle happens to contain — the only
// way a client on an older agenda can be judged fairly rather than rejected as a mismatch.
export interface AuthoritativeDailyChallenge {
  group: string
  league: string
  mode: string
  formationId: string
  style: string
  seed: number
  dayIndex: number
  number: number
  stars: boolean
  encyclopedia: boolean | null
  duel?: unknown
}

export function validateDailyChallengeIdentity(
  row: {
    challenge_date: string
    challenge_key: string
    pool: string
    daily_number: number
    league: string
    mode: string
  },
  authoritative?: AuthoritativeDailyChallenge | null,
): boolean

export function verifyDailyChallengeReplay(
  row: unknown,
  rawTrace: unknown,
  options: { paidEntitled: boolean; authoritativeChallenge?: AuthoritativeDailyChallenge | null },
  replayPools: ReplayPoolData,
): Promise<
  | { status: 'match'; score: unknown }
  | { status: 'mismatch'; reason: string; score?: unknown }
  | { status: 'indeterminate'; reason: string }
>

export function buildAuthoritativeMultiplayerLiveRound(
  room: Record<string, unknown>,
  players: Record<string, unknown>[],
  speed?: 'normal' | 'fast',
): Record<string, unknown> | null

export function buildAuthoritativeMultiplayerAutoDrafts(
  room: Record<string, unknown>,
  players: Record<string, unknown>[],
  pools: ReplayPoolData,
): Record<string, unknown>[]

export type MultiplayerDraftTraceOp = ['r'] | ['p', number, number] | ['s', number, number]

export function sanitizeDraftTraceOps(value: unknown): MultiplayerDraftTraceOp[] | null

export function isDraftTraceOpsPrefix(
  prefix: readonly MultiplayerDraftTraceOp[],
  ops: readonly MultiplayerDraftTraceOp[],
): boolean

export function verifyMultiplayerDraftTrace(
  room: Record<string, unknown>,
  player: Record<string, unknown>,
  trace: unknown,
  xi: unknown,
  paidEntitled: boolean,
  pools: ReplayPoolData,
  storedOps?: unknown,
):
  | { status: 'match'; xi: Record<string, unknown>[] }
  | { status: 'mismatch' | 'indeterminate'; reason: string }
