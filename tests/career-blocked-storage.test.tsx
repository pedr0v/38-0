// @vitest-environment jsdom
//
// A browser that refuses to read localStorage (getItem throws), whole or only the key of the records:
// every screen that shows the career opens without it, and nothing takes "could not read" for "empty".
// The stored records, the stored career and their cloud copy stay as they are.
import './dom-setup'
import { act, cleanup, render, screen } from '@testing-library/react'
import { createElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const cloud = vi.hoisted(() => ({ row: null as Record<string, unknown> | null, pushes: [] as Array<Record<string, unknown>> }))

vi.mock('../src/dailyHome', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dailyHome')>()),
  loadDailyHomeSnapshot: vi.fn(async () => ({ ok: true, trophyRoom: cloud.row })),
}))
vi.mock('../src/lib/supabase', () => ({
  getSupabase: vi.fn(async () => ({
    from: () => ({
      upsert: async (row: Record<string, unknown>) => {
        cloud.pushes.push(row)
        return { error: null }
      },
    }),
    rpc: async () => ({ data: null, error: { message: 'offline' } }),
  })),
}))
vi.mock('../src/share', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/share')>()),
  createShortLink: vi.fn(async () => null),
  buildHeadlineCard: vi.fn(async () => null),
}))

import { AppShellProvider } from '../src/appShell'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { pushTrophyRoom, syncTrophyRoom } from '../src/cloud'
import { ProfileHubPhone } from '../src/components/appShell/ProfileHubPhone'
import { splitPots } from '../src/engine/draft'
import { mulberry32, shuffle } from '../src/engine/rng'
import { createSeason } from '../src/engine/season'
import { MODE_CONFIG } from '../src/engine/sim'
import { squadToTeam, xiEntries } from '../src/engine/team'
import { setLang } from '../src/i18n'
import { claimAnonymousTrophyRoom, emptyCareer, loadCareer, loadRecords, RECORDS_CHANGED, saveRecord, type RecordEntry } from '../src/records'
import { CareerStats } from '../src/screens/CareerStats'
import { Season } from '../src/screens/Season'
import { Trophies } from '../src/screens/Trophies'
import { buildUser, draftXI, fieldFor, POOLS } from './harness'

const USER = 'user-1'
const noop = () => {}

const campaign = (over: Partial<RecordEntry> = {}): RecordEntry => ({
  teamName: 'Antigo', mode: 'roundRobin', league: 'english', w: 20, d: 10, l: 8, outcome: 'CAMPEÃO', date: '2026-10-01', streak: 4, games: 38, ...over,
})

const GUEST_RECORDS = '38-0:campanhas'
const ACCOUNT_RECORDS = `38-0:campanhas:user:${USER}`
const RECORDS_KEYS = [GUEST_RECORDS, ACCOUNT_RECORDS]

/** Refuses the reads of localStorage (of `keys` only, when given); writes still work, which is what could lose the career. */
function refuseReads(keys?: string[]) {
  const store = Object.hasOwn(localStorage, 'getItem') ? localStorage : Storage.prototype
  const read = store.getItem
  return vi.spyOn(store, 'getItem').mockImplementation(function (this: Storage, key: string) {
    if (!keys || keys.includes(key)) throw new DOMException('denied', 'SecurityError')
    return read.call(this, key)
  })
}

const stored = () => Object.fromEntries(['38-0:campanhas', '38-0:carreira'].flatMap((key) => [key, `${key}:user:${USER}`])
  .map((key) => [key, localStorage.getItem(key)]))

function account(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, userId: null, email: null, isRegistered: false, displayName: null,
    paid: false, patron: false, cloudEnabled: false, ...over,
  } as AuthValue
}
const open = (screenOf: ReactElement, auth = account()) => render(createElement(AuthCtx.Provider, { value: auth }, screenOf))

