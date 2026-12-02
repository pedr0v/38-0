-- The série table reads the season ranking from the profile season cache.
--
-- Why: multiplayer_series_table recomputed the whole season ranking on every call (2.7 s in
-- production on 2026-11-19, 799 ranked players, 12,405 season results; 106,000 s of database time
-- between 2026-11-05 and 2026-11-19, three times the next statement in pg_stat_statements). The
-- multiplayer screen calls it once for each signed-in player who opens it. When a big room
-- gathered on 2026-11-01 between 01:25 and 02:25 UTC, 30 to 40 of those calls at the same time
-- held the two database cores: 928 of them hit the 15 s statement timeout, and the p95 of every
-- REST call of the project, the multiplayer-room function's included, went from 0.3 s to 23-40 s.
--
-- The cache already holds the same rows: refresh_multiplayer_profile_season_cache() writes
-- multiplayer_season_ranking_rows() for every ranked player, and the public profile reads it
-- since 0148. This migration:
--   1. adds multiplayer_season_ranking_rows_cached(start, end, key), with the columns of
--      multiplayer_season_ranking_rows_for_window. It returns the cached rows of the season
--      when the cache has that season, and the live ranking otherwise (the first minute of a
--      season, a cache that was never filled), so the table never goes blank;
--   2. points the ranking of multiplayer_series_table at it. Nothing else in the function
--      changes (the body is the one of 0156);
--   3. refreshes the cache every minute instead of every five, so the table is at most about a
--      minute behind the rooms that just finished. A refresh costs what one table read cost
--      before (3.5 s mean in production), once a minute instead of once per player.
--
-- Multiplayer Phase 1 (PR #18) moves this read to the standings tables. Its read switch must
-- replace this body, not the one of 0156.

begin;

create or replace function public.multiplayer_season_ranking_rows_cached(
  p_season_start timestamptz,
  p_season_end timestamptz,
  p_season_key text
)
returns table (
  rank bigint,
  user_id uuid,
  display_name text,
  is_member boolean,
  total_points bigint,
  titles bigint,
  rooms_played bigint,
  families_played bigint,
  passport_complete boolean,
  season_key text,
  season_ends_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.multiplayer_profile_season_cache cache
    where cache.season_key = p_season_key
  ) then
    return query
    select (cache.current_season ->> 'rank')::bigint,
      cache.user_id,
      cache.current_season ->> 'display_name',
      (cache.current_season ->> 'is_member')::boolean,
      (cache.current_season ->> 'total_points')::bigint,
      (cache.current_season ->> 'titles')::bigint,
      (cache.current_season ->> 'rooms_played')::bigint,
      (cache.current_season ->> 'families_played')::bigint,
      (cache.current_season ->> 'passport_complete')::boolean,
      cache.season_key,
      (cache.current_season ->> 'season_ends_at')::timestamptz
    from public.multiplayer_profile_season_cache cache
    where cache.season_key = p_season_key;
    return;
  end if;

  return query
  select live.*
  from public.multiplayer_season_ranking_rows_for_window(p_season_start, p_season_end, p_season_key) live;
end;
$$;

revoke all on function public.multiplayer_season_ranking_rows_cached(timestamptz, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.multiplayer_season_ranking_rows_cached(timestamptz, timestamptz, text)
  to service_role;

create or replace function public.multiplayer_series_table(
  p_series text default null,
  p_limit integer default 30,
  caller uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set statement_timeout = '15s'
as $$
declare
  v_start timestamptz;
  v_end timestamptz;
  v_key text;
  v_number integer;
  v_series text;
  v_caller_series text;
  v_limit integer := greatest(1, least(coalesce(p_limit, 30), 100));
  v_promotion_spots integer;
  v_relegation_spots integer;
  v_result jsonb;
begin
  select season_window.season_start, season_window.season_end, season_window.season_key, season_window.season_number
  into v_start, v_end, v_key, v_number
  from public.multiplayer_season_window_at(now()) season_window;

  if caller is not null then
    select assignments.series into v_caller_series
    from public.multiplayer_series_assignments assignments
    where assignments.season_key = v_key and assignments.user_id = caller;
    v_caller_series := coalesce(v_caller_series, 'D');
  end if;

  v_series := coalesce(upper(nullif(btrim(p_series), '')), v_caller_series, 'A');
  if v_series not in ('A', 'B', 'C', 'D') then
    raise exception 'multiplayer-series-invalid' using errcode = '22023';
  end if;

  select rules.promotion_spots, rules.relegation_spots
  into v_promotion_spots, v_relegation_spots
  from public.multiplayer_series_rules() rules
  where rules.series = v_series;

  if not exists (
    select 1 from public.multiplayer_series_assignments assignments
    where assignments.season_key = v_key and assignments.series in ('A', 'B', 'C')
  ) then
    return jsonb_build_object(
      'ready', false,
      'season_key', v_key,
      'season_number', v_number,
      'season_ends_at', v_end,
      'series', v_series,
      'size', 0,
      'promotion_spots', v_promotion_spots,
      'relegation_spots', v_relegation_spots,
      'extra_promotion_spots', 0,
      'caller', null,
      'rows', '[]'::jsonb
    );
  end if;

  with ranking as materialized (
    select ranking_rows.rank, ranking_rows.user_id, ranking_rows.display_name, ranking_rows.is_member,
      ranking_rows.total_points, ranking_rows.titles, ranking_rows.rooms_played
    from public.multiplayer_season_ranking_rows_cached(v_start, v_end, v_key) ranking_rows
  ), assigned as (
    select assignments.user_id, assignments.series, assignments.seed_rank, assignments.movement,
      assignments.previous_series, assignments.display_name
    from public.multiplayer_series_assignments assignments
    where assignments.season_key = v_key
  ), members as (
    select assigned.series, assigned.user_id, assigned.seed_rank, assigned.movement, assigned.previous_series,
      ranking.rank as season_rank,
      coalesce(ranking.display_name, assigned.display_name) as display_name,
      ranking.is_member,
      coalesce(ranking.total_points, 0) as total_points,
      coalesce(ranking.rooms_played, 0) as rooms_played,
      coalesce(ranking.titles, 0) as titles
    from assigned
    left join ranking on ranking.user_id = assigned.user_id
    where assigned.series in ('A', 'B', 'C')
    union all
    select 'D', ranking.user_id, null::integer, assigned.movement, assigned.previous_series,
      ranking.rank, ranking.display_name, ranking.is_member,
      ranking.total_points, ranking.rooms_played, ranking.titles
    from ranking
    left join assigned on assigned.user_id = ranking.user_id
    where assigned.user_id is null or assigned.series = 'D'
  ), positioned as (
    select members.*,
      row_number() over (
        partition by members.series
        order by members.season_rank asc nulls last, members.seed_rank asc nulls last, members.user_id
      ) as position,
      count(*) over (partition by members.series) as series_size
    from members
  ), ruled as (
    select positioned.*, rules.tier, rules.promotion_spots, rules.relegation_spots,
      rules.tier < 4 and positioned.total_points <= 0 as without_points
    from positioned
    join public.multiplayer_series_rules() rules on rules.series = positioned.series
  ), extra as (
    select ruled.tier + 1 as tier,
      count(*) filter (
        where ruled.without_points and ruled.position <= ruled.series_size - ruled.relegation_spots
      ) as extra_spots
    from ruled
    group by ruled.tier
  ), zoned as materialized (
    select ruled.*,
      coalesce(extra.extra_spots, 0) as extra_promotion_spots,
      case
        when ruled.promotion_spots > 0 and ruled.total_points > 0
          and ruled.position <= ruled.promotion_spots + coalesce(extra.extra_spots, 0) then 'promotion'
        when ruled.relegation_spots > 0
          and (ruled.without_points or ruled.position > ruled.series_size - ruled.relegation_spots) then 'relegation'
      end as zone
    from ruled
    left join extra on extra.tier = ruled.tier
  )
  select jsonb_build_object(
    'ready', true,
    'season_key', v_key,
    'season_number', v_number,
    'season_ends_at', v_end,
    'series', v_series,
    'size', coalesce((select max(zoned.series_size) from zoned where zoned.series = v_series), 0),
    'promotion_spots', v_promotion_spots,
    'relegation_spots', v_relegation_spots,
    'extra_promotion_spots', coalesce((
      select extra.extra_spots
      from extra
      join public.multiplayer_series_rules() rules on rules.tier = extra.tier
      where rules.series = v_series and rules.promotion_spots > 0
    ), 0),
    'caller', case when caller is null then null else coalesce(
      (
        select jsonb_build_object(
          'series', zoned.series,
          'position', zoned.position,
          'total_points', zoned.total_points,
          'zone', zoned.zone,
          'movement', zoned.movement,
          'previous_series', zoned.previous_series
        )
        from zoned
        where zoned.user_id = caller
      ),
      (
        select jsonb_build_object(
          'series', coalesce(assigned.series, 'D'),
          'position', null,
          'total_points', 0,
          'zone', null,
          'movement', assigned.movement,
          'previous_series', assigned.previous_series
        )
        from (select 1) single_row
        left join assigned on assigned.user_id = caller
      )
    ) end,
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'position', zoned.position,
        'user_id', zoned.user_id,
        'user_key', profiles.user_key,
        'display_name', coalesce(
          nullif(btrim(zoned.display_name), ''),
          nullif(btrim(profiles.display_name), ''),
          'Jogador'
        ),
        'is_member', coalesce(zoned.is_member, public.is_member(profiles), false),
        'total_points', zoned.total_points,
        'rooms_played', zoned.rooms_played,
        'titles', zoned.titles,
        'zone', zoned.zone,
        'movement', zoned.movement,
        'is_caller', zoned.user_id is not distinct from caller,
        'is_patron', coalesce(loadout.is_patron, false),
        'equipped_frame_key', loadout.equipped_frame_key,
        'equipped_medal_key', loadout.equipped_medal_key
      ) order by zoned.position)
      from zoned
      left join public.profiles profiles on profiles.id = zoned.user_id
      left join lateral public.multiplayer_player_loadout(zoned.user_id) loadout on true
      where zoned.series = v_series
        and (v_series <> 'D' or zoned.position <= v_limit or zoned.user_id is not distinct from caller)
    ), '[]'::jsonb)
  )
  into v_result;

  return v_result;
end;
$$;

-- CREATE OR REPLACE keeps the grants of 0156 (anon and authenticated may execute).

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('refresh-profile-season-cache', '* * * * *',
      'select public.refresh_multiplayer_profile_season_cache();');
  end if;
end $$;

commit;
