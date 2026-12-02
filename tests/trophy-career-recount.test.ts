// @vitest-environment jsdom
import './dom-setup'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from '@testing-library/react'
import { createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  claimAnonymousTrophyRoom,
  effectiveCareer,
  emptyCareer,
  loadCareer,
  loadRecords,
  mergeCareer,
  normalizeCareer,
  parseRecount,
  saveRecord,
  withoutRecount,
  writeTrophyRoom,
  type CareerRecount,
  type CareerStats,
  type RecordEntry,
} from '../src/records'
import { scopedStorageKey } from '../src/storageScope'
import { mulberry32 } from '../src/engine/rng'
import { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionConfig, type MultiplayerCompetition } from '../src/multiplayer'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { Trophies } from '../src/screens/Trophies'

// The cloud row as daily_home_snapshot returns it (the whole trophy_room row) and every upsert body.
const cloud = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  pushes: [] as Array<Record<string, unknown>>,
}))

vi.mock('../src/dailyHome', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dailyHome')>()),
  currentDailyHomeDayKey: () => '2026-11-06',
  loadDailyHomeSnapshot: vi.fn(async () => ({ ok: true, trophyRoom: cloud.row })),
}))

// A PostgREST upsert changes only the columns of its payload, so career_recount stays.
vi.mock('../src/lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/supabase')>()),
  getSupabase: vi.fn(async () => ({
    from: () => ({
      upsert: async (row: Record<string, unknown>) => {
        cloud.pushes.push(row)
        cloud.row = { ...(cloud.row ?? {}), ...row }
        return { error: null }
      },
    }),
  })),
}))

const { syncTrophyRoom, pushTrophyRoom } = await import('../src/cloud')

const MP = 'multiplayer|brasileirao|roundRobin'
const WC = 'multiplayer|selecoes|worldcup'
const SOLO = 'single|brasileirao|roundRobin'

const fix = (base: number, fixed: number) => ({ base, fix: fixed })
const recount = (version: number, byComp: CareerRecount['byComp'] = {}, extra: Partial<CareerRecount> = {}): CareerRecount => ({
  version,
  at: `2026-11-${String(10 + version).padStart(2, '0')}T03:00:00Z`,
  byComp,
  ...extra,
})
// The design's example: 10 multiplayer rooms in the cloud, 3 of them counted twice.
const V1 = recount(1, { [MP]: { played: fix(10, 7), titles: fix(0, 0) } })

// A raw career as a client stores it: campaigns and titles are the byComp sums.
function career(byComp: Record<string, number | [number, number]>, extra: Partial<CareerStats> = {}): CareerStats {
  const rows = Object.fromEntries(Object.entries(byComp).map(([key, value]) => [
    key, Array.isArray(value) ? { played: value[0], titles: value[1] } : { played: value, titles: 0 },
  ]))
  return normalizeCareer({ ...emptyCareer(), byComp: rows, ...extra })
}

const played = (c: CareerStats, key = MP) => c.byComp[key]?.played ?? 0
const kindTotal = (c: CareerStats, kind: 'single' | 'multiplayer') =>
  Object.entries(c.byComp).filter(([key]) => key.startsWith(`${kind}|`)).reduce((sum, [, row]) => sum + row.played, 0)
const storedCareer = (scope: string | null) =>
  JSON.parse(localStorage.getItem(scopedStorageKey('38-0:carreira', scope)) ?? 'null') as Record<string, unknown> | null

beforeEach(() => {
  localStorage.clear()
  cloud.row = null
  cloud.pushes = []
})

