import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  trackPosthogEvent: vi.fn(),
}))

import { trackPosthogEvent } from '../src/analytics'
import { leagueIsLive } from '../src/competitionLaunch'
import { getSupabase } from '../src/lib/supabase'
import { highestMilestoneAwards } from '../src/milestoneFrames'
import {
  equipMyMultiplayerMedal,
  equipMyMultiplayerMemberFrame,
  equipMyMultiplayerPatronFrame,
  fetchMyMultiplayerMedals,
  shapeMultiplayerMedal,
} from '../src/multiplayerMedals'
import {
  createMultiplayerLeague,
  fetchMultiplayerLeaguePublic,
  fetchMultiplayerLeagueStandings,
  fetchMyMultiplayerLeagues,
  leaguePublicFromRow,
  leagueStandingFromRow,
  leagueSummaryFromRow,
} from '../src/multiplayerLeagues'
import {
  fetchMultiplayerPublicProfile,
  fetchMultiplayerPublicProfileByUserKey,
  fetchMyMultiplayerPublicProfile,
  multiplayerPublicProfileFromRow,
  updateMyMultiplayerPublicProfile,
} from '../src/multiplayerProfile'
import {
  fetchDailyChallengeClubRanking,
  fetchDailyChallengeOverallRanking,
  fetchMultiplayerHeadToHead,
  fetchMultiplayerPassport,
  fetchMultiplayerSeasonWindow,
} from '../src/overallRanking'

const mockedGetSupabase = vi.mocked(getSupabase)

// Bodies an RPC must never be trusted to avoid: no body, a body of the wrong shape, and lists whose
// entries are not rows.
const MALFORMED: unknown[] = [null, undefined, {}, 'oops', 42, true, [null], ['oops'], [42]]

function answering(data: unknown) {
  const rpc = vi.fn(async () => ({ data, error: null }))
  mockedGetSupabase.mockResolvedValue({ rpc } as never)
  return rpc
}

const USER_KEY = 'a'.repeat(64)
const LEAGUE_KEY = 'ABCDEFGH'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('ranking RPCs read their body as unknown', () => {
  const rankingRow = { rank: 1, user_id: 'me', display_name: 'Ana', total_points: 30, user_key: USER_KEY }

  it('keeps a valid board row as it was, with the user key renamed', async () => {
    answering([rankingRow, { ...rankingRow, rank: 2, user_id: 'other', user_key: 'not-a-key' }])
    await expect(fetchDailyChallengeOverallRanking('all', 'me', 20, 0)).resolves.toEqual({
      ok: true,
      rows: [
        { rank: 1, user_id: 'me', display_name: 'Ana', total_points: 30, userKey: USER_KEY },
        { rank: 2, user_id: 'other', display_name: 'Ana', total_points: 30, userKey: null },
      ],
      ownRow: null,
    })
  })

  it('falls back to an empty board for a malformed body', async () => {
    for (const data of MALFORMED) {
      answering(data)
      await expect(fetchDailyChallengeOverallRanking('all', 'me', 20, 0), String(data)).resolves.toEqual({
        ok: true, rows: [], ownRow: null,
      })
      await expect(fetchMultiplayerHeadToHead('all'), String(data)).resolves.toEqual({ ok: true, rows: [] })
      await expect(fetchDailyChallengeClubRanking('all'), String(data)).resolves.toEqual({ ok: true, rows: [] })
    }
  })

  it('drops a non-row entry and keeps the rows around it', async () => {
    answering([null, rankingRow, 'oops'])
    const result = await fetchDailyChallengeOverallRanking('all', 'me', 20, 0)
    expect(result.rows.map((row) => row.user_id)).toEqual(['me'])
  })

  it('reads the season end only from a row that carries it as text', async () => {
    answering([{ season_end: '2026-09-06T03:00:00Z' }])
    await expect(fetchMultiplayerSeasonWindow()).resolves.toEqual({ ok: true, seasonEndsAt: '2026-09-06T03:00:00Z' })
    for (const data of [...MALFORMED, [], [{ season_end: 5 }], [{}]]) {
      answering(data)
      await expect(fetchMultiplayerSeasonWindow(), JSON.stringify(data)).resolves.toEqual({ ok: true, seasonEndsAt: null })
    }
  })

  it('keeps the live Passport rows as the server sent them', async () => {
    const rows = ['brasileirao', 'euro', 'copa_do_nordeste'].map((family) => ({
      family, best_points: 3, rooms_played: 1, normal_completed: true, season_key: 's9',
    }))
    answering(rows)
    await expect(fetchMultiplayerPassport()).resolves.toEqual({
      ok: true,
      rows: rows.filter((row) => leagueIsLive(row.family)),
    })
  })

  it('falls back to no Passport pages for a malformed body or a row without a family', async () => {
    for (const data of [...MALFORMED, { family: 'brasileirao' }, [{ family: 7 }], [{}]]) {
      answering(data)
      await expect(fetchMultiplayerPassport(), JSON.stringify(data)).resolves.toEqual({ ok: true, rows: [] })
    }
  })
})

