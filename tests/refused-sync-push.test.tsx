// @vitest-environment jsdom
//
// A browser that refuses to store the account's cloud copy at sign-in (setItem throws, as when the
// storage is full): what this device plays next must not replace that copy in the cloud, and the
// streak shield must not trust a streak that was never stored.
import './dom-setup'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown> & { records: unknown[]; career: Record<string, unknown> }
const cloud = vi.hoisted(() => ({ row: null as unknown, pushes: 0, rpc: vi.fn() }))

vi.mock('../src/dailyHome', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dailyHome')>()),
  loadDailyHomeSnapshot: vi.fn(async () => ({ ok: true, trophyRoom: cloud.row })),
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
      upsert: async (row: unknown) => {
        if (table === 'trophy_room') {
          cloud.row = JSON.parse(JSON.stringify(row))
          cloud.pushes++
        }
        return { error: null }
      },
    }),
    rpc: cloud.rpc,
  }
  return { cloudEnabled: true, getSupabase: async () => client }
})

import { AuthProvider } from '../src/auth'
import { useAuth } from '../src/authContext'
import { syncTrophyRoom, TROPHY_ROOM_SYNCED, trophyRoomSynced } from '../src/cloud'
import { challengeDayIndex } from '../src/engine/daily'
import { loadDailyPlayed, loadDailyStreak, writeDailyStreak } from '../src/persistence'
import { emptyCareer, loadCareer, loadRecords, saveRecord, type RecordEntry } from '../src/records'
import { applyStreakShield, resetStreakShieldForTests } from '../src/streakShield'

const USER = 'user-1'
const NOW = Date.UTC(2026, 10, 18, 18, 0, 0)
const TODAY = challengeDayIndex(NOW)
const ofAccount = (key: string) => `38-0:${key}:user:${USER}`
const RECORDS = ofAccount('campanhas')
const CAREER = ofAccount('carreira')
const STREAK = ofAccount('daily-streak')
const PLAYED = ofAccount('daily-played')

const campaign = (teamName: string, day = 1): RecordEntry => ({
  teamName, mode: 'roundRobin', league: 'english', w: 20, d: 10, l: 8, outcome: 'CAMPEÃO', date: `2026-10-${String(day).padStart(2, '0')}`, streak: 4, games: 38,
})
const cloudStreak = { current: 9, best: 12, last: TODAY - 1 }
const cloudPlayed = { br: { day: TODAY - 1, count: 1 } }
const cloudRow = () => cloud.row as Row

function interceptWrites(refuse: (key: string, value: string) => boolean) {
  const store = Object.hasOwn(localStorage, 'setItem') ? localStorage : Storage.prototype
  const write = store.setItem
  return vi.spyOn(store, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (refuse(key, value)) throw new DOMException('full', 'QuotaExceededError')
    write.call(this, key, value)
  })
}
const refuseWrites = (keys: string[]) => interceptWrites((key) => keys.includes(key))

const sizeOf = (key: string) => key.length + (localStorage.getItem(key)?.length ?? -key.length)
const used = () => Array.from({ length: localStorage.length }, (_, i) => sizeOf(localStorage.key(i)!)).reduce((a, b) => a + b, 0)
/** A storage with `free` characters left. */
function limitStorage(free: number) {
  const limit = used() + free
  return interceptWrites((key, value) => used() - sizeOf(key) + key.length + value.length > limit)
}

function Probe() { return <i data-testid="user">{useAuth().userId ?? 'none'}</i> }
/** Long enough for the sign-in merge and for the debounced push after a change. */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(2000) })
async function signIn() {
  render(<AuthProvider><Probe /></AuthProvider>)
  await settle()
  expect(screen.getByTestId('user').textContent).toBe(USER)
}
async function finishCampaign(teamName: string) {
  act(() => { saveRecord(campaign(teamName, 28), USER) })
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  localStorage.clear()
  resetStreakShieldForTests()
  cloud.rpc.mockReset().mockResolvedValue({ data: null, error: { message: 'offline' } })
  cloud.pushes = 0
  cloud.row = {
    records: Array.from({ length: 20 }, (_, i) => campaign(`Nuvem ${i}`, i + 1)),
    career: { ...emptyCareer(), campaigns: 50, games: 1900 },
    daily_streak: cloudStreak,
    daily_played: cloudPlayed,
  }
  localStorage.setItem('sb-test-auth-token', '{}')
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  localStorage.clear()
})

