// @vitest-environment jsdom
//
// A browser that refuses to write localStorage (setItem throws, as when it is full) while a visitor
// signs in: what the visitor played stays on the device until the account's copy is stored, and the
// next sign-in claims it without counting a campaign twice.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const cloud = vi.hoisted(() => ({ pushes: [] as Array<Record<string, unknown>> }))

vi.mock('../src/dailyHome', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dailyHome')>()),
  loadDailyHomeSnapshot: vi.fn(async () => ({ ok: true, trophyRoom: null })),
}))
vi.mock('../src/lib/supabase', () => ({
  getSupabase: vi.fn(async () => ({
    from: () => ({
      upsert: async (row: Record<string, unknown>) => {
        cloud.pushes.push(row)
        return { error: null }
      },
    }),
  })),
}))

import { syncTrophyRoom } from '../src/cloud'
import { claimAnonymousDailyProgress, loadDailyPlayed, loadDailyStreak, writeDailyPlayed, writeDailyStreak } from '../src/persistence'
import { claimAnonymousTrophyRoom, loadCareer, loadRecords, saveRecord, type RecordEntry } from '../src/records'

const USER = 'user-1'
const RECORDS = '38-0:campanhas'
const CAREER = '38-0:carreira'
const PLAYED = '38-0:daily-played'
const STREAK = '38-0:daily-streak'
const ofAccount = (key: string) => `${key}:user:${USER}`

const campaign = (over: Partial<RecordEntry> = {}): RecordEntry => ({
  teamName: 'Visitante', mode: 'roundRobin', league: 'english', w: 20, d: 10, l: 8, outcome: 'CAMPEÃO', date: '2026-10-01', streak: 4, games: 38, ...over,
})
const room = campaign({ teamName: 'Sala', kind: 'multiplayer', roomCode: 'ABCD', roomPlayerId: 'seat-1' })

function refuseWrites(keys: string[]) {
  const store = Object.hasOwn(localStorage, 'setItem') ? localStorage : Storage.prototype
  const write = store.setItem
  return vi.spyOn(store, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (keys.includes(key)) throw new DOMException('full', 'QuotaExceededError')
    write.call(this, key, value)
  })
}

const stored = (...keys: string[]) => keys.map((key) => localStorage.getItem(key))
const teams = (scope: string | null) => loadRecords(scope).map((record) => record.teamName).sort()

beforeEach(() => {
  localStorage.clear()
  cloud.pushes = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

const REFUSALS = [
  { refusal: 'both keys', keys: [ofAccount(RECORDS), ofAccount(CAREER)] },
  { refusal: 'only the records', keys: [ofAccount(RECORDS)] },
  { refusal: 'only the career', keys: [ofAccount(CAREER)] },
]

describe.each(REFUSALS)('the trophy room of a visitor when the browser refuses to write $refusal', ({ keys }) => {
  beforeEach(() => {
    saveRecord(campaign(), null)
    saveRecord(room, null)
  })

  it('stays on the device', () => {
    const before = stored(RECORDS, CAREER)
    const refused = refuseWrites(keys)
    claimAnonymousTrophyRoom(USER)
    refused.mockRestore()
    expect(stored(RECORDS, CAREER)).toEqual(before)
  })

  it.each([
    { account: 'a new account', own: 0 },
    { account: 'an account with a campaign', own: 1 },
  ])('goes to $account at the next sign-in, each campaign once', async ({ own }) => {
    if (own) saveRecord(campaign({ teamName: 'Da conta' }), USER)
    const refused = refuseWrites(keys)
    await syncTrophyRoom(USER)
    await syncTrophyRoom(USER)
    refused.mockRestore()

    expect(await syncTrophyRoom(USER)).toEqual({ ok: true })
    expect(teams(USER)).toEqual([...(own ? ['Da conta'] : []), 'Sala', 'Visitante'])
    // mergeCareer keeps the higher counter of the two sides, so the visitor's two campaigns set it.
    expect(loadCareer(USER)).toMatchObject({ campaigns: 2, games: 76, wins: 40, titles: 2 })
    expect(cloud.pushes.at(-1)).toMatchObject({ career: { campaigns: 2, games: 76 } })
    expect(stored(RECORDS, CAREER)).toEqual([null, null])
  })

  it('does not count again a room the account reopens before the next sign-in', () => {
    const refused = refuseWrites(keys)
    claimAnonymousTrophyRoom(USER)
    refused.mockRestore()
    saveRecord(room, USER)
    claimAnonymousTrophyRoom(USER)
    expect(teams(USER)).toEqual(['Sala', 'Visitante'])
    expect(loadCareer(USER)).toMatchObject({ campaigns: 2, games: 76 })
    expect(stored(RECORDS, CAREER)).toEqual([null, null])
  })
})

it('the trophy room of a visitor leaves the device once the account has it', () => {
  saveRecord(campaign(), null)
  claimAnonymousTrophyRoom(USER)
  expect(teams(USER)).toEqual(['Visitante'])
  expect(loadCareer(USER).campaigns).toBe(1)
  expect(stored(RECORDS, CAREER)).toEqual([null, null])
})

describe.each([
  { refusal: 'both keys', keys: [ofAccount(PLAYED), ofAccount(STREAK)] },
  { refusal: 'only the games played', keys: [ofAccount(PLAYED)] },
  { refusal: 'only the streak', keys: [ofAccount(STREAK)] },
])('the Daily progress of a visitor when the browser refuses to write $refusal', ({ keys }) => {
  it('stays on the device and goes to the account once, at the next claim', () => {
    const played = { br: { day: 20600, count: 1 } }
    const streak = { current: 9, best: 12, last: 20600 }
    writeDailyPlayed(played, null)
    writeDailyStreak(streak, null)
    const before = stored(PLAYED, STREAK)
    const refused = refuseWrites(keys)
    claimAnonymousDailyProgress(USER)
    refused.mockRestore()
    expect(stored(PLAYED, STREAK)).toEqual(before)

    const expected = [loadDailyPlayed(null), loadDailyStreak(null)]
    claimAnonymousDailyProgress(USER)
    expect([loadDailyPlayed(USER), loadDailyStreak(USER)]).toEqual(expected)
    expect(stored(PLAYED, STREAK)).toEqual([null, null])
  })
})
