-- Division frames. From Season 4 on, the season reward is a frame of the série that the player
-- played: A diamond, B gold, C silver, D bronze. The frames replace the Passport season medals.
--
-- Medal key: series_s<season>_<a|b|c|d>_<tier>. Season key: series-season-<season>. Tiers:
--   champion     1st place with points
--   runner_up    2nd place with points
--   g4, g6, g8   promoted with the next draw (B g4, C g6, D g8), or 3rd-4th of Série A (g4)
--   participant  every other member who stayed. In Série D, every ranked player who stayed.
--   relegated    relegated with the next draw. Série D has no relegation.
-- The final position comes from the closure snapshot. The movement comes from the draw of the
-- next season, so the frames wait for that draw.
--
-- A player without a frame wears the new one, except the relegation frame.
-- The manual release of Season 4 (0154) now grants the division frames and the Arena season medals.
-- Later seasons grant the division frames after the draw, unless the season is held.
begin;

create or replace function public.grant_multiplayer_series_season_medals(p_season_number integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text;
  v_end timestamptz;
  v_next_key text;
  v_award_key text := 'series-season-' || p_season_number::text;
  v_inserted integer;
begin
  select closures.season_key, closures.season_end
  into v_key, v_end
  from public.multiplayer_season_closures closures
  where closures.season_number = p_season_number;
  if v_key is null then
    return 0;
  end if;

  select next_window.season_key
  into v_next_key
  from public.multiplayer_season_window_at(v_end) next_window;

  if not exists (
    select 1 from public.multiplayer_series_assignments assignments
    where assignments.season_key = v_key and assignments.series in ('A', 'B', 'C')
  ) or not exists (
    select 1 from public.multiplayer_series_assignments assignments
    where assignments.season_key = v_next_key
  ) then
    return 0;
  end if;

  with snapshot as (
    select snapshots.user_id, snapshots.rank, snapshots.total_points
    from public.multiplayer_season_ranking_snapshots snapshots
    where snapshots.season_key = v_key
  ), assigned as (
    select assignments.user_id, assignments.series, assignments.seed_rank
    from public.multiplayer_series_assignments assignments
    where assignments.season_key = v_key and assignments.series in ('A', 'B', 'C')
  ), members as (
    select assigned.user_id, assigned.series, assigned.seed_rank, snapshot.rank as season_rank,
      coalesce(snapshot.total_points, 0) as total_points
    from assigned
    left join snapshot on snapshot.user_id = assigned.user_id
    union all
    select snapshot.user_id, 'D', null::integer, snapshot.rank, snapshot.total_points
    from snapshot
    where not exists (select 1 from assigned where assigned.user_id = snapshot.user_id)
  ), positioned as (
    -- The same order as the draw and the série table.
    select members.*,
      row_number() over (
        partition by members.series
        order by members.season_rank asc nulls last, members.seed_rank asc nulls last, members.user_id
      ) as position
    from members
  ), moved as (
    select positioned.*, coalesce(next_assignment.series, 'D') as next_series
    from positioned
    left join public.multiplayer_series_assignments next_assignment
      on next_assignment.season_key = v_next_key and next_assignment.user_id = positioned.user_id
  ), tiered as (
    select moved.*,
      case
        when moved.total_points > 0 and moved.position = 1 then 'champion'
        when moved.total_points > 0 and moved.position = 2 then 'runner_up'
        when moved.next_series > moved.series then 'relegated'
        when moved.next_series < moved.series then 'g' || rules.promotion_spots::text
        when moved.series = 'A' and moved.total_points > 0 and moved.position <= 4 then 'g4'
        else 'participant'
      end as tier
    from moved
    join public.multiplayer_series_rules() rules on rules.series = moved.series
  )
  insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank, awarded_at)
  select tiered.user_id,
    'series_s' || p_season_number::text || '_' || lower(tiered.series) || '_' || tiered.tier,
    v_award_key,
    tiered.position::integer,
    v_end + interval '1 hour'
  from tiered
  on conflict do nothing;
  get diagnostics v_inserted = row_count;

  insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key)
  select awards.user_id, awards.id, 'medal'
  from public.multiplayer_medal_awards awards
  where awards.season_key = v_award_key
    and awards.medal_key not like '%\_relegated'
  on conflict (user_id) do nothing;

  return v_inserted;
end;
$$;

