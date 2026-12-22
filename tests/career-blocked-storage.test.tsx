// @vitest-environment jsdom
//
// A browser that refuses to read localStorage (getItem throws): every screen that shows the career
// opens without it, and nothing takes "could not read" for "empty". The stored career and its cloud
// copy stay as they are.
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
import { emptyCareer, loadCareer, RECORDS_CHANGED, saveRecord, type RecordEntry } from '../src/records'
import { CareerStats } from '../src/screens/CareerStats'
import { Season } from '../src/screens/Season'
import { Trophies } from '../src/screens/Trophies'
import { buildUser, draftXI, fieldFor, POOLS } from './harness'

const USER = 'user-1'
const noop = () => {}

const campaign = (over: Partial<RecordEntry> = {}): RecordEntry => ({
  teamName: 'Antigo', mode: 'roundRobin', league: 'english', w: 20, d: 10, l: 8, outcome: 'CAMPEÃO', date: '2026-10-01', streak: 4, games: 38, ...over,
})

/** Refuses the reads of localStorage; writes still work, which is what could lose the career. */
function refuseReads() {
  const store = Object.hasOwn(localStorage, 'getItem') ? localStorage : Storage.prototype
  return vi.spyOn(store, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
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

describe('screens with the career when the browser refuses to read the storage', () => {
  it('opens the final paper of a campaign and leaves the stored career alone', async () => {
    const before = stored()
    const changed = vi.fn()
    window.addEventListener(RECORDS_CHANGED, changed)
    const refused = refuseReads()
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
    const refused = refuseReads()
    const { container } = open(createElement(Trophies, { onBack: noop }))
    expect(container.querySelector('h1, h2')).not.toBeNull()
    refused.mockRestore()
    expect(stored()).toEqual(before)
  })

  it('opens the career statistics of a Patrono', async () => {
    const before = stored()
    const refused = refuseReads()
    open(createElement(CareerStats, { onBack: noop }), account({ userId: USER, isRegistered: true, paid: true, patron: true, cloudEnabled: true }))
    await act(async () => {})
    expect(screen.getByRole('heading', { level: 1, name: 'Estatísticas de carreira' })).toBeTruthy()
    refused.mockRestore()
    expect(stored()).toEqual(before)
  })

  it('opens the Perfil tab on a phone', async () => {
    const before = stored()
    const refused = refuseReads()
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
