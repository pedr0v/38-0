// The member offer at the end of a free Daily Challenge run: when it opens by itself, and the A/B
// test of that moment (`daily_retry_offer_v2`). Which CTA opens the offer, and what it says, lives
// in membershipCopy.ts.
//
// The test has two arms, read from the remote flag (src/remoteFlags.ts):
// - `control`, and a device PostHog did not answer about: the offer opens by itself over the final
//   paper of every lost Daily run, main and extra, once per run. This is the rule of before the test.
// - `v2`: "Jogar de novo" is the main action of that paper and opens the offer on a click
//   (DAILY_RETRY_CLICK_SURFACE). The offer opens by itself only for a player who came back: a Daily
//   finished on at least DAILY_RETRY_AUTO_MIN_DAYS different days on this device, at most once in
//   DAILY_RETRY_AUTO_EVERY_MS, and never on the extra Daily.
// Both arms keep the same history on the device, so the events of both can say how many automatic
// openings it has seen (`exposure_n`).

import { isDailyRetryOfferSurface } from './membershipCopy'
import { remoteFlagVariant } from './remoteFlags'

/** The wait between the final paper and the offer, so the player reads the result first. */
export const DAILY_RETRY_OFFER_DELAY_MS = 1_200

/** The surface of "Jogar de novo" on the final paper of a lost Daily run (v2 arm). */
export const DAILY_RETRY_CLICK_SURFACE = 'daily_retry_click'

/** v2: the automatic opening waits for a Daily finished on this many different days. */
export const DAILY_RETRY_AUTO_MIN_DAYS = 2
/** v2: at most one automatic opening in this time. */
export const DAILY_RETRY_AUTO_EVERY_MS = 7 * 24 * 60 * 60 * 1_000

const DAILY_OFFER_KEY = '38-0:member-offer:daily-end:v1'
const DAILY_OFFER_MEMORY = 8
const claimedInMemory = new Set<string>()

/**
 * Claims the automatic offer of one finished Daily Challenge run. `run` names the run (challenge
 * number and slot). The first claim returns true. A reload of the same final paper returns false.
 */
export function claimDailyRetryOffer(run: string): boolean {
  if (claimedInMemory.has(run)) return false
  claimedInMemory.add(run)
  try {
    const raw = localStorage.getItem(DAILY_OFFER_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    const seen = Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
    if (seen.includes(run)) return false
    localStorage.setItem(DAILY_OFFER_KEY, JSON.stringify([...seen, run].slice(-DAILY_OFFER_MEMORY)))
  } catch {
    // Private mode can block storage. The memory set still stops a second opening in this visit.
  }
  return true
}

export type DailyRetryOfferArm = 'control' | 'v2'

/**
 * The arm of this device in the test, or null when PostHog did not answer about the flag (the
 * device is outside the test and keeps the control rule). The first read of a page load tells
 * PostHog the device was exposed, so read it only where the arms differ: the final paper of a lost
 * free Daily run, and the second-attempt offer.
 */
export function dailyRetryOfferArm(): DailyRetryOfferArm | null {
  const variant = remoteFlagVariant('daily_retry_offer_v2')
  return variant === 'control' || variant === 'v2' ? variant : null
}

/** What this device remembers of the Daily Challenge for the automatic opening. */
export interface DailyRetryHistory {
  /** The last Daily Challenges finished here, by challenge number: one number is one day. */
  days: number[]
  /** When the offer last opened by itself (epoch ms), or null. */
  autoAt: number | null
  /** How many times the offer opened by itself on this device. */
  autoN: number
}

const DAILY_RETRY_HISTORY_KEY = '38-0:member-offer:daily-retry:v2'
const DAILY_RETRY_DAYS_MEMORY = 8
// The history of this visit when storage is blocked (private mode).
let historyInMemory: DailyRetryHistory | null = null

function wholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function readHistory(): DailyRetryHistory {
  if (historyInMemory) return historyInMemory
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DAILY_RETRY_HISTORY_KEY) ?? 'null')
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const raw = parsed as Record<string, unknown>
      return {
        days: Array.isArray(raw.days) ? [...new Set(raw.days.filter(wholeNumber))].slice(-DAILY_RETRY_DAYS_MEMORY) : [],
        autoAt: wholeNumber(raw.autoAt) ? raw.autoAt : null,
        autoN: wholeNumber(raw.autoN) ? raw.autoN : 0,
      }
    }
  } catch {
    // Blocked or broken storage: an empty history.
  }
  return { days: [], autoAt: null, autoN: 0 }
}

