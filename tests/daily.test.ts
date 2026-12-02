import { describe, it, expect } from 'vitest'

// A minimal in-memory localStorage so the persistence-backed streak/lock can be exercised here
// (the test runner's built-in store is partial). Defined before the suites read it.
const __store = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => __store.get(k) ?? null,
    setItem: (k: string, v: string) => { __store.set(k, v) },
    removeItem: (k: string) => { __store.delete(k) },
    clear: () => __store.clear(),
  },
})

import {
  DAILY_GROUPS, dailyChallengeFor, challengeDayIndex, msUntilNextChallenge,
  groupForLeague, challengeNumber, DAILY_EPOCH_DAY, todaysChallenge, challengeDateLabel,
  DAILY_ENCYCLOPEDIA_FROM, dailyDrawSeed, dailyEncyclopediaForChallenge, groupForDaily,
  DAILY_DUEL_CUTOVER_DAY_INDEX, DAILY_DUEL_EXTRA_FIRST_DAY_INDEX, dailyExtraChallengeFor,
  DAILY_MODIFIER_FIRST_DAY_INDEX, challengeDayFromNumber, extraChallengeDayIndex,
  msUntilExtraUnlock, msUntilNextExtraChallenge, nextExtraChallengeFor,
} from '../src/engine/daily'
import { dailyDuelDayIndexForDate, dailyDuelExtraDayIndexForDate } from '../src/data/dailyDuels'
import { modesForLeague } from '../src/engine/sim'
import { FORMATIONS } from '../src/engine/formations'
import { requiredPoolsForGroup } from '../src/engine/dailyReplay'
import {
  advanceStreak, applyExtraDailyAmnesty20260718, dailyAttemptsToday, dailyPerfectToday,
  dailyPlayedToday, liveDailyStreak, loadDailyStreak, mergeDailyPlayed, reconcileDailyAttempts,
  recordDailyPerfect, recordDailyPlay, type DailyStreak, type PlayedMap,
} from '../src/persistence'

const FORMATION_IDS = new Set(FORMATIONS.map((f) => f.id))
const STYLES = new Set(['defensive', 'balanced', 'offensive'])
const DAY = 24 * 3_600_000

