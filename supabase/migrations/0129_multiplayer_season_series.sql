-- 0129: Séries of the season.
--
-- Every season has four séries: A, B, C and D.
-- 1. The first draw (Season 4) uses the Season 3 final ranking: 1st-20th Série A,
--    21st-50th Série B, 51st-90th Série C. Everyone else is in Série D.
-- 2. Every later draw moves players. The top 4 of B, C and D go up. The bottom 4 of A, B
--    and C go down.
-- 3. Série D has no rows, except for the players who fell from Série C. A missing row means D.
-- 4. A cron job runs the draw after the season closure writes the final ranking snapshot.
-- 5. multiplayer_series_table() shows one série with the live season points.
-- The season points come from the existing ranking functions. This migration adds no scoring.

begin;

create table public.multiplayer_series_assignments (
  season_key text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  series text not null check (series in ('A', 'B', 'C', 'D')),
  -- The position in the draw order. It breaks ties between players with equal points.
  seed_rank integer check (seed_rank > 0),
  previous_series text check (previous_series in ('A', 'B', 'C', 'D')),
  movement text not null check (movement in ('seeded', 'stayed', 'promoted', 'relegated')),
  -- The name from the previous ranking. A member with no points this season still has a name.
  display_name text,
  assigned_at timestamptz not null default now(),
  primary key (season_key, user_id)
);

create index multiplayer_series_assignments_season_series_idx
  on public.multiplayer_series_assignments (season_key, series, seed_rank);

alter table public.multiplayer_series_assignments enable row level security;
revoke all on table public.multiplayer_series_assignments from public, anon, authenticated;

comment on table public.multiplayer_series_assignments is
  'Série of each player per season. A missing row means Série D.';

-- One place holds the série sizes and the number of players that move up or down.
create or replace function public.multiplayer_series_rules()
returns table (series text, tier integer, size integer, promotion_spots integer, relegation_spots integer)
language sql
immutable
set search_path = ''
as $$
  values
    ('A'::text, 1, 20, 0, 4),
    ('B'::text, 2, 30, 4, 4),
    ('C'::text, 3, 40, 4, 4),
    ('D'::text, 4, null::integer, 4, 0)
$$;

-- The draw for one season. It reads the closed previous season:
-- - Without séries in the previous season, it slices the final ranking by the série sizes.
-- - With séries, it ranks each série by the final ranking. The promotion spots of B, C and D go
--   up, and the relegation spots of A, B and C go down. Then it slices the new order by the
--   série sizes, so every série keeps its size.
-- A promoted player starts at the bottom of the higher série. A relegated player starts at the
-- top of the lower série. A re-run changes nothing.
-- The sizes and the spots come from multiplayer_series_rules(). p_sizes and p_moves only
-- replace them in tests.
create or replace function public.multiplayer_series_roll(
  p_season_key text,
  p_previous_key text,
  p_sizes integer[] default null,
  p_moves integer default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sizes integer[] := p_sizes;
  v_first boolean;
  v_inserted integer;
begin
  if v_sizes is null then
    select array_agg(rules.size order by rules.tier)
    into v_sizes
    from public.multiplayer_series_rules() rules
    where rules.size is not null;
  end if;

  if p_season_key is null or p_previous_key is null or p_season_key = p_previous_key
    or coalesce(array_length(v_sizes, 1), 0) <> 3 or p_moves < 1 then
    raise exception 'multiplayer-series-invalid-roll' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('multiplayer_series_roll', 0));

  if exists (
    select 1 from public.multiplayer_series_assignments assignments
    where assignments.season_key = p_season_key
  ) then
    return 0;
  end if;

  v_first := not exists (
    select 1 from public.multiplayer_series_assignments assignments
    where assignments.season_key = p_previous_key
  );
  if v_first and not exists (
    select 1 from public.multiplayer_season_ranking_snapshots snapshots
    where snapshots.season_key = p_previous_key
  ) then
    return 0;
  end if;

  with snapshot as (
    select snapshots.user_id, snapshots.rank, snapshots.display_name
    from public.multiplayer_season_ranking_snapshots snapshots
    where snapshots.season_key = p_previous_key
  ), previous as (
    select assignments.user_id, assignments.series, assignments.seed_rank, assignments.display_name
    from public.multiplayer_series_assignments assignments
    where assignments.season_key = p_previous_key
      and assignments.series in ('A', 'B', 'C')
  ), pool as (
    -- Members of A, B and C, with or without points.
    select previous.user_id,
      case previous.series when 'A' then 1 when 'B' then 2 else 3 end as tier,
      snapshot.rank as season_rank,
      previous.seed_rank,
      coalesce(snapshot.display_name, previous.display_name) as display_name
    from previous
    left join snapshot on snapshot.user_id = previous.user_id
    union all
    -- Série D: the ranked players outside A, B and C.
    select snapshot.user_id, 4, snapshot.rank, null::integer, snapshot.display_name
    from snapshot
    where not exists (select 1 from previous where previous.user_id = snapshot.user_id)
  ), standings as (
    select pool.*,
      row_number() over (
        partition by pool.tier
        order by pool.season_rank asc nulls last, pool.seed_rank asc nulls last, pool.user_id
      ) as position,
      count(*) over (partition by pool.tier) as tier_size
    from pool
  ), spots as (
    select standings.*,
      coalesce(p_moves, rules.promotion_spots) as promotion_spots,
      coalesce(p_moves, rules.relegation_spots) as relegation_spots
    from standings
    join public.multiplayer_series_rules() rules on rules.tier = standings.tier
  ), moved as (
    select spots.*,
      case
        when v_first then 4
        when spots.tier > 1 and spots.position <= spots.promotion_spots then spots.tier - 1
        when spots.tier < 4 and spots.position > spots.tier_size - spots.relegation_spots then spots.tier + 1
        else spots.tier
      end as next_tier,
      case
        when v_first then 1
        when spots.tier > 1 and spots.position <= spots.promotion_spots then 2
        when spots.tier < 4 and spots.position > spots.tier_size - spots.relegation_spots then 0
        else 1
      end as next_sub
    from spots
  ), ordered as (
    select moved.*,
      row_number() over (
        order by moved.next_tier, moved.next_sub, moved.position, moved.user_id
      ) as global_position
    from moved
  ), sliced as (
    select ordered.*,
      case
        when ordered.global_position <= v_sizes[1] then 'A'
        when ordered.global_position <= v_sizes[1] + v_sizes[2] then 'B'
        when ordered.global_position <= v_sizes[1] + v_sizes[2] + v_sizes[3] then 'C'
        else 'D'
      end as new_series,
      (array['A', 'B', 'C', 'D'])[ordered.tier] as old_series
    from ordered
  )
  insert into public.multiplayer_series_assignments (
    season_key, user_id, series, seed_rank, previous_series, movement, display_name
  )
  select p_season_key,
    sliced.user_id,
    sliced.new_series,
    case when sliced.new_series = 'D' then null else sliced.global_position::integer end,
    case when v_first then null else sliced.old_series end,
    case
      when v_first then 'seeded'
      when sliced.new_series < sliced.old_series then 'promoted'
      when sliced.new_series > sliced.old_series then 'relegated'
      else 'stayed'
    end,
    sliced.display_name
  from sliced
  -- Série D keeps rows only for the players who fell into it.
  where sliced.new_series <> 'D' or (not v_first and sliced.tier < 4)
  on conflict (season_key, user_id) do nothing;

  get diagnostics v_inserted = row_count;
  return v_inserted;