-- Previous definition: 0154. A season with séries grants the division frames, not the Passport
-- medals.
create or replace function public.release_multiplayer_season_rewards(p_season_number integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text;
  v_season_medals integer;
begin
  select closures.season_key into v_key
  from public.multiplayer_season_closures closures
  where closures.season_number = p_season_number;
  if v_key is null then
    raise exception 'multiplayer-season-not-closed' using errcode = '22023';
  end if;

  update public.multiplayer_season_reward_holds holds
  set released_at = now()
  where holds.season_number = p_season_number and holds.released_at is null;

  if exists (
    select 1 from public.multiplayer_series_assignments assignments
    where assignments.season_key = v_key
  ) then
    v_season_medals := public.grant_multiplayer_series_season_medals(p_season_number);
  else
    v_season_medals := public.grant_multiplayer_passport_season_medals(v_key);
  end if;

  return v_season_medals + public.grant_multiplayer_arena_season_medals(p_season_number);
end;
$$;

-- Previous definition: 0154. A season with séries grants no Passport medals here: the draw job
-- grants its division frames.
create or replace function public.award_multiplayer_season_rewards_with_global_lock()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  settlement_cutoff timestamptz := now() - interval '1 hour';
  current_start timestamptz;
  current_end timestamptz;
  current_key text;
  current_number integer;
  ranked_count integer;
  awarded_count integer := 0;
begin
  select season_window.season_start, season_window.season_end, season_window.season_number
  into current_start, current_end, current_number
  from public.multiplayer_season_window_at(null) season_window;

  perform pg_advisory_xact_lock(hashtextextended('award_multiplayer_season_rewards', 0));

  while current_end <= settlement_cutoff loop
    current_key := to_char(current_start at time zone 'America/Sao_Paulo', 'YYYY-MM-DD');

    if not exists (
      select 1 from public.multiplayer_season_closures closures
      where closures.season_key = current_key
    ) and not public.multiplayer_has_unsettled_rooms(
      current_start, current_end, null
    ) then
      select count(*)::integer into ranked_count
      from public.multiplayer_season_ranking_rows_for_window(
        current_start, current_end, current_key
      );

      insert into public.multiplayer_season_closures (
        season_key, season_number, season_start, season_end, ranked_players
      ) values (
        current_key, current_number, current_start, current_end, ranked_count
      );

      insert into public.multiplayer_season_ranking_snapshots (
        season_key, season_number, season_start, season_end, rank, user_id,
        display_name, is_member, total_points, titles, rooms_played,
        families_played, passport_complete
      )
      select current_key, current_number, current_start, current_end,
        ranking.rank, ranking.user_id, ranking.display_name, ranking.is_member,
        ranking.total_points, ranking.titles, ranking.rooms_played,
        ranking.families_played, ranking.passport_complete
      from public.multiplayer_season_ranking_rows_for_window(
        current_start, current_end, current_key
      ) ranking;

      if not public.multiplayer_season_rewards_held(current_number) and not exists (
        select 1 from public.multiplayer_series_assignments assignments
        where assignments.season_key = current_key
      ) then
        awarded_count := awarded_count
          + public.grant_multiplayer_passport_season_medals(current_key);
      end if;
    end if;

    select season_window.season_start, season_window.season_end, season_window.season_number
    into current_start, current_end, current_number
    from public.multiplayer_season_window_at(current_end) season_window;
  end loop;

  return awarded_count;
end;
$$;

-- Previous definition: 0129. After the draw, it grants the division frames of the season before,
-- unless that season is held.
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
  v_previous_number integer;
  v_rolled integer;
begin
  select season_window.season_key, season_window.season_start
  into v_current_key, v_current_start
  from public.multiplayer_season_window_at(now()) season_window;

  select season_window.season_key, season_window.season_number
  into v_previous_key, v_previous_number
  from public.multiplayer_season_window_at(v_current_start - interval '1 second') season_window;

  if v_previous_key is null or v_previous_key = v_current_key or not exists (
    select 1 from public.multiplayer_season_closures closures
    where closures.season_key = v_previous_key
  ) then
    return 0;
  end if;

  v_rolled := public.multiplayer_series_roll(v_current_key, v_previous_key);

  if not public.multiplayer_season_rewards_held(v_previous_number) and not exists (
    select 1 from public.multiplayer_medal_awards awards
    where awards.season_key = 'series-season-' || v_previous_number::text
  ) then
    perform public.grant_multiplayer_series_season_medals(v_previous_number);
  end if;

  return v_rolled;
end;
$$;

revoke all on function public.grant_multiplayer_series_season_medals(integer) from public, anon, authenticated;
revoke all on function public.release_multiplayer_season_rewards(integer) from public, anon, authenticated;
revoke all on function public.award_multiplayer_season_rewards_with_global_lock() from public, anon, authenticated;
revoke all on function public.roll_multiplayer_season_series() from public, anon, authenticated;
grant execute on function public.grant_multiplayer_series_season_medals(integer) to service_role;
grant execute on function public.release_multiplayer_season_rewards(integer) to service_role;
grant execute on function public.award_multiplayer_season_rewards_with_global_lock() to service_role;

commit;