describe('daily challenge', () => {
  it('is a pure function of (group, day) — identical for everyone, no clock dependence', () => {
    for (const g of DAILY_GROUPS) {
      for (const d of [0, 1, 100, 20620, 99999]) {
        expect(dailyChallengeFor(g, d)).toEqual(dailyChallengeFor(g, d))
      }
    }
  })

  it('always yields a valid setup (league/mode/formation/style) for every group and day', () => {
    const days = [...Array.from({ length: 90 }, (_, day) => day), DAILY_DUEL_CUTOVER_DAY_INDEX, 99_999]
    for (const g of DAILY_GROUPS) {
      for (const d of days) {
        const c = dailyChallengeFor(g, d)
        if (d < DAILY_DUEL_CUTOVER_DAY_INDEX) expect(c.group).toBe(g)
        else expect(c).toEqual(dailyChallengeFor('br', d))
        expect(modesForLeague(c.league), `mode ${c.mode} invalid for ${c.league}`).toContain(c.mode)
        expect(FORMATION_IDS.has(c.formationId), `bad formation ${c.formationId}`).toBe(true)
        expect(STYLES.has(c.style), `bad style ${c.style}`).toBe(true)
        expect(c.seed >>> 0).toBe(c.seed) // a valid uint32 seed
      }
    }
  })

  it('rolls over exactly at 03:00 UTC and is stable through the day', () => {
    const justBefore = Date.UTC(2026, 5, 16, 2, 59, 59, 999)
    const at3 = Date.UTC(2026, 5, 16, 3, 0, 0, 0)
    expect(challengeDayIndex(at3)).toBe(challengeDayIndex(justBefore) + 1)
    expect(challengeDayIndex(Date.UTC(2026, 5, 16, 12, 0, 0))).toBe(challengeDayIndex(at3))
    expect(challengeDayIndex(Date.UTC(2026, 5, 17, 2, 59, 0))).toBe(challengeDayIndex(at3))
    // countdown: ~24h just after rollover, near-zero just before it
    expect(msUntilNextChallenge(at3)).toBeGreaterThan(DAY - 1000)
    expect(msUntilNextChallenge(at3)).toBeLessThanOrEqual(DAY)
    expect(msUntilNextChallenge(justBefore)).toBeLessThan(2000)
  })

  it('keeps the first extra locked until 15:00 UTC, then opens its independent daily config', () => {
    const justBefore = Date.UTC(2026, 6, 18, 14, 59, 59, 999)
    const at15 = Date.UTC(2026, 6, 18, 15, 0, 0, 0)

    expect(extraChallengeDayIndex(justBefore)).toBe(DAILY_DUEL_EXTRA_FIRST_DAY_INDEX - 1)
    expect(dailyExtraChallengeFor(extraChallengeDayIndex(justBefore))).toBeNull()
    expect(nextExtraChallengeFor(justBefore)?.dayIndex).toBe(DAILY_DUEL_EXTRA_FIRST_DAY_INDEX)
    expect(msUntilExtraUnlock(DAILY_DUEL_EXTRA_FIRST_DAY_INDEX, justBefore)).toBe(1)
    expect(msUntilNextExtraChallenge(justBefore)).toBe(1)

    expect(extraChallengeDayIndex(at15)).toBe(DAILY_DUEL_EXTRA_FIRST_DAY_INDEX)
    const extra = dailyExtraChallengeFor(extraChallengeDayIndex(at15))
    const main = dailyChallengeFor('wc', DAILY_DUEL_EXTRA_FIRST_DAY_INDEX)
    expect(extra).toMatchObject({
      dayIndex: DAILY_DUEL_EXTRA_FIRST_DAY_INDEX,
      league: 'wc2026',
      duel: { source: 'schedule', pool: 'wc2026' },
    })
    expect(extra?.seed).not.toBe(main.seed)
    expect([extra?.formationId, extra?.style]).not.toEqual([main.formationId, main.style])
  })

  it('numbers and dates the launch day (2026-06-16) as #1 · 16/06', () => {
    expect(challengeNumber(DAILY_EPOCH_DAY)).toBe(1)
    expect(challengeNumber(DAILY_EPOCH_DAY + 5)).toBe(6)
    expect(todaysChallenge('br', Date.UTC(2026, 5, 16, 12, 0, 0)).number).toBe(1)
    expect(challengeDateLabel(1)).toBe('16/06')
    expect(challengeDateLabel(2)).toBe('17/06')
  })

  it('opens encyclopedia daily runs only from challenge #25', () => {
    expect(DAILY_ENCYCLOPEDIA_FROM).toBe(25)
    expect(challengeDateLabel(DAILY_ENCYCLOPEDIA_FROM)).toBe('10/07')
    const challenge24 = dailyChallengeFor('wc', challengeDayFromNumber(24))
    const challenge25 = dailyChallengeFor('wc', challengeDayFromNumber(25))
    expect(dailyEncyclopediaForChallenge(challenge24, true)).toBe(false)
    expect(dailyEncyclopediaForChallenge(challenge25, true)).toBe(true)
    expect(dailyEncyclopediaForChallenge(challenge25, false)).toBe(false)
  })

  it('uses the same 2026-08-04 modifier gate for the main and extra slot calendars', () => {
    expect(DAILY_MODIFIER_FIRST_DAY_INDEX).toBe(dailyDuelDayIndexForDate('2026-08-04'))
    expect(dailyDuelDayIndexForDate('2026-08-04')).toBe(dailyDuelExtraDayIndexForDate('2026-08-04'))
  })

  it('keeps every Duel-era config before the modifier gate frozen', () => {
    const frozen = [
      ['2026-07-17', 'wc2026/worldcup/4-2-3-1/balanced/2655677533/wc', null],
      ['2026-07-18', 'wc2026/worldcup/4-2-3-1/defensive/45945504/wc', 'wc2026/worldcup/4-2-4/balanced/2591191165/wc'],
      ['2026-07-19', 'wc2026/worldcup/4-3-3/offensive/1826077746/wc', 'champions/champions/4-3-3/defensive/1273559355/ch'],
      ['2026-07-20', 'selecoes/worldcup/4-2-3-1/balanced/1200426413/wc', 'champions/champions/4-2-4/balanced/58516698/ch'],
      ['2026-07-21', 'selecoes/worldcup/4-3-3/balanced/1639658108/wc', 'brasileirao/roundRobin/4-2-3-1/defensive/345572826/br'],
      ['2026-07-22', 'libertadores/libertadores/4-2-4/balanced/1204429139/lib', 'brasileirao2026/roundRobin/4-2-3-1/balanced/3462977507/br'],
      ['2026-07-23', 'champions/champions/4-2-4/balanced/2143856330/ch', 'english/facup/4-3-3/defensive/203340925/en'],
      ['2026-07-24', 'brasileirao/copadobrasil/4-2-3-1/balanced/1085157598/br', 'selecoes/worldcup/4-2-3-1/balanced/3273459897/wc'],
      ['2026-07-25', 'brasileirao2026/roundRobin/4-3-3/defensive/212978752/br', 'wc2026/worldcup/4-2-3-1/balanced/704428116/wc'],
      ['2026-07-26', 'english/facup/4-2-4/offensive/2003230979/en', 'libertadores/libertadores/4-2-3-1/offensive/1552448099/lib'],
      ['2026-07-27', 'selecoes/worldcup/4-2-3-1/balanced/1576210237/wc', 'champions/champions/4-2-3-1/balanced/2546814877/ch'],
      ['2026-07-28', 'wc2026/worldcup/4-2-4/balanced/2075530208/wc', 'brasileirao/copadobrasil/4-2-3-1/offensive/3524763056/br'],
      ['2026-07-29', 'libertadores/libertadores/4-2-4/offensive/2553052037/lib', 'brasileirao2026/roundRobin/4-2-3-1/defensive/2506068669/br'],
      ['2026-07-30', 'euro/euro/4-2-3-1/offensive/3323718429/euro', 'english/roundRobin/4-2-3-1/balanced/3581917212/en'],
      ['2026-07-31', 'brasileirao/knockout2002/4-2-3-1/offensive/1068801456/br', 'euro/euro/4-2-4/balanced/1872465677/euro'],
      ['2026-08-01', 'brasileirao2026/roundRobin/4-2-3-1/balanced/2301808953/br', 'euro/euro/4-2-3-1/balanced/748433725/euro'],
      ['2026-08-02', 'english/facup/4-3-3/offensive/889801873/en', 'libertadores/libertadores/4-2-4/balanced/1593521939/lib'],
      ['2026-08-03', 'selecoes/worldcup/4-2-3-1/defensive/406381163/wc', 'champions/champions/4-2-4/balanced/2368038694/ch'],
    ] as const
    const fingerprint = (challenge: ReturnType<typeof dailyChallengeFor>): string => [
      challenge.league,
      challenge.mode,
      challenge.formationId,
      challenge.style,
      challenge.seed,
      challenge.group,
    ].join('/')

    for (const [date, expectedMain, expectedExtra] of frozen) {
      const dayIndex = dailyDuelDayIndexForDate(date)
      const main = dailyChallengeFor('wc', dayIndex)
      const extra = dailyExtraChallengeFor(dayIndex)
      expect(fingerprint(main), `${date} main`).toBe(expectedMain)
      expect(main.stars, `${date} main Stars`).toBe(false)
      expect(main.encyclopedia, `${date} main Encyclopedia`).toBeNull()
      if (expectedExtra === null) {
        expect(extra, `${date} extra`).toBeNull()
      } else {
        expect(extra, `${date} extra`).not.toBeNull()
        expect(fingerprint(extra!), `${date} extra`).toBe(expectedExtra)
        expect(extra?.stars, `${date} extra Stars`).toBe(false)
        expect(extra?.encyclopedia, `${date} extra Encyclopedia`).toBeNull()
      }
    }
  })

  it('deterministically distributes modifiers and full Seasons across the two slots', () => {
    const slotCounts = {
      main: { stars: 0, starsEligible: 0, encyclopedia: 0 },
      extra: { stars: 0, starsEligible: 0, encyclopedia: 0 },
    }
    let seasonExtras = 0

    for (let offset = 0; offset < 200; offset++) {
      const dayIndex = DAILY_MODIFIER_FIRST_DAY_INDEX + offset
      const main = dailyChallengeFor('wc', dayIndex)
      const extra = dailyExtraChallengeFor(dayIndex)
      expect(extra).not.toBeNull()

      for (const [slot, challenge] of [['main', main], ['extra', extra!]] as const) {
        expect(typeof challenge.stars, `${slot} Stars day ${dayIndex}`).toBe('boolean')
        expect(typeof challenge.encyclopedia, `${slot} Encyclopedia day ${dayIndex}`).toBe('boolean')
        if (challenge.league === 'brasileirao2026' || challenge.league === 'wc2026') {
          expect(challenge.stars, `${slot} ${challenge.league} day ${dayIndex}`).toBe(false)
        } else {
          slotCounts[slot].starsEligible++
          if (challenge.stars) slotCounts[slot].stars++
        }
        if (challenge.encyclopedia) slotCounts[slot].encyclopedia++
        if (challenge.mode === 'season') {
          expect(slot).toBe('extra')
          expect(['brasileirao', 'english']).toContain(challenge.league)
          expect(challenge.group).toBe('season')
          seasonExtras++
        }
      }

      expect(main.mode).not.toBe('season')
    }

    for (const slot of ['main', 'extra'] as const) {
      expect(slotCounts[slot].stars / slotCounts[slot].starsEligible).toBeGreaterThanOrEqual(0.4)
      expect(slotCounts[slot].stars / slotCounts[slot].starsEligible).toBeLessThanOrEqual(0.6)
      expect(slotCounts[slot].encyclopedia / 200).toBeGreaterThanOrEqual(0.4)
      expect(slotCounts[slot].encyclopedia / 200).toBeLessThanOrEqual(0.6)
    }
    expect(seasonExtras).toBeGreaterThan(0)
  })

  it('maps every league to its pool', () => {
    expect(groupForLeague('brasileirao')).toBe('br')
    expect(groupForLeague('brasileirao2026')).toBe('br')
    expect(groupForLeague('english')).toBe('en')
    expect(groupForLeague('selecoes')).toBe('wc')
    expect(groupForLeague('wc2026')).toBe('wc')
    expect(groupForLeague('libertadores')).toBe('lib')
    expect(groupForLeague('champions')).toBe('ch')
    expect(groupForLeague('euro')).toBe('euro')
  })

  it('uses one shared pool for both long-season Daily variants', () => {
    expect(groupForDaily('brasileirao', 'season')).toBe('season')
    expect(groupForDaily('english', 'season')).toBe('season')
    expect(groupForDaily('english', 'roundRobin')).toBe('en')
  })

  it('varies the competition across days (not stuck on one), and covers every option over time', () => {
    const expected: Record<string, number> = { br: 3, en: 2, wc: 2, lib: 1, ch: 1, euro: 1, season: 2 } // option counts per pool
    for (const g of DAILY_GROUPS) {
      const seen = new Set<string>()
      for (let d = 0; d < 200; d++) seen.add(`${dailyChallengeFor(g, d).league}/${dailyChallengeFor(g, d).mode}`)
      expect(seen.size, `${g} should rotate through all ${expected[g]} competitions`).toBe(expected[g])
    }
  })

  it('keeps the Euro Daily group aligned with its replay-pool manifest', () => {
    expect(DAILY_GROUPS).toContain('euro')
    expect(requiredPoolsForGroup('euro')).toEqual([{ league: 'euro', isCup: false }])
    expect(requiredPoolsForGroup('multi-euro')).toEqual([{ league: 'euro', isCup: false }])
  })
})

