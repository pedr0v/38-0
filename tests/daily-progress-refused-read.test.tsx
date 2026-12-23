// @vitest-environment jsdom
//
// A browser that refuses to read only the Daily streak or only the games played (getItem throws):
// "could not read" is never written or sent to the cloud as "empty", nothing of a visitor is deleted,
// and the Daily still opens, finishes and sends its result. The last block is the streak of a device
// that could not store the cloud's streak at sign-in and plays today's Daily.
import './dom-setup'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const cloud = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  pushes: [] as Array<Record<string, unknown>>,
  rpc: vi.fn(),
  submit: vi.fn(),
}))

vi.mock('../src/dailyHome', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dailyHome')>()),
  loadDailyHomeSnapshot: vi.fn(async () => ({ ok: true, trophyRoom: cloud.row })),
}))
vi.mock('../src/dailyLeaderboard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dailyLeaderboard')>()),
  submitDailyChallengeScoreWithRetry: cloud.submit,
}))
vi.mock('../src/share', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/share')>()),
  createShortLink: vi.fn(async () => null),
  buildHeadlineCard: vi.fn(async () => null),
}))
vi.mock('../src/lib/supabase', () => {
  const session = { user: { id: 'user-1', email: 'user-1@test.local' } }
  const client = {
    auth: {
      getSession: async () => ({ data: { session } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    functions: { invoke: async () => ({ data: null, error: null }) },
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { paid: true }, error: null }) }) }),
      upsert: async (row: Record<string, unknown>) => {
        if (table === 'trophy_room') {
          cloud.row = JSON.parse(JSON.stringify(row))
          cloud.pushes.push(row)
        }
        return { error: null }
      },
    }),
    rpc: cloud.rpc,
  }
  return { cloudEnabled: true, getSupabase: async () => client }
})

import { AuthProvider } from '../src/auth'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { pushTrophyRoom, syncTrophyRoom, trophyRoomSynced } from '../src/cloud'
import { createDailyChallengeTrace } from '../src/dailyLeaderboard'
import { splitPots } from '../src/engine/draft'
import { challengeDayIndex, challengeNumber, dailyChallengeFor, extraChallengeDayIndex } from '../src/engine/daily'
import { mulberry32, shuffle } from '../src/engine/rng'
import { createSeason } from '../src/engine/season'
import { MODE_CONFIG } from '../src/engine/sim'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { startDraftFlow } from '../src/gameFlow'
import { setLang } from '../src/i18n'
import {
  applyExtraDailyAmnesty20260718, claimAnonymousDailyProgress, loadDailyPlayed, loadDailyStreak, loadDraftSnapshot,
  reconcileDailyAttempts, recordDailyPerfect, recordDailyPlay, writeDailyPlayed, writeDailyStreak,
} from '../src/persistence'
import { emptyCareer, loadRecords, saveRecord, type RecordEntry } from '../src/records'
import type { GameConfig } from '../src/screens/Home'
import { Season } from '../src/screens/Season'
import { applyStreakShield, resetStreakShieldForTests } from '../src/streakShield'
import { setActiveStorageUser } from '../src/storageScope'
import { buildUser, draftXI, fieldFor, POOLS } from './harness'

const USER = 'user-1'
const NOW = Date.UTC(2026, 10, 18, 18, 0, 0)
const TODAY = challengeDayIndex(NOW)
const noop = () => {}
const STREAK = '38-0:daily-streak'
const PLAYED = '38-0:daily-played'
const ofAccount = (key: string) => `${key}:user:${USER}`

const accountStreak = { current: 5, best: 7, last: TODAY - 1 }
const accountPlayed = { br: { day: TODAY - 1, count: 1 }, en: { day: TODAY, count: 1 } }
const visitorStreak = { current: 2, best: 3, last: TODAY - 1 }
const visitorPlayed = { wc: { day: TODAY - 1, count: 1 } }
const cloudStreak = { current: 9, best: 12, last: TODAY - 1 }
const cloudPlayed = { lib: { day: TODAY - 1, count: 1 } }

const campaign: RecordEntry = {
  teamName: 'Da conta', mode: 'roundRobin', league: 'english', w: 20, d: 10, l: 8, outcome: 'CAMPEÃO', date: '2026-10-01', streak: 4, games: 38,
}

