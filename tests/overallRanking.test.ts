import { describe, expect, it, vi, beforeEach } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import { getSupabase } from '../src/lib/supabase'
import { MULTIPLAYER_ROOM_SIZES } from '../src/multiplayer'
import { setLang } from '../src/i18n'
import {
  dailyChampionMonthName,
  dailyClubLabel,
  fetchDailyChallengeClubRanking,
  fetchDailyChallengeEraOverallRanking,
  fetchDailyChallengeOverallRanking,
  fetchDailyChallengeMonthlyRanking,
  fetchDailyChallengeWeeklyRanking,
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
  parseDailyMonthChampion,
} from '../src/overallRanking'

const mockedGetSupabase = vi.mocked(getSupabase)

beforeEach(() => {
  vi.clearAllMocks()
})

describe('overall ranking RPC wrappers', () => {
  it('exposes named Daily helpers for the era, month and week', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const era = await fetchDailyChallengeEraOverallRanking('me')
    const month = await fetchDailyChallengeMonthlyRanking('me')
    const week = await fetchDailyChallengeWeeklyRanking('me')

    expect(rpc).toHaveBeenCalledWith('daily_challenge_overall_ranking', {
      period: 'all', limit_n: 20, caller: 'me', offset_n: 0,
    })
    expect(rpc).toHaveBeenCalledWith('daily_challenge_overall_ranking', {
      period: 'month', limit_n: 20, caller: 'me', offset_n: 0,
    })
    expect(rpc).toHaveBeenCalledWith('daily_challenge_overall_ranking', {
      period: 'week', limit_n: 20, caller: 'me', offset_n: 0,
    })
    expect(era.ok).toBe(true)
    expect(month.ok).toBe(true)
    expect(week.ok).toBe(true)
  })

  it('parses valid ranking user keys and degrades invalid or missing keys to null', async () => {
    const validUserKey = 'a'.repeat(64)
    const baseRow = {
      display_name: 'Jogadora',
      is_member: false,
      total_points: 10,
      goal_difference: 2,
      wins: 3,
      challenges_played: 4,
      titles: 1,
    }
    const rpc = vi.fn(async () => ({
      data: [
        { ...baseRow, rank: 1, user_id: 'valid', user_key: validUserKey },
        { ...baseRow, rank: 2, user_id: 'invalid', user_key: 'not-a-user-key' },
        { ...baseRow, rank: 3, user_id: 'missing' },
      ],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const result = await fetchDailyChallengeOverallRanking('all', null)

    expect(result.rows.map((row) => row.userKey)).toEqual([validUserKey, null, null])
    expect(result.rows[0]).not.toHaveProperty('user_key')
  })

  it('passes offsets through every Daily ranking window helper', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await fetchDailyChallengeEraOverallRanking('me', 20, 20)
    await fetchDailyChallengeMonthlyRanking('me', 20, 40)
    await fetchDailyChallengeWeeklyRanking('me', 20, 60)
    await fetchDailyChallengeOverallRanking('day', 'me', 20, 80)

    for (const [period, offset_n] of [['all', 20], ['month', 40], ['week', 60], ['day', 80]] as const) {
      expect(rpc).toHaveBeenCalledWith('daily_challenge_overall_ranking', {
        period,
        limit_n: 20,
        caller: 'me',
        offset_n,
      })
    }
  })

  it('routes the season, Arena, and private Passport through their dedicated RPCs', async () => {
    const rpc = vi.fn(async (functionName: string) => ({
      data: functionName === 'multiplayer_current_season_window'
        ? [{ season_end: '2026-09-06T03:00:00Z' }]
        : [],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await fetchMultiplayerSeasonRanking('me', 20, 40)
    await fetchMultiplayerPreviousSeasonRanking('me', 20, 20)
    const seasonWindow = await fetchMultiplayerSeasonWindow()
    await fetchMultiplayerClassicRanking('me', 20, 20)
    await fetchMultiplayerDailyRanking('multi-daily:2026-08-06', 'me', 20, 60)
    await fetchMultiplayerPassport()

    expect(rpc).toHaveBeenCalledWith('multiplayer_season_ranking', {
      limit_n: 20, caller: 'me', offset_n: 40,
    })
    expect(rpc).toHaveBeenCalledWith('multiplayer_previous_season_ranking', {
      limit_n: 20, caller: 'me', offset_n: 20,
    })
    expect(rpc).toHaveBeenCalledWith('multiplayer_current_season_window')
    expect(seasonWindow).toEqual({ ok: true, seasonEndsAt: '2026-09-06T03:00:00Z' })
    expect(rpc).toHaveBeenCalledWith('multiplayer_classic_ranking', {
      limit_n: 20, caller: 'me', offset_n: 20,
    })
    expect(rpc).toHaveBeenCalledWith('multiplayer_daily_ranking', {
      challenge_key: 'multi-daily:2026-08-06', limit_n: 20, caller: 'me', offset_n: 60,
    })
    expect(rpc).toHaveBeenCalledWith('multiplayer_passport_status')
  })

  it('passes period, pagination, caller, and competition through the new Multiplayer board helpers', async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await fetchMultiplayerGoalsRanking('week', 'me', 20, 20)
    await fetchMultiplayerAssistsRanking('month', 'me', 20, 40)
    await fetchMultiplayerCompetitionRanking('euro', 'day', 'me', 20, 60)

    expect(rpc).toHaveBeenCalledWith('multiplayer_goals_ranking', {
      period: 'week', limit_n: 20, caller: 'me', offset_n: 20,
    })
    expect(rpc).toHaveBeenCalledWith('multiplayer_assists_ranking', {
      period: 'month', limit_n: 20, caller: 'me', offset_n: 40,
    })
    expect(rpc).toHaveBeenCalledWith('multiplayer_competition_ranking', {
      competition: 'euro', period: 'day', limit_n: 20, caller: 'me', offset_n: 60,
    })
  })

  it('loads multiplayer rows through the classic RPC and keeps the caller row outside the top limit', async () => {
    const rpc = vi.fn(async () => ({
      data: [
        {
          rank: 1,
          user_id: 'winner',
          display_name: 'Campea',
          is_member: true,
          total_points: 15,
          titles: 3,
          rooms_played: 4,
        },
        {
          rank: 21,
          user_id: 'me',
          display_name: 'Meu Nick',
          is_member: false,
          total_points: 1,
          titles: 0,
          rooms_played: 2,
        },
      ],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const result = await fetchMultiplayerClassicRanking('me', 20)

    expect(rpc).toHaveBeenCalledWith('multiplayer_classic_ranking', {
      limit_n: 20,
      caller: 'me',
      offset_n: 0,
    })
    expect(result.ok).toBe(true)
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0].display_name).toBe('Campea')
    expect(result.ownRow?.display_name).toBe('Meu Nick')
  })

  it('loads authenticated head-to-head candidates by public user key', async () => {
    const opponentKey = 'a'.repeat(64)
    const rpc = vi.fn(async () => ({
      data: [{
        opponent_key: opponentKey,
        display_name: 'Rival',
        is_member: false,
        encounters: 4,
        wins: 2,
        draws: 1,
        losses: 1,
        goals_for: 7,
        goals_against: 5,
        last_played_at: '2026-08-06T12:00:00Z',
      }],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const result = await fetchMultiplayerHeadToHead('week', opponentKey, 1)

    expect(rpc).toHaveBeenCalledWith('multiplayer_head_to_head', {
      period: 'week', opponent_key: opponentKey, limit_n: 1,
    })
    expect(result.rows[0]).toEqual(expect.objectContaining({ display_name: 'Rival', encounters: 4 }))
    expect(result.rows[0]).not.toHaveProperty('user_id')
  })

  it('rejects invalid opponent keys before calling Supabase', async () => {
    expect(await fetchMultiplayerHeadToHead('all', 'auth-user-id')).toEqual({
      ok: false, rows: [], error: 'invalid-opponent-key',
    })
    expect(mockedGetSupabase).not.toHaveBeenCalled()
  })

  it('defines one defaulted offset-aware RPC identity with globally ranked page windows', () => {
    const migration = readFileSync(join(process.cwd(), 'supabase/migrations/0053_ranking_pagination.sql'), 'utf8')

    expect(migration).toContain('drop function if exists public.daily_challenge_overall_ranking(text, integer, uuid);')
    expect(migration).toContain('drop function if exists public.multiplayer_overall_ranking(text, integer, uuid);')
    expect(migration.match(/offset_n integer default 0/g)).toHaveLength(2)
    expect(migration.match(/greatest\(0, least\(coalesce\(\$4, 0\), 980\)\)/g)).toHaveLength(2)
    expect(migration.match(/row_number\(\) over/g)).toHaveLength(2)
    expect(migration.match(/offset \(select params\.offset_value from params\)/g)).toHaveLength(2)
    expect(migration).toContain('ranked.rank <= params.offset_value')
    expect(migration).toContain('ranked.rank > params.offset_value + params.limit_value')
    expect(migration).toContain('daily_challenge_overall_ranking(text, integer, uuid, integer) to anon, authenticated')
    expect(migration).toContain('multiplayer_overall_ranking(text, integer, uuid, integer) to anon, authenticated')
  })

  it('keeps the multiplayer scoring map in the migration helper used by the generated points column', () => {
    const migration = readFileSync(join(process.cwd(), 'supabase/migrations/0029_multiplayer_results.sql'), 'utf8')

    expect(migration).toContain('create or replace function public.multiplayer_result_points')
    expect(migration).toContain('when final_rank_value = 1 then 5')
    expect(migration).toContain('when final_rank_value = 2 then 3')
    expect(migration).toContain('when final_rank_value between 3 and 4 then 1')
    expect(migration).toContain('points integer generated always as (public.multiplayer_result_points(final_rank)) stored')
  })

  it('keeps ranking room capacities aligned with every multiplayer competition', () => {
    const migrationsDir = join(process.cwd(), 'supabase/migrations')
    const migration = readdirSync(migrationsDir)
      .filter((file) => file.endsWith('.sql'))
      .sort()
      .reverse()
      .map((file) => readFileSync(join(migrationsDir, file), 'utf8'))
      .find((sql) => sql.includes('case results.competition'))
    const driftMessage = 'Add the new competition to the ranking capacity CASE in a new migration.'

    expect(migration, driftMessage).toBeDefined()

    const capacityCase = migration!.match(
      /case results\.competition\s+((?:when '[^']+' then \d+\s+)+)else \d+\s+end/,
    )

    expect(capacityCase, driftMessage).not.toBeNull()

    const capacities = new Map(
      [...capacityCase![1].matchAll(/when '([^']+)' then (\d+)/g)]
        .map(([, competition, capacity]) => [competition, Number(capacity)]),
    )
    const roomCompetitions = Object.keys(MULTIPLAYER_ROOM_SIZES).sort()

    expect(capacities.get('copaamerica'), driftMessage).toBe(16)
    expect(capacities.get('clubworldcup'), driftMessage).toBe(32)
    expect([...capacities.keys()].sort(), driftMessage).toEqual(roomCompetitions)
    for (const competition of roomCompetitions) {
      expect(capacities.get(competition), driftMessage)
        .toBe(Math.max(...MULTIPLAYER_ROOM_SIZES[competition as keyof typeof MULTIPLAYER_ROOM_SIZES]))
    }
  })

  it('keeps the forward-only multiplayer ranking era migration at the approved cutover', () => {
    // 0068 moved the cutover up to the owner's requested launch: 20:00 Sao Paulo on 31/07.
    const migrationFile = '0068_ranking_v3_cutover_tonight.sql'
    const migrationsDir = join(process.cwd(), 'supabase/migrations')

    expect(readdirSync(migrationsDir)).toContain(migrationFile)
    expect(readFileSync(join(migrationsDir, migrationFile), 'utf8'))
      .toContain('2026-07-31T23:00:00Z')
  })

  it('pays the forward-only daily title bonus from the August era start', () => {
    const migration = readFileSync(
      join(process.cwd(), 'supabase/migrations/0070_daily_title_bonus.sql'), 'utf8')

    expect(migration).toContain("date '2026-08-01' as title_bonus_start_sp")
    expect(migration).toContain('when scoped.losses = 0 then 100 else 50')
    expect(migration).toContain('scoped.won_title')
    // The bonus lives in the ranking sum, never in stored points.
    expect(migration).not.toContain('update public.daily_challenge_scores')
    expect(migration).toContain('grant execute on function public.daily_challenge_overall_ranking(text, integer, uuid, integer) to anon, authenticated;')
  })

  it('adds the multiplayer goals, assists, and competition ranking RPCs with public-role grants', () => {
    const migrationFile = '0069_multiplayer_leaderboards.sql'
    const migrationsDir = join(process.cwd(), 'supabase/migrations')

    expect(readdirSync(migrationsDir)).toContain(migrationFile)
    const migration = readFileSync(join(migrationsDir, migrationFile), 'utf8')

    expect(migration).toContain('add column if not exists camp_assists int;')
    expect(migration.match(/add column if not exists/g)).toHaveLength(1)
    for (const rpc of ['multiplayer_goals_ranking', 'multiplayer_assists_ranking'] as const) {
      expect(migration).toContain(`create or replace function public.${rpc}(`)
      expect(migration).toContain(`revoke execute on function public.${rpc}(text, integer, uuid, integer) from public;`)
      expect(migration).toContain(`grant execute on function public.${rpc}(text, integer, uuid, integer) to anon, authenticated;`)
    }
    expect(migration).toContain('create or replace function public.multiplayer_competition_ranking(')
    expect(migration).toContain('revoke execute on function public.multiplayer_competition_ranking(text, text, integer, uuid, integer) from public;')
    expect(migration).toContain('grant execute on function public.multiplayer_competition_ranking(text, text, integer, uuid, integer) to anon, authenticated;')
    expect(migration.match(/security definer/g)).toHaveLength(3)
    expect(migration.match(/returns table \(\n {2}rank bigint,\n {2}user_id uuid,\n {2}display_name text,\n {2}is_member boolean,\n {2}total bigint,\n {2}rooms_played bigint\n\)/g)).toHaveLength(3)
  })

  it('keeps head-to-head rows private and exposes only authenticated public identity through its RPC', () => {
    const migration = readFileSync(
      join(process.cwd(), 'supabase/migrations/0076_multiplayer_head_to_head.sql'), 'utf8')
    const rpcSql = migration.slice(migration.indexOf('create or replace function public.multiplayer_head_to_head'))

    expect(migration).toContain('unique (room_id, round_number, fixture_id)')
    expect(migration).toContain('alter table public.multiplayer_head_to_head_matches enable row level security;')
    expect(migration).toContain('revoke all on table public.multiplayer_head_to_head_matches from public, anon, authenticated;')
    expect(rpcSql).toContain('auth.uid() as caller_id')
    expect(rpcSql).toContain('order by totals.encounters desc')
    expect(rpcSql).toContain('grant execute on function public.multiplayer_head_to_head(text, text, integer) to authenticated;')
    expect(rpcSql).not.toContain('to anon, authenticated')
    expect(rpcSql.match(/returns table \(([\s\S]*?)\)\nlanguage/)?.[1]).not.toContain('user_id')
  })

  it('loads the club board through its RPC and drops rows with an unknown club id', async () => {
    const rpc = vi.fn(async () => ({
      data: [
        { rank: 1, club_id: 'flamengo', total_points: 120, players: 4, best_display_name: 'Rubro' },
        { rank: 2, club_id: 'not-a-club', total_points: 90, players: 3, best_display_name: 'Fantasma' },
        { rank: 3, club_id: 'palmeiras', total_points: '60', players: 1, best_display_name: 'Verde' },
      ],
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    const result = await fetchDailyChallengeClubRanking('week')

    expect(rpc).toHaveBeenCalledWith('daily_challenge_club_ranking', { period: 'week', limit_n: 20 })
    expect(result.ok).toBe(true)
    expect(result.rows.map((row) => row.club_id)).toEqual(['flamengo', 'palmeiras'])
    expect(result.rows[1].total_points).toBe(60)
    expect(dailyClubLabel('flamengo')).toBe('Flamengo')
    expect(dailyClubLabel('not-a-club')).toBeNull()
  })

  it('reports club board errors without rows', async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: 'boom' } }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await expect(fetchDailyChallengeClubRanking('month')).resolves.toEqual({ ok: false, rows: [], error: 'boom' })
  })

  it('parses the previous-month champion and names the month in each language', () => {
    const champion = parseDailyMonthChampion({
      month_start: '2026-08-01',
      display_name: 'Bia 38',
      user_key: 'b'.repeat(64),
      total_points: 1954,
    })

    expect(champion).toEqual({
      monthStart: '2026-08-01',
      display_name: 'Bia 38',
      userKey: 'b'.repeat(64),
      total_points: 1954,
    })
    expect(parseDailyMonthChampion({ month_start: '2026-08-15', display_name: 'X', total_points: 1 })).toBeNull()
    expect(parseDailyMonthChampion(null)).toBeNull()
    setLang('pt')
    expect(dailyChampionMonthName('2026-08-01')).toBe('agosto')
    setLang('es')
    expect(dailyChampionMonthName('2026-10-01')).toBe('octubre')
    setLang('en')
    expect(dailyChampionMonthName('2026-08-01')).toBe('August')
    setLang('pt')
  })

  it('reuses one period window and one per-player total for the player and club boards', () => {
    const migration = readFileSync(
      join(process.cwd(), 'supabase/migrations/0121_daily_club_ranking.sql'), 'utf8')

    expect(migration.match(/create or replace function public\.daily_challenge_period_window\(/g)).toHaveLength(1)
    expect(migration.match(/create or replace function public\.daily_challenge_ranked_totals\(/g)).toHaveLength(1)
    // The player board, the club board and the month champion all read the shared helpers.
    expect(migration.match(/from public\.daily_challenge_period_window\(/g)).toHaveLength(3)
    expect(migration.match(/lateral public\.daily_challenge_ranked_totals\(/g)).toHaveLength(3)
    expect(migration).toContain("public.daily_challenge_period_window('month', 1)")
    expect(migration).toContain("'America/Sao_Paulo'")
    expect(migration).toContain('grant execute on function public.daily_challenge_club_ranking(text, integer) to anon, authenticated;')
    expect(migration).toContain('grant execute on function public.daily_challenge_month_champion() to anon, authenticated;')
    expect(migration).toContain('revoke execute on function public.daily_challenge_ranked_totals(date, date) from public, anon, authenticated;')
    expect(migration).toContain("'month_champion', (select row from month_champion)")
    expect(migration).toContain("'club_top', (select rows from club_top)")
  })
})
