-- "My leagues" and the league table read the season ranking from the profile season cache.
--
-- Why: _multiplayer_league_member_ranks (0117), the ranker of multiplayer_my_leagues and
-- multiplayer_league_standings, recomputed the ranking of the whole season on every call to rank
-- the members of the caller's leagues: 3.1 s in production on 2026-11-20 (799 ranked players), for
-- ten or so members. In pg_stat_statements from 2026-11-05 to 2026-11-20, multiplayer_my_leagues
-- is the fifth statement by total time: 5,146 calls, 1,164 ms on average, 14.8 s at most, and it
-- hit the 15 s statement timeout 166 times from 2026-11-01 to 2026-11-09. The multiplayer Ranking
-- screen calls it for every signed-in player who opens it. Members of no league pay nothing, which
-- is why the median call takes 20 ms; the 82 accounts in a league pay the whole season ranking on
-- each call, and that cost grows until the end of the season (p95 0.6 s on 2026-11-09, 4.5 s on
-- 2026-11-17).
--
-- multiplayer_season_ranking_rows_cached (0207) answers the cached rows of the season when the
-- cache holds it, and the live ranking otherwise. The cache is refreshed every minute, so a league
-- rank is at most about a minute behind the rooms that just finished, as the série table is since
-- 0207. A season the cache does not hold (the previous season of the league page) still reads the
-- live ranking, as before. On production, read only: 3,125 ms -> 7 ms for the leagues of one
-- member, and the ranks of all 32 leagues (98 members) are the same with both sources.
--
-- PR #157 (0205) re-creates this ranker on multiplayer_season_standings, with a goals column. The
-- order of the two migrations is not known: 0205 may reach production after this one
-- (`db push --include-all`), and a fresh database applies 0205 first. So this migration replaces the
-- ranker only while it still reads the live season ranking (the body of 0117); after 0205 it leaves
-- the standings ranker alone. The body below is the one of 0117 with the ranking source changed.

begin;

do $migration$
begin
  if position(
    'multiplayer_season_ranking_rows_for_window(' in
    pg_get_functiondef('public._multiplayer_league_member_ranks(uuid[], text)'::regprocedure)
  ) = 0 then
    raise notice '0213: _multiplayer_league_member_ranks no longer reads the live season ranking; left as it is.';
    return;
  end if;

  execute $ranks$
create or replace function public._multiplayer_league_member_ranks(
  p_league_ids uuid[],
  p_season text default 'current'
)
returns table (
  league_id uuid,
  user_id uuid,
  rank bigint,
  total_points bigint,
  rooms_played bigint,
  titles bigint,
  families_played bigint
)
language sql
stable
security definer
set search_path = public
set statement_timeout = '15s'
as $$
  with requested as (
    select unnest(coalesce($1, array[]::uuid[])) as league_id
  ), season_choice as (
    select case
      when lower(btrim(coalesce($2, 'current'))) = 'previous' then 'previous'
      else 'current'
    end as choice
  ), members as (
    select league_members.league_id, league_members.user_id
    from public.multiplayer_league_members league_members
    join requested on requested.league_id = league_members.league_id
  ), season_window as (
    select current_window.season_start, current_window.season_end, current_window.season_key
    from public.multiplayer_current_season_window() current_window
    where (select choice from season_choice) = 'current'
    union all
    select previous_window.season_start, previous_window.season_end, previous_window.season_key
    from public.multiplayer_previous_season_window() previous_window
    where (select choice from season_choice) = 'previous'
  ), season_rows as (
    select ranking.user_id,
      ranking.total_points,
      ranking.rooms_played,
      ranking.titles,
      ranking.families_played
    from season_window
    cross join lateral public.multiplayer_season_ranking_rows_cached(
      season_window.season_start,
      season_window.season_end,
      season_window.season_key
    ) ranking
    where ranking.user_id in (select members.user_id from members)
  )
  select members.league_id,
    members.user_id,
    row_number() over (
      partition by members.league_id
      order by coalesce(season_rows.total_points, 0) desc,
        coalesce(season_rows.families_played, 0) desc,
        coalesce(season_rows.titles, 0) desc,
        coalesce(season_rows.rooms_played, 0) asc,
        profiles.user_key asc
    )::bigint as rank,
    coalesce(season_rows.total_points, 0)::bigint as total_points,
    coalesce(season_rows.rooms_played, 0)::bigint as rooms_played,
    coalesce(season_rows.titles, 0)::bigint as titles,
    coalesce(season_rows.families_played, 0)::bigint as families_played
  from members
  join public.profiles profiles on profiles.id = members.user_id
  left join season_rows on season_rows.user_id = members.user_id;
$$;
$ranks$;
end;
$migration$;

-- CREATE OR REPLACE keeps the grants of 0117 (no browser role may execute the ranker).
revoke all on function public._multiplayer_league_member_ranks(uuid[], text)
  from public, anon, authenticated;

commit;