describe('mergeCareer keeps the raw counters and the newest recount', () => {
  it('T1: without a recount on either side it is the plain merge, with no recount field', () => {
    const a = career({ [MP]: [10, 2], [SOLO]: 4 }, { games: 300, wins: 150, draws: 80, losses: 70, unbeaten: 3, perfects: 1, bestStreak: 9 })
    const b = career({ [MP]: [12, 1], [WC]: 2 }, { games: 320, wins: 140, draws: 90, losses: 90, unbeaten: 2, perfects: 2, bestStreak: 7 })
    const merged = mergeCareer(a, b)
    expect(merged).not.toHaveProperty('recount')
    expect(merged).toEqual({
      campaigns: 18, games: 320, wins: 150, draws: 90, losses: 90, titles: 2, unbeaten: 3, perfects: 2, bestStreak: 9,
      byComp: { [MP]: { played: 12, titles: 2 }, [SOLO]: { played: 4, titles: 0 }, [WC]: { played: 2, titles: 0 } },
    })
    expect(effectiveCareer(merged)).toBe(merged)
  })

  it('T2/T3: the recount from either side survives, and the counters stay the MAX of the raw ones', () => {
    const local = career({ [MP]: 12, [SOLO]: 10 })
    const cloudCareer = { ...career({ [MP]: 10, [SOLO]: 10 }), recount: V1 }
    for (const merged of [mergeCareer(local, cloudCareer), mergeCareer(cloudCareer, local)]) {
      expect(merged.recount).toEqual(V1)
      expect(played(merged)).toBe(12)
      expect(merged.campaigns).toBe(22)
    }
    // A cloud row without the column (or the push of an old bundle) never takes the version away.
    expect(mergeCareer({ ...local, recount: V1 }, career({ [MP]: 12 })).recount).toEqual(V1)
  })

  it('T4/T5: the higher version wins in both orders; one version merges the same in both orders', () => {
    const v2 = recount(2, { [MP]: { played: fix(12, 9), titles: fix(0, 0) } })
    const a = { ...career({ [MP]: 12 }), recount: V1 }
    const b = { ...career({ [MP]: 12 }), recount: v2 }
    expect(mergeCareer(a, b).recount).toEqual(v2)
    expect(mergeCareer(b, a).recount).toEqual(v2)

    const tampered = { ...career({ [MP]: 12 }), recount: recount(1, { [MP]: { played: fix(10, 2), titles: fix(0, 0) } }) }
    expect(mergeCareer(a, tampered)).toEqual(mergeCareer(tampered, a))
  })

  it('T6: an empty newer version (rollback) replaces the older one and the screen shows the raw career', () => {
    const raw = career({ [MP]: 12, [SOLO]: 10 })
    const merged = mergeCareer({ ...raw, recount: V1 }, { ...raw, recount: recount(2) })
    expect(merged.recount).toEqual(recount(2))
    expect(effectiveCareer(merged)).toEqual(raw)
  })

  it('T7: commutative, associative and idempotent; raw never drops; All = Solo + MP; titles <= rooms', () => {
    const random = mulberry32(42)
    const rnd = (n: number) => Math.floor(random() * n)
    const keys = [MP, WC, SOLO]
    const fields = ['campaigns', 'games', 'wins', 'draws', 'losses', 'titles', 'unbeaten', 'perfects', 'bestStreak'] as const
    const randomCareer = (): CareerStats => {
      const byComp: CareerStats['byComp'] = {}
      for (const key of keys) {
        if (!rnd(3)) continue
        const rooms = rnd(40)
        byComp[key] = { played: rooms, titles: rnd(rooms + 1) }
      }
      const c = { ...emptyCareer(), byComp } as CareerStats
      for (const field of fields) c[field] = rnd(200)
      // Half of the careers hold campaigns = the byComp sum, as every career the client writes does.
      if (rnd(2)) {
        c.campaigns = 0
        c.titles = 0
      }
      const out = normalizeCareer(c)
      if (rnd(2)) {
        const rc: CareerRecount = { version: 1 + rnd(3), at: `t${rnd(4)}`, byComp: {} }
        for (const key of [MP, WC]) {
          if (!rnd(2)) continue
          const base = rnd(40)
          const fixed = rnd(base + 1)
          const titlesBase = rnd(base + 1)
          const titlesFix = Math.max(0, titlesBase - (base - fixed)) + rnd(Math.min(titlesBase, base - fixed) + 1)
          rc.byComp[key] = { played: fix(base, fixed), titles: fix(titlesBase, Math.min(titlesBase, titlesFix)) }
        }
        if (rnd(2)) {
          rc.totals = {}
          for (const field of ['games', 'wins', 'unbeaten', 'perfects'] as const) {
            if (!rnd(2)) continue
            const base = rnd(200)
            rc.totals[field] = fix(base, rnd(base + 1))
          }
          if (!Object.keys(rc.totals).length) delete rc.totals
        }
        out.recount = parseRecount(rc)
      }
      return out
    }
    const seen = { recount: 0, sameVersionDiffers: 0, sumHolds: 0 }
    for (let i = 0; i < 3000; i++) {
      const a = randomCareer()
      const b = randomCareer()
      const c = randomCareer()
      if (a.recount && b.recount && a.recount.version === b.recount.version && JSON.stringify(a.recount) !== JSON.stringify(b.recount)) {
        seen.sameVersionDiffers++
      }
      const ab = mergeCareer(a, b)
      expect(ab).toEqual(mergeCareer(b, a))
      expect(mergeCareer(ab, c)).toEqual(mergeCareer(a, mergeCareer(b, c)))
      expect(mergeCareer(a, a)).toEqual(a)
      for (const field of fields) expect(ab[field]).toBeGreaterThanOrEqual(Math.max(a[field], b[field]))
      const shown = effectiveCareer(ab)
      for (const field of fields) {
        expect(Number.isFinite(shown[field])).toBe(true)
        expect(shown[field]).toBeGreaterThanOrEqual(0)
      }
      if (ab.campaigns === kindTotal(ab, 'single') + kindTotal(ab, 'multiplayer')) {
        seen.sumHolds++
        expect(shown.campaigns).toBe(kindTotal(shown, 'single') + kindTotal(shown, 'multiplayer'))
      }
      for (const row of Object.values(shown.byComp)) expect(row.titles).toBeLessThanOrEqual(row.played)
      if (ab.recount) {
        seen.recount++
        expect(shown.unbeaten).toBeLessThanOrEqual(shown.campaigns)
        expect(shown.perfects).toBeLessThanOrEqual(shown.titles)
        expect(shown).not.toHaveProperty('recount')
      } else {
        expect(shown).toBe(ab)
      }
    }
    // The loop reached the cases it is about.
    expect(seen.recount).toBeGreaterThan(1500)
    expect(seen.sameVersionDiffers).toBeGreaterThan(100)
    expect(seen.sumHolds).toBeGreaterThan(300)
  })

  it('T8: a malformed recount is dropped without throwing', () => {
    const entry = { played: fix(10, 7), titles: fix(0, 0) }
    for (const bad of [
      null, 'v1', 1, [], {},
      { version: '1', byComp: {} }, { version: 0, byComp: {} }, { version: -1, byComp: {} },
      { version: 1.5, byComp: {} }, { version: Number.NaN, byComp: {} }, { version: Number.POSITIVE_INFINITY, byComp: {} },
      { version: 1 }, { version: 1, byComp: [] }, { version: 1, byComp: 'x' },
    ]) {
      expect(parseRecount(bad)).toBeUndefined()
    }
    // A bad key is dropped, the rest of the record stays.
    const parsed = parseRecount({
      version: 3,
      at: '2026-11-20T03:00:00Z',
      byComp: {
        [MP]: entry,
        [WC]: { played: fix(5, 6), titles: fix(0, 0) }, // fix above base
        'multiplayer|euro|euro': { played: { base: 5, fix: Number.NaN }, titles: fix(0, 0) },
        'multiplayer|champions|champions': { played: fix(5, 4), titles: fix(3, 1) }, // more titles than rooms away
        'multiplayer|english|roundRobin': { played: fix(5, 4) }, // no titles
        'multiplayer|libertadores|libertadores': { played: fix(5, -1), titles: fix(0, 0) },
        [SOLO]: entry, // not a multiplayer key
      },
      totals: { games: fix(100, 90), wins: fix(10, 11), bestStreak: fix(9, 1), campaigns: fix(9, 1) },
    })
    expect(parsed).toEqual({ version: 3, at: '2026-11-20T03:00:00Z', byComp: { [MP]: entry }, totals: { games: fix(100, 90) } })

    // Stored on the device or merged in, it never throws and never reaches the screen.
    localStorage.setItem(scopedStorageKey('38-0:carreira', 'user-1'), JSON.stringify({ ...career({ [MP]: 10 }), recount: { version: 'x' } }))
    expect(loadCareer('user-1')).not.toHaveProperty('recount')
    expect(mergeCareer(career({ [MP]: 10 }), { ...career({ [MP]: 10 }), recount: 'oops' } as unknown as CareerStats)).not.toHaveProperty('recount')
  })

  it('T9: the recount survives the local round trip and a new campaign; the account wins over the anonymous bucket', () => {
    writeTrophyRoom([], { ...career({ [MP]: 10, [SOLO]: 10 }), recount: V1 }, 'user-1')
    expect(loadCareer('user-1').recount).toEqual(V1)

    const room: RecordEntry = {
      kind: 'multiplayer', teamName: 'Host', mode: 'roundRobin', league: 'brasileirao', w: 20, d: 10, l: 8,
      outcome: 'SEM TÍTULO', date: '2026-11-21', games: 38, roomCode: 'NEW001', roomPlayerId: 'p1',
    }
    saveRecord(room, 'user-1')
    const after = loadCareer('user-1')
    expect(after.recount).toEqual(V1)
    expect(played(after)).toBe(11) // raw
    expect(played(effectiveCareer(after))).toBe(8) // 7 + the new room

    // An anonymous bucket never brings a recount into the account (it was computed for no account).
    writeTrophyRoom([], { ...career({ [MP]: 3 }), recount: recount(5) }, null)
    claimAnonymousTrophyRoom('user-1')
    expect(loadCareer('user-1').recount).toEqual(V1)
    expect(played(loadCareer('user-1'))).toBe(11)
    expect(storedCareer(null)).toBeNull()
  })

  it('T10: the counted-rooms ledger and the recount merge together', () => {
    const a: CareerStats = { ...career({ [MP]: 10 }), multiplayerRooms: ['AAA111|p1', 'BBB222|p1'], recount: V1 }
    const b: CareerStats = { ...career({ [MP]: 11 }), multiplayerRooms: ['BBB222|p1', 'CCC333|p1'], recount: recount(2, { [MP]: { played: fix(11, 8), titles: fix(0, 0) } }) }
    const merged = mergeCareer(a, b)
    expect(merged.multiplayerRooms).toEqual(['AAA111|p1', 'BBB222|p1', 'CCC333|p1'])
    expect(merged.recount?.version).toBe(2)
    expect(mergeCareer(b, a).recount).toEqual(merged.recount)
  })
})

