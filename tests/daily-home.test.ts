import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import {
  fetchDailyAttemptsUsed,
  fetchDailyChallengeLeaderboard,
  fetchDailyDuelResult,
  type DailyChallengeIdentity,
  type DailyChallengeScoreRow,
} from '../src/dailyLeaderboard'
import {
  invalidateDailyHomeSnapshot,
  loadDailyHomeSnapshot,
  projectDailyHomeAttempts,
  projectDailyHomeClassicChampion,
  projectDailyHomeDuelResult,
  projectDailyHomeLeaderboard,
  resetDailyHomeForTests,
} from '../src/dailyHome'
import { getSupabase } from '../src/lib/supabase'

const mockedGetSupabase = vi.mocked(getSupabase)
const DAY_KEY = '2026-09-02'
const USER_ID = 'user-1'
const ETAG = 'a'.repeat(64)

const identity: DailyChallengeIdentity = {
  challengeDate: DAY_KEY,
  challengeKey: `${DAY_KEY}:wc`,
  pool: 'wc',
  dailyNumber: 79,
  league: 'wc2026',
  mode: 'worldcup',
}

const score: DailyChallengeScoreRow = {
  challenge_date: DAY_KEY,
  challenge_key: identity.challengeKey,
  pool: 'wc',
  daily_number: 79,
  league: 'wc2026',
  mode: 'worldcup',
  user_id: USER_ID,
  display_name: 'Craque',
  points: 12,
  wins: 4,
  draws: 0,
  losses: 0,
  goal_difference: 8,
  final_position: 1,
  won_title: true,
  is_perfect: true,
  is_member: true,
  created_at: `${DAY_KEY}T12:00:00.000Z`,
}

const duelRows = [
  {
    side: 'A', players: 4, total_wins: 10, avg_points: 9, win_share: 0.6,
    top_display_name: 'Craque', top_points: 12, top_side: 'A',
  },
  {
    side: 'B', players: 3, total_wins: 7, avg_points: 8, win_share: 0.4,
    top_display_name: 'Craque', top_points: 12, top_side: 'A',
  },
]

function agenda(challengeDate: string, dayIndex: number, slot: 'main' | 'extra', pool = 'wc') {
  return {
    challenge_date: challengeDate,
    slot,
    day_index: dayIndex,
    daily_number: 79,
    pool,
    league: 'wc2026',
    mode: 'worldcup',
    formation_id: '4-3-3',
    style: 'balanced',
    seed: 123,
    stars: false,
    encyclopedia: null,
    duel: null,
    etag: ETAG,
  }
}

function response() {
  return {
    day_key: DAY_KEY,
    agenda: [
      agenda(DAY_KEY, 20_698, 'main'),
      agenda(DAY_KEY, 20_698, 'extra', 'ch'),
      agenda('2026-09-01', 20_697, 'main'),
    ],
    classic_champion: { display_name: 'Lenda', user_key: 'key-1', total_points: 500 },
    month_champion: { month_start: '2026-08-01', display_name: 'Rainha de Agosto', user_key: null, total_points: 900 },
    club_top: [
      { rank: 1, club_id: 'flamengo', total_points: 40, players: 3, best_display_name: 'Rubro' },
      { rank: 2, club_id: 'not-a-club', total_points: 30, players: 2, best_display_name: 'Fantasma' },
      { rank: 3, club_id: 'palmeiras', total_points: 20, players: 1, best_display_name: 'Verde' },
    ],
    duel_results: { yesterday: duelRows, main: duelRows, extra: [] },
    slots: {
      main: {
        challenge_key: identity.challengeKey,
        attempts_used: 2,
        board: { rows: [score], own_row: score },
      },
      extra: {
        challenge_key: `${DAY_KEY}:ch:x`,
        attempts_used: 0,
        board: { rows: [], own_row: null },
      },
    },
    trophy_room: { records: [], career: {}, daily_streak: {}, daily_played: {} },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  resetDailyHomeForTests()
})

