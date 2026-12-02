-- Season 4 runs one more day. It ends on 2026-10-19 at 00:00 in Brasília, not on 2026-10-18.
-- Season 5 starts on 2026-10-19, and the 21-day rhythm continues from that anchor.
--
-- The closure of 2026-10-18 already ran. This migration removes what that closure wrote:
--   1. The season 4 and Arena season 4 closures and ranking snapshots.
--   2. The season 4 Passport and Arena season medals. The loadouts that use them go with the
--      ON DELETE CASCADE of multiplayer_medal_loadouts.award_id.
--   3. The série draw for season 5 (key 2026-10-18).
-- The daily Arena medals (arena_<place>_s4_a<N>) stay. They belong to finished daily Arenas.
--
-- The season 4 medals and frames wait for a manual release. The closure on 2026-10-19 writes
-- the closures and the snapshots, so the ranking and the série draw continue. It does not grant
-- the medals. To grant them, run:
--   select public.release_multiplayer_season_rewards(4);
begin;

create or replace function public.multiplayer_season_window_at(p_at timestamptz)
returns table (
  season_start timestamptz,
  season_end timestamptz,
  season_key text,
  season_number integer
)
language sql
immutable
set search_path = public
as $$
  with anchors as (
    select
      '2026-08-06T18:29:39Z'::timestamptz as legacy_start,
      '2026-08-22T03:00:00Z'::timestamptz as midnight_anchor,
      '2026-09-06T03:00:00Z'::timestamptz as s3_anchor,
      '2026-09-27T03:00:00Z'::timestamptz as s4_anchor,
      '2026-10-19T03:00:00Z'::timestamptz as s5_anchor,
      coalesce($1, '2026-08-06T18:29:39Z'::timestamptz) as requested_at
  ), resolved as (
    select anchors.*,
      case
        when anchors.requested_at < anchors.midnight_anchor then anchors.legacy_start
        when anchors.requested_at >= anchors.s5_anchor then anchors.s5_anchor
          + floor(
              extract(epoch from (anchors.requested_at - anchors.s5_anchor))
                / extract(epoch from interval '21 days')
            )::integer * interval '21 days'
        when anchors.requested_at >= anchors.s4_anchor then anchors.s4_anchor
        when anchors.requested_at >= anchors.s3_anchor then anchors.s3_anchor
        else anchors.midnight_anchor
          + floor(
              extract(epoch from (anchors.requested_at - anchors.midnight_anchor))
                / extract(epoch from interval '15 days')
            )::integer * interval '15 days'
      end as resolved_start,
      case
        when anchors.requested_at < anchors.midnight_anchor then 1
        when anchors.requested_at >= anchors.s5_anchor then 5 + floor(
          extract(epoch from (anchors.requested_at - anchors.s5_anchor))
            / extract(epoch from interval '21 days')
        )::integer
        when anchors.requested_at >= anchors.s4_anchor then 4
        when anchors.requested_at >= anchors.s3_anchor then 3
        else 2 + floor(
          extract(epoch from (anchors.requested_at - anchors.midnight_anchor))
            / extract(epoch from interval '15 days')
        )::integer
      end as resolved_number
    from anchors
  )
  select resolved.resolved_start,
    case
      when resolved.resolved_number = 1 then resolved.midnight_anchor
      when resolved.resolved_number = 2 then resolved.resolved_start + interval '15 days'
      -- Season 4 has 22 days.
      when resolved.resolved_number = 4 then resolved.s5_anchor
      else resolved.resolved_start + interval '21 days'
    end,
    to_char(resolved.resolved_start at time zone 'America/Sao_Paulo', 'YYYY-MM-DD'),
    resolved.resolved_number
  from resolved;
$$;

-- A row with released_at null holds the medals of that season number. The hold covers the
-- Passport season medals and the Arena season medals.
create table public.multiplayer_season_reward_holds (
  season_number integer primary key,
  held_at timestamptz not null default now(),
  released_at timestamptz
);
alter table public.multiplayer_season_reward_holds enable row level security;
revoke all on public.multiplayer_season_reward_holds from public, anon, authenticated;
grant all on public.multiplayer_season_reward_holds to service_role;

insert into public.multiplayer_season_reward_holds (season_number) values (4)
on conflict (season_number) do nothing;