function refuse(method: 'getItem' | 'setItem', keys: string[]) {
  const store = Object.hasOwn(localStorage, method) ? localStorage : Storage.prototype
  const real = store[method] as (...args: string[]) => string | null
  return vi.spyOn(store, method).mockImplementation(function (this: Storage, ...args: string[]) {
    if (keys.includes(args[0])) throw new DOMException('denied', 'SecurityError')
    return real.apply(this, args)
  } as never)
}
const stored = () => Object.fromEntries([STREAK, PLAYED].flatMap((key) => [key, ofAccount(key)])
  .map((key) => [key, JSON.parse(localStorage.getItem(key) ?? 'null')]))

beforeEach(async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  vi.spyOn(console, 'warn').mockImplementation(noop)
  // A merge that lands: the page keeps nothing of the sign-in of the test before.
  cloud.row = null
  await syncTrophyRoom(USER)
  localStorage.clear()
  setLang('pt')
  setActiveStorageUser(USER)
  resetStreakShieldForTests()
  cloud.rpc.mockReset().mockResolvedValue({ data: null, error: { message: 'offline' } })
  cloud.submit.mockReset().mockResolvedValue({ ok: true })
  cloud.pushes = []
  cloud.row = { records: [], career: emptyCareer(), daily_streak: cloudStreak, daily_played: cloudPlayed }
  saveRecord(campaign, USER)
  writeDailyStreak(accountStreak, USER)
  writeDailyPlayed(accountPlayed, USER)
  writeDailyStreak(visitorStreak, null)
  writeDailyPlayed(visitorPlayed, null)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  localStorage.clear()
  setActiveStorageUser(null)
})

describe.each([
  { refusal: 'the streak of the account', key: ofAccount(STREAK) },
  { refusal: 'the games played of the account', key: ofAccount(PLAYED) },
  { refusal: 'the streak of the visitor', key: STREAK },
  { refusal: 'the games played of the visitor', key: PLAYED },
])('when the browser refuses to read only $refusal', ({ key }) => {
  it('the sign-in merge stores nothing, sends nothing and deletes nothing of the visitor', async () => {
    const before = stored()
    const refused = refuse('getItem', [key])
    await expect(syncTrophyRoom(USER)).rejects.toThrow('denied')
    refused.mockRestore()
    expect(stored()).toEqual(before)
    expect(cloud.pushes).toEqual([])
  })

  it('the claim of the visitor writes and deletes nothing', () => {
    const before = stored()
    const refused = refuse('getItem', [key])
    expect(() => claimAnonymousDailyProgress(USER)).toThrow('denied')
    refused.mockRestore()
    expect(stored()).toEqual(before)
  })
})

// With nothing of a visitor the claim returns before it reads the account, so the merge itself meets the refusal.
it('a sign-in with no visitor progress stores and sends nothing when the browser refuses to read the games played of the account', async () => {
  localStorage.removeItem(STREAK)
  localStorage.removeItem(PLAYED)
  const before = stored()
  const refused = refuse('getItem', [ofAccount(PLAYED)])
  expect(() => claimAnonymousDailyProgress(USER)).not.toThrow()
  await expect(syncTrophyRoom(USER)).rejects.toThrow('denied')
  refused.mockRestore()
  expect(stored()).toEqual(before)
  expect(cloud.pushes).toEqual([])
})