describe('effectiveCareer is what the trophy room shows', () => {
  it('T11: base 10, fix 7, raw 12 shows 9; campaigns drop 3 and All = Solo + Multiplayer', () => {
    const shown = effectiveCareer({ ...career({ [MP]: 12, [SOLO]: 10 }), recount: V1 })
    expect(played(shown)).toBe(9)
    expect(shown.campaigns).toBe(19)
    expect(shown.campaigns).toBe(kindTotal(shown, 'single') + kindTotal(shown, 'multiplayer'))
  })

  it('T12: a raw counter an old push lowered to 6 shows the fix (7), and campaigns follow', () => {
    const shown = effectiveCareer({ ...career({ [MP]: 6, [SOLO]: 10 }), recount: V1 })
    expect(played(shown)).toBe(7)
    expect(shown.campaigns).toBe(17)
    // A key the raw career lost altogether shows the fix as well.
    const lost = effectiveCareer({ ...career({ [SOLO]: 10 }), recount: V1 })
    expect(played(lost)).toBe(7)
    expect(lost.campaigns).toBe(17)
  })

  it('T13: titles never exceed rooms, and a title gap alone changes nothing', () => {
    const shown = effectiveCareer({
      ...career({ [MP]: [10, 9] }),
      recount: recount(1, { [MP]: { played: fix(10, 4), titles: fix(9, 6) } }),
    })
    expect(shown.byComp[MP]).toEqual({ played: 4, titles: 4 })
    expect(shown.titles).toBe(4)

    // The server never writes a title gap without a played excess; a record that does is dropped.
    const raw = career({ [MP]: [10, 5] })
    const titleOnly = { ...raw, recount: parseRecount(recount(1, { [MP]: { played: fix(10, 10), titles: fix(5, 2) } })) }
    expect(effectiveCareer(titleOnly)).toEqual(raw)
  })

  it('T14: perfects stay within titles and unbeaten within campaigns', () => {
    const shown = effectiveCareer({
      ...career({ [MP]: [10, 3] }, { unbeaten: 9, perfects: 3 }),
      recount: recount(1, { [MP]: { played: fix(10, 2), titles: fix(3, 1) } }),
    })
    expect(shown).toMatchObject({ campaigns: 2, titles: 1, unbeaten: 2, perfects: 1 })
  })

  it('T15: solo keys, the best streak, the wall and the raw W/D/L do not change', () => {
    const raw = career({ [MP]: 12, [SOLO]: [10, 4] }, { games: 400, wins: 200, draws: 100, losses: 100, bestStreak: 13, unbeaten: 5, perfects: 1 })
    const shown = effectiveCareer({ ...raw, recount: V1 })
    expect(shown.byComp[SOLO]).toEqual({ played: 10, titles: 4 })
    expect(shown).toMatchObject({ bestStreak: 13, games: 400, wins: 200, draws: 100, losses: 100, unbeaten: 5, perfects: 1 })
    const wall: RecordEntry[] = [{ kind: 'single', teamName: 'Solo', mode: 'roundRobin', league: 'brasileirao', w: 38, d: 0, l: 0, outcome: 'PERFEITO', date: '2026-11-01', games: 38 }]
    writeTrophyRoom(wall, { ...raw, recount: V1 }, 'user-1')
    expect(loadRecords('user-1')).toEqual(wall)
  })

  it('T16: totals are corrected field by field with the same floor', () => {
    const raw = career({ [MP]: 12 }, { games: 420, wins: 200, draws: 100, losses: 120, unbeaten: 9, perfects: 0 })
    const shown = effectiveCareer({
      ...raw,
      recount: recount(1, {}, { totals: { games: fix(400, 360), wins: fix(190, 170), losses: fix(130, 110), unbeaten: fix(9, 8) } }),
    })
    // games: 360 + (420 - 400); wins: 170 + (200 - 190); losses: floor 110 (raw 120 < base 130).
    expect(shown).toMatchObject({ games: 380, wins: 180, draws: 100, losses: 110, unbeaten: 8 })
  })
})

