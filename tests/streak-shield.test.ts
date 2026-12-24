// @vitest-environment jsdom
// The Patrono streak shield (src/streakShield.ts + the streak record of src/persistence.ts): one
// missed Daily a week does not break the streak, spent automatically, applied by the server (0240).
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { challengeDayIndex, challengeNumber } from '../src/engine/daily'
import {
  advanceStreak, coverStreakDay, liveDailyStreak, loadDailyStreak, mergeStreak, recordDailyPlay,
  writeDailyStreak, type DailyStreak,
} from '../src/persistence'
import { RECORDS_CHANGED } from '../src/records'
import { noteCoarseServerTime, resetServerClock } from '../src/serverClock'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  sessionUser: 'patron-1' as string | null,
  synced: true,
  trackEvent: vi.fn(),
}))

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: mocks.sessionUser ? { user: { id: mocks.sessionUser } } : null } }) },
    rpc: mocks.rpc,
  }),
}))

vi.mock('../src/cloud', () => ({
  TROPHY_ROOM_SYNCED: '38-0:trophy-room-synced',
  trophyRoomSynced: () => mocks.synced,
}))

vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: mocks.trackEvent,
}))

const {
  applyStreakShield, applyStreakShieldBeforeDaily, coveredStreak, dailyWeekIndex, resetStreakShieldForTests,
  shieldableMissedDay, streakShieldView,
} = await import('../src/streakShield')

const USER = 'patron-1'
const PATRON = { userId: USER, ready: true, paidResolved: true, patron: true }
// Wednesday 2026-11-18, 15:00 in São Paulo.
const NOW = Date.UTC(2026, 10, 18, 18, 0, 0)
const TODAY = challengeDayIndex(NOW)

const okAnswer = (missedDay: number, repeated = false) => ({
  data: { ok: true, missed_day: missedDay, week_index: dailyWeekIndex(missedDay), used_at: '2026-11-18T18:00:00Z', repeated },
  error: null,
})

function saveStreak(streak: DailyStreak, scope: string | null = USER) {
  writeDailyStreak(streak, scope)
}

beforeEach(() => {
  localStorage.clear()
  resetStreakShieldForTests()
  mocks.rpc.mockReset()
  mocks.trackEvent.mockReset()
  mocks.sessionUser = USER
  mocks.synced = true
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the streak record with covered days', () => {
  it('a covered day keeps the streak alive and the next play continues it, adding nothing itself', () => {
    const before: DailyStreak = { current: 5, best: 7, last: 100 }
    expect(liveDailyStreak(before, 102)).toBe(0)
    const covered = coverStreakDay(before, 101)
    expect(covered).toEqual({ current: 5, best: 7, last: 101, shields: [101] })
    expect(liveDailyStreak(covered, 102)).toBe(5)
    expect(advanceStreak(covered, 102)).toEqual({ current: 6, best: 7, last: 102, shields: [101] })
  })

  it('keeps at most 8 covered days, oldest first, without repeats', () => {
    let streak: DailyStreak = { current: 1, best: 1, last: 0 }
    for (let week = 0; week < 10; week++) streak = coverStreakDay({ ...streak, last: week * 7 }, week * 7 + 1)
    expect(streak.shields).toEqual([15, 22, 29, 36, 43, 50, 57, 64])
    expect(coverStreakDay(streak, 64).shields).toEqual(streak.shields)
  })

  it('merges the covered days of two devices (and drops garbage from the cloud copy)', () => {
    const local: DailyStreak = { current: 3, best: 9, last: 200, shields: [150, 199] }
    const cloud = { current: 4, best: 4, last: 201, shields: [120, 199, 'x', -1, 2.5, 180] } as unknown as DailyStreak
    expect(mergeStreak(local, cloud)).toEqual({ current: 4, best: 9, last: 201, shields: [120, 150, 180, 199] })
    expect(mergeStreak(local, { current: 0, best: 0, last: -1 })).toEqual(local)
    // Neither side has a covered day: the merged streak keeps the shape it had before the shield.
    expect(mergeStreak({ current: 1, best: 2, last: 5 }, { current: 2, best: 2, last: 5 })).toEqual({ current: 2, best: 2, last: 5 })
    expect('shields' in mergeStreak({ current: 1, best: 2, last: 5 }, { current: 2, best: 2, last: 5 })).toBe(false)
  })

  it('reads old saves without the field, and drops covered days that are not day indexes', () => {
    localStorage.setItem('38-0:daily-streak', JSON.stringify({ current: 2, best: 4, last: 30 }))
    expect(loadDailyStreak(null)).toEqual({ current: 2, best: 4, last: 30 })
    expect('shields' in loadDailyStreak(null)).toBe(false)
    localStorage.setItem('38-0:daily-streak', JSON.stringify({ current: 2, best: 4, last: 30, shields: [29, '28', null, 1e9, 22, 29] }))
    expect(loadDailyStreak(null)).toEqual({ current: 2, best: 4, last: 30, shields: [22, 29] })
    localStorage.setItem('38-0:daily-streak', JSON.stringify({ current: 2, best: 4, last: 30, shields: 'all' }))
    expect(loadDailyStreak(null)).toEqual({ current: 2, best: 4, last: 30 })
  })

  it('a Daily play keeps the covered days', () => {
    saveStreak({ current: 3, best: 3, last: TODAY - 1, shields: [TODAY - 1] }, null)
    expect(recordDailyPlay('br', TODAY, null)).toEqual({ current: 4, best: 4, last: TODAY, shields: [TODAY - 1] })
  })
})