describe.each([
  { refusal: 'the streak', key: ofAccount(STREAK) },
  { refusal: 'the games played', key: ofAccount(PLAYED) },
])('when the browser refuses to read only $refusal', ({ key }) => {
  it('the push after a change sends nothing', async () => {
    const refused = refuse('getItem', [key])
    await expect(pushTrophyRoom(USER)).rejects.toThrow('denied')
    refused.mockRestore()
    expect(cloud.pushes).toEqual([])
  })

  it('a Daily opens, finishes and sends its result, and the refused key keeps what it held', async () => {
    const before = stored()
    const today = dailyChallengeFor('br', TODAY)
    const config: GameConfig = {
      league: today.league, mode: today.mode, formationId: today.formationId, style: today.style, teamName: 'TEST XI',
      encyclopedia: today.encyclopedia === true, manager: false, stars: today.stars, seed: today.seed,
      daily: challengeNumber(TODAY), dailyAttempt: 1, paid: true,
    }
    const trace = createDailyChallengeTrace({ formationId: today.formationId, style: today.style, attempt: 1, encyclopedia: config.encyclopedia })
    const refused = refuse('getItem', [key])
    const started = await startDraftFlow(config, true, trace, USER)
    expect(started.draft).not.toBeNull()
    expect(loadDraftSnapshot(USER)?.config.daily).toBe(config.daily)

    renderPerfectEnd(config, trace)
    await waitFor(() => expect(cloud.submit).toHaveBeenCalledTimes(1))
    expect(cloud.submit.mock.calls[0][0]).toMatchObject({ dailyNumber: config.daily, userId: USER, isPerfect: true })
    refused.mockRestore()

    const after = stored()
    expect(after[key]).toEqual(before[key])
    if (key === ofAccount(STREAK)) {
      expect(after[ofAccount(PLAYED)]).toEqual({ ...accountPlayed, br: { day: TODAY, count: 1, perfect: true } })
    } else {
      expect(after[ofAccount(STREAK)]).toEqual({ current: 6, best: 7, last: TODAY })
    }
  })
})

describe('the games played when the browser refuses to read them', () => {
  it.each([
    { write: 'the count of the server', run: () => reconcileDailyAttempts('br', TODAY, 1, USER) },
    { write: 'a perfect Daily', run: () => recordDailyPerfect('br', TODAY, USER) },
  ])('are not replaced by $write', ({ run }) => {
    const before = stored()
    const refused = refuse('getItem', [ofAccount(PLAYED)])
    expect(run).not.toThrow()
    refused.mockRestore()
    expect(stored()).toEqual(before)
  })

  it('still get the amnesty of 18 July once the read works', () => {
    const day = extraChallengeDayIndex(Date.UTC(2026, 6, 18, 15))
    writeDailyPlayed({ 'wc:x': { day, count: 1 } }, USER)
    const refused = refuse('getItem', [ofAccount(PLAYED)])
    applyExtraDailyAmnesty20260718(day, USER)
    refused.mockRestore()
    expect(loadDailyPlayed(USER)).toEqual({ 'wc:x': { day, count: 1 } })
    applyExtraDailyAmnesty20260718(day, USER)
    expect(loadDailyPlayed(USER)).toEqual({ 'wc:x': { day, count: 0 } })
  })
})

describe('the streak shield when the browser refuses to read the streak', () => {
  const patron = { userId: USER, ready: true, paidResolved: true, patron: true }
  const gap = { current: 4, best: 7, last: TODAY - 2 }
  beforeEach(async () => {
    cloud.row = { ...cloud.row, daily_streak: gap }
    writeDailyStreak(gap, USER)
    writeDailyStreak(gap, null)
    await syncTrophyRoom(USER)
    expect(trophyRoomSynced(USER)).toBe(true)
  })

  it('asks for nothing and writes nothing', async () => {
    const refused = refuse('getItem', [ofAccount(STREAK)])
    expect(await applyStreakShield(patron, 'app_open', NOW)).toBe('skipped')
    refused.mockRestore()
    expect(cloud.rpc).not.toHaveBeenCalled()
    expect(loadDailyStreak(USER)).toEqual(gap)
  })

  it('writes nothing when the refusal starts with the request out, and covers the day the next time', async () => {
    let refused: ReturnType<typeof refuse> | undefined
    const answer = { data: { ok: true, missed_day: TODAY - 1, week_index: 1, used_at: '2026-11-18T18:00:00Z', repeated: true }, error: null }
    cloud.rpc.mockImplementation(async () => {
      refused ??= refuse('getItem', [ofAccount(STREAK)])
      return answer
    })
    expect(await applyStreakShield(patron, 'app_open', NOW)).toBe('skipped')
    refused?.mockRestore()
    expect(loadDailyStreak(USER)).toEqual(gap)
    expect(await applyStreakShield(patron, 'app_open', NOW)).toBe('covered')
    expect(loadDailyStreak(USER)).toEqual({ ...gap, last: TODAY - 1, shields: [TODAY - 1] })
  })

  it('waits for a merge that is stored when a later one could not read the streak', async () => {
    const refused = refuse('getItem', [ofAccount(STREAK)])
    await expect(syncTrophyRoom(USER)).rejects.toThrow('denied')
    refused.mockRestore()
    expect(trophyRoomSynced(USER)).toBe(false)
    expect(await applyStreakShield(patron, 'app_open', NOW)).toBe('skipped')
    expect(cloud.rpc).not.toHaveBeenCalled()
  })
})

