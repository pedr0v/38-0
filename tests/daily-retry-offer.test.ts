// @vitest-environment jsdom
//
// The A/B test of the member offer at the end of a lost Daily Challenge (`daily_retry_offer_v2`,
// src/memberOffer.ts): the arm a device reads, the rule of the automatic opening in each arm, and
// the fields the arm adds to the events. The clock is fixed, so the 7 days are exact.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  claimDailyRetryAutoOffer,
  DAILY_RETRY_AUTO_EVERY_MS,
  DAILY_RETRY_AUTO_MIN_DAYS,
  DAILY_RETRY_CLICK_SURFACE,
  dailyRetryAutoDue,
  dailyRetryAutoExposures,
  dailyRetryOfferArm,
  dailyRetryOfferEventFields,
  noteDailyChallengeFinished,
  resetDailyRetryOfferForTests,
  type DailyRetryRun,
} from '../src/memberOffer'
import { REMOTE_FLAGS_CACHE_KEY, REMOTE_FLAGS_OVERRIDE_KEY, resetRemoteFlagsForTests } from '../src/remoteFlags'

const DAY_MS = 24 * 60 * 60 * 1_000
const START = Date.UTC(2026, 10, 25, 15, 0, 0)

function run(day: number, slot: 'main' | 'extra' = 'main'): DailyRetryRun {
  return { key: `${day}:${slot}:guest`, day, slot }
}

// The arm of this device, as QA sets it: the override of remoteFlags.ts.
function setArm(arm: unknown) {
  resetRemoteFlagsForTests()
  if (arm === undefined) localStorage.removeItem(REMOTE_FLAGS_OVERRIDE_KEY)
  else localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ daily_retry_offer_v2: arm }))
}

// A player ends the Daily of `day`: the final paper notes the day, then asks for the opening.
function finish(day: number, arm: 'control' | 'v2' | null, slot: 'main' | 'extra' = 'main'): boolean {
  noteDailyChallengeFinished(day)
  return claimDailyRetryAutoOffer(run(day, slot), arm)
}

beforeEach(() => {
  localStorage.clear()
  resetRemoteFlagsForTests()
  resetDailyRetryOfferForTests()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
  resetRemoteFlagsForTests()
  resetDailyRetryOfferForTests()
})

describe('the arm of the device', () => {
  it('is null while PostHog has not answered about the flag', () => {
    expect(dailyRetryOfferArm()).toBeNull()
  })

  it('is the variant PostHog answered: control or v2', () => {
    setArm('control')
    expect(dailyRetryOfferArm()).toBe('control')
    setArm('v2')
    expect(dailyRetryOfferArm()).toBe('v2')
  })

  it('reads the kept answer of the project, not only the QA override', () => {
    localStorage.setItem(REMOTE_FLAGS_CACHE_KEY, JSON.stringify({ v: 1, at: START, asked: START, flags: { daily_retry_offer_v2: 'v2' } }))
    resetRemoteFlagsForTests()
    expect(dailyRetryOfferArm()).toBe('v2')
  })

  it('is null for the flag at 0%, turned on without variants, or with a variant this build does not know', () => {
    for (const answer of [false, true, 'v3', 'test']) {
      setArm(answer)
      expect(dailyRetryOfferArm(), String(answer)).toBeNull()
    }
  })
})