function finalPaper() {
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
  return createElement(Season, {
    season,
    config: {
      league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced', teamName: 'TEST XI',
      encyclopedia: false, manager: false, stars: false, seed: 731,
    },
    picks: [], teamName: 'TEST XI', encyclopedia: false, rng, onChange: noop, onHome: noop, onRematch: noop,
  })
}

beforeEach(() => {
  localStorage.clear()
  setLang('pt')
  cloud.row = null
  cloud.pushes = []
  vi.spyOn(console, 'warn').mockImplementation(noop)
  saveRecord(campaign(), null)
  saveRecord(campaign({ teamName: 'Da conta' }), USER)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe.each([
  { refusal: 'the storage', keys: undefined },
  { refusal: 'only the records', keys: RECORDS_KEYS },
])('screens with the career when the browser refuses to read $refusal', ({ keys }) => {
  it('opens the final paper of a campaign and leaves the stored career alone', async () => {
    const before = stored()
    const changed = vi.fn()
    window.addEventListener(RECORDS_CHANGED, changed)
    const refused = refuseReads(keys)
    try {
      const { container } = open(finalPaper())
      await act(async () => { await new Promise((done) => setTimeout(done, 30)) })
      expect(container.querySelector('.final-headline')?.textContent).toBe('PERFEITO!')
      expect(changed).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener(RECORDS_CHANGED, changed)
      refused.mockRestore()
    }
    expect(before['38-0:carreira']).not.toBeNull()
    expect(stored()).toEqual(before)
  })

  it('opens the trophy room', () => {
    const before = stored()
    const refused = refuseReads(keys)
    const { container } = open(createElement(Trophies, { onBack: noop }))
    expect(container.querySelector('h1, h2')).not.toBeNull()
    refused.mockRestore()
    expect(stored()).toEqual(before)
  })

  it('opens the career statistics of a Patrono', async () => {
    const before = stored()
    const refused = refuseReads(keys)
    open(createElement(CareerStats, { onBack: noop }), account({ userId: USER, isRegistered: true, paid: true, patron: true, cloudEnabled: true }))
    await act(async () => {})
    expect(screen.getByRole('heading', { level: 1, name: 'Estatísticas de carreira' })).toBeTruthy()
    refused.mockRestore()
    expect(stored()).toEqual(before)
  })

  it('opens the Perfil tab on a phone', async () => {
    const before = stored()
    const refused = refuseReads(keys)
    const { container } = open(createElement(AppShellProvider, {
      value: true,
      children: createElement(ProfileHubPhone, {
        lang: 'pt', onLang: noop, theme: 'light', onToggleTheme: noop, onAccount: noop, onUpsell: noop,
        onSubscription: noop, onPlayer: noop, onFriends: noop, onTrophies: noop, onNotifications: noop,
      }),
    }), account({ userId: USER, isRegistered: true, displayName: 'Craque 10', cloudEnabled: true }))
    await act(async () => {})
    expect(container.querySelector('.perfil-head')).not.toBeNull()
    refused.mockRestore()
    expect(stored()).toEqual(before)
  })
})

describe('the stored career when the browser refuses to read it', () => {
  it('reads as an empty career and is there again once the reads work', () => {
    const before = stored()
    const refused = refuseReads()
    expect(loadCareer(null)).toEqual(emptyCareer())
    refused.mockRestore()
    expect(stored()).toEqual(before)
    expect(loadCareer(null).campaigns).toBe(1)
  })

  it('is not replaced by a campaign that ends meanwhile', () => {
    const before = stored()
    const refused = refuseReads()
    expect(() => saveRecord(campaign({ teamName: 'Novo' }), null)).not.toThrow()
    refused.mockRestore()
    expect(stored()).toEqual(before)
  })

  it('is not pushed to the cloud as an empty career', async () => {
    const refused = refuseReads()
    await pushTrophyRoom(USER).catch(noop)
    refused.mockRestore()
    expect(cloud.pushes).toEqual([])
  })

  it('is not replaced by the cloud copy at sign-in', async () => {
    const before = stored()
    cloud.row = { records: [campaign({ teamName: 'Da nuvem' })], career: { ...emptyCareer(), campaigns: 1, games: 38 } }
    const refused = refuseReads()
    const result = await syncTrophyRoom(USER).catch(() => ({ ok: false }))
    refused.mockRestore()
    expect(result).toEqual({ ok: false })
    expect(stored()).toEqual(before)
    expect(cloud.pushes).toEqual([])
  })
})

describe('the stored records when the browser refuses to read only their key', () => {
  it('read as an empty list and are there again once the reads work', () => {
    const refused = refuseReads(RECORDS_KEYS)
    expect(loadRecords(null)).toEqual([])
    refused.mockRestore()
    expect(loadRecords(null).map((record) => record.teamName)).toEqual(['Antigo'])
  })

  it('are not replaced by a campaign that ends meanwhile', () => {
    const before = stored()
    const refused = refuseReads(RECORDS_KEYS)
    expect(() => saveRecord(campaign({ teamName: 'Novo' }), null)).not.toThrow()
    refused.mockRestore()
    expect(stored()).toEqual(before)
  })

  it('are not pushed to the cloud as an empty list', async () => {
    const refused = refuseReads(RECORDS_KEYS)
    await pushTrophyRoom(USER).catch(noop)
    refused.mockRestore()
    expect(cloud.pushes).toEqual([])
  })

  it.each([
    { bucket: 'visitor and the account', keys: RECORDS_KEYS },
    { bucket: 'visitor', keys: [GUEST_RECORDS] },
    { bucket: 'account', keys: [ACCOUNT_RECORDS] },
  ])('are not replaced by the cloud copy at sign-in when the $bucket cannot be read', async ({ keys }) => {
    const before = stored()
    cloud.row = { records: [campaign({ teamName: 'Da nuvem' })], career: { ...emptyCareer(), campaigns: 1, games: 38 } }
    const refused = refuseReads(keys)
    const result = await syncTrophyRoom(USER).catch(() => ({ ok: false }))
    refused.mockRestore()
    expect(result).toEqual({ ok: false })
    expect(stored()).toEqual(before)
    expect(cloud.pushes).toEqual([])
  })

  it('are not replaced by the cloud copy at sign-in when there is nothing of a visitor to claim', async () => {
    localStorage.removeItem(GUEST_RECORDS)
    localStorage.removeItem('38-0:carreira')
    const before = localStorage.getItem(ACCOUNT_RECORDS)
    cloud.row = { records: [campaign({ teamName: 'Da nuvem' })], career: { ...emptyCareer(), campaigns: 1, games: 38 } }
    const refused = refuseReads([ACCOUNT_RECORDS])
    const result = await syncTrophyRoom(USER).catch(() => ({ ok: false }))
    refused.mockRestore()
    expect(result).toEqual({ ok: false })
    expect(localStorage.getItem(ACCOUNT_RECORDS)).toBe(before)
    expect(cloud.pushes).toEqual([])
  })

  it.each([
    { bucket: 'visitor', keys: [GUEST_RECORDS] },
    { bucket: 'account', keys: [ACCOUNT_RECORDS] },
  ])('are neither removed nor replaced by the claim when the $bucket cannot be read', ({ keys }) => {
    const before = stored()
    const refused = refuseReads(keys)
    expect(() => claimAnonymousTrophyRoom(USER)).toThrow('denied')
    refused.mockRestore()
    expect(stored()).toEqual(before)
  })

  it('do not seed an empty career when none is stored', () => {
    localStorage.removeItem('38-0:carreira')
    const refused = refuseReads(RECORDS_KEYS)
    expect(loadCareer(null)).toEqual(emptyCareer())
    saveRecord(campaign({ teamName: 'Novo' }), null)
    refused.mockRestore()
    expect(localStorage.getItem('38-0:carreira')).toBeNull()
    expect(loadCareer(null).campaigns).toBe(1)
  })
})