create or replace function public.multiplayer_season_rewards_held(p_season_number integer)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.multiplayer_season_reward_holds holds
    where holds.season_number = $1 and holds.released_at is null
  );
$$;

-- The Passport season medals of a closed season. The closure and the snapshot must exist.
create or replace function public.grant_multiplayer_passport_season_medals(p_season_key text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_number integer;
  v_end timestamptz;
  v_inserted integer;
begin
  select closures.season_number, closures.season_end
  into v_number, v_end
  from public.multiplayer_season_closures closures
  where closures.season_key = p_season_key;
  if v_number is null then
    return 0;
  end if;

  insert into public.multiplayer_medal_awards (
    user_id, medal_key, season_key, final_rank, awarded_at
  )
  select snapshots.user_id,
    'passport_s' || v_number::text || '_' || case
      when snapshots.rank = 1 then 'champion'
      when snapshots.rank = 2 then 'runner_up'
      when snapshots.rank = 3 then 'third_place'
      when snapshots.rank <= 10 then 'top_10'
      when snapshots.rank <= 100 then 'top_100'
      else 'participant'
    end,
    'passport-season-' || v_number::text,
    snapshots.rank::integer,
    v_end + interval '1 hour'
  from public.multiplayer_season_ranking_snapshots snapshots
  where snapshots.season_key = p_season_key
  on conflict do nothing;
  get diagnostics v_inserted = row_count;

  insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key)
  select awards.user_id, awards.id, 'medal'
  from public.multiplayer_medal_awards awards
  where awards.season_key = 'passport-season-' || v_number::text
  on conflict (user_id) do nothing;

  return v_inserted;
end;
$$;

-- The Arena season medals (top 10) of a closed Arena season.
create or replace function public.grant_multiplayer_arena_season_medals(p_season_number integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := 'arena-season-' || p_season_number::text;
  v_end timestamptz;
  v_inserted integer;
begin
  select closures.season_end
  into v_end
  from public.multiplayer_arena_season_closures closures
  where closures.season_key = v_key;
  if v_end is null then
    return 0;
  end if;

  insert into public.multiplayer_medal_awards (
    user_id, medal_key, season_key, final_rank, awarded_at
  )
  select snapshots.user_id,
    public.multiplayer_arena_season_reward_medal_key(p_season_number, snapshots.rank::integer),
    v_key,
    snapshots.rank::integer,
    v_end + interval '1 hour'
  from public.multiplayer_arena_season_ranking_snapshots snapshots
  where snapshots.season_key = v_key
    and snapshots.rank <= 10
  on conflict do nothing;
  get diagnostics v_inserted = row_count;

  insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key)
  select awards.user_id, awards.id, 'medal'
  from public.multiplayer_medal_awards awards
  join public.multiplayer_arena_season_ranking_snapshots snapshots
    on snapshots.season_key = awards.season_key
    and snapshots.user_id = awards.user_id
    and snapshots.rank = awards.final_rank
  where snapshots.season_key = v_key
    and snapshots.rank <= 10
    and awards.medal_key = public.multiplayer_arena_season_reward_medal_key(
      p_season_number,
      snapshots.rank::integer
    )
  on conflict (user_id) do nothing;

  return v_inserted;
end;
$$;

-- Previous definition: 0107. The medal grant moved to
-- grant_multiplayer_passport_season_medals and waits while the season is held.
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

      if not public.multiplayer_season_rewards_held(current_number) then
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

-- Previous definition: 0107. The medal grant moved to
-- grant_multiplayer_arena_season_medals and waits while the season is held.
create or replace function public.award_multiplayer_arena_season_rewards_with_global_lock()
returns integer
language plpgsql
security definer
set search_path = ''
set statement_timeout = '0'
as $$
declare
  settlement_cutoff timestamptz := now() - interval '1 hour';
  current_start timestamptz;
  current_end timestamptz;
  current_key text;
  current_number integer;
  ranked_count integer;
  awarded_count integer := 0;
  safe_to_close boolean;
