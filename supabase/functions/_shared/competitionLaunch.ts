// The competitions that start with engine v8, at the start of season 7 (2026-11-30 03:00 UTC): the
// Copa Sudamericana, the Bundesliga, Serie A, Ligue 1, MLS, Liga MX and the Argentine league.
//
// Their code and squads ship one day ahead, like engine v8 itself (./engineSchedule.ts), and two
// rules keep them closed until their moment:
//
// 1. The date, on the website. Until engine v8 is live nothing of them starts there: the server
//    refuses their rooms ('competition-not-live', multiplayer-room createRoom) and the client hides
//    them (src/competitionLaunch.ts). The moment is the one of the engine, so they light up by
//    themselves, with no deploy.
// 2. The store binary. A new competition reaches the store apps in a binary whose review notes and
//    screenshots declare it, never by an OTA bundle alone (OTA_PLAN.md, App Store guideline 2.3.1).
//    An app older than STORE_VERSION_OF_ENGINE_V8_LEAGUES keeps them hidden after the date, and the
//    server does not seat it in a room of them ('app-update-required', multiplayer-room joinRoom).
//    The website has no such rule.
//
// A store binary that declares them carries them switched on: rule 1 does not apply to it
// (storeBinaryDeclaresLeague). No binary sent to a store holds a feature behind a future date
// (OTA_PLAN.md, guideline 2.3.1), so App Review plays what the binary declares; when the players get
// it is the manual release of the version in the store. A game or a room of such a league that
// starts before engine v8 is live plays engine v8 all the same (leagueEngineVersionAtStart): no
// earlier version has its squads or its format.
//
// The id is the League (src/data/types.ts). The room competition of each of them has the same id,
// and a room stores its league.
//
// No imports: the client and the Edge Functions read this module.

const LEAGUE_FIRST_ENGINE_VERSION: Readonly<Record<string, number>> = {
  sudamericana: 8,
  bundesliga: 8,
  seriea: 8,
  ligue1: 8,
  mls: 8,
  ligamx: 8,
  argentina: 8,
}

/** The first store version (MARKETING_VERSION, versionName) that declares the leagues of engine v8. */
export const STORE_VERSION_OF_ENGINE_V8_LEAGUES = '1.0.3'

const LEAGUE_FIRST_STORE_VERSION: Readonly<Record<number, string>> = {
  8: STORE_VERSION_OF_ENGINE_V8_LEAGUES,
}

/** The leagues that no engine version before `engineVersion` plays. */
export function leaguesNewInEngineVersion(engineVersion: number): string[] {
  return Object.keys(LEAGUE_FIRST_ENGINE_VERSION).filter((league) => LEAGUE_FIRST_ENGINE_VERSION[league] === engineVersion)
}

/** The first engine version that plays this league; 0 for a league that every version plays. */
export function leagueFirstEngineVersion(league: unknown): number {
  return typeof league === 'string' && Object.hasOwn(LEAGUE_FIRST_ENGINE_VERSION, league)
    ? LEAGUE_FIRST_ENGINE_VERSION[league]
    : 0
}

/** Rule 1: a game or a room of this league can start on this engine version. */
export function leaguePlaysOnEngineVersion(league: unknown, engineVersion: number): boolean {
  return engineVersion >= leagueFirstEngineVersion(league)
}

/**
 * The engine version a game or a room of this league plays when it starts while `liveVersion` is
 * the version live: never one from before the league existed.
 */
export function leagueEngineVersionAtStart(league: unknown, liveVersion: number): number {
  return Math.max(liveVersion, leagueFirstEngineVersion(league))
}

/** The first store version that declares this league; null for a league every binary has. */
export function leagueFirstStoreVersion(league: unknown): string | null {
  return LEAGUE_FIRST_STORE_VERSION[leagueFirstEngineVersion(league)] ?? null
}

// "1.0.3" -> [1, 0, 3]. Null for anything that is not dotted numbers.
function versionParts(version: unknown): number[] | null {
  if (typeof version !== 'string' || !/^\d+(\.\d+)*$/.test(version.trim())) return null
  return version.trim().split('.').map(Number)
}

/** Dotted-number comparison ("1.0.10" is newer than "1.0.9"). False when either is unreadable. */
export function storeVersionAtLeast(version: unknown, minimum: string): boolean {
  const have = versionParts(version)
  const need = versionParts(minimum)
  if (!have || !need) return false
  for (let index = 0; index < Math.max(have.length, need.length); index++) {
    const difference = (have[index] ?? 0) - (need[index] ?? 0)
    if (difference !== 0) return difference > 0
  }
  return true
}

/**
 * Rule 2: this client shows the league. `platform` is nativePlatform() ('web', 'ios', 'android') and
 * `storeVersion` the version of the installed binary. The website shows everything; a store app shows
 * the league from the binary that declares it, and an app whose version is unknown does not.
 */
export function storeAppShowsLeague(league: unknown, platform: unknown, storeVersion: unknown): boolean {
  const minimum = leagueFirstStoreVersion(league)
  if (!minimum) return true
  if (platform !== 'ios' && platform !== 'android') return true
  return storeVersionAtLeast(storeVersion, minimum)
}

/**
 * This client is a store app whose binary declares the league: the league is switched on in it,
 * whatever the date (rule 1 is for the website). False for the website, for an older or unknown
 * binary and for a league every binary has.
 */
export function storeBinaryDeclaresLeague(league: unknown, platform: unknown, storeVersion: unknown): boolean {
  const minimum = leagueFirstStoreVersion(league)
  if (!minimum) return false
  if (platform !== 'ios' && platform !== 'android') return false
  return storeVersionAtLeast(storeVersion, minimum)
}
