import { passStartsAtMs } from './multiplayerPass'
import { serverNow } from './serverClock'

// The clock of the texts that follow the first season of the miles without a server answer to read:
// the season help of the Ranking, the Passport of a visitor, the notice of the novelty.

let nowForTests: number | null = null

/** A screen test says which moment it is in, so its answer does not change on the day the miles start. */
export function setPassNowForTests(now: number | null): void {
  nowForTests = now
}

/** The server clock, or the moment a test set. */
export function passNow(): number {
  return nowForTests ?? serverNow()
}

/**
 * True from the start of the first season of the miles, by the server clock and the season
 * calendar. For a text with no server answer to read, like the season help of the Ranking. A screen
 * that has the answer of multiplayer_pass_status() reads its `active` instead.
 */
export function passSeasonLive(now: number = passNow()): boolean {
  const startsAt = passStartsAtMs()
  return startsAt !== null && now >= startsAt
}