describe('the cloud sync reads the recount column and never sends it', () => {
  const cloudRow = (extra: Record<string, unknown> = {}) => ({
    records: [],
    career: career({ [MP]: 10, [SOLO]: 10 }),
    daily_streak: { current: 0, best: 0, last: -1 },
    daily_played: {},
    ...extra,
  })

  it('T17: the pulled recount is kept on the device, and the upsert carries only raw counters', async () => {
    cloud.row = cloudRow({ career_recount: V1 })
    writeTrophyRoom([], career({ [MP]: 12, [SOLO]: 10 }), 'user-1') // two rooms this device has not pushed yet

    expect(await syncTrophyRoom('user-1')).toEqual({ ok: true })
    expect(loadCareer('user-1').recount).toEqual(V1)
    expect(storedCareer('user-1')).toHaveProperty('recount')
    expect(played(effectiveCareer(loadCareer('user-1')))).toBe(9)

    expect(cloud.pushes).toHaveLength(1)
    const pushed = cloud.pushes[0]
    expect(pushed).not.toHaveProperty('career_recount')
    expect(pushed.career).not.toHaveProperty('recount')
    expect((pushed.career as CareerStats).byComp[MP]).toEqual({ played: 12, titles: 0 })
    expect((pushed.career as CareerStats).campaigns).toBe(22)
    expect(cloud.row?.career_recount).toEqual(V1)

    // The debounced push after a campaign sends the raw counters too.
    saveRecord({
      kind: 'multiplayer', teamName: 'Host', mode: 'roundRobin', league: 'brasileirao', w: 1, d: 0, l: 0,
      outcome: 'SEM TÍTULO', date: '2026-11-21', games: 1, roomCode: 'NEW002', roomPlayerId: 'p1',
    }, 'user-1')
    await pushTrophyRoom('user-1')
    expect(cloud.pushes).toHaveLength(2)
    expect(cloud.pushes[1]).not.toHaveProperty('career_recount')
    expect(cloud.pushes[1].career).not.toHaveProperty('recount')
    expect((cloud.pushes[1].career as CareerStats).byComp[MP].played).toBe(13)
  })

  it('T18: a sync with nothing new pushes nothing, recount or not', async () => {
    cloud.row = cloudRow({ career_recount: V1 })
    await syncTrophyRoom('user-1')
    await syncTrophyRoom('user-1')
    expect(cloud.pushes).toHaveLength(0)
    await pushTrophyRoom('user-1')
    expect(cloud.pushes).toHaveLength(0)
  })

  it('T19: a cloud row without the column keeps the device copy; a recount inside the career JSON is ignored', async () => {
    writeTrophyRoom([], { ...career({ [MP]: 10, [SOLO]: 10 }), recount: V1 }, 'user-1')
    cloud.row = cloudRow()
    await syncTrophyRoom('user-1')
    expect(loadCareer('user-1').recount).toEqual(V1)

    // Somebody pushed a career with its own `recount`: only the column counts.
    localStorage.clear()
    cloud.row = cloudRow({ career: { ...career({ [MP]: 10, [SOLO]: 10 }), recount: recount(9) }, career_recount: null })
    await syncTrophyRoom('user-1')
    expect(loadCareer('user-1')).not.toHaveProperty('recount')
    expect(cloud.pushes.at(-1)?.career).not.toHaveProperty('recount')

    // A malformed column is ignored without breaking the sync.
    cloud.row = cloudRow({ career_recount: { version: 0, byComp: {} } })
    expect(await syncTrophyRoom('user-1')).toEqual({ ok: true })
    expect(loadCareer('user-1')).not.toHaveProperty('recount')
  })

  it('withoutRecount strips only the recount', () => {
    const raw = career({ [MP]: 10 }, { multiplayerRooms: ['AAA111|p1'] })
    expect(withoutRecount({ ...raw, recount: V1 })).toEqual(raw)
    expect(withoutRecount(raw)).toBe(raw)
  })
})

