import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))
// A family whose page the server lists before the app opens it.
vi.mock('../src/competitionLaunch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/competitionLaunch')>()
  return { ...actual, leagueIsLive: (family: string) => family !== 'not-a-league' && actual.leagueIsLive(family) }
})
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
  fetchMultiplayerAssistsRanking,
  fetchMultiplayerClassicRanking,
  fetchMultiplayerCompetitionRanking,
  fetchMultiplayerDailyRanking,
  fetchMultiplayerGoalsRanking,
  fetchMultiplayerHeadToHead,
  fetchMultiplayerPassport,
  fetchMultiplayerPreviousSeasonRanking,
  fetchMultiplayerSeasonRanking,
  fetchMultiplayerSeasonWindow,
} from '../src/overallRanking'

const mockedGetSupabase = vi.mocked(getSupabase)

// Bodies an RPC must never be trusted to avoid: no body, a body of the wrong shape, and lists whose
// entries are not rows.
const NO_BODY: unknown[] = [null, undefined]
const NOT_A_LIST: unknown[] = [{}, 'oops', 42, true]
const NO_ROWS: unknown[] = [[null], ['oops'], [42]]
const MALFORMED: unknown[] = [...NO_BODY, ...NOT_A_LIST, ...NO_ROWS]
const INVALID = 'invalid-response'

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

  // As on main: no list at all gave an empty board, and a list of entries that are not rows made
  // the old cast throw, which the screen showed as an unavailable board.
  it('gives an empty board for no body, a body that is not a list or an empty list', async () => {
    for (const data of [...NO_BODY, ...NOT_A_LIST, []]) {
      answering(data)
      await expect(fetchDailyChallengeOverallRanking('all', 'me', 20, 0), String(data)).resolves.toEqual({
        ok: true, rows: [], ownRow: null,
      })
      await expect(fetchMultiplayerHeadToHead('all'), String(data)).resolves.toEqual({ ok: true, rows: [] })
    }
  })

  it('reports a list without a single readable row as an invalid answer', async () => {
    for (const data of NO_ROWS) {
      answering(data)
      await expect(fetchDailyChallengeOverallRanking('all', 'me', 20, 0), String(data)).resolves.toEqual({
        ok: false, rows: [], ownRow: null, error: INVALID,
      })
      await expect(fetchMultiplayerHeadToHead('all'), String(data)).resolves.toEqual({ ok: false, rows: [], error: INVALID })
    }
  })

  it('keeps the club board as it was for a malformed body', async () => {
    for (const data of MALFORMED) {
      answering(data)
      await expect(fetchDailyChallengeClubRanking('all'), String(data)).resolves.toEqual({ ok: true, rows: [] })
    }
  })

  it('drops a non-row entry and keeps the rows around it', async () => {
    answering([null, rankingRow, 'oops'])
    const result = await fetchDailyChallengeOverallRanking('all', 'me', 20, 0)
    expect(result.rows.map((row) => row.user_id)).toEqual(['me'])
  })

  // The bodies the QA of PR #189 injected: a record with nulls alone, and the same record among
  // entries that are not rows.
  const nullsRow = { rank: 1, user_id: null, display_name: 'Row with nulls' }
  const QA_BODIES: unknown[] = [[nullsRow], [null, 'junk', 7, nullsRow]]
  const boards = [
    ['daily overall', () => fetchDailyChallengeOverallRanking('all', 'me', 20, 0)],
    ['season', () => fetchMultiplayerSeasonRanking('me', 20, 0)],
    ['previous season', () => fetchMultiplayerPreviousSeasonRanking('me', 20, 0)],
    ['classic', () => fetchMultiplayerClassicRanking('me', 20, 0)],
    ['arena', () => fetchMultiplayerDailyRanking('daily-1', 'me', 20, 0)],
    ['goals', () => fetchMultiplayerGoalsRanking('all', 'me', 20, 0)],
    ['assists', () => fetchMultiplayerAssistsRanking('all', 'me', 20, 0)],
    ['competition', () => fetchMultiplayerCompetitionRanking('brasileirao', 'all', 'me', 20, 0)],
  ] as const

  it('reports the QA bodies as an invalid answer on every board and on the head-to-head', async () => {
    for (const data of QA_BODIES) {
      answering(data)
      for (const [name, load] of boards) {
        await expect(load(), `${name} ${JSON.stringify(data)}`).resolves.toEqual({
          ok: false, rows: [], ownRow: null, error: INVALID,
        })
      }
      await expect(fetchMultiplayerHeadToHead('all'), JSON.stringify(data)).resolves.toEqual({
        ok: false, rows: [], error: INVALID,
      })
    }
  })

  it('keeps only the valid rows when the QA bodies come with one', async () => {
    for (const data of QA_BODIES) {
      answering([...(Array.isArray(data) ? data : []), rankingRow])
      for (const [name, load] of boards.filter(([name]) => !['goals', 'assists', 'competition'].includes(name))) {
        const result = await load()
        expect(result.ok, name).toBe(true)
        expect(result.rows.map((row) => row.user_id), name).toEqual(['me'])
      }
    }
  })

  it('drops a board row without a finite place or score and keeps the valid rows', async () => {
    const totalRow = { rank: 1, user_id: 'me', display_name: 'Ana', total: 4, rooms_played: 2 }
    const partials = [
      { ...rankingRow, user_id: '' },
      { ...rankingRow, user_id: 7 },
      { rank: 1, user_id: 'me', display_name: 'Ana' },
      { ...rankingRow, rank: null },
      { ...rankingRow, rank: '1' },
      { ...rankingRow, total_points: Number.NaN },
      { ...rankingRow, total_points: Number.POSITIVE_INFINITY },
      { ...rankingRow, total_points: '30' },
    ]
    for (const partial of partials) {
      answering([partial, { ...rankingRow, rank: 2, user_id: 'other' }])
      for (const [name, load] of boards.filter(([name]) => !['goals', 'assists', 'competition'].includes(name))) {
        const result = await load()
        expect(result.rows.map((row) => row.user_id), `${name} ${JSON.stringify(partial)}`).toEqual(['other'])
        expect(result.ownRow).toBeNull()
      }
    }
    answering([totalRow, { ...totalRow, rank: 2, user_id: 'points-only', total: undefined, total_points: 9 }])
    await expect(fetchMultiplayerGoalsRanking('all', 'me', 20, 0)).resolves.toEqual({
      ok: true, rows: [{ rank: 1, user_id: 'me', display_name: 'Ana', total: 4, rooms_played: 2, userKey: null }], ownRow: null,
    })
  })

  it('keeps a valid board row with its optional columns missing, as before', async () => {
    const seasonRow = { ...rankingRow, titles: undefined, rooms_played: 3, season_key: 's9' }
    answering([seasonRow])
    await expect(fetchMultiplayerSeasonRanking('me', 20, 0)).resolves.toEqual({
      ok: true,
      rows: [{
        rank: 1, user_id: 'me', display_name: 'Ana', total_points: 30, titles: undefined, rooms_played: 3,
        season_key: 's9', userKey: USER_KEY,
      }],
      ownRow: null,
    })
  })

  it('keeps a full head-to-head row as it was and drops one missing any count', async () => {
    const rivalKey = 'b'.repeat(64)
    const h2hRow = {
      opponent_key: rivalKey, user_key: rivalKey, display_name: 'Rival', is_member: false,
      encounters: 3, wins: 1, draws: 1, losses: 1, goals_for: 4, goals_against: 5,
      last_played_at: '2026-12-01T12:00:00Z',
    }
    const parsed = {
      opponent_key: rivalKey, userKey: rivalKey, display_name: 'Rival', is_member: false,
      encounters: 3, wins: 1, draws: 1, losses: 1, goals_for: 4, goals_against: 5,
      last_played_at: '2026-12-01T12:00:00Z',
    }
    answering([null, 'junk', 7, nullsRow, h2hRow])
    await expect(fetchMultiplayerHeadToHead('all')).resolves.toEqual({ ok: true, rows: [parsed] })
    const counts = ['encounters', 'wins', 'draws', 'losses', 'goals_for', 'goals_against'] as const
    const partials = [
      ...counts.flatMap((field) => [undefined, null, '3', Number.NaN].map((bad) => ({ ...h2hRow, [field]: bad }))),
      ...[undefined, null, '', 9].map((opponentKey) => ({ ...h2hRow, opponent_key: opponentKey })),
    ]
    for (const partial of partials) {
      answering([partial, h2hRow])
      await expect(fetchMultiplayerHeadToHead('all'), JSON.stringify(partial)).resolves.toEqual({ ok: true, rows: [parsed] })
      answering([partial])
      await expect(fetchMultiplayerHeadToHead('all'), JSON.stringify(partial)).resolves.toEqual({
        ok: false, rows: [], error: INVALID,
      })
    }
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

  it('gives no Passport pages for no body, an empty list or only pages that are not live yet', async () => {
    expect(leagueIsLive('not-a-league')).toBe(false)
    for (const data of [...NO_BODY, [], [{ family: 'not-a-league' }]]) {
      answering(data)
      await expect(fetchMultiplayerPassport(), JSON.stringify(data)).resolves.toEqual({ ok: true, rows: [] })
    }
  })

  // On main these bodies made the Passport throw, which its screen showed as unavailable.
  it('reports a Passport body that is not a list of pages as an invalid answer', async () => {
    for (const data of [...NOT_A_LIST, ...NO_ROWS, { family: 'brasileirao' }, [{ family: 7 }], [{}]]) {
      answering(data)
      await expect(fetchMultiplayerPassport(), JSON.stringify(data)).resolves.toEqual({ ok: false, rows: [], error: INVALID })
    }
  })

  it('keeps the valid Passport pages of a list with bad entries', async () => {
    const page = { family: 'brasileirao', best_points: 3, rooms_played: 1, season_key: 's9' }
    expect(leagueIsLive(page.family)).toBe(true)
    answering([null, { family: 7 }, {}, page])
    await expect(fetchMultiplayerPassport()).resolves.toEqual({ ok: true, rows: [page] })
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

  it('gives no medals for no body or an empty list', async () => {
    for (const data of [...NO_BODY, []]) {
      answering(data)
      await expect(fetchMyMultiplayerMedals(), String(data)).resolves.toEqual({ ok: true, medals: [] })
    }
  })

  // On main these bodies made the medal list throw, which the profile showed as a load error.
  it('reports a malformed medal body as an invalid answer, and skips an entry that is not a row', async () => {
    for (const data of [...NOT_A_LIST, ...NO_ROWS]) {
      answering(data)
      await expect(fetchMyMultiplayerMedals(), String(data)).resolves.toEqual({ ok: false, medals: [], error: INVALID })
    }
    answering([null, medalRow])
    await expect(fetchMyMultiplayerMedals()).resolves.toEqual({ ok: true, medals: [shapeMultiplayerMedal(medalRow)] })
  })

  it('drops a medal row without its key or with a rank that is not a number', async () => {
    const nullsRow = { rank: 1, user_id: null, display_name: 'Row with nulls' }
    for (const data of [[nullsRow], [null, 'junk', 7, nullsRow]]) {
      answering(data)
      await expect(fetchMyMultiplayerMedals(), JSON.stringify(data)).resolves.toEqual({ ok: false, medals: [], error: INVALID })
    }
    const unranked = { ...medalRow, final_rank: null }
    for (const partial of [
      { ...medalRow, medal_key: undefined },
      { ...medalRow, medal_key: '' },
      { ...medalRow, medal_key: 7 },
      { ...medalRow, final_rank: 'first' },
      { ...medalRow, final_rank: Number.NaN },
    ]) {
      answering([partial])
      await expect(fetchMyMultiplayerMedals(), JSON.stringify(partial)).resolves.toEqual({ ok: false, medals: [], error: INVALID })
      answering([partial, unranked])
      await expect(fetchMyMultiplayerMedals(), JSON.stringify(partial)).resolves.toEqual({
        ok: true, medals: [shapeMultiplayerMedal(unranked)],
      })
    }
    answering([null, nullsRow, unranked])
    await expect(fetchMyMultiplayerMedals()).resolves.toEqual({ ok: true, medals: [shapeMultiplayerMedal(unranked)] })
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