describe('the day and the week', () => {
  it('weeks run Monday to Sunday in São Paulo', () => {
    const sunday = challengeDayIndex(Date.UTC(2026, 10, 16, 2, 59, 59)) // Sunday 15th, 23:59:59 in São Paulo
    const monday = challengeDayIndex(Date.UTC(2026, 10, 16, 3, 0, 0)) // Monday 16th, 00:00
    expect(monday - sunday).toBe(1)
    expect([sunday, monday]).toEqual([20772, 20773]) // the same two dates the SQL test pins
    expect(dailyWeekIndex(sunday)).toBe(2967)
    expect(dailyWeekIndex(monday)).toBe(2968)
    for (let day = monday; day < monday + 7; day++) expect(dailyWeekIndex(day)).toBe(2968)
    expect(dailyWeekIndex(monday + 7)).toBe(2969)
  })

  it('only the one-day gap of a running streak, once a week', () => {
    expect(shieldableMissedDay({ current: 4, best: 4, last: TODAY - 2 }, TODAY)).toBe(TODAY - 1)
    expect(shieldableMissedDay({ current: 4, best: 4, last: TODAY - 1 }, TODAY)).toBeNull()
    expect(shieldableMissedDay({ current: 4, best: 4, last: TODAY }, TODAY)).toBeNull()
    expect(shieldableMissedDay({ current: 4, best: 4, last: TODAY - 3 }, TODAY)).toBeNull()
    expect(shieldableMissedDay({ current: 0, best: 4, last: TODAY - 2 }, TODAY)).toBeNull()
    expect(shieldableMissedDay({ current: 4, best: 4, last: TODAY - 2, shields: [TODAY - 3 - 7] }, TODAY)).toBe(TODAY - 1)
    // Wednesday: Monday of this week is already covered.
    expect(shieldableMissedDay({ current: 4, best: 4, last: TODAY - 2, shields: [TODAY - 2] }, TODAY)).toBeNull()
  })
})