begin
  select season_window.season_start, season_window.season_end, season_window.season_number
  into current_start, current_end, current_number
  from public.multiplayer_season_window_at(null) season_window;

  perform pg_advisory_xact_lock(
    hashtextextended('award_multiplayer_arena_season_rewards', 0)
  );

  while current_end <= settlement_cutoff loop
    current_key := 'arena-season-' || current_number::text;

    if not exists (
      select 1
      from public.multiplayer_arena_season_closures closures
      where closures.season_key = current_key
    ) then
      safe_to_close := exists (
        select 1
        from public.multiplayer_season_closures passport_closures
        where passport_closures.season_number = current_number
          and passport_closures.season_start = current_start
          and passport_closures.season_end = current_end
      ) or not public.multiplayer_has_unsettled_rooms(
        current_start,
        current_end,
        null
      );

      if safe_to_close then
        insert into public.multiplayer_arena_season_closures (
          season_key, season_number, season_start, season_end, ranked_players
        ) values (
          current_key, current_number, current_start, current_end, 0
        );

        insert into public.multiplayer_arena_season_ranking_snapshots (
          season_key, season_number, season_start, season_end, rank, user_id,
          display_name, is_member, total_points, stars, attempts_used
        )
        select current_key, current_number, current_start, current_end,
          ranking.rank, ranking.user_id, ranking.display_name, ranking.is_member,
          ranking.total_points, ranking.stars, ranking.attempts_used
        from public.multiplayer_arena_ranking_rows_for_window(
          current_start,
          current_end
        ) ranking;

        get diagnostics ranked_count = row_count;
        update public.multiplayer_arena_season_closures closures
        set ranked_players = ranked_count
        where closures.season_key = current_key;
      end if;
    end if;

    if not public.multiplayer_season_rewards_held(current_number) then
      awarded_count := awarded_count
        + public.grant_multiplayer_arena_season_medals(current_number);
    end if;

    select season_window.season_start, season_window.season_end, season_window.season_number
    into current_start, current_end, current_number
    from public.multiplayer_season_window_at(current_end) season_window;
  end loop;

  return awarded_count;
end;
$$;

-- The manual release of a held season. It grants the Passport medals now and the Arena
-- medals when the Arena closure exists. The hourly Arena job grants them later otherwise.
create or replace function public.release_multiplayer_season_rewards(p_season_number integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text;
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

  return public.grant_multiplayer_passport_season_medals(v_key)
    + public.grant_multiplayer_arena_season_medals(p_season_number);
end;
$$;

revoke all on function public.multiplayer_season_rewards_held(integer) from public, anon, authenticated;
revoke all on function public.grant_multiplayer_passport_season_medals(text) from public, anon, authenticated;
revoke all on function public.grant_multiplayer_arena_season_medals(integer) from public, anon, authenticated;
revoke all on function public.release_multiplayer_season_rewards(integer) from public, anon, authenticated;
revoke all on function public.award_multiplayer_season_rewards_with_global_lock() from public, anon, authenticated;
revoke all on function public.award_multiplayer_arena_season_rewards_with_global_lock() from public, anon, authenticated;
grant execute on function public.multiplayer_season_rewards_held(integer) to service_role;
grant execute on function public.grant_multiplayer_passport_season_medals(text) to service_role;
grant execute on function public.grant_multiplayer_arena_season_medals(integer) to service_role;
grant execute on function public.release_multiplayer_season_rewards(integer) to service_role;
grant execute on function public.award_multiplayer_season_rewards_with_global_lock() to service_role;
grant execute on function public.award_multiplayer_arena_season_rewards_with_global_lock() to service_role;

-- Undo the closure of 2026-10-18.
delete from public.multiplayer_series_assignments
where season_key = '2026-10-18';

delete from public.multiplayer_medal_awards
where season_key = 'passport-season-4'
  or (season_key = 'arena-season-4' and medal_key like 'arena_season_s4_%');

delete from public.multiplayer_season_ranking_snapshots where season_key = '2026-09-27';
delete from public.multiplayer_season_closures where season_key = '2026-09-27';
delete from public.multiplayer_arena_season_ranking_snapshots where season_key = 'arena-season-4';
delete from public.multiplayer_arena_season_closures where season_key = 'arena-season-4';

-- The caches hold season 5 rows. The lobby rebuilds the Arena cache on the next read.
delete from public.multiplayer_arena_status_cache where season_key = '2026-10-18';
select public.refresh_multiplayer_profile_season_cache();

commit;