end;
$$;

-- The cron job. It draws the current season when the previous season is closed.
-- The closure waits for the rooms of the old season, so the final ranking cannot change.
create or replace function public.roll_multiplayer_season_series()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current_key text;
  v_current_start timestamptz;
  v_previous_key text;
begin
  select season_window.season_key, season_window.season_start
  into v_current_key, v_current_start
  from public.multiplayer_season_window_at(now()) season_window;

  select season_window.season_key
  into v_previous_key
  from public.multiplayer_season_window_at(v_current_start - interval '1 second') season_window;

  if v_previous_key is null or v_previous_key = v_current_key or not exists (
    select 1 from public.multiplayer_season_closures closures
    where closures.season_key = v_previous_key
  ) then
    return 0;
  end if;

  return public.multiplayer_series_roll(v_current_key, v_previous_key);
end;
$$;

-- One série of the current season, ranked by the live season points.
-- A, B and C list every member. D lists the top p_limit players plus the caller.
-- Before the draw, the result has ready = false and no rows.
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
      'caller', null,
      'rows', '[]'::jsonb
    );
  end if;

  with ranking as materialized (
    select ranking_rows.rank, ranking_rows.user_id, ranking_rows.display_name, ranking_rows.is_member,
      ranking_rows.total_points, ranking_rows.titles, ranking_rows.rooms_played
    from public.multiplayer_season_ranking_rows_for_window(v_start, v_end, v_key) ranking_rows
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
  ), zoned as materialized (
    select positioned.*,
      case
        when rules.promotion_spots > 0 and positioned.position <= rules.promotion_spots then 'promotion'
        when rules.relegation_spots > 0 and positioned.position > positioned.series_size - rules.relegation_spots then 'relegation'
      end as zone
    from positioned
    join public.multiplayer_series_rules() rules on rules.series = positioned.series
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
        'is_caller', zoned.user_id is not distinct from caller
      ) order by zoned.position)
      from zoned
      left join public.profiles profiles on profiles.id = zoned.user_id
      where zoned.series = v_series
        and (v_series <> 'D' or zoned.position <= v_limit or zoned.user_id is not distinct from caller)
    ), '[]'::jsonb)
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.multiplayer_series_rules() from public, anon, authenticated;
revoke all on function public.multiplayer_series_roll(text, text, integer[], integer) from public, anon, authenticated;
revoke all on function public.roll_multiplayer_season_series() from public, anon, authenticated;
revoke all on function public.multiplayer_series_table(text, integer, uuid) from public;
grant execute on function public.multiplayer_series_table(text, integer, uuid) to anon, authenticated;

-- Twice an hour, after the hourly season closure at :05. A job that finds a drawn season does
-- nothing. A re-run of this block replaces the job instead of duplicating it.
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed. roll-multiplayer-season-series is not scheduled.';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'roll-multiplayer-season-series') then
    perform cron.unschedule('roll-multiplayer-season-series');
  end if;
  perform cron.schedule(
    'roll-multiplayer-season-series',
    '7,37 * * * *',
    $cron$select public.roll_multiplayer_season_series();$cron$
  );
end;
$$;

-- Draw the current season now when the previous season is already closed.
select public.roll_multiplayer_season_series();

commit;