describe('spending the shield', () => {
  it('a Patrono with the one-day gap asks for yesterday and gets the day covered', async () => {
    saveStreak({ current: 6, best: 6, last: TODAY - 2 })
    mocks.rpc.mockResolvedValue(okAnswer(TODAY - 1))
    const changed = vi.fn()
    window.addEventListener(RECORDS_CHANGED, changed)
    await expect(applyStreakShield(PATRON, 'app_open', NOW)).resolves.toBe('covered')
    window.removeEventListener(RECORDS_CHANGED, changed)
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    expect(mocks.rpc).toHaveBeenCalledWith('daily_streak_shield_use', { p_missed_day: TODAY - 1 })
    expect(loadDailyStreak(USER)).toEqual({ current: 6, best: 6, last: TODAY - 1, shields: [TODAY - 1] })
    expect(liveDailyStreak(loadDailyStreak(USER), TODAY)).toBe(6)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(mocks.trackEvent).toHaveBeenCalledWith('daily_streak_shield_used', {
      daily_id: challengeNumber(TODAY - 1), streak: 6, trigger: 'app_open',
    })
  })

  it('a repeat answer (another device spent it) covers the day without a second event', async () => {
    saveStreak({ current: 2, best: 5, last: TODAY - 2 })
    mocks.rpc.mockResolvedValue(okAnswer(TODAY - 1, true))
    await expect(applyStreakShield(PATRON, 'daily_start', NOW)).resolves.toBe('covered')
    expect(loadDailyStreak(USER).last).toBe(TODAY - 1)
    expect(mocks.trackEvent).not.toHaveBeenCalled()
  })

  it('asks once for two triggers at the same time', async () => {
    saveStreak({ current: 2, best: 5, last: TODAY - 2 })
    mocks.rpc.mockResolvedValue(okAnswer(TODAY - 1))
    const [first, second] = await Promise.all([applyStreakShield(PATRON, 'app_open', NOW), applyStreakShield(PATRON, 'daily_start', NOW)])
    expect([first, second]).toEqual(['covered', 'covered'])
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['no gap', { current: 3, best: 3, last: TODAY - 1 }, PATRON],
    ['played today', { current: 3, best: 3, last: TODAY }, PATRON],
    ['a two-day gap', { current: 3, best: 3, last: TODAY - 3 }, PATRON],
    ['this week already covered', { current: 3, best: 3, last: TODAY - 2, shields: [TODAY - 2] }, PATRON],
    ['a member', { current: 3, best: 3, last: TODAY - 2 }, { ...PATRON, patron: false }],
    ['a visitor', { current: 3, best: 3, last: TODAY - 2 }, { ...PATRON, userId: null }],
    ['a profile still loading', { current: 3, best: 3, last: TODAY - 2 }, { ...PATRON, paidResolved: false }],
    ['a session still loading', { current: 3, best: 3, last: TODAY - 2 }, { ...PATRON, ready: false }],
  ])('asks nothing for %s', async (_label, streak, account) => {
    saveStreak(streak, account.userId)
    await expect(applyStreakShield(account, 'app_open', NOW)).resolves.toBe('skipped')
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(loadDailyStreak(account.userId)).toEqual(streak)
  })

  it('waits for the sign-in merge of the trophy room (another device may have played yesterday)', async () => {
    saveStreak({ current: 3, best: 3, last: TODAY - 2 })
    mocks.synced = false
    await expect(applyStreakShield(PATRON, 'app_open', NOW)).resolves.toBe('skipped')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('never spends the shield of another account signed in on the client', async () => {
    saveStreak({ current: 3, best: 3, last: TODAY - 2 })
    mocks.sessionUser = 'someone-else'
    await expect(applyStreakShield(PATRON, 'app_open', NOW)).resolves.toBe('skipped')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('a refusal leaves the streak as it was and is not asked again in this page', async () => {
    const streak = { current: 3, best: 3, last: TODAY - 2 }
    saveStreak(streak)
    mocks.rpc.mockResolvedValue({ data: { ok: false, error: 'week-used' }, error: null })
    await expect(applyStreakShield(PATRON, 'app_open', NOW)).resolves.toBe('refused')
    await expect(applyStreakShield(PATRON, 'daily_start', NOW)).resolves.toBe('refused')
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    expect(loadDailyStreak(USER)).toEqual(streak)
    expect(mocks.trackEvent).not.toHaveBeenCalled()
  })

  it.each([
    ['an RPC error', () => mocks.rpc.mockResolvedValue({ data: null, error: { code: '500', message: 'boom' } })],
    ['a network failure', () => mocks.rpc.mockRejectedValue(new TypeError('Failed to fetch'))],
    ['an answer it cannot read', () => mocks.rpc.mockResolvedValue({ data: { ok: true }, error: null })],
  ])('%s leaves the streak as it was', async (_label, arrange) => {
    const streak = { current: 3, best: 3, last: TODAY - 2 }
    saveStreak(streak)
    arrange()
    const outcome = await applyStreakShield(PATRON, 'app_open', NOW)
    expect(['failed', 'refused']).toContain(outcome)
    expect(loadDailyStreak(USER)).toEqual(streak)
    expect(mocks.trackEvent).not.toHaveBeenCalled()
  })

  it('covers the day when today\'s Daily restarted the streak while the request was out', async () => {
    saveStreak({ current: 3, best: 3, last: TODAY - 2 })
    mocks.rpc.mockImplementation(async () => {
      recordDailyPlay('br', TODAY, USER) // today's Daily started on another tab meanwhile
      return okAnswer(TODAY - 1)
    })
    await expect(applyStreakShield(PATRON, 'app_open', NOW)).resolves.toBe('covered')
    expect(loadDailyStreak(USER)).toEqual({ current: 4, best: 4, last: TODAY, shields: [TODAY - 1] })
  })

  it('covers nothing when the missed day itself was played meanwhile (another device)', async () => {
    saveStreak({ current: 3, best: 3, last: TODAY - 2 })
    mocks.rpc.mockImplementation(async () => {
      saveStreak({ current: 4, best: 4, last: TODAY - 1 }) // the sign-in merge brought yesterday's play
      return okAnswer(TODAY - 1)
    })
    await expect(applyStreakShield(PATRON, 'app_open', NOW)).resolves.toBe('skipped')
    expect(loadDailyStreak(USER)).toEqual({ current: 4, best: 4, last: TODAY - 1 })
  })
})

describe('the streak a late answer leaves', () => {
  const before: DailyStreak = { current: 6, best: 9, last: TODAY - 2, shields: [TODAY - 30] }

  it('covers the gap that is still there', () => {
    expect(coveredStreak(before, before, TODAY - 1)).toEqual({ current: 6, best: 9, last: TODAY - 1, shields: [TODAY - 30, TODAY - 1] })
  })

  it('puts back the run that today\'s play restarted at 1, as if the answer had come in time', () => {
    const restarted = advanceStreak(before, TODAY)
    expect(restarted).toEqual({ current: 1, best: 9, last: TODAY, shields: [TODAY - 30] })
    const covered = coveredStreak(restarted, before, TODAY - 1)
    expect(covered).toEqual(advanceStreak(coverStreakDay(before, TODAY - 1), TODAY))
    expect(covered).toEqual({ current: 7, best: 9, last: TODAY, shields: [TODAY - 30, TODAY - 1] })
    // A new best is kept as a best.
    expect(coveredStreak({ current: 1, best: 3, last: TODAY }, { current: 3, best: 3, last: TODAY - 2 }, TODAY - 1))
      .toEqual({ current: 4, best: 4, last: TODAY, shields: [TODAY - 1] })
  })

  it.each([
    ['the missed day was played', { current: 7, best: 9, last: TODAY - 1 }],
    ['a run that did not restart', { current: 2, best: 9, last: TODAY }],
    ['a save of another account', { current: 0, best: 0, last: -1 }],
  ])('changes nothing when %s', (_label, saved) => {
    expect(coveredStreak(saved, before, TODAY - 1)).toBeNull()
  })
})

describe('right before a Daily starts', () => {
  it('waits for the shield, so the play continues the streak', async () => {
    saveStreak({ current: 4, best: 4, last: TODAY - 2 })
    mocks.rpc.mockResolvedValue(okAnswer(TODAY - 1))
    await expect(applyStreakShieldBeforeDaily(PATRON, challengeNumber(TODAY), 1500, NOW)).resolves.toBe('covered')
    expect(recordDailyPlay('br', TODAY, USER).current).toBe(5)
  })

  it('never holds the Daily longer than the timeout; the streak then behaves as without the shield', async () => {
    vi.useFakeTimers()
    const streak = { current: 4, best: 4, last: TODAY - 2 }
    saveStreak(streak)
    mocks.rpc.mockReturnValue(new Promise(() => {}))
    const waiting = applyStreakShieldBeforeDaily(PATRON, challengeNumber(TODAY), 1500, NOW)
    await vi.advanceTimersByTimeAsync(1499)
    let settled = false
    void waiting.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(waiting).resolves.toBe('timeout')
    expect(loadDailyStreak(USER)).toEqual(streak)
    expect(recordDailyPlay('br', TODAY, USER).current).toBe(1)
  })

  it('a shield the server grants after the cut still covers the day: the streak ends protected (RPC of 9 s)', async () => {
    vi.useFakeTimers()
    saveStreak({ current: 4, best: 4, last: TODAY - 2 })
    mocks.rpc.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(okAnswer(TODAY - 1)), 9000)))
    const changed = vi.fn()
    window.addEventListener(RECORDS_CHANGED, changed)
    const waiting = applyStreakShieldBeforeDaily(PATRON, challengeNumber(TODAY), 1500, NOW)
    await vi.advanceTimersByTimeAsync(1500)
    await expect(waiting).resolves.toBe('timeout')
    // The Daily goes on without the shield and ticks the streak from scratch.
    expect(recordDailyPlay('br', TODAY, USER).current).toBe(1)
    changed.mockClear()
    // The server spends the shield 9 s after the request: the day is covered and the run is back.
    await vi.advanceTimersByTimeAsync(7500)
    window.removeEventListener(RECORDS_CHANGED, changed)
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    expect(loadDailyStreak(USER)).toEqual({ current: 5, best: 5, last: TODAY, shields: [TODAY - 1] })
    expect(liveDailyStreak(loadDailyStreak(USER), TODAY)).toBe(5)
    // The trophy room syncs it up and the screens read it again.
    expect(changed).toHaveBeenCalledTimes(1)
    expect(mocks.trackEvent).toHaveBeenCalledWith('daily_streak_shield_used', {
      daily_id: challengeNumber(TODAY - 1), streak: 4, trigger: 'daily_start',
    })
    // A second Daily of the day keeps it.
    expect(recordDailyPlay('br', TODAY, USER).current).toBe(5)
  })

  it('a refusal after the cut spends nothing and leaves the restarted streak (RPC of 9 s)', async () => {
    vi.useFakeTimers()
    saveStreak({ current: 4, best: 4, last: TODAY - 2 })
    mocks.rpc.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ data: { ok: false, error: 'week-used' }, error: null }), 9000)))
    const waiting = applyStreakShieldBeforeDaily(PATRON, challengeNumber(TODAY), 1500, NOW)
    await vi.advanceTimersByTimeAsync(1500)
    await expect(waiting).resolves.toBe('timeout')
    recordDailyPlay('br', TODAY, USER)
    await vi.advanceTimersByTimeAsync(7500)
    expect(loadDailyStreak(USER)).toEqual({ current: 1, best: 4, last: TODAY })
    expect(mocks.trackEvent).not.toHaveBeenCalled()
  })

  it('asks nothing for a Daily of another day (a challenge link)', async () => {
    saveStreak({ current: 4, best: 4, last: TODAY - 2 })
    await expect(applyStreakShieldBeforeDaily(PATRON, challengeNumber(TODAY - 5), 1500, NOW)).resolves.toBe('skipped')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
})