function writeHistory(history: DailyRetryHistory): void {
  try {
    localStorage.setItem(DAILY_RETRY_HISTORY_KEY, JSON.stringify(history))
    historyInMemory = null
  } catch {
    historyInMemory = history
  }
}

/**
 * Records that a Daily Challenge ended on this device: `day` is its challenge number, the same for
 * the main and the extra Daily of a day. Every finished run counts, won or lost, member or not.
 */
export function noteDailyChallengeFinished(day: number): void {
  if (!wholeNumber(day)) return
  const history = readHistory()
  if (history.days.includes(day)) return
  writeHistory({ ...history, days: [...history.days, day].slice(-DAILY_RETRY_DAYS_MEMORY) })
}

/** One finished Daily run: its claim key, its challenge number and its slot. */
export interface DailyRetryRun {
  key: string
  day: number
  slot: 'main' | 'extra'
}

/**
 * The v2 rule of the automatic opening: only the main Daily, only for a device that finished a
 * Daily on DAILY_RETRY_AUTO_MIN_DAYS different days (this run included), and only when the last
 * automatic opening is DAILY_RETRY_AUTO_EVERY_MS old or more.
 */
export function dailyRetryAutoDue(
  history: Pick<DailyRetryHistory, 'days' | 'autoAt'>,
  run: Pick<DailyRetryRun, 'day' | 'slot'>,
  now: number,
): boolean {
  if (run.slot !== 'main') return false
  if (new Set([...history.days, run.day]).size < DAILY_RETRY_AUTO_MIN_DAYS) return false
  return history.autoAt === null || now - history.autoAt >= DAILY_RETRY_AUTO_EVERY_MS
}

/**
 * Claims the automatic opening of the offer over the final paper of a lost free Daily run. True
 * means "open it now"; the opening is then counted on the device. `control` and a device outside
 * the test (null) open once per run, as before the test. `v2` also asks `dailyRetryAutoDue`.
 */
export function claimDailyRetryAutoOffer(run: DailyRetryRun, arm: DailyRetryOfferArm | null, now: number = Date.now()): boolean {
  const history = readHistory()
  if (arm === 'v2' && !dailyRetryAutoDue(history, run, now)) return false
  if (!claimDailyRetryOffer(run.key)) return false
  writeHistory({ ...history, autoAt: now, autoN: history.autoN + 1 })
  return true
}

/** How many times the offer opened by itself on this device, the opening on screen included. */
export function dailyRetryAutoExposures(): number {
  return readHistory().autoN
}

/**
 * The fields of the test on `membership_offer_viewed` and `membership_cta_clicked` of a
 * second-attempt surface: the arm of the device and the automatic openings it has seen. Empty for
 * any other surface, and for a device outside the test, whose events stay as they were.
 */
export function dailyRetryOfferEventFields(surface: string | null | undefined): { retry_offer_variant: DailyRetryOfferArm; exposure_n: number } | Record<string, never> {
  if (!isDailyRetryOfferSurface(surface)) return {}
  const arm = dailyRetryOfferArm()
  return arm ? { retry_offer_variant: arm, exposure_n: dailyRetryAutoExposures() } : {}
}

// Test helper: the claims and the history kept in memory.
export function resetDailyRetryOfferForTests(): void {
  claimedInMemory.clear()
  historyInMemory = null
}
