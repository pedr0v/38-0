-- The Passport reads only the rooms of the caller.
--
-- Why: multiplayer_passport_status ranked the results of every room of the season to score the
-- rooms of one player. To get them in room order, the plan walked the whole
-- multiplayer_results_room_id_user_id_key index: 253,919 results on 2026-11-20, 139,700 buffer
-- reads per call, whatever the player (275 ms for a player with the median number of rooms, 296 ms
-- for an account with no room, 508 ms for the player with the most rooms). In pg_stat_statements
-- from 2026-11-05 to 2026-11-20: 7,089 calls, 417 ms on average, never under 174 ms. The Ranking
-- screen, the Passport screen and the player card of the account drawer call it, and the cost
-- grows with every room ever played, not with the season.
--
-- This migration changes how the function finds the rows, not what it answers:
--   1. own_rooms lists the rooms of the caller in the season (the filters of the old read, plus
--      the caller), through multiplayer_results_user_season_eligible_idx (0151);
--   2. room_ranked_results reads each of those rooms by room_id, with the same filters and the same
--      rank() as before. A room where the caller has no counted result never reached own_scored,
--      so leaving it out changes no row.
-- The same three calls on production, read only, with this body: 7 ms, 5 ms and 226 ms (255, 209
-- and 3,895 buffer reads). What is left for the player with the most rooms is the score of each
-- of the 484 results.
--
-- Everything else is the body of 0210, so the hash of the scoring SQL changes
-- (tests/mp-scoring.test.ts) and no score does. supabase/tests/passport-own-rooms.sql applies 0210
-- again inside its transaction and compares the two answers player by player.
--
-- Multiplayer Phase 1 (PR #18) moves this read to multiplayer_season_family_standings. Its read
-- switch replaces this body.

-- Previous definition: 0210. Only own_rooms and the source of room_ranked_results change.
create or replace function public.multiplayer_passport_status()
returns table (
  family text,
  best_points bigint,
  second_points bigint,
  third_points bigint,
  contribution_points bigint,
  rooms_played bigint,
  titles bigint,
  normal_completed boolean,
  encyclopedia_completed boolean,
  stars_completed boolean,
  completed boolean,
  mastered boolean,
  season_key text,
  season_ends_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select auth.uid() as user_id,
      season_window.season_start,
      season_window.season_end,
      season_window.season_key,
      coalesce(now() >= public.engine_version_starts_at(8), false) as season7_open
    from public.multiplayer_current_season_window() season_window
  ), families(family) as (
    values
      ('worldcup'), ('worldcup2026'),
      ('brasileirao'), ('brasileirao2026'), ('brasileirao_knockout'), ('copadobrasil'),
      ('english'), ('bundesliga'), ('seriea'), ('ligue1'), ('ligamx'), ('argentina'), ('mls'),
      ('champions'), ('libertadores'), ('euro'), ('copaamerica'), ('clubworldcup'), ('sudamericana'), ('weekend')
  ), own_rooms as materialized (
    -- 0212: the rooms of the caller in the season, read by multiplayer_results_user_season_eligible_idx.
    -- The caller and the season are single values here, not a join with params: the planner takes
    -- params for a thousand rows and would rather read the whole table than look a thousand players up.
    select distinct results.room_id
    from public.multiplayer_results results
    where results.user_id = (select params.user_id from params)
      and coalesce(results.season_started_at, results.created_at) >= (select params.season_start from params)
      and coalesce(results.season_started_at, results.created_at) < (select params.season_end from params)
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ), room_ranked_results as (
    -- 0212: one read per room of the caller, by multiplayer_results_room_id_user_id_key. The rank
    -- still counts every result of the room.
    select ranked.*
    from own_rooms
    cross join lateral (
      select results.*,
        rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank,
        public.multiplayer_passport_family(results.competition) as family
      from public.multiplayer_results results
      where results.room_id = own_rooms.room_id
        and coalesce(results.season_started_at, results.created_at) >= (select params.season_start from params)
        and coalesce(results.season_started_at, results.created_at) < (select params.season_end from params)
        and results.server_verified is true
        and results.engine_version >= 2
        and results.human_count >= 4
    ) ranked
  ), own_scored as (
    select room_ranked_results.*,
      (public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      )) * coalesce(room_ranked_results.weekend_points_multiplier, 1::numeric) as raw_points
    from room_ranked_results cross join params
    where params.user_id is not null
      and room_ranked_results.user_id = params.user_id
  ), grouped_families as (
    select own_scored.family,
      array_agg(own_scored.raw_points order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as scores,
      array_agg(own_scored.stars order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as stars_flags,
      array_agg(own_scored.encyclopedia order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as encyclopedia_flags,
      count(*)::bigint as rooms_played,
      count(*) filter (where own_scored.final_rank = 1)::bigint as titles
    from own_scored
    group by own_scored.family
  ), totals as (
    select grouped_families.family,
      floor(coalesce(grouped_families.scores[1], 0::numeric))::bigint as best_points,
      floor(coalesce(grouped_families.scores[2], 0::numeric))::bigint as second_points,
      floor(coalesce(grouped_families.scores[3], 0::numeric))::bigint as third_points,
      floor(decay.contribution_points)::bigint as contribution_points,
      grouped_families.rooms_played,
      grouped_families.titles,
      decay.normal_completed,
      decay.encyclopedia_completed,
      decay.stars_completed
    from grouped_families
    cross join params
    cross join lateral public.multiplayer_family_portfolio(
      grouped_families.family,
      grouped_families.scores,
      grouped_families.stars_flags,
      grouped_families.encyclopedia_flags,
      params.season_start
    ) decay
  )
  select families.family,
    coalesce(totals.best_points, 0)::bigint,
    coalesce(totals.second_points, 0)::bigint,
    coalesce(totals.third_points, 0)::bigint,
    coalesce(totals.contribution_points, 0)::bigint,
    coalesce(totals.rooms_played, 0)::bigint,
    coalesce(totals.titles, 0)::bigint,
    coalesce(totals.normal_completed, false),
    coalesce(totals.encyclopedia_completed, false),
    coalesce(totals.stars_completed, false),
    coalesce(totals.rooms_played, 0) >= 1,
    coalesce(totals.normal_completed, false)
      and coalesce(totals.encyclopedia_completed, false)
      and coalesce(totals.stars_completed, false),
    params.season_key,
    params.season_end
  from families cross join params
  left join totals using (family)
  where params.user_id is not null
    and (params.season7_open or families.family not in ('sudamericana', 'bundesliga', 'seriea', 'ligue1', 'mls', 'ligamx', 'argentina'))
  order by case families.family
    when 'worldcup' then 1
    when 'worldcup2026' then 2
    when 'brasileirao' then 3
    when 'brasileirao2026' then 4
    when 'brasileirao_knockout' then 5
    when 'copadobrasil' then 6
    when 'english' then 7
    when 'bundesliga' then 8
    when 'seriea' then 9
    when 'ligue1' then 10
    when 'ligamx' then 11
    when 'argentina' then 12
    when 'mls' then 13
    when 'champions' then 14
    when 'libertadores' then 15
    when 'euro' then 16
    when 'copaamerica' then 17
    when 'clubworldcup' then 18
    when 'sudamericana' then 19
    when 'weekend' then 20
    end;
$$;
revoke execute on function public.multiplayer_passport_status() from public, anon;
grant execute on function public.multiplayer_passport_status() to authenticated;
