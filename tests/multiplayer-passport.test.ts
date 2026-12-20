import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { openSeason7 } from './season7'
import {
  MULTIPLAYER_DAILY_COMPETITIONS,
  MULTIPLAYER_DAILY_ATTEMPT_LIMIT,
  multiplayerCompetitionFamily,
  multiplayerDailyChallengeForDate,
  multiplayerDailyDate,
} from '../src/multiplayerDaily'

import * as serverDaily from '../supabase/functions/_shared/multiplayerDaily'
import { passportSeasonCompetitionCount } from '../src/multiplayerPassport'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

// The season 7 competitions are open in this file (tests/season7.ts).
beforeEach(openSeason7)

describe('multiplayer season, Arena, and medal contracts', () => {
  it.each([
    ['2026-08-06', 10], ['2026-08-22', 10], ['2026-09-06', 12],
    ['2026-09-27', 13], ['2026-10-18', 13], ['2026-11-09', 13], ['2026-11-30', 20], ['2026-12-21', 20], ['', 20], [undefined, 20],
  ])('uses the competition count for season %s', (key, count) => {
    expect(passportSeasonCompetitionCount(key)).toBe(count)
  })
  it('shares the client and server family mapping without changing the daily schedule', () => {
    expect(MULTIPLAYER_DAILY_COMPETITIONS).toBe(serverDaily.MULTIPLAYER_DAILY_COMPETITIONS)
    expect(multiplayerCompetitionFamily).toBe(serverDaily.multiplayerCompetitionFamily)
    expect(multiplayerCompetitionFamily('copaamerica')).toBe('copaamerica')
    expect(multiplayerCompetitionFamily('clubworldcup')).toBe('clubworldcup')
    expect(MULTIPLAYER_DAILY_COMPETITIONS).not.toContain('copaamerica')
    expect(MULTIPLAYER_DAILY_COMPETITIONS).not.toContain('clubworldcup')
  })

  it('adds Passport families 11 and 12 and requires all 12 for completion', () => {
    const sql = read('supabase/migrations/0107_seasons_21_days_and_new_competitions.sql')
    const families = sql.match(/families\(family\) as \(\s*values([\s\S]*?)\), room_ranked_results/)
    expect(families).not.toBeNull()
    const keys = [...families![1].matchAll(/\('([^']+)'\)/g)].map((match) => match[1])
    expect(new Set(keys).size).toBe(12)
    expect(keys).toContain('copaamerica')
    expect(keys).toContain('clubworldcup')
    expect(sql).toContain("when 'copaamerica' then 11")
    expect(sql).toContain("when 'clubworldcup' then 12")
    expect(sql).toContain('count(*) filter (where mastered) = 12 as passport_complete')
  })

  it('keeps the ten-family completion rule for S1 and S2 recomputation', () => {
    const sql = read('supabase/migrations/0108_passport_stamp_totals.sql')

    expect(sql).toContain("when $1 < '2026-09-06T03:00:00Z'::timestamptz then 10::bigint")
    expect(sql).toContain('else 12::bigint')
    expect(sql).toContain('count(*) filter (where mastered) = params.required_families as passport_complete')
    expect(sql).toContain('from public.multiplayer_results results cross join params')
    expect(sql).toContain('results.competition as family')
    expect(sql).toContain('revoke execute on function public.multiplayer_passport_status() from public, anon')
    expect(sql).toContain('grant execute on function public.multiplayer_passport_status() to authenticated')
  })

  it('moves the Passport rollover to Sao Paulo midnight', () => {
    const sql = read('supabase/migrations/0093_midnight_multiplayer_seasons.sql')

    expect(sql).toContain("'2026-08-06T18:29:39Z'::timestamptz as legacy_start")
    expect(sql).toContain("'2026-08-22T03:00:00Z'::timestamptz as midnight_anchor")
    expect(sql).toContain('when now() < anchors.midnight_anchor then anchors.legacy_start')
    expect(sql).toContain("else season_window.season_start + interval '15 days'")
    expect(sql).toContain("at time zone 'America/Sao_Paulo'")
  })

  it('pins rooms to their starting season and settles distinct rewards into an archive', () => {
    const sql = read('supabase/migrations/0094_multiplayer_season_rewards.sql')
    const timeoutSql = read('supabase/migrations/0095_multiplayer_season_ranking_timeout.sql')
    const server = read('supabase/functions/multiplayer-room/index.ts')
    const resultRows = read('supabase/functions/_shared/multiplayerResultRows.ts')
    const ranking = read('src/screens/Ranking.tsx')
    const medals = read('src/multiplayerMedals.ts')
    const css = read('src/index.css')

    expect(sql).toContain('add column if not exists season_started_at timestamptz')
    expect(sql).toContain('coalesce(results.season_started_at, results.created_at) >= params.season_start')
    expect(sql).toContain('create table if not exists public.multiplayer_season_ranking_snapshots')
    expect(sql).toContain('create or replace function public.multiplayer_previous_season_ranking(')
    expect(sql).toContain("settlement_cutoff timestamptz := now() - interval '1 hour'")
    expect(sql).toContain('create or replace function public.multiplayer_has_unsettled_rooms(')
    expect(sql).toContain("rooms.status in ('drafting', 'ready', 'live')")
    expect(sql).toContain('coalesce(results.season_started_at, results.created_at) >= (')
    expect(sql).toContain("'passport_s' || current_number::text")
    expect(sql).toContain("when snapshots.rank = 1 then 'champion'")
    expect(sql).toContain("when snapshots.rank = 2 then 'runner_up'")
    expect(sql).toContain("when snapshots.rank = 3 then 'third_place'")
    expect(sql).toContain("'award-multiplayer-season-rewards'")
    expect(sql).toContain("'award-multiplayer-daily-arena-champions',\n  '10 * * * *'")
    expect(sql).toContain("when $1 < date '2026-08-22' then 1")
    expect(timeoutSql).toContain("set statement_timeout = '15s'")
    expect(timeoutSql).toContain('from public.multiplayer_season_ranking_rows() ranking')
    expect(timeoutSql).toContain("alter function public.award_multiplayer_season_rewards()\n  set statement_timeout = '0'")
    expect(resultRows).toContain('season_started_at: seasonStartedAt')
    expect(server).toContain("admin.rpc('multiplayer_ranking_totals_for_users_at'")
    expect(server).toContain('awardClosedMultiplayerSeasons(admin)')
    expect(ranking).toContain('setSeasonRolloverVersion((version) => version + 1)')
    expect(ranking).toContain('fetchMultiplayerSeasonWindow()')
    expect(ranking).toContain("fetchMultiplayerPreviousSeasonRanking")
    expect(medals).toContain('MULTIPLAYER_PASSPORT_SEASON_MEDAL_RE')
    expect(css).toContain('@keyframes passport-aurora-flow')
    expect(css).not.toContain('passport-sphere-glow')
    expect(css).not.toContain('passport-midnight-aurora')
    expect(css).toContain('.is-passport-champion-frame')
  })

  it('backfills Arena podiums and normalizes the expanded Season reward tiers', () => {
    const sql = read('supabase/migrations/0096_multiplayer_reward_tiers.sql')
    const medals = read('src/multiplayerMedals.ts')

    expect(sql).toContain("when $2 = 4 then 'fourth_place'")
    expect(sql).toContain("when $2 = 5 then 'fifth_place'")
    expect(sql).toContain("when $2 <= 25 then 'top_25'")
    expect(sql).toContain("when $2 <= 50 then 'top_50'")
    expect(sql).toContain("generate_series(1, 3) placement(final_rank)")
    expect(sql).toContain('where ranked.daily_rank <= 3')
    expect(sql).toContain('select public.award_multiplayer_daily_arena_champions();')
    expect(medals).toContain('MULTIPLAYER_ARENA_PLACEMENT_MEDAL_RE')
    expect(medals).toContain("| 'top_25'")
    expect(medals).toContain("| 'top_50'")
  })

  it('allows three Arena attempts for free players and five for members', () => {
    expect(serverDaily.multiplayerDailyAttemptLimit(false)).toBe(3)
    expect(serverDaily.multiplayerDailyAttemptLimit(true)).toBe(5)
    expect(multiplayerDailyChallengeForDate('2026-09-28').attemptLimit).toBe(3)
    const sql = read('supabase/migrations/0131_multiplayer_daily_attempt_limits.sql')
    expect(sql).toContain('case when p_attempt_limit = 5 then 5 else 3 end')
    expect(sql).toContain('check (attempt_number between 1 and 5)')
    expect(sql).not.toContain('daily_attempt between 1 and 3')
  })

  it('keeps the daily schedule deterministic across all eight internal competitions', () => {
    const dates = Array.from({ length: 8 }, (_, offset) => `2026-08-${String(6 + offset).padStart(2, '0')}`)
    const challenges = dates.map(multiplayerDailyChallengeForDate)

    expect(new Set(challenges.map((challenge) => challenge.competition))).toHaveLength(8)
    expect(challenges.every((challenge) => challenge.minimumHumans === 4)).toBe(true)
    expect(challenges.every((challenge) => challenge.attemptLimit === MULTIPLAYER_DAILY_ATTEMPT_LIMIT)).toBe(true)
    expect(multiplayerDailyChallengeForDate(dates[3])).toEqual(challenges[3])
    expect(multiplayerDailyDate(Date.parse('2026-08-07T02:59:59Z'))).toBe('2026-08-06')
    expect(multiplayerDailyDate(Date.parse('2026-08-07T03:00:00Z'))).toBe('2026-08-07')
  })

  it('keeps scoring in SQL and exposes only typed season, Passport, and Arena RPCs', () => {
    const sql = read('supabase/migrations/0080_multiplayer_passport_daily.sql')
    const client = read('src/overallRanking.ts')

    expect(sql).toContain('create or replace function public.multiplayer_v4_result_score')
    expect(sql).toContain('create or replace function public.multiplayer_season_ranking')
    expect(sql).toContain('create or replace function public.multiplayer_passport_status')
    expect(sql).toContain('create or replace function public.multiplayer_daily_ranking')
    expect(sql).toContain('create or replace function public.multiplayer_daily_status')
    expect(sql).toContain("('brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil')")
    expect(sql).toContain('add column if not exists stars boolean not null default false')
    expect(sql).toContain('add column if not exists encyclopedia boolean not null default false')
    expect(sql).toContain('family_activity.rooms_played >= 3')
    expect(sql).toContain('family_activity.normal_completed')
    expect(sql).toContain('family_activity.encyclopedia_completed')
    expect(sql).toContain('family_activity.stars_completed')
    expect(client).not.toContain('multiplayer_v4_result_score')
  })

  it('freezes the pre-Passport leaderboard at the season cutover', () => {
    const sql = read('supabase/migrations/0082_multiplayer_classic_ranking.sql')
    const client = read('src/screens/Ranking.tsx')

    expect(sql).toContain("results.created_at < '2026-08-06T18:29:39Z'::timestamptz")
    expect(sql).toContain("launch_cutover constant text := '2026-08-06T18:29:39Z'")
    expect(sql).toContain("'public.multiplayer_season_ranking(integer,uuid,integer)'")
    expect(sql).toContain("'public.multiplayer_passport_status()'")
    expect(sql).toContain('create or replace function public.multiplayer_classic_ranking')
    expect(sql).toContain('multiplayer_classic_ranking_snapshot')
    expect(sql).toContain("results.created_at >= '2026-07-31T23:00:00Z'::timestamptz")
    expect(sql).toContain('partition by eligible.user_id, eligible.scoring_week')
    expect(sql).toContain('least(sum(legacy_scoped.points)::bigint, 50::bigint)')
    expect(sql).toContain('power(0.5::numeric, floor((tiered.weekly_slot - 1)::numeric / 10::numeric))')
    expect(client).toContain("'Era Clássica', 'Classic Era', 'Era Clásica'")
    expect(client).toContain("['goals', 'assists', 'points', 'competition']")
  })

  it('shows the séries in place of the old point divisions on every screen', () => {
    const status = read('src/components/MultiplayerSeriesStatus.tsx')
    const series = read('src/multiplayerSeries.ts')
    const screens = ['src/screens/Ranking.tsx', 'src/screens/Passport.tsx', 'src/screens/Multiplayer.tsx', 'src/components/RankingSide.tsx']

    expect(series).toContain("L('🏆 Título', '🏆 Title', '🏆 Título')")
    expect(series).toContain("L('▲ Acesso', '▲ Promotion', '▲ Ascenso')")
    expect(series).toContain("L('▼ Descenso', '▼ Relegation', '▼ Descenso')")
    expect(status).toContain('export function MultiplayerSeriesChip')
    expect(status).toContain('export function MultiplayerSeriesStatus')
    // The Bronze-to-Diamante ladder is gone. Every screen reads the série from the shared component.
    for (const path of screens) {
      expect(read(path)).not.toMatch(/multiplayerDivision|MultiplayerDivision|Diamante/)
      expect(read(path)).toMatch(/MultiplayerSeries(Status|Chip)/)
    }
  })

  it('keeps free medal frames plain and gives members an animated border treatment', () => {
    const css = read('src/index.css')
    const freeSeatFrame = css.slice(
      css.indexOf('.player-seat.has-equipped-medal-frame {'),
      css.indexOf('.player-seat.has-equipped-medal-frame.is-me'),
    )
    const tunedSeatFrame = css.slice(
      css.indexOf('.player-seat.has-equipped-medal-frame.is-member-tuned {'),
      css.indexOf('.player-seat-frame-icon'),
    )

    expect(freeSeatFrame).toContain('--frame-paint: linear-gradient(var(--medal-accent), var(--medal-accent))')
    expect(freeSeatFrame).toContain('box-shadow: none')
    expect(freeSeatFrame).not.toContain('animation:')
    expect(tunedSeatFrame).toContain('--frame-paint: linear-gradient(115deg')
    expect(tunedSeatFrame).toContain('animation: multiplayer-medal-tuned 7s ease-in-out infinite')
    expect(css).toContain('@keyframes multiplayer-medal-tuned')

    const freePassportFrame = css.slice(
      css.indexOf('.multiplayer-medal.is-passport-season-frame,'),
      css.indexOf('.multiplayer-medal.is-passport-champion-frame,'),
    )
    expect(freePassportFrame).toContain('conic-gradient(from 210deg')
    expect(freePassportFrame).toContain('border-radius: 16px')
    expect(freePassportFrame).toContain('0 0 16px var(--medal-soft)')
    expect(freePassportFrame).not.toContain('animation:')
    const seasonThreeFrame = css.slice(
      css.indexOf('.multiplayer-medal.is-passport-season-frame.is-passport-season-3-frame,'),
      css.indexOf('.multiplayer-medal.is-passport-champion-frame,'),
    )
    expect(seasonThreeFrame).toContain('repeating-linear-gradient(135deg')
    expect(seasonThreeFrame).toContain('border-radius: 0')
    expect(seasonThreeFrame).toContain('clip-path: polygon(')
    const seasonThreeArenaFrame = css.slice(
      css.indexOf('.multiplayer-medal.is-arena-season-frame.is-arena-season-3-frame,'),
      css.indexOf('.multiplayer-medal.is-arena-season-frame .multiplayer-medal-icon,'),
    )
    expect(seasonThreeArenaFrame).toContain('repeating-linear-gradient(45deg')
    expect(seasonThreeArenaFrame).toContain('border-radius: 0')
    expect(seasonThreeArenaFrame).toContain('clip-path: polygon(')
    expect(css).toContain('animation: var(--season-motion-keyframes, passport-aurora-flow) var(--season-frame-duration, 6s) var(--season-frame-easing, ease-in-out) infinite')
    expect(css).not.toContain('.player-seat.is-passport-season-frame.confirmed {')

    const memberOption = css.slice(
      css.indexOf('.multiplayer-medal.is-member-frame-option {'),
      css.indexOf('.player-actions-profile-frame.is-member-frame.is-member-tuned'),
    )
    expect(memberOption).not.toMatch(/\.is-member-frame-option \{[^}]*animation:/s)
    expect(memberOption).toContain('.multiplayer-medal.is-member-frame-option.is-member-tuned')
    expect(memberOption).toContain('animation: member-shine 7s ease-in-out infinite')
  })

  it('draws every framed seat through one contract, so a confirmed seat keeps its frame', () => {
    const css = read('src/index.css')
    const contract = css.slice(
      css.indexOf('.player-seat.has-equipped-frame:not(.is-patron-frame) {'),
      css.indexOf('.player-seat.has-equipped-frame.confirmed {'),
    )
    // One rule composes the fill and the frame paint. The frame keyframes move exactly two
    // background layers, so the contract keeps two.
    expect(contract).toContain('background-image: linear-gradient(var(--seat-fill), var(--seat-fill)), var(--frame-paint)')
    expect(contract).toContain('background-origin: padding-box, border-box')
    expect(css).toContain('.player-seat.has-equipped-frame.confirmed { --seat-fill: var(--seat-frost); }')
    expect(css).toContain('--seat-frost: color-mix(in srgb, var(--paper) 82%, transparent)')

    // No confirmed state repaints a frame: a confirmed seat rule may set the fill, the glow or
    // the motion, never the border or the background.
    const confirmedSeatRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, selector]) => selector.split(',').some((part) => part.includes('.player-seat') && part.includes('.confirmed') && part.includes('frame')))
    expect(confirmedSeatRules.length).toBeGreaterThan(0)
    for (const [, selector, body] of confirmedSeatRules) {
      expect(body, selector.trim()).not.toMatch(/(^|[;\s])(background|background-image|border|border-color|--frame-paint)\s*:/)
    }

    // A neutral wash covers the Patrono scene without replacing its animation.
    const patronConfirmed = css.slice(css.indexOf('.player-seat.is-member.is-patron-frame {'))
    expect(patronConfirmed.slice(0, patronConfirmed.indexOf('}'))).toContain('inset 0 0 0 999px var(--seat-confirmed-wash)')
    const pulse = css.slice(css.indexOf('@keyframes patron-ready-pulse'))
    expect(pulse.slice(0, pulse.indexOf('\n}\n')).match(/inset 0 0 0 999px var\(--seat-confirmed-wash\)/g)).toHaveLength(2)
  })

  it('gives every medal frame its own tuned palette, led by a gold champion frame', () => {
    const css = read('src/index.css')
    const frameClasses = [
      'is-champion-frame',
      'is-runner-up-frame',
      'is-third-place-frame',
      'is-fourth-place-frame',
      'is-fifth-place-frame',
      'is-top-10-frame',
      'is-top-100-frame',
      'is-participant-frame',
    ]
    const palettes = frameClasses.map((frameClass) => {
      const start = css.indexOf(`.multiplayer-medal.${frameClass},`)
      const block = css.slice(start, css.indexOf('}', start))
      expect(start).toBeGreaterThan(-1)
      expect(block).toContain('--medal-accent:')
      expect(block).toContain('--medal-mid:')
      expect(block).toContain('--medal-highlight:')
      return block.match(/--medal-(?:accent|mid|highlight): [^;]+;/g)?.join('|')
    })

    expect(new Set(palettes)).toHaveLength(frameClasses.length)
    expect(palettes[0]).toContain('#f0b313')
    expect(palettes[0]).toContain('#fff1a8')
    expect(palettes[3]).toContain('#192a56')
    expect(palettes[3]).toContain('#d7e6ff')
    expect(palettes[6]).toContain('#08758a')
    expect(palettes[6]).not.toContain('#d7e6ff')
    expect(css).toContain('.multiplayer-medal.is-fourth-place-frame .multiplayer-medal-icon')
    expect(css).toContain('var(--medal-accent), var(--medal-mid), var(--medal-highlight), var(--medal-mid), var(--medal-accent)')
  })

  it('records Normal, Encyclopedia, and Stars variety without leaking scoring math into the client', () => {
    const sql = read('supabase/migrations/0080_multiplayer_passport_daily.sql')
    const resultRows = read('supabase/functions/_shared/multiplayerResultRows.ts')
    // The Passport left the Ranking for its own screen. The copy of the three styles went with it.
    const ranking = read('src/screens/Passport.tsx')

    expect(sql).toContain('bool_or(scored.stars is false and scored.encyclopedia is false) as normal_completed')
    expect(sql).toContain('bool_or(scored.encyclopedia is true) as encyclopedia_completed')
    expect(sql).toContain('bool_or(scored.stars is true) as stars_completed')
    expect(resultRows).toContain('stars: resultSettings.stars === true')
    expect(resultRows).toContain('encyclopedia: resultSettings.encyclopedia === true')
    expect(ranking).toContain("'Cada competição tem seu próprio passaporte. Jogue Normal, Enciclopédia e Estrelas para ganhar os três carimbos.'")
    expect(ranking).not.toContain('0.40')
  })

  it('scores every result with geometric decay and optimizes combined rooms into one category', () => {
    const sql = read('supabase/migrations/0084_multiplayer_decay_and_personal_scores.sql')
    const server = read('supabase/functions/multiplayer-room/index.ts')

    expect(sql).toContain('results.competition as family')
    expect(sql).toContain("('worldcup'), ('worldcup2026')")
    expect(sql).toContain("('brasileirao'), ('brasileirao2026'), ('brasileirao_knockout'), ('copadobrasil')")
    expect(sql).toContain('create or replace function public.multiplayer_decay_portfolio')
    expect(sql).toContain('power(0.75::numeric, normal_count::numeric)')
    expect(sql).toContain('power(0.75::numeric, encyclopedia_count::numeric)')
    expect(sql).toContain('power(0.75::numeric, stars_count::numeric)')
    expect(sql).toContain('best_totals numeric[] := array[0::numeric]')
    expect(sql).toContain("when p_stars is true and p_encyclopedia is true then 'combined'")
    expect(sql).toContain('current_total > best_mode_total')
    expect(sql).toContain('floor(decay.contribution_points)::bigint')
    expect(sql).toContain('count(*) filter (where mastered) = 10')
    expect(sql).not.toContain('category_slot <= 3')
    expect(sql).not.toContain('raw_points * 0.40')
    expect(sql).not.toContain('raw_points * 0.20')
    expect(server).toContain("body.encyclopedia === true ? { encyclopedia: true } : {}")
    expect(server).not.toContain('body.stars !== true ? { encyclopedia: true }')
  })

  it('calculates the whole-room rank before filtering personal Arena and Passport rows', () => {
    const sql = read('supabase/migrations/0084_multiplayer_decay_and_personal_scores.sql')
    const passportStart = sql.indexOf('create or replace function public.multiplayer_passport_status()')
    const dailyStart = sql.indexOf('create or replace function public.multiplayer_daily_status(challenge_key text)')
    const passportSql = sql.slice(passportStart, dailyStart)
    const dailySql = sql.slice(dailyStart)

    expect(passportSql.indexOf('rank() over (partition by results.room_id')).toBeLessThan(
      passportSql.indexOf('room_ranked_results.user_id = params.user_id'),
    )
    expect(dailySql.indexOf('rank() over (partition by results.room_id')).toBeLessThan(
      dailySql.indexOf('room_ranked_results.user_id = me.user_id'),
    )
    expect(dailySql).toContain('join public.multiplayer_daily_attempts reserved_attempt')
    expect(dailySql).toContain('reserved_attempt.attempt_number = room_ranked_results.daily_attempt')
  })

  it('reads only the pages of the caller in the latest Passport status', () => {
    // Every new competition re-creates multiplayer_passport_status from "the latest definition".
    // Since the read switch (0243) that is one family standing per page of the caller and season.
    const marker = 'create or replace function public.multiplayer_passport_status('
    const latest = readdirSync(join(process.cwd(), 'supabase/migrations')).filter((name) => name.endsWith('.sql')).sort()
      .map((name) => read(`supabase/migrations/${name}`)).filter((sql) => sql.includes(marker)).at(-1)!
    const definition = latest.slice(latest.lastIndexOf(marker))
    const body = definition.slice(definition.indexOf('$$') + 2, definition.indexOf('$$;'))
    expect(body).toContain('from public.multiplayer_season_family_standings standings')
    expect(body).toContain('where standings.user_id = (select params.user_id from params)')
    expect(body).toContain('and standings.season_key = (select params.season_key from params)::date')
    expect(body).not.toContain('public.multiplayer_results')
  })

  it('reads only the rooms of the caller in the Passport status of the rollback, with the whole room still ranked', () => {
    // The body the read switch replaced, which its rollback (supabase/rollback/legacy_ranking_reads.sql)
    // puts back. A copy of a body from before 0212 walks every result ever stored on each call
    // (139,700 page reads per call in production on 2026-11-20); supabase/tests/passport-own-rooms.sql
    // measures it.
    const rollback = read('supabase/rollback/legacy_ranking_reads.sql')
    const start = rollback.indexOf('CREATE OR REPLACE FUNCTION public.multiplayer_passport_status(')
    const from = rollback.indexOf('AS $function$', start) + 'AS $function$'.length
    const body = rollback.slice(from, rollback.indexOf('$function$;', from))
    const ownRooms = body.slice(body.indexOf('own_rooms as materialized ('), body.indexOf('room_ranked_results as ('))
    const ranked = body.slice(body.indexOf('room_ranked_results as ('), body.indexOf('own_scored as ('))

    // The rooms of the caller: one player and the season as single values, never a join.
    expect(ownRooms).toContain('where results.user_id = (select params.user_id from params)')
    expect(ownRooms).not.toContain('cross join')
    // Each of those rooms is read by its id, and the rank is taken inside the room, before the
    // rows of the caller are picked.
    expect(ranked).toContain('from own_rooms')
    expect(ranked).toContain('where results.room_id = own_rooms.room_id')
    expect(ranked).toContain('rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank')
    expect(ranked).not.toContain('results.user_id')
    expect(body.indexOf('rank() over (partition by results.room_id')).toBeLessThan(
      body.indexOf('room_ranked_results.user_id = params.user_id'),
    )
    // Nothing else of the function reads the results table.
    expect(body.split('public.multiplayer_results').length - 1).toBe(2)
    // Both reads keep the four filters of a counted result.
    for (const part of [ownRooms, ranked]) {
      expect(part).toContain('coalesce(results.season_started_at, results.created_at) >= (select params.season_start from params)')
      expect(part).toContain('coalesce(results.season_started_at, results.created_at) < (select params.season_end from params)')
      expect(part).toContain('results.server_verified is true')
      expect(part).toContain('results.engine_version >= 2')
      expect(part).toContain('results.human_count >= 4')
    }
  })

  it('reserves Arena attempts at kickoff and ranks only rows with a reserved attempt', () => {
    const sql = read('supabase/migrations/0080_multiplayer_passport_daily.sql')
    const fortnightSql = read('supabase/migrations/0083_multiplayer_frames_fortnight.sql')
    const server = read('supabase/functions/multiplayer-room/index.ts')

    expect(sql).toContain('unique (challenge_key, user_id, attempt_number)')
    expect(sql).toContain('room_id uuid not null,')
    expect(sql).not.toContain('room_id uuid not null references public.multiplayer_rooms(id) on delete cascade')
    expect(sql).toContain('if v_next > 2 then return null; end if;')
    expect(sql).toContain('results.daily_attempt between 1 and 2')
    expect(server).toContain('await reserveDailyAttempts(admin, room, claimedPlayers)')
    expect(server.indexOf(".rpc('complete_multiplayer_draft_initialization'")).toBeLessThan(
      server.indexOf('await reserveDailyAttempts(admin, room, claimedPlayers)'),
    )
    const enterDailyBlock = server.slice(
      server.indexOf('async function enterDailyRoom'),
      server.indexOf('async function reserveDailyAttempts'),
    )
    expect(enterDailyBlock).not.toContain(".rpc('reserve_multiplayer_daily_attempt'")
    expect(server).toContain("if ((count ?? 0) >= multiplayerDailyAttemptLimit(isMember)) throw new Error('daily-attempts-used')")
    expect(server).toContain('p_attempt_limit: multiplayerDailyAttemptLimit(player.is_member === true)')
    expect(fortnightSql).toContain('results.daily_attempt between 1 and 3')
    expect(fortnightSql).toContain('and daily_attempt between 1 and 3')
    expect(fortnightSql).toContain('validate constraint multiplayer_results_daily_attempt_check')
    expect(fortnightSql).toContain('), season_window as (')
    expect(fortnightSql).not.toContain('), window as (')
  })

  it('keeps the migration scans online and bridges the immediately previous engine build', () => {
    const competitionsSql = read('supabase/migrations/0077_multiplayer_brazilian_cups.sql')
    const passportSql = read('supabase/migrations/0080_multiplayer_passport_daily.sql')
    const client = read('src/multiplayerClient.ts')
    const server = read('supabase/functions/multiplayer-room/index.ts')

    for (const constraint of [
      'multiplayer_rooms_competition_check_v2',
      'multiplayer_rooms_check_v2',
      'multiplayer_results_competition_check_v2',
    ]) {
      expect(competitionsSql).toContain(`validate constraint ${constraint}`)
    }
    expect(competitionsSql.match(/\) not valid;/g)?.length).toBeGreaterThanOrEqual(3)
    expect(passportSql).toContain(') not valid;')
    expect(passportSql).toContain('validate constraint multiplayer_results_daily_attempt_check')

    expect(client).toContain('engineFingerprint: ENGINE_FINGERPRINT')
    expect(server).toContain('function rolloutResponseFingerprint')
    expect(server).toContain('if (!clientFingerprint) return MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS[0]')
  })

  it('awards one exclusive first-era tier and lets only the owner equip an owned frame', () => {
    const sql = read('supabase/migrations/0081_multiplayer_medals.sql')
    const repairSql = read('supabase/migrations/0083_multiplayer_frames_fortnight.sql')

    for (const key of ['v3_champion', 'v3_runner_up', 'v3_third_place', 'v3_top_10', 'v3_top_100', 'v3_participant']) {
      expect(sql).toContain(`'${key}'`)
    }
    for (const key of ['v3_fourth_place', 'v3_fifth_place']) {
      expect(repairSql).toContain(`'${key}'`)
    }
    expect(repairSql).toContain('partition by awards.user_id')
    expect(repairSql).toContain('from public.multiplayer_classic_ranking_snapshot snapshot')
    expect(sql).toContain("else 'v3_participant'")
    expect(sql).toContain('where id = p_award_id and user_id = auth.uid()')
    expect(sql).toContain('where auth.uid() is not null')
    expect(sql).toContain('and awards.user_id = auth.uid()')
    expect(sql).toContain("results.created_at >= '2026-08-01T03:00:00Z'::timestamptz")
  })

  it('crowns each closed Arena champion automatically at Sao Paulo midnight', () => {
    const sql = read('supabase/migrations/0085_multiplayer_daily_arena_medals.sql')
    const server = read('supabase/functions/multiplayer-room/index.ts')
    const css = read('src/index.css')

    expect(sql).toContain('create extension if not exists pg_cron with schema extensions')
    expect(sql).toContain("latest_closed_date date := (now() at time zone 'America/Sao_Paulo')::date - 1")
    expect(sql).not.toContain("interval '6 hours'")
    expect(sql).toContain("'award-multiplayer-daily-arena-champions'")
    expect(sql).toContain("'0 3 * * *'")
    expect(sql).toContain('multiplayer_daily_arena_one_champion_idx')
    expect(sql).toContain("partition by daily_best.daily_challenge_key")
    expect(sql).toContain('order by floor(daily_best.raw_points) desc')
    expect(sql).toContain("closed_arenas.challenge_date::timestamp at time zone 'America/Sao_Paulo'")
    expect(sql).toContain("(closed_arenas.challenge_date + 1)::timestamp at time zone 'America/Sao_Paulo'")
    expect(sql).toContain("'arena_champion_s' || ranked.season_number::text || '_a' || ranked.arena_number::text")
    expect(sql).toContain("(ranked.challenge_date + 1)::timestamp at time zone 'America/Sao_Paulo'")
    expect(sql.indexOf('rank() over (')).toBeLessThan(
      sql.indexOf('join public.multiplayer_daily_attempts reserved_attempt'),
    )

    const helperStart = server.indexOf('async function awardClosedDailyArenaChampions')
    const profileStart = server.indexOf('async function multiplayerPlayerProfile')
    const profileAward = server.indexOf('awardClosedDailyArenaChampions(admin)', profileStart)
    const profileRead = server.indexOf("admin.rpc('multiplayer_room_player_medals'", profileStart)
    const enterStart = server.indexOf('async function enterDailyRoom')
    const enterAward = server.indexOf('await awardClosedDailyArenaChampions(admin)', enterStart)
    expect(helperStart).toBeGreaterThan(-1)
    expect(profileAward).toBeGreaterThan(profileStart)
    expect(profileAward).toBeLessThan(profileRead)
    expect(enterAward).toBeGreaterThan(enterStart)
    expect(server).toContain("console.error('multiplayer-daily-arena-award-failed', error)")

    for (let palette = 1; palette <= 4; palette++) {
      expect(css).toContain(`.multiplayer-medal.is-arena-champion-frame.is-arena-palette-${palette}-frame`)
    }
    expect(css).toContain('.player-seat.is-arena-placement-frame .player-seat-frame-icon')
  })

  it('allows rate-limited spectator medal reads while validating any supplied room session', () => {
    const server = read('supabase/functions/multiplayer-room/index.ts')
    const roomSession = read('supabase/functions/_shared/multiplayerRoomSession.ts')
    const profileStart = server.indexOf('async function multiplayerPlayerProfile')
    const optionalSessionCheck = server.indexOf('if (playerId && playerToken && !user)', profileStart)
    const sessionCheck = server.indexOf('const session = await loadAdminRoomSession(admin, code, {', profileStart)
    const medalsRead = server.indexOf("admin.rpc('multiplayer_room_player_medals'", profileStart)
    const spectatorDispatch = server.indexOf("if (action === 'player_profile' && !text(body.playerId) && !text(body.playerToken))")
    const spectatorLimit = server.indexOf('if (!await spectatorRequestAllowed(req))', spectatorDispatch)
    const authGate = server.indexOf('const actor = await requireUser(req)')

    expect(profileStart).toBeGreaterThan(-1)
    expect(optionalSessionCheck).toBeGreaterThan(profileStart)
    expect(sessionCheck).toBeGreaterThan(optionalSessionCheck)
    expect(medalsRead).toBeGreaterThan(sessionCheck)
    expect(roomSession).toContain("String(candidate.guest_token_hash ?? '') === guestTokenHash")
    expect(roomSession).toContain("throw new Error('session-owner-mismatch')")
    expect(spectatorDispatch).toBeGreaterThan(-1)
    expect(spectatorLimit).toBeGreaterThan(spectatorDispatch)
    expect(spectatorDispatch).toBeLessThan(authGate)
  })

  it('wires the unified profile and both lobby CTAs into SPA navigation', () => {
    const app = `${read('src/App.tsx')}\n${read('src/appUrls.ts')}`

    expect(app).toContain("if (path === '/medals') return 'medals'")
    expect(app).toContain("case 'medals': url.pathname = '/medals'")
    expect(app).toContain("onRanking={() => openRanking('multiplayer')}")
    expect(app).toContain("onMedals={() => navigateToScreen('medals')}")
    expect(app).toContain("screen === 'medals' && <MultiplayerProfile")
  })
})
