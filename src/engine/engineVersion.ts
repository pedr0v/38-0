// Bump whenever simulation behavior changes: xG/lambdas, competition formats, draft rules,
// roster/lineup rules, tie-breakers, penalties, or any other result-affecting engine path. Squad
// data or replay-pool builder changes that alter ratings/draws also require a bump and pool snapshot.
export const ENGINE_VERSION = 8

// The version this one replaced. This build still plays it, byte for byte: its squads are frozen in
// src/data/v7 (the squad files v8 changed and the list of squads v8 added), with its draft identity
// map and its live draft stars. A room, a Daily or a saved game keeps the version it started on, so
// a v7 room that is still open when v8 starts plays to the end on v7, and the SQL guards (the
// multiplayer_engine_v8 migration) accept both versions.
export const PREVIOUS_ENGINE_VERSION = 7

/** The versions this build plays. Anything else is another build's (client behind or ahead). */
export const SUPPORTED_ENGINE_VERSIONS: readonly number[] = [PREVIOUS_ENGINE_VERSION, ENGINE_VERSION]

// ENGINE_VERSION goes live by itself at the start of season 7: 0h (Brasília) of Monday 30 November
// 2026, which is also the Daily turnover. The release ships the day before and plays
// PREVIOUS_ENGINE_VERSION until then, so nobody has to deploy at midnight. The edge functions read
// the start of that season from the database (engine_version_starts_at) and send it to the clients
// with every response; this constant is the fallback of both when the database or the server is
// not reachable. Keep it equal to the season 7 start of multiplayer_season_window_at.
export const ENGINE_VERSION_STARTS_AT = '2026-11-30T03:00:00Z'
export const ENGINE_VERSION_STARTS_AT_MS = Date.parse(ENGINE_VERSION_STARTS_AT)

export function isSupportedEngineVersion(value: unknown): value is number {
  return typeof value === 'number' && SUPPORTED_ENGINE_VERSIONS.includes(value)
}

/** The version a game, a room or a Daily that starts at `atMs` plays. */
export function engineVersionAt(atMs: number, startsAtMs: number = ENGINE_VERSION_STARTS_AT_MS): number {
  const startsAt = Number.isFinite(startsAtMs) ? startsAtMs : ENGINE_VERSION_STARTS_AT_MS
  return atMs >= startsAt ? ENGINE_VERSION : PREVIOUS_ENGINE_VERSION
}

/**
 * The version of the Daily of a day (`challengeDayIndex`): the one live when that Daily opens, at
 * 03:00 UTC (0h Brasília). It is a property of the day, not of the moment the run is played or
 * submitted, so a run started at 23h59 and finished at 0h01 stays on the version of its day. The
 * extra slot (12h) belongs to the same day and plays the same version.
 */
export function engineVersionForDailyDay(dayIndex: number, startsAtMs: number = ENGINE_VERSION_STARTS_AT_MS): number {
  return engineVersionAt(dayIndex * 86_400_000 + 3 * 3_600_000, startsAtMs)
}

// INERT: lower this to the coordinated release's ENGINE_VERSION to activate the real Brasileirão
// points -> wins -> goal difference -> goals-for order. Keeping the cutover version impossible
// preserves v4 Daily replay determinism; new seasons persist the chosen rule on their table rows.
export const BR_WINS_TIEBREAK_FROM_ENGINE_VERSION = Number.MAX_SAFE_INTEGER