describe('the automatic opening in the v2 arm', () => {
  it('waits for a Daily finished on two different days', () => {
    expect(DAILY_RETRY_AUTO_MIN_DAYS).toBe(2)
    expect(dailyRetryAutoDue({ days: [], autoAt: null }, { day: 700, slot: 'main' }, START)).toBe(false)
    // The same day twice (the paper opened again, or the main and the extra Daily) is one day.
    expect(dailyRetryAutoDue({ days: [700], autoAt: null }, { day: 700, slot: 'main' }, START)).toBe(false)
    expect(dailyRetryAutoDue({ days: [700], autoAt: null }, { day: 701, slot: 'main' }, START)).toBe(true)
    // The earlier day does not have to be the day before.
    expect(dailyRetryAutoDue({ days: [650], autoAt: null }, { day: 701, slot: 'main' }, START)).toBe(true)
  })

  it('opens at most once in 7 days', () => {
    expect(DAILY_RETRY_AUTO_EVERY_MS).toBe(7 * DAY_MS)
    const history = { days: [700, 701], autoAt: START }
    expect(dailyRetryAutoDue(history, { day: 702, slot: 'main' }, START + DAY_MS)).toBe(false)
    expect(dailyRetryAutoDue(history, { day: 707, slot: 'main' }, START + 7 * DAY_MS - 1)).toBe(false)
    expect(dailyRetryAutoDue(history, { day: 708, slot: 'main' }, START + 7 * DAY_MS)).toBe(true)
    // A clock set back never opens it earlier.
    expect(dailyRetryAutoDue(history, { day: 708, slot: 'main' }, START - DAY_MS)).toBe(false)
  })

  it('never opens on the extra Daily, also for a player who came back', () => {
    expect(dailyRetryAutoDue({ days: [700, 701], autoAt: null }, { day: 702, slot: 'extra' }, START)).toBe(false)
    expect(dailyRetryAutoDue({ days: [700, 701], autoAt: START - 30 * DAY_MS }, { day: 702, slot: 'extra' }, START)).toBe(false)
  })

  it('first lost Daily: nothing. Second day: once. Then not again for 7 days', () => {
    // Day 1.
    expect(finish(700, 'v2')).toBe(false)
    expect(dailyRetryAutoExposures()).toBe(0)
    // The extra Daily of the same day, and the same paper after a reload.
    expect(finish(700, 'v2', 'extra')).toBe(false)
    expect(finish(700, 'v2')).toBe(false)

    // Day 2: the player came back.
    vi.setSystemTime(START + DAY_MS)
    expect(finish(701, 'v2')).toBe(true)
    expect(dailyRetryAutoExposures()).toBe(1)
    // A reload of that paper, and the extra Daily of that day.
    expect(finish(701, 'v2')).toBe(false)
    expect(finish(701, 'v2', 'extra')).toBe(false)

    // Days 3 to 8: inside the 7 days.
    for (let day = 2; day <= 7; day++) {
      vi.setSystemTime(START + day * DAY_MS)
      expect(finish(700 + day, 'v2'), `day ${day + 1}`).toBe(false)
    }
    expect(dailyRetryAutoExposures()).toBe(1)

    // Day 9, 7 days after the opening: the extra Daily still never opens, the main one does.
    vi.setSystemTime(START + 8 * DAY_MS)
    expect(finish(708, 'v2', 'extra')).toBe(false)
    expect(finish(708, 'v2')).toBe(true)
    expect(dailyRetryAutoExposures()).toBe(2)
    vi.setSystemTime(START + 9 * DAY_MS)
    expect(finish(709, 'v2')).toBe(false)
  })

  it('a Daily won, or played as a member, counts as a day of the device', () => {
    // The final paper of any finished Daily notes the day; only a lost free one asks for the opening.
    noteDailyChallengeFinished(700)
    vi.setSystemTime(START + DAY_MS)
    expect(finish(701, 'v2')).toBe(true)
  })

  it('keeps the rule for the visit when storage is blocked', () => {
    const blocked = () => { throw new Error('blocked') }
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked, clear: blocked })
    expect(() => localStorage.setItem('probe', '1')).toThrow('blocked')
    expect(finish(700, 'v2')).toBe(false)
    expect(finish(701, 'v2')).toBe(true)
    expect(finish(702, 'v2')).toBe(false)
    expect(dailyRetryAutoExposures()).toBe(1)
  })

  it('reads a broken history as an empty one', () => {
    for (const broken of ['{', '[]', '"x"', JSON.stringify({ days: 'x', autoAt: 'y', autoN: -3 }), JSON.stringify({ days: [1.5, -2, '7', null] })]) {
      localStorage.setItem('38-0:member-offer:daily-retry:v2', broken)
      expect(dailyRetryAutoExposures(), broken).toBe(0)
      expect(claimDailyRetryAutoOffer(run(900 + broken.length), 'v2'), broken).toBe(false)
    }
  })

  it('remembers the last 8 days', () => {
    for (let day = 1; day <= 12; day++) noteDailyChallengeFinished(day)
    expect(JSON.parse(localStorage.getItem('38-0:member-offer:daily-retry:v2')!).days).toEqual([5, 6, 7, 8, 9, 10, 11, 12])
  })
})

describe('the automatic opening in the control arm and outside the test', () => {
  it.each([['control', 'control'], ['no answer', null]] as const)('%s: every lost Daily run opens it once, main and extra, every day', (_name, arm) => {
    expect(finish(700, arm)).toBe(true)
    expect(finish(700, arm)).toBe(false)
    expect(finish(700, arm, 'extra')).toBe(true)
    vi.setSystemTime(START + DAY_MS)
    expect(finish(701, arm)).toBe(true)
    expect(finish(701, arm, 'extra')).toBe(true)
    vi.setSystemTime(START + 2 * DAY_MS)
    expect(finish(702, arm)).toBe(true)
    // The openings are counted in every arm, so `exposure_n` compares them.
    expect(dailyRetryAutoExposures()).toBe(5)
  })

  it('a device moved to v2 keeps what it saw: the last opening holds the next one for 7 days', () => {
    expect(finish(700, 'control')).toBe(true)
    vi.setSystemTime(START + DAY_MS)
    expect(finish(701, 'v2')).toBe(false)
    vi.setSystemTime(START + 7 * DAY_MS)
    expect(finish(707, 'v2')).toBe(true)
    expect(dailyRetryAutoExposures()).toBe(2)
  })
})

describe('the fields of the test on the events', () => {
  const RETRY_SURFACES = ['daily_retry', 'daily_retry_auto', DAILY_RETRY_CLICK_SURFACE, 'daily_retry_home']

  it('adds nothing for a device outside the test: its events stay as they were', () => {
    for (const surface of RETRY_SURFACES) expect(dailyRetryOfferEventFields(surface), surface).toEqual({})
  })

  it.each(['control', 'v2'] as const)('%s: the arm and the automatic openings seen, on every second-attempt surface', (arm) => {
    setArm(arm)
    for (const surface of RETRY_SURFACES) {
      expect(dailyRetryOfferEventFields(surface), surface).toEqual({ retry_offer_variant: arm, exposure_n: 0 })
    }
    noteDailyChallengeFinished(699)
    expect(finish(700, arm)).toBe(true)
    expect(dailyRetryOfferEventFields('daily_retry_auto')).toEqual({ retry_offer_variant: arm, exposure_n: 1 })
  })

  it('adds nothing to the other surfaces, and does not read the flag for them', () => {
    setArm('v2')
    for (const surface of ['multiplayer_private_room', 'draft', 'ad_slot', 'title_win', 'benefits', '', null, undefined]) {
      expect(dailyRetryOfferEventFields(surface), String(surface)).toEqual({})
    }
  })
})
