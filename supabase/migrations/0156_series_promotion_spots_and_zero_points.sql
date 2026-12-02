-- Séries: new promotion spots and the zero-points rule. The first draw with these rules is
-- the Season 5 draw.
--
-- 1. Série D sends 8 players up, Série C sends 6, and Série B sends 4. The relegation spots
--    match the promotion spots of the série below (A 4, B 6, C 8), so every série keeps its size.
-- 2. A player in Série A, B or C who ends the season without points goes down. Each such player
--    outside the relegation zone frees one more promotion spot in the série below. The best
--    player there who did not go up takes it.
-- 3. multiplayer_series_table() shows the same rule live: a player without points is in the
--    relegation zone, and the extra spots extend the promotion zone of the série below.
-- The front end mirrors the spots in MULTIPLAYER_SERIES_SPOTS (src/multiplayerSeries.ts).
begin;

-- Previous definition: 0129.
create or replace function public.multiplayer_series_rules()
returns table (series text, tier integer, size integer, promotion_spots integer, relegation_spots integer)
language sql
immutable
set search_path = ''
as $$
  values
    ('A'::text, 1, 20, 0, 4),
    ('B'::text, 2, 30, 4, 6),
    ('C'::text, 3, 40, 6, 8),
    ('D'::text, 4, null::integer, 8, 0)
$$;

-- Previous definition: 0129. The zero-points rule and its extra promotion spots are new.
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
    select snapshots.user_id, snapshots.rank, snapshots.display_name, snapshots.total_points
    from public.multiplayer_season_ranking_snapshots snapshots
    where snapshots.season_key = p_previous_key
  ), previous as (
    select assignments.user_id, assignments.series, assignments.seed_rank, assignments.display_name
    from public.multiplayer_series_assignments assignments
    where assignments.season_key = p_previous_key
      and assignments.series in ('A', 'B', 'C')
  ), pool as (
    -- Members of A, B and C, with or without points. The snapshot holds only players with points.
    select previous.user_id,
      case previous.series when 'A' then 1 when 'B' then 2 else 3 end as tier,
      snapshot.rank as season_rank,
      previous.seed_rank,
      coalesce(snapshot.display_name, previous.display_name) as display_name,
      coalesce(snapshot.total_points, 0) as total_points
    from previous
    left join snapshot on snapshot.user_id = previous.user_id
    union all
    -- Série D: the ranked players outside A, B and C.
    select snapshot.user_id, 4, snapshot.rank, null::integer, snapshot.display_name, snapshot.total_points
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
      coalesce(p_moves, rules.relegation_spots) as relegation_spots,
      standings.tier < 4 and standings.total_points <= 0 as without_points
    from standings
    join public.multiplayer_series_rules() rules on rules.tier = standings.tier
  ), extra as (
    -- Each player without points outside the relegation zone frees one promotion spot below.
    select spots.tier + 1 as tier,
      count(*) filter (
        where spots.without_points and spots.position <= spots.tier_size - spots.relegation_spots
      ) as extra_spots
    from spots
    group by spots.tier
  ), decided as (
    select spots.*,
      not v_first and spots.tier > 1 and spots.total_points > 0
        and spots.position <= spots.promotion_spots + coalesce(extra.extra_spots, 0) as goes_up,
      not v_first and spots.tier < 4
        and (spots.without_points or spots.position > spots.tier_size - spots.relegation_spots) as goes_down
    from spots
    left join extra on extra.tier = spots.tier
  ), moved as (
    select decided.*,
      case
        when v_first then 4
        when decided.goes_up then decided.tier - 1
        when decided.goes_down then decided.tier + 1
        else decided.tier
      end as next_tier,
      case
        when v_first then 1
        when decided.goes_up then 2
        when decided.goes_down then 0
        else 1
      end as next_sub
    from decided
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

-- Previous definition: 0130. The zones follow the zero-points rule. The result adds
-- extra_promotion_spots: the spots that players without points free in the série above.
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

revoke all on function public.multiplayer_series_rules() from public, anon, authenticated;
revoke all on function public.multiplayer_series_roll(text, text, integer[], integer) from public, anon, authenticated;
revoke all on function public.multiplayer_series_table(text, integer, uuid) from public;
grant execute on function public.multiplayer_series_table(text, integer, uuid) to anon, authenticated;

commit;
