// Which engine version a new game plays, on the client.
//
// The build plays two versions (src/engine/engineVersion.ts): PREVIOUS_ENGINE_VERSION until
// ENGINE_VERSION starts, at the start of season 7, and ENGINE_VERSION from then on. The moment
// comes from the server: every multiplayer-room and daily-challenge-submit response carries
// `engineSchedule: { version, startsAt }`, read from the database by the edge functions. Until the
// client has heard from the server, the constant ENGINE_VERSION_STARTS_AT stands in. The clock is
// the server clock (serverClock.ts), so a device with a wrong clock switches with everybody else.
//
// The version is chosen once, when something starts, and then belongs to it: a solo game or a
// friend challenge stamps it on its GameConfig, a Daily takes the version of its day, a room keeps
// `multiplayer_rooms.engine_version`. A game started at 23h59 ends on the version it began with.
import {
  ENGINE_VERSION,
  ENGINE_VERSION_STARTS_AT_MS,
  PREVIOUS_ENGINE_VERSION,
  engineVersionAt,
  engineVersionForDailyDay,
  isSupportedEngineVersion,
} from './engine/engineVersion'
import { serverNow } from './serverClock'

let serverStartsAtMs: number | null = null

/** Records the server's `engineSchedule`. Only a schedule of this build's ENGINE_VERSION counts. */
export function noteServerEngineSchedule(schedule: unknown): void {
  if (!schedule || typeof schedule !== 'object') return
  const { version, startsAt } = schedule as { version?: unknown; startsAt?: unknown }
  if (version !== ENGINE_VERSION || typeof startsAt !== 'string') return
  const ms = Date.parse(startsAt)
  if (Number.isFinite(ms)) serverStartsAtMs = ms
}

export function engineVersionStartsAtMs(): number {
  return serverStartsAtMs ?? ENGINE_VERSION_STARTS_AT_MS
}

/** The version a game that starts now plays. */
export function activeEngineVersion(now: number = serverNow()): number {
  return engineVersionAt(now, engineVersionStartsAtMs())
}

/** The version of the Daily of a day (`challengeDayIndex`), whatever the time it is played. */
export function dailyEngineVersion(dayIndex: number): number {
  return engineVersionForDailyDay(dayIndex, engineVersionStartsAtMs())
}

/**
 * The version of a saved game, read from storage (src/persistence.ts stamps it on load). A save
 * without a stamp predates engine v8, whose build added the stamp, so it is a v7 game.
 */
export function storedEngineVersion(stamp: unknown): number {
  if (stamp === undefined || stamp === null) return PREVIOUS_ENGINE_VERSION
  return gameEngineVersion(stamp)
}

/**
 * The version of a running game: its stamp when this build plays it. Every config of the app is
 * stamped (a new game, a room, a save once loaded); anything else plays ENGINE_VERSION.
 */
export function gameEngineVersion(stamp: unknown): number {
  return isSupportedEngineVersion(stamp) ? stamp : ENGINE_VERSION
}

export function resetEngineScheduleForTests(): void {
  serverStartsAtMs = null
}
