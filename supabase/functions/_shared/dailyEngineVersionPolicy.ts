// What daily-challenge-submit does with the engine version a client declares for a Daily run.
//
// A Daily plays the version of its day (engineVersionForDailyDay), and the run says which version
// it was drafted on: the client stamps it when the run starts and sends that stamp, also from the
// retry queue. The declared version is client input. Before this rule, any version other than the
// server's was accepted without replay (`indeterminate:engine-version-N`), ranked like a verified
// score and was never judged later, on any day: a way out of the replay with no end.
//
// The rule: a declared version skips the replay only where the server itself played that version
// around that day. Everything else is replayed on the pools of the Daily's day, and the only
// refusal is the one of the replay (`replay-mismatch`). No declared version is refused by itself.
// 1. The version of the Daily's day is replayed, like every run.
// 2. The other version this build plays is accepted without replay only around the switch: on the
//    Dailies of the DAILY_ENGINE_SWITCH_WINDOW_DAYS days before the first day of ENGINE_VERSION and
//    of the same number of days from it on. That is the honest case, a run drafted on the pools of
//    the other version: a tab of the build before, still open after the switch, or a save started on
//    it (a save without a stamp is a PREVIOUS_ENGINE_VERSION run), and a client whose schedule
//    disagrees with the server's. Replaying it on the pools of the day could only answer
//    `replay-mismatch` to an honest score, so it is not replayed.
// 3. Any other declared version is replayed on the pools of the Daily's day, as if it had declared
//    the version of the day: the other version outside that window, a version below
//    PREVIOUS_ENGINE_VERSION or above ENGINE_VERSION. A run that was in fact drafted on the day's
//    pools (a wrong stamp) is verified; one that was not gets the answer of its replay.
//
// The engine fingerprint and the agenda etag a submission declares follow the same idea
// (_shared/dailyPublishedValues.ts): they skip the replay only while they are values the server
// published in the last days.
import { isSupportedEngineVersion } from '../../../src/engine/engineVersion.ts'

/**
 * Days, on each side of the first Daily of ENGINE_VERSION, on which a run of the other version is
 * accepted without replay. The submit function takes a Daily up to two days after its day, and a
 * build from before the switch is told to update by the first response it gets; a week covers the
 * app that stayed open in memory over the switch and keeps the door closed after it.
 */
export const DAILY_ENGINE_SWITCH_WINDOW_DAYS = 7

/** Why a declared version that is not the one of the Daily's day is replayed all the same. */
export type UnacceptedEngineVersion = 'not-played-by-this-build' | 'outside-the-switch-window'

export type DailyEngineVersionRuling =
  /**
   * The run goes to the deterministic replay, on the pools of the Daily's day. `unaccepted` is set
   * when the run declared another version: the function logs it with the answer of the replay.
   */
  | { action: 'replay'; unaccepted?: UnacceptedEngineVersion }
  /** The other version, around the switch: accepted with verified = null and this note. */
  | { action: 'accept-unverified'; verifyNote: string }

export function dailyEngineVersionNote(engineVersion: number): string {
  return `indeterminate:engine-version-${engineVersion}`
}

/**
 * `versionOfDay` is the schedule of the server (engineSchedule.ts `dailyEngineVersion`), so the
 * window follows the start read from the database and moves with it.
 */
export function ruleDailyEngineVersion(
  declaredVersion: number,
  dayIndex: number,
  versionOfDay: (dayIndex: number) => number,
): DailyEngineVersionRuling {
  if (!isSupportedEngineVersion(declaredVersion)) return { action: 'replay', unaccepted: 'not-played-by-this-build' }
  const dailyVersion = versionOfDay(dayIndex)
  if (declaredVersion === dailyVersion) return { action: 'replay' }
  // The declared version is the other one this build plays. Near the switch means that the day
  // DAILY_ENGINE_SWITCH_WINDOW_DAYS away, towards the declared version, plays the declared version.
  const towardsDeclared = declaredVersion < dailyVersion ? -DAILY_ENGINE_SWITCH_WINDOW_DAYS : DAILY_ENGINE_SWITCH_WINDOW_DAYS
  if (versionOfDay(dayIndex + towardsDeclared) !== declaredVersion) {
    return { action: 'replay', unaccepted: 'outside-the-switch-window' }
  }
  return { action: 'accept-unverified', verifyNote: dailyEngineVersionNote(declaredVersion) }
}
