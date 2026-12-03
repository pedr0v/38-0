import { fetchMultiplayerPass } from './multiplayerPass'
import { fetchMyMultiplayerPublicProfile, type MultiplayerPublicProfile } from './multiplayerProfile'
import { fetchMultiplayerSeriesTable, multiplayerSeriesStanding, type MultiplayerSeriesStanding } from './multiplayerSeries'
import { fetchMultiplayerPassport, passportStampProgress } from './overallRanking'

// The player card of the account drawer reads four RPCs:
// - multiplayer_my_public_profile gives the equipped frame and medal (the server applies the
//   member and Patrono rules) and the current season row (points, rooms, titles).
// - multiplayer_passport_status gives the Passport stamps of the current season.
// - multiplayer_pass_status gives the Passport level (the one of the Passport screen), in a season
//   that counts miles.
// - multiplayer_series_table gives the série of the caller, the position and the zone.
// The server computes every number. The client does not score anything.
// A player can open the drawer many times in one visit. So this module reads each account (and
// each tier of it) once per page session. A failed read does not stay in the cache: the next
// open tries again.

export interface AccountPlayerSnapshot {
  /** Null when the read failed or when the account has no profile row. */
  profile: MultiplayerPublicProfile | null
  /** The série of the player. Null before the draw of the season or when the read failed. */
  series: MultiplayerSeriesStanding | null
  /** Room titles of the current season. Null when the read failed. */
  titles: number | null
  /** Passport stamps of the current season. Null when the read failed. */
  passport: { stamps: number; total: number } | null
  /**
   * The Passport level, in a season that counts miles: the card shows it in place of the stamps.
   * It is the level the Passport screen shows (`progressLevel`, up to 60 from migration 0265), not
   * the season level that stops at 30 for the bonus and the tie-break. A server before 0265 sends
   * no progress, and the parser then gives the season level. Only the card reads this field.
   * Null in a season of the stamps and when the read failed.
   */
  passLevel: number | null
}

const EMPTY_SNAPSHOT: AccountPlayerSnapshot = { profile: null, series: null, titles: null, passport: null, passLevel: null }

type SnapshotRead = { promise: Promise<AccountPlayerSnapshot>; value: AccountPlayerSnapshot | null; listeners: Set<(snapshot: AccountPlayerSnapshot) => void> }
const snapshots = new Map<string, SnapshotRead>()

/** Publish each independent read immediately: a slow ranking must not hide the equipped frame. */
export function loadAccountPlayerSnapshot(key: string, userId: string, onUpdate?: (snapshot: AccountPlayerSnapshot) => void): Promise<AccountPlayerSnapshot> {
  const cached = snapshots.get(key)
  if (cached) {
    if (onUpdate) {
      if (cached.value) onUpdate(cached.value)
      cached.listeners.add(onUpdate)
      void cached.promise.then(() => cached.listeners.delete(onUpdate))
    }
    return cached.promise
  }
  const read: SnapshotRead = { promise: Promise.resolve(EMPTY_SNAPSHOT), value: null, listeners: new Set(onUpdate ? [onUpdate] : []) }
  const publish = (patch: Partial<AccountPlayerSnapshot>) => {
    read.value = { ...EMPTY_SNAPSHOT, ...read.value, ...patch }
    read.listeners.forEach((listener) => listener(read.value!))
  }
  read.promise = Promise.all([
    fetchMyMultiplayerPublicProfile().catch(() => null).then((result) => {
      const profile = result?.ok ? result.profile : null
      publish({ profile, titles: result?.ok ? profile?.currentSeason?.titles ?? 0 : null })
      return result?.ok === true
    }),
    fetchMultiplayerPassport().catch(() => null).then((result) => {
      const ok = result?.ok === true && result.rows.length > 0
      publish({ passport: ok && result ? passportStampProgress(result.rows) : null })
      return ok
    }),
    fetchMultiplayerPass().catch(() => null).then((result) => {
      publish({ passLevel: result?.ok && result.pass.active ? result.pass.progressLevel : null })
      return result?.ok === true
    }),
    fetchMultiplayerSeriesTable(null, userId, 1).catch(() => null).then((result) => {
      publish({ series: result?.ok ? multiplayerSeriesStanding(result.table) : null })
      return result?.ok === true
    }),
  ]).then((complete) => {
    read.listeners.clear()
    if (!complete.every(Boolean) && snapshots.get(key) === read) snapshots.delete(key)
    return read.value!
  })
  snapshots.set(key, read)
  return read.promise
}

/** The player changes the frame on the player page, so the drawer reads again. */
export function forgetAccountPlayerSnapshots(): void {
  snapshots.clear()
}