describe('on a device with a wrong clock, once the time of the server is known', () => {
  const MINUTE = 60_000
  // Wednesday 2026-12-23, 00:00 in São Paulo: the Daily turns.
  const ROLLOVER = Date.UTC(2026, 11, 23, 3)
  const SLOW = { clock: '35 min slow, 10 min after the rollover', serverMs: ROLLOVER + 10 * MINUTE, error: -35 * MINUTE }
  const FAST = { clock: '35 min fast, 10 min before the rollover', serverMs: ROLLOVER - 10 * MINUTE, error: 35 * MINUTE }

  /** Sets both clocks, and answers the day that is open on the server. */
  function clocks({ serverMs, error }: typeof SLOW): number {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(serverMs + error)
    noteCoarseServerTime(serverMs, Date.now(), Date.now())
    const open = challengeDayIndex(serverMs)
    expect(challengeDayIndex(Date.now())).not.toBe(open)
    return open
  }

  beforeEach(() => {
    resetServerClock()
    mocks.rpc.mockImplementation(async (_name: string, { p_missed_day }: { p_missed_day: number }) => okAnswer(p_missed_day))
  })
  afterEach(resetServerClock)

  it.each([SLOW, FAST])('asks for the day before the open Daily, clock $clock', async (clock) => {
    const open = clocks(clock)
    saveStreak({ current: 6, best: 6, last: open - 2 })
    await expect(applyStreakShield(PATRON, 'app_open')).resolves.toBe('covered')
    expect(mocks.rpc.mock.calls).toEqual([['daily_streak_shield_use', { p_missed_day: open - 1 }]])
    expect(liveDailyStreak(loadDailyStreak(USER), open)).toBe(6)
  })

  // On the day of the device, each of these is the one-day gap the shield closes.
  it.each([
    { ...SLOW, what: 'two days were missed', ago: 3 },
    { ...FAST, what: 'only the open Daily is left to play', ago: 1 },
  ])('spends nothing when $what, clock $clock', async ({ ago, ...clock }) => {
    const open = clocks(clock)
    const streak = { current: 6, best: 6, last: open - ago }
    saveStreak(streak)
    await expect(applyStreakShield(PATRON, 'app_open')).resolves.toBe('skipped')
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(loadDailyStreak(USER)).toEqual(streak)
  })

  it.each([SLOW, FAST])('covers the gap before the open Daily starts, clock $clock', async (clock) => {
    const open = clocks(clock)
    saveStreak({ current: 4, best: 4, last: open - 2 })
    await expect(applyStreakShieldBeforeDaily(PATRON, challengeNumber(open))).resolves.toBe('covered')
    expect(mocks.rpc.mock.calls).toEqual([['daily_streak_shield_use', { p_missed_day: open - 1 }]])
    expect(recordDailyPlay('br', open, USER).current).toBe(5)
  })

  it.each([SLOW, FAST])('asks nothing before the Daily of the day of the device, clock $clock', async (clock) => {
    const open = clocks(clock)
    saveStreak({ current: 4, best: 4, last: open - 2 })
    await expect(applyStreakShieldBeforeDaily(PATRON, challengeNumber(challengeDayIndex(Date.now())))).resolves.toBe('skipped')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
})

describe('what the card shows a Patrono', () => {
  it('combines the covered days and the weekly status from the server and the save', () => {
    const streak: DailyStreak = { current: 4, best: 4, last: TODAY - 1, shields: [TODAY - 1] }
    // Offline: the local covered day is in the week of today.
    expect(streakShieldView(streak, null, TODAY)).toEqual({ lastCovered: TODAY - 1, weekFree: false })
    expect(streakShieldView({ current: 4, best: 4, last: TODAY - 1 }, null, TODAY)).toEqual({ lastCovered: null, weekFree: true })
    // A local grant can be newer than the server's last read of the week.
    expect(streakShieldView(streak, { weekFree: true, uses: [{ missedDay: TODAY - 8, usedAt: null }] }, TODAY))
      .toEqual({ lastCovered: TODAY - 1, weekFree: false })
    // The server can also know about a use on another device before the save does.
    expect(streakShieldView({ current: 1, best: 4, last: TODAY }, { weekFree: false, uses: [{ missedDay: TODAY - 1, usedAt: null }] }, TODAY))
      .toEqual({ lastCovered: TODAY - 1, weekFree: false })
  })

  it('keeps the new week free on Monday when a local shield covered Sunday', () => {
    const monday = TODAY - 2
    const sunday = monday - 1
    const streak: DailyStreak = { current: 6, best: 6, last: monday, shields: [sunday] }
    expect(streakShieldView(streak, { weekFree: true, uses: [] }, monday))
      .toEqual({ lastCovered: sunday, weekFree: true })
  })
})