describe('medal RPCs read their body as unknown', () => {
  const medalRow = {
    id: 'm1', medal_key: 'v3_champion', season_key: 's3', final_rank: 1,
    awarded_at: '2026-10-20T15:00:00Z', equipped: true,
  }

  it('shapes a valid medal row as before', async () => {
    answering([medalRow])
    await expect(fetchMyMultiplayerMedals()).resolves.toEqual({
      ok: true,
      medals: highestMilestoneAwards([shapeMultiplayerMedal(medalRow)]),
    })
  })

  it('falls back to no medals for a malformed body, and skips an entry that is not a row', async () => {
    for (const data of MALFORMED) {
      answering(data)
      await expect(fetchMyMultiplayerMedals(), String(data)).resolves.toEqual({ ok: true, medals: [] })
    }
    answering([null, medalRow])
    await expect(fetchMyMultiplayerMedals()).resolves.toEqual({ ok: true, medals: [shapeMultiplayerMedal(medalRow)] })
  })

  it('equips only on a literal true', async () => {
    answering(true)
    await expect(equipMyMultiplayerMedal('m1')).resolves.toEqual({ ok: true })
    await expect(equipMyMultiplayerPatronFrame('patron_aurora')).resolves.toEqual({ ok: true })
    await expect(equipMyMultiplayerMemberFrame()).resolves.toEqual({ ok: true })
    for (const data of [...MALFORMED.filter((value) => value !== true), false, 'true', 1]) {
      answering(data)
      await expect(equipMyMultiplayerMedal('m1'), String(data)).resolves.toEqual({ ok: false, error: 'medal-not-owned' })
      await expect(equipMyMultiplayerPatronFrame('patron_aurora'), String(data)).resolves.toEqual({ ok: false, error: 'patron-required' })
      await expect(equipMyMultiplayerMemberFrame(), String(data)).resolves.toEqual({ ok: false, error: 'membership-required' })
    }
  })
})

describe('league RPCs read their body as unknown', () => {
  const summaryRow = { key: LEAGUE_KEY, name: 'Liga', role: 'owner', member_count: 3, is_open: true, my_rank: 1 }
  const publicRow = { key: LEAGUE_KEY, name: 'Liga', owner_user_key: USER_KEY, member_count: 3, champions: [{ season_number: 1 }] }
  const standingRow = { rank: 1, user_key: USER_KEY, display_name: 'Ana', total_points: 9, is_me: true }

  it('parses valid league rows as before', async () => {
    answering([summaryRow])
    await expect(fetchMyMultiplayerLeagues()).resolves.toEqual({ ok: true, leagues: [leagueSummaryFromRow(summaryRow)] })
    answering([publicRow])
    await expect(fetchMultiplayerLeaguePublic(LEAGUE_KEY)).resolves.toEqual({ ok: true, league: leaguePublicFromRow(publicRow) })
    answering([standingRow])
    await expect(fetchMultiplayerLeagueStandings(LEAGUE_KEY)).resolves.toEqual({ ok: true, rows: [leagueStandingFromRow(standingRow)] })
    answering([summaryRow])
    await expect(createMultiplayerLeague('Liga dos Amigos')).resolves.toEqual({ ok: true, league: leagueSummaryFromRow(summaryRow) })
    expect(trackPosthogEvent).toHaveBeenCalledWith('league_created', { role: 'owner' })
  })

  it('falls back to no league for a malformed body', async () => {
    for (const data of MALFORMED) {
      answering(data)
      await expect(fetchMyMultiplayerLeagues(), String(data)).resolves.toEqual({ ok: true, leagues: [] })
      await expect(fetchMultiplayerLeaguePublic(LEAGUE_KEY), String(data)).resolves.toEqual({ ok: true, league: null })
      await expect(fetchMultiplayerLeagueStandings(LEAGUE_KEY), String(data)).resolves.toEqual({ ok: true, rows: [] })
      await expect(createMultiplayerLeague('Liga dos Amigos'), String(data)).resolves.toEqual({
        ok: false, error: 'multiplayer-league-not-found',
      })
    }
    expect(trackPosthogEvent).not.toHaveBeenCalled()
  })
})

describe('profile RPCs read their body as unknown', () => {
  const profileRow = { slug: 'ana', user_key: USER_KEY, display_name: 'Ana', theme: 'classic', is_owner: true, medals: [] }
  const input = { slug: 'ana', bio: null, theme: 'classic' as const }

  it('parses a valid profile row as before', async () => {
    const expected = multiplayerPublicProfileFromRow(profileRow)
    answering([profileRow])
    await expect(fetchMultiplayerPublicProfile('ana')).resolves.toEqual({ ok: true, profile: expected })
    await expect(fetchMultiplayerPublicProfileByUserKey(USER_KEY)).resolves.toEqual({ ok: true, profile: expected })
    await expect(fetchMyMultiplayerPublicProfile()).resolves.toEqual({ ok: true, profile: expected })
    await expect(updateMyMultiplayerPublicProfile(input)).resolves.toEqual({ ok: true, profile: expected })
  })

  it('falls back to no profile for a malformed body', async () => {
    for (const data of MALFORMED) {
      answering(data)
      await expect(fetchMultiplayerPublicProfile('ana'), String(data)).resolves.toEqual({ ok: true, profile: null })
      await expect(fetchMultiplayerPublicProfileByUserKey(USER_KEY), String(data)).resolves.toEqual({ ok: true, profile: null })
      await expect(fetchMyMultiplayerPublicProfile(), String(data)).resolves.toEqual({ ok: true, profile: null })
      await expect(updateMyMultiplayerPublicProfile(input), String(data)).resolves.toEqual({
        ok: false, error: 'multiplayer-profile-not-found',
      })
    }
  })
})