describe('Daily Home snapshot', () => {
  it('uses one RPC for concurrent Home consumers', async () => {
    const rpc = vi.fn(async () => ({ data: response(), error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const [left, right] = await Promise.all([
      loadDailyHomeSnapshot(USER_ID, DAY_KEY),
      loadDailyHomeSnapshot(USER_ID, DAY_KEY),
    ])

    expect(left).toBe(right)
    expect(rpc).toHaveBeenCalledOnce()
    expect(rpc).toHaveBeenCalledWith('daily_home_snapshot', {
      p_user: USER_ID,
      p_day_key: DAY_KEY,
    })
  })

  it('keeps every feature projection consistent with the snapshot', async () => {
    const rpc = vi.fn(async () => ({ data: response(), error: null }))
    const from = vi.fn()
    mockedGetSupabase.mockResolvedValue({ rpc, from } as never)
    const snapshot = await loadDailyHomeSnapshot(USER_ID, DAY_KEY)

    expect(projectDailyHomeClassicChampion(snapshot).champion?.display_name).toBe('Lenda')
    expect(projectDailyHomeAttempts(snapshot, identity.challengeKey)).toBe(2)
    expect(projectDailyHomeDuelResult(snapshot, 20_697).rows).toEqual(duelRows)
    expect(projectDailyHomeLeaderboard(snapshot, identity)).toMatchObject({ rows: [score], ownRow: score })

    await expect(fetchDailyChallengeLeaderboard(identity, USER_ID)).resolves.toMatchObject({ rows: [score] })
    await expect(fetchDailyAttemptsUsed(identity.challengeKey, USER_ID)).resolves.toBe(2)
    await expect(fetchDailyDuelResult(20_697)).resolves.toMatchObject({ rows: duelRows })
    expect(rpc).toHaveBeenCalledOnce()
    expect(from).not.toHaveBeenCalled()
  })

  it('reads agenda text of the wrong shape as empty and keeps numbers as text', async () => {
    const data = response()
    data.agenda[0] = { ...data.agenda[0], pool: { pt: 'wc' }, league: 2026, mode: ['worldcup'], formation_id: {}, style: null } as never
    const rpc = vi.fn(async () => ({ data, error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    const snapshot = await loadDailyHomeSnapshot(USER_ID, DAY_KEY)

    expect(snapshot.agenda[0]).toMatchObject({ pool: '', league: '2026', mode: '', formationId: '', style: '' })
    expect(snapshot.agenda[1]).toMatchObject({ pool: 'ch', league: 'wc2026', mode: 'worldcup', formationId: '4-3-3', style: 'balanced' })
  })

  it('reads an agenda style of the wrong shape as empty and keeps a text style', async () => {
    const data = response()
    data.agenda[0] = { ...data.agenda[0], style: { tone: 'attacking' } } as never
    data.agenda[1] = { ...data.agenda[1], style: ['balanced'] } as never
    const rpc = vi.fn(async () => ({ data, error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    const snapshot = await loadDailyHomeSnapshot(USER_ID, DAY_KEY)

    expect(snapshot.agenda[0]?.style).toBe('')
    expect(snapshot.agenda[1]?.style).toBe('')
    expect(snapshot.agenda[2]?.style).toBe('balanced')
  })

  it('parses the previous-month champion and the known top clubs', async () => {
    const rpc = vi.fn(async () => ({ data: response(), error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    const snapshot = await loadDailyHomeSnapshot(USER_ID, DAY_KEY)

    expect(snapshot.monthChampion).toEqual({
      monthStart: '2026-08-01',
      display_name: 'Rainha de Agosto',
      userKey: null,
      total_points: 900,
    })
    expect(snapshot.clubTop.map((club) => club.club_id)).toEqual(['flamengo', 'palmeiras'])
  })

  it('keeps an older snapshot without the new keys readable', async () => {
    const older: Record<string, unknown> = response()
    delete older.month_champion
    delete older.club_top
    const rpc = vi.fn(async () => ({ data: older, error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    const snapshot = await loadDailyHomeSnapshot(USER_ID, DAY_KEY)

    expect(snapshot.monthChampion).toBeNull()
    expect(snapshot.clubTop).toEqual([])
  })

  it('loads fresh data after a successful submission invalidates the snapshot', async () => {
    const rpc = vi.fn(async () => ({ data: response(), error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await loadDailyHomeSnapshot(USER_ID, DAY_KEY)
    invalidateDailyHomeSnapshot(USER_ID)
    await loadDailyHomeSnapshot(USER_ID, DAY_KEY)

    expect(rpc).toHaveBeenCalledTimes(2)
  })
})