describe('today\'s Daily after a sign-in that could not store the streak of the cloud', () => {
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  async function signIn() {
    render(<AuthProvider><i /></AuthProvider>)
    await settle()
  }
  beforeEach(() => {
    vi.mocked(Date.now).mockRestore()
    vi.useFakeTimers({ now: NOW })
    localStorage.clear()
    localStorage.setItem('sb-test-auth-token', '{}')
    saveRecord(campaign, USER)
  })

  it.each([
    { refusal: 'the write of the streak', method: 'setItem', key: ofAccount(STREAK), scope: USER },
    { refusal: 'the write of the streak (the play names no account)', method: 'setItem', key: ofAccount(STREAK), scope: undefined },
    { refusal: 'the read of the streak', method: 'getItem', key: ofAccount(STREAK), scope: USER },
    { refusal: 'the read of the records', method: 'getItem', key: '38-0:campanhas:user:user-1', scope: USER },
  ] as const)('continues it, here and in the cloud, when the browser refused $refusal', async ({ method, key, scope }) => {
    const refused = refuse(method, [key])
    await signIn()
    refused.mockRestore()
    expect(loadDailyStreak(USER).current).toBe(0)

    const continued = { current: 10, best: 12, last: TODAY }
    expect(recordDailyPlay('br', TODAY, scope)).toEqual(continued)
    expect(loadDailyStreak(USER)).toEqual(continued)
    cleanup()
    await signIn()
    expect(cloud.row).toMatchObject({ daily_streak: continued, daily_played: { ...cloudPlayed, br: { day: TODAY, count: 1 } } })
    expect(loadRecords(USER)).toHaveLength(1)
  })

  it('does not lend it to another account or to a visitor', async () => {
    const refused = refuse('setItem', [ofAccount(STREAK)])
    await signIn()
    refused.mockRestore()
    const first = { current: 1, best: 1, last: TODAY }
    expect(recordDailyPlay('br', TODAY, 'user-2')).toEqual(first)
    expect(recordDailyPlay('br', TODAY, null)).toEqual(first)
  })
})

function renderPerfectEnd(config: GameConfig, dailyTrace: ReturnType<typeof createDailyChallengeTrace>) {
  const pool = POOLS.english()
  const rng = mulberry32(731)
  const xi = draftXI(pool, rng)
  const opponents = fieldFor('roundRobin', splitPots(pool).map((pot) => shuffle(pot, rng)), MODE_CONFIG.roundRobin.teams - 1)
    .map((squad) => ({ team: squadToTeam(squad), xi: xiEntries(squad) }))
  const season = createSeason('roundRobin', 'english', buildUser(xi), xi, opponents, rng)
  season.phase = 'champion'
  season.history = [{
    opponent: 1, home: true, score: { homeGoals: 3, awayGoals: 0 }, scorers: [xi[0].name], oppScorers: [],
    events: [{ minute: 12, team: 'user', scorer: xi[0].name }], label: 'Rodada 1',
  }]
  const auth = {
    ready: true, paidResolved: true, session: null, userId: USER, email: 'user-1@test.local', isRegistered: true,
    paid: true, patron: false, displayName: 'Craque 10', cloudEnabled: true, wakeAuth: noop,
  } as unknown as AuthValue
  return render(createElement(AuthCtx.Provider, { value: auth }, createElement(Season, {
    season, config, picks: [], teamName: config.teamName, encyclopedia: false, rng, dailyTrace, storageScope: USER,
    onChange: noop, onHome: noop, onRematch: noop, onUpsell: noop,
  })))
}