describe('daily challenge streak', () => {
  const fresh: DailyStreak = { current: 0, best: 0, last: -1 }

  it('extends on consecutive days, holds on a repeat, resets after a gap, and tracks the best', () => {
    let s = advanceStreak(fresh, 100)
    expect(s).toEqual({ current: 1, best: 1, last: 100 })
    s = advanceStreak(s, 100) // same day again — no double count
    expect(s).toEqual({ current: 1, best: 1, last: 100 })
    s = advanceStreak(s, 101) // next day
    s = advanceStreak(s, 102)
    expect(s).toEqual({ current: 3, best: 3, last: 102 })
    s = advanceStreak(s, 105) // missed 103 & 104 — streak breaks, best is kept
    expect(s).toEqual({ current: 1, best: 3, last: 105 })
  })

  it('is alive only if you played today or yesterday', () => {
    const s: DailyStreak = { current: 4, best: 9, last: 200 }
    expect(liveDailyStreak(s, 200)).toBe(4) // played today
    expect(liveDailyStreak(s, 201)).toBe(4) // played yesterday — still alive
    expect(liveDailyStreak(s, 202)).toBe(0) // lapsed
  })

  it('locks one shot a day per pool; the streak counts a day once across pools', () => {
    localStorage.removeItem('38-0:daily-streak')
    localStorage.removeItem('38-0:daily-played')
    expect(dailyPlayedToday('br', 100)).toBe(false)
    recordDailyPlay('br', 100)
    expect(dailyPlayedToday('br', 100)).toBe(true)
    expect(dailyPlayedToday('en', 100)).toBe(false) // other pools stay open that day
    expect(dailyPlayedToday('br', 101)).toBe(false) // tomorrow it reopens
    expect(loadDailyStreak().current).toBe(1)
    recordDailyPlay('en', 100) // a second pool the same day: locks 'en', streak unchanged
    expect(dailyPlayedToday('en', 100)).toBe(true)
    expect(loadDailyStreak().current).toBe(1)
    recordDailyPlay('br', 101) // next day extends the streak
    expect(loadDailyStreak().current).toBe(2)
  })

  it('tracks main and extra attempts independently while old keys remain main', () => {
    localStorage.removeItem('38-0:daily-streak')
    localStorage.removeItem('38-0:daily-played')
    recordDailyPlay('wc', 100)
    recordDailyPlay('wc', 100, undefined, 'extra')
    recordDailyPlay('wc', 100, undefined, 'extra')

    expect(dailyAttemptsToday('wc', 100)).toBe(1)
    expect(dailyAttemptsToday('wc', 100, undefined, 'extra')).toBe(2)
    expect(JSON.parse(localStorage.getItem('38-0:daily-played') ?? '{}')).toMatchObject({
      wc: { day: 100, count: 1 },
      'wc:x': { day: 100, count: 2 },
    })
  })

  it('clears the broken 18/07 extra attempt and perfect flag exactly once per device', () => {
    localStorage.clear()
    const day = extraChallengeDayIndex(Date.UTC(2026, 6, 18, 15, 0, 0))
    recordDailyPlay('wc', day, undefined, 'extra')
    recordDailyPerfect('wc', day, undefined, 'extra')

    applyExtraDailyAmnesty20260718(day)

    expect(dailyAttemptsToday('wc', day, undefined, 'extra')).toBe(0)
    expect(dailyPerfectToday('wc', day, undefined, 'extra')).toBe(false)
    expect(localStorage.getItem('38-0:extra-amnesty-2026-07-18')).toBe('1')

    recordDailyPlay('wc', day, undefined, 'extra')
    recordDailyPerfect('wc', day, undefined, 'extra')
    applyExtraDailyAmnesty20260718(day)
    expect(dailyAttemptsToday('wc', day, undefined, 'extra')).toBe(1)
    expect(dailyPerfectToday('wc', day, undefined, 'extra')).toBe(true)
  })

  it('leaves main and every non-target day or extra group untouched', () => {
    localStorage.clear()
    const day = extraChallengeDayIndex(Date.UTC(2026, 6, 18, 15, 0, 0))
    localStorage.setItem('38-0:daily-played', JSON.stringify({
      wc: { day, count: 2, perfect: true },
      'wc:x': { day, count: 2, perfect: true },
      'br:x': { day, count: 2, perfect: true },
      'en:x': { day: day - 1, count: 2, perfect: true },
    }))

    applyExtraDailyAmnesty20260718(day - 1)
    expect(localStorage.getItem('38-0:extra-amnesty-2026-07-18')).toBeNull()
    applyExtraDailyAmnesty20260718(day)

    expect(JSON.parse(localStorage.getItem('38-0:daily-played') ?? '{}')).toEqual({
      wc: { day, count: 2, perfect: true },
      'wc:x': { day, count: 0 },
      'br:x': { day, count: 2, perfect: true },
      'en:x': { day: day - 1, count: 2, perfect: true },
    })
  })

  it('lets server reconciliation restore valid post-fix extra attempts after the amnesty', () => {
    localStorage.clear()
    const day = extraChallengeDayIndex(Date.UTC(2026, 6, 18, 15, 0, 0))
    recordDailyPlay('wc', day, undefined, 'extra')
    applyExtraDailyAmnesty20260718(day)

    reconcileDailyAttempts('wc', day, 2, undefined, 'extra')

    expect(dailyAttemptsToday('wc', day, undefined, 'extra')).toBe(2)
    expect(dailyPerfectToday('wc', day, undefined, 'extra')).toBe(false)
  })

  it('keeps legacy season attempts after merging the season daily pool', () => {
    localStorage.removeItem('38-0:daily-streak')
    localStorage.removeItem('38-0:daily-played')
    recordDailyPlay('sbr', 100)
    expect(dailyAttemptsToday('season', 100)).toBe(1)
    recordDailyPlay('season', 100)
    expect(dailyAttemptsToday('season', 100)).toBe(2)
    recordDailyPerfect('sen', 100)
    expect(dailyPerfectToday('season', 100)).toBe(true)
  })

  it('closes the daily challenge after a perfect run even when another attempt remains', () => {
    localStorage.removeItem('38-0:daily-streak')
    localStorage.removeItem('38-0:daily-played')
    recordDailyPlay('wc', 100)
    expect(dailyPerfectToday('wc', 100)).toBe(false)
    recordDailyPerfect('wc', 100)
    expect(dailyPerfectToday('wc', 100)).toBe(true)
    expect(dailyPerfectToday('wc', 101)).toBe(false)
  })

  it('merges the attempts-used map across devices (most recent day, higher count, idempotent)', () => {
    // The reported bug: 0 attempts on one device, 2 on another — signing in should adopt the 2.
    const pc: PlayedMap = {}
    const phone: PlayedMap = { br: { day: 100, count: 2 } }
    expect(mergeDailyPlayed(pc, phone)).toEqual({ br: { day: 100, count: 2 } })
    // Same day → keep the higher count; idempotent on re-merge.
    const m = mergeDailyPlayed({ br: { day: 100, count: 1 } }, { br: { day: 100, count: 2 } })
    expect(m).toEqual({ br: { day: 100, count: 2 } })
    expect(mergeDailyPlayed(m, m)).toEqual(m)
    // A newer day wins over an older one; legacy bare-number entries (= 1 attempt) still merge.
    expect(mergeDailyPlayed({ en: 100 }, { en: { day: 101, count: 1 } })).toEqual({ en: { day: 101, count: 1 } })
    // Perfect status also survives sync; if either device nailed it, no retry is needed.
    expect(mergeDailyPlayed({ wc: { day: 100, count: 1, perfect: true } }, { wc: { day: 100, count: 2 } }))
      .toEqual({ wc: { day: 100, count: 2, perfect: true } })
    // Distinct pools are kept side by side.
    expect(mergeDailyPlayed({ br: { day: 100, count: 2 } }, { en: { day: 100, count: 1 } }))
      .toEqual({ br: { day: 100, count: 2 }, en: { day: 100, count: 1 } })
  })
})

describe('daily draw seed', () => {
  it('is a pure, stable function of the draft seed (no clock) — so everyone gets the same draw', () => {
    for (const g of DAILY_GROUPS) {
      for (let d = 0; d < 50; d++) {
        const { seed } = dailyChallengeFor(g, d)
        expect(dailyDrawSeed(seed)).toBe(dailyDrawSeed(seed)) // deterministic
        expect(dailyDrawSeed(seed) >>> 0).toBe(dailyDrawSeed(seed)) // a valid uint32
      }
    }
  })

  it('decorrelates from the draft seed and varies day to day (no lookalike draws)', () => {
    const seen = new Set<number>()
    for (let d = 0; d < 200; d++) {
      const { seed } = dailyChallengeFor('br', d)
      const r = dailyDrawSeed(seed)
      expect(r).not.toBe(seed) // not just the draft seed reused for the draw
      seen.add(r)
    }
    expect(seen.size).toBe(200) // every day gets its own field/group draw
  })
})