describe('the trophy room screen', () => {
  const member = {
    ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: true, paid: true,
    renewsAt: null, patron: false, lifetimeMember: false, lifetimePatron: false, provider: null, subscriptionActive: false,
    discordId: null, displayName: null, displayNameChangedAt: null, favoriteClub: null, favoriteClubPrompted: true,
    cloudEnabled: false, wakeAuth: () => {},
  } as unknown as AuthValue
  const renderTrophies = () => render(createElement(AuthCtx.Provider, { value: member }, createElement(Trophies, { onBack: () => {} })))
  const sourceStats = (view: ReturnType<typeof render>) =>
    [...view.container.querySelectorAll('.trophy-source-card .source-stat')].map((node) => node.textContent)
  const compRows = (view: ReturnType<typeof render>) =>
    [...view.container.querySelectorAll('.trophy-comps tbody tr')].map((row) =>
      [...row.querySelectorAll('td')].slice(2).map((cell) => cell.textContent))

  it('shows the recounted multiplayer numbers, keeps All = Solo + Multiplayer and the raw W/D/L', () => {
    setLang('pt')
    const raw = career({ [MP]: [12, 3], [SOLO]: [10, 1] }, { games: 600, wins: 300, draws: 150, losses: 150 })
    writeTrophyRoom([], raw, null)
    const before = renderTrophies()
    expect(sourceStats(before)).toEqual(['22', '10', '12'])
    before.unmount()

    writeTrophyRoom([], { ...raw, recount: recount(1, { [MP]: { played: fix(10, 7), titles: fix(3, 2) } }) }, null)
    const view = renderTrophies()
    expect(sourceStats(view)).toEqual(['19', '10', '9'])
    expect([...view.container.querySelectorAll('.trophy-source-card .source-note')].map((node) => node.textContent))
      .toEqual(['3 títulos', '1 títulos', '2 títulos'])
    expect(compRows(view)).toEqual([['9', '2 🏆'], ['10', '1 🏆']])
    expect(view.container.querySelector('.trophy-tiles .tile.span2')?.textContent).toContain('600')
    expect(view.container.querySelector('.trophy-tiles .tile.span2')?.textContent).toContain('300')
    // The stored career stays raw.
    expect(played(loadCareer(null))).toBe(12)
  })
})