describe('a campaign finished after a sign-in that could not store the cloud copy', () => {
  it.each([
    { refusal: 'the records and the career', keys: [RECORDS, CAREER] },
    { refusal: 'only the records', keys: [RECORDS] },
    { refusal: 'only the career', keys: [CAREER] },
    { refusal: 'only the streak', keys: [STREAK] },
    { refusal: 'only the games played', keys: [PLAYED] },
  ])('leaves the cloud copy as it was when the browser refused $refusal', async ({ keys }) => {
    const before = structuredClone(cloud.row)
    const refused = refuseWrites(keys)
    await signIn()
    refused.mockRestore()
    await finishCampaign('Depois')
    expect(loadRecords(USER).map((record) => record.teamName)).toContain('Depois')
    expect(cloud.row).toEqual(before)
    expect(cloud.pushes).toBe(0)
  })

  it('leaves the cloud copy as it was on a nearly full storage that also holds a visitor', async () => {
    for (let i = 0; i < 20; i++) saveRecord(campaign(`Visitante ${i}`, i + 1), null)
    const full = limitStorage(1500)
    await signIn()
    await finishCampaign('Depois')
    full.mockRestore()
    expect(loadRecords(null)).toHaveLength(20)
    expect(loadRecords(USER).map((record) => record.teamName)).toEqual(['Depois'])
    expect(cloudRow().records).toHaveLength(20)
    expect(cloudRow().career).toMatchObject({ campaigns: 50, games: 1900 })
  })

  it('goes up after the next sign-in that stores the cloud copy', async () => {
    cloudRow().records.length = 3
    const refused = refuseWrites([RECORDS, CAREER, STREAK, PLAYED])
    await signIn()
    refused.mockRestore()
    await finishCampaign('Depois')
    cleanup()
    await signIn()
    expect(cloudRow().records).toHaveLength(4)
    expect(JSON.stringify(cloudRow().records)).toContain('Depois')
    expect(cloudRow()).toMatchObject({ career: { campaigns: 50 }, daily_streak: cloudStreak, daily_played: cloudPlayed })
    expect(loadCareer(USER).campaigns).toBe(50)
    expect([loadDailyStreak(USER), loadDailyPlayed(USER)]).toEqual([cloudStreak, cloudPlayed])

    await finishCampaign('Mais uma')
    expect(cloudRow().records).toHaveLength(5)
    expect(cloudRow().career).toMatchObject({ campaigns: 51 })
  })
})

it('the sign-in merge still goes up when the browser refuses to store it, with both sides in it', async () => {
  saveRecord(campaign('Deste aparelho', 28), USER)
  cloudRow().records.length = 3
  refuseWrites([RECORDS, CAREER, STREAK, PLAYED])
  expect(await syncTrophyRoom(USER)).toEqual({ ok: false })
  expect(cloud.pushes).toBe(1)
  expect(cloudRow().records).toHaveLength(4)
  expect(cloudRow()).toMatchObject({ career: { campaigns: 50 }, daily_streak: cloudStreak, daily_played: cloudPlayed })
})

describe('the streak shield after the sign-in merge', () => {
  const patron = (userId: string) => ({ userId, ready: true, paidResolved: true, patron: true })
  const streakKey = (userId: string) => `38-0:daily-streak:user:${userId}`
  const synced = vi.fn()
  beforeEach(() => {
    synced.mockReset()
    window.addEventListener(TROPHY_ROOM_SYNCED, synced)
  })
  afterEach(() => { window.removeEventListener(TROPHY_ROOM_SYNCED, synced) })

  // Another device played yesterday; the streak saved here still has the one-day gap.
  it.each([
    { sync: 'the first merge of the page', userId: 'patron-first', syncedBefore: false },
    { sync: 'a later merge of the same page', userId: 'patron-again', syncedBefore: true },
  ])('is not asked for when $sync could not store the streak', async ({ userId, syncedBefore }) => {
    if (syncedBefore) expect(await syncTrophyRoom(userId)).toEqual({ ok: true })
    synced.mockReset()
    writeDailyStreak({ current: 8, best: 12, last: TODAY - 2 }, userId)
    refuseWrites([streakKey(userId)])
    expect(await syncTrophyRoom(userId)).toEqual({ ok: false })
    expect(trophyRoomSynced(userId)).toBe(false)
    expect(synced).not.toHaveBeenCalled()
    expect(await applyStreakShield(patron(userId), 'app_open', NOW)).toBe('skipped')
    expect(cloud.rpc).not.toHaveBeenCalled()
  })

  it('may be asked for when the streak was stored and only the records were refused', async () => {
    const userId = 'patron-records'
    refuseWrites([`38-0:campanhas:user:${userId}`])
    expect(await syncTrophyRoom(userId)).toEqual({ ok: false })
    expect(loadDailyStreak(userId)).toEqual(cloudStreak)
    expect(trophyRoomSynced(userId)).toBe(true)
    expect(synced).toHaveBeenCalledTimes(1)
  })
})
