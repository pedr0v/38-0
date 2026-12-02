// Which engine version is live, on the server (src/engine/engineVersion.ts).
//
// The edge functions ship one day ahead of ENGINE_VERSION: until it starts they play
// PREVIOUS_ENGINE_VERSION, and the switch happens by itself, with no deploy. The moment is the
// start of season 7, read from the database (public.engine_version_starts_at, migration
// multiplayer_engine_v8), so the season calendar moves it if the calendar moves. Each instance
// keeps the answer for a few minutes; until the first answer, or when the database does not
// answer, ENGINE_VERSION_STARTS_AT stands in.
//
// The version is chosen when something starts and then belongs to it: a room keeps
// multiplayer_rooms.engine_version, a Daily plays the version of its day. An answer about one of
// them says that version in `engineVersion` (responseEngineVersion below). Every response also
// carries `engineSchedule`, from which the clients take the same moment (src/engineSchedule.ts).
import {
  ENGINE_VERSION,
  ENGINE_VERSION_STARTS_AT_MS,
  engineVersionAt,
  engineVersionForDailyDay,
  isSupportedEngineVersion,
} from '../../../src/engine/engineVersion.ts'

type RpcResult = { data: unknown; error: { message: string } | null }
export interface EngineScheduleRpc {
  rpc(fn: 'engine_version_starts_at', args: { p_engine_version: number }): PromiseLike<RpcResult>
}

const FRESH_MS = 5 * 60_000
const RETRY_AFTER_FAILURE_MS = 60_000

let startsAtMs: number | null = null
let checkedAt = Number.NEGATIVE_INFINITY
let nextCheckAt = Number.NEGATIVE_INFINITY
let inflight: Promise<void> | null = null

/** Reads the start of ENGINE_VERSION from the database when the cached value is stale. Never throws. */
export function refreshEngineSchedule(db: EngineScheduleRpc, now: number = Date.now()): Promise<void> {
  if (now < nextCheckAt) return Promise.resolve()
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const { data, error } = await db.rpc('engine_version_starts_at', { p_engine_version: ENGINE_VERSION })
      if (error) throw new Error(error.message)
      const ms = typeof data === 'string' ? Date.parse(data) : Number.NaN
      // A null answer (no season 7 in the calendar) keeps the constant.
      startsAtMs = Number.isFinite(ms) ? ms : null
      checkedAt = now
      nextCheckAt = now + FRESH_MS
    } catch (error) {
      // Fail open to the constant, and keep the last good answer if there is one.
      console.warn('[engine-schedule] engine_version_starts_at unavailable', error instanceof Error ? error.message : String(error))
      nextCheckAt = now + RETRY_AFTER_FAILURE_MS
    } finally {
      inflight = null
    }
  })()
  return inflight
}

export function engineVersionStartsAtMs(): number {
  return startsAtMs ?? ENGINE_VERSION_STARTS_AT_MS
}

/** The version a room created, or a game started, now plays. */
export function liveEngineVersion(now: number = Date.now()): number {
  return engineVersionAt(now, engineVersionStartsAtMs())
}

/** The version of the Daily of a day (`challengeDayIndex`). */
export function dailyEngineVersion(dayIndex: number): number {
  return engineVersionForDailyDay(dayIndex, engineVersionStartsAtMs())
}

/**
 * The `engineVersion` field of a response.
 *
 * An answer about something that already exists (a room, a Daily) carries the version that thing
 * plays (`startedOn`): a client of the build before, which reads a higher version as "update", is
 * not stopped in what it began by the answers about it. Any other answer carries the version live
 * now, which is the one a new game starts on, and that client reads the update there. A version
 * this build does not play (a room that is closed as incompatible) says nothing about the answer,
 * so it reads as live too.
 */
export function responseEngineVersion(startedOn?: unknown, now: number = Date.now()): number {
  return isSupportedEngineVersion(startedOn) ? startedOn : liveEngineVersion(now)
}

/** The `engineSchedule` field of every response. */
export function engineScheduleStamp(): { version: number; startsAt: string } {
  return { version: ENGINE_VERSION, startsAt: new Date(engineVersionStartsAtMs()).toISOString() }
}

export function engineScheduleCheckedAtForTests(): number {
  return checkedAt
}

export function resetEngineScheduleForTests(): void {
  startsAtMs = null
  checkedAt = Number.NEGATIVE_INFINITY
  nextCheckAt = Number.NEGATIVE_INFINITY
  inflight = null
}