describe('the SQL competition -> career key map', () => {
  it('T25: matches multiplayerCompetitionConfig for every multiplayer competition', () => {
    const migrationsDir = join(process.cwd(), 'supabase/migrations')
    const latest = readdirSync(migrationsDir)
      .filter((file) => file.endsWith('.sql'))
      .sort()
      .map((file) => readFileSync(join(migrationsDir, file), 'utf8'))
      .filter((sql) => sql.includes('function public.trophy_room_mp_career_key('))
      .at(-1)
    const drift = 'Map the new competition in public.trophy_room_mp_career_key, in a new migration.'
    expect(latest, drift).toBeDefined()
    const body = latest!.slice(latest!.indexOf('function public.trophy_room_mp_career_key('))
    const mapCase = body.match(/case p_competition\s+((?:when '[^']+' then '[^']+'\s+)+)end/)
    expect(mapCase, drift).not.toBeNull()
    const sqlMap = new Map([...mapCase![1].matchAll(/when '([^']+)' then '([^']+)'/g)].map(([, competition, key]) => [competition, key]))

    const competitions = Object.keys(MULTIPLAYER_ROOM_SIZES).sort() as MultiplayerCompetition[]
    expect([...sqlMap.keys()].sort(), drift).toEqual(competitions)
    for (const competition of competitions) {
      const { league, mode } = multiplayerCompetitionConfig(competition)
      expect(sqlMap.get(competition), `${competition}: ${drift}`).toBe(`${league}|${mode}`)
    }
  })
})
