-- Move public room cleanup to scheduled database work.
-- The list RPC reads one stable snapshot and does not lock room rows.

create or replace function public.list_public_multiplayer_rooms(p_now timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with lobby_candidates as (
    select room.*, 'lobby'::text as list_kind
    from public.multiplayer_rooms room
    where room.visibility = 'public'
      and room.engine_version = 5
      and room.status = 'lobby'
    order by room.created_at desc
    limit 20
  ),
  active_candidates as (
    select room.*, 'active'::text as list_kind
    from public.multiplayer_rooms room
    where room.visibility = 'public'
      and room.engine_version = 5
      and room.status in ('drafting', 'ready', 'live')
    order by room.updated_at desc
    limit 20
  ),
  candidates as (
    select * from lobby_candidates
    union all
    select * from active_candidates
  ),
  counted as (
    select candidate.*,
      coalesce(humans.human_count, 0)::integer as human_count,
      coalesce(humans.online_humans, 0)::integer as online_humans,
      host.display_name as host_name,
      coalesce(host.is_member, false) as host_is_member,
      coalesce(host.is_admin, false) as host_is_admin,
      public.multiplayer_room_daily_challenge(candidate.settings) as daily_challenge
    from candidates candidate
    left join lateral (
      select
        count(*)::integer as human_count,
        count(*) filter (
          where case
            when presence.updated_at >= player.last_seen_at then presence.last_seen_at
            else player.last_seen_at
          end >= p_now - case
            when candidate.status = 'lobby' then interval '90 seconds'
            else interval '3 minutes'
          end
        )::integer as online_humans
      from public.multiplayer_players player
      left join public.multiplayer_presence presence on presence.player_id = player.id
      where player.room_id = candidate.id
        and player.is_cpu = false
        and player.draft_status <> 'left'
    ) humans on true
    left join lateral (
      select player.display_name, player.is_member, player.is_admin
      from public.multiplayer_players player
      where player.id = candidate.host_player_id
        and player.room_id = candidate.id
        and player.is_cpu = false
        and player.draft_status <> 'left'
      limit 1
    ) host on true
  ),
  shaped as (
    select counted.list_kind,
      counted.online_humans,
      counted.updated_at,
      jsonb_build_object(
        'room', jsonb_build_object(
          'id', counted.id,
          'code', counted.code,
          'competition', counted.competition,
          'capacity', counted.capacity,
          'status', counted.status,
          'settings', jsonb_build_object(
            'lobbyReadyAt', nullif(btrim(counted.settings->>'lobbyReadyAt'), ''),
            'stars', coalesce(counted.settings->'stars' = 'true'::jsonb, false),
            'encyclopedia', coalesce(
              counted.settings->'encyclopedia' = 'true'::jsonb,
              false
            ),
            'dailyChallenge', counted.daily_challenge
          ),
          'updated_at', counted.updated_at
        ),
        'humanCount', counted.human_count,
        'onlineHumans', counted.online_humans,
        'memberRoom', coalesce(
          counted.settings->'memberRoom' = 'true'::jsonb,
          false
        ) or counted.host_is_member,
        'hostName', counted.host_name,
        'hostIsMember', counted.host_is_member,
        'hostIsAdmin', counted.host_is_admin
      ) as summary
    from counted
    where (counted.list_kind = 'lobby' and counted.online_humans > 0)
      or (
        counted.list_kind = 'active'
        and (
          counted.online_humans > 0
          or counted.settings ? 'draftInitialization'
        )
      )
  )
  select jsonb_build_object(
    'rooms', coalesce(
      jsonb_agg(shaped.summary order by shaped.online_humans desc, shaped.updated_at desc)
        filter (where shaped.list_kind = 'lobby'),
      '[]'::jsonb
    ),
    'activeRooms', coalesce(
      jsonb_agg(shaped.summary order by shaped.online_humans desc, shaped.updated_at desc)
        filter (where shaped.list_kind = 'active'),
      '[]'::jsonb
    )
  )
  from shaped;
$$;

revoke all on function public.list_public_multiplayer_rooms(timestamptz)
  from public, anon, authenticated;
grant execute on function public.list_public_multiplayer_rooms(timestamptz)
  to service_role;

create or replace function public.reconcile_stale_public_multiplayer_rooms(
  p_now timestamptz
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room record;
  v_reconciled integer := 0;
begin
  if p_now is null then
    raise exception 'invalid-reconcile-time' using errcode = '22023';
  end if;

  -- Cron has no request JWT. This local claim lets the service-only RPC validate this call.
  perform set_config('request.jwt.claim.role', 'service_role', true);
  for v_room in
    with lobby_candidates as (
      select room.*
      from public.multiplayer_rooms room
      where room.visibility = 'public'
        and room.engine_version = 5
        and room.status = 'lobby'
      order by room.created_at desc
      limit 20
    ), active_candidates as (
      select room.*
      from public.multiplayer_rooms room
      where room.visibility = 'public'
        and room.engine_version = 5
        and room.status in ('drafting', 'ready', 'live')
      order by room.updated_at desc
      limit 20
    ), candidates as (
      select * from lobby_candidates
      union all
      select * from active_candidates
    )
    select candidate.id,
      public.multiplayer_room_min_humans(candidate.settings) as min_humans
    from candidates candidate
    left join lateral (
      select count(*) filter (
        where case
          when presence.updated_at >= player.last_seen_at then presence.last_seen_at
          else player.last_seen_at
        end >= p_now - case
          when candidate.status = 'lobby' then interval '90 seconds'
          else interval '3 minutes'
        end
      )::integer as online_humans
      from public.multiplayer_players player
      left join public.multiplayer_presence presence on presence.player_id = player.id
      where player.room_id = candidate.id
        and player.is_cpu = false
        and player.draft_status <> 'left'
    ) humans on true
    where (
        (candidate.status = 'lobby' and coalesce(humans.online_humans, 0) = 0)
        or (
          candidate.status in ('drafting', 'ready', 'live')
          and not (candidate.settings ? 'draftInitialization')
        )
      )
    order by candidate.updated_at
  loop
    perform public.reconcile_multiplayer_room_presence(
      v_room.id,
      p_now - interval '3 minutes',
      p_now - interval '90 seconds',
      p_now,
      null,
      v_room.min_humans
    );
    v_reconciled := v_reconciled + 1;
  end loop;
  return v_reconciled;
end;
$$;

revoke all on function public.reconcile_stale_public_multiplayer_rooms(timestamptz)
  from public, anon, authenticated;
grant execute on function public.reconcile_stale_public_multiplayer_rooms(timestamptz)
  to service_role;

create or replace function public.prune_multiplayer_rooms(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_incompatible integer := 0;
  v_abandoned integer := 0;
  v_deleted integer := 0;
begin
  if p_now is null then
    raise exception 'invalid-prune-time' using errcode = '22023';
  end if;

  with targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.engine_version <> 5
      and room.status in ('lobby', 'drafting', 'ready', 'live')
    order by room.updated_at
    limit 100
    for update skip locked
  )
  update public.multiplayer_rooms room
  set status = 'finished',
      host_player_id = null,
      live_state = null,
      settings = '{}'::jsonb,
      updated_at = p_now
  from targets
  where room.id = targets.id;
  get diagnostics v_incompatible = row_count;

  with targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.status in ('lobby', 'drafting', 'ready', 'live')
      and room.updated_at < p_now - interval '6 hours'
    order by room.updated_at
    limit 100
    for update skip locked
  )
  update public.multiplayer_rooms room
  set status = 'finished',
      host_player_id = null,
      live_state = null,
      settings = '{}'::jsonb,
      updated_at = p_now
  from targets
  where room.id = targets.id;
  get diagnostics v_abandoned = row_count;

  with targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.status = 'finished'
      and room.updated_at < p_now - interval '5 minutes'
    order by room.updated_at
    limit 100
    for update skip locked
  )
  -- Room deletion cascades to players, presence, and chat.
  delete from public.multiplayer_rooms room
  using targets
  where room.id = targets.id;
  get diagnostics v_deleted = row_count;

  return jsonb_build_object(
    'incompatible_closed', v_incompatible,
    'abandoned_closed', v_abandoned,
    'finished_deleted', v_deleted
  );
end;
$$;

revoke all on function public.prune_multiplayer_rooms(timestamptz)
  from public, anon, authenticated;
grant execute on function public.prune_multiplayer_rooms(timestamptz)
  to service_role;

-- Keep request-time reward checks fast when no closed window needs work.
-- The private implementations keep the existing global locks.

do $$
begin
  if to_regprocedure(
       'public.award_multiplayer_season_rewards()'
     ) is not null
     and to_regprocedure(
       'public.award_multiplayer_season_rewards_with_global_lock()'
     ) is null then
    alter function public.award_multiplayer_season_rewards()
      rename to award_multiplayer_season_rewards_with_global_lock;
  end if;
end;
$$;

alter function public.award_multiplayer_season_rewards_with_global_lock()
  set search_path = '';
revoke all on function public.award_multiplayer_season_rewards_with_global_lock()
  from public, anon, authenticated, service_role;

create or replace function public.award_multiplayer_season_rewards()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settlement_cutoff timestamptz := now() - interval '1 hour';
  v_start timestamptz := '2026-08-06T18:29:39Z'::timestamptz;
  v_end timestamptz := '2026-08-22T03:00:00Z'::timestamptz;
  v_key text;
begin
  while v_end <= v_settlement_cutoff loop
    v_key := to_char(v_start at time zone 'America/Sao_Paulo', 'YYYY-MM-DD');
    if not exists (
      select 1
      from public.multiplayer_season_closures closure
      where closure.season_key = v_key
    ) then
      if not public.multiplayer_has_unsettled_rooms(v_start, v_end, null) then
        return public.award_multiplayer_season_rewards_with_global_lock();
      end if;
    end if;
    v_start := v_end;
    v_end := v_end + interval '15 days';
  end loop;
  return 0;
end;
$$;

revoke all on function public.award_multiplayer_season_rewards()
  from public, anon, authenticated;
grant execute on function public.award_multiplayer_season_rewards()
  to service_role;

do $$
begin
  if to_regprocedure(
       'public.award_multiplayer_daily_arena_champions(date)'
     ) is not null
     and to_regprocedure(
       'public.award_multiplayer_daily_arena_champions_with_global_lock(date)'
     ) is null then
    alter function public.award_multiplayer_daily_arena_champions(date)
      rename to award_multiplayer_daily_arena_champions_with_global_lock;
  end if;
end;
$$;

alter function public.award_multiplayer_daily_arena_champions_with_global_lock(date)
  set search_path = '';
revoke all on function public.award_multiplayer_daily_arena_champions_with_global_lock(date)
  from public, anon, authenticated, service_role;

create or replace function public.award_multiplayer_daily_arena_champions(
  p_through_date date default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_launch_date constant date := date '2026-08-06';
  v_latest_closed_date date :=
    (now() at time zone 'America/Sao_Paulo')::date - 1;
  v_cutoff_date date;
  v_day date;
  v_season_number integer;
  v_arena_number integer;
  v_challenge_key text;
begin
  v_cutoff_date := least(
    coalesce(p_through_date, v_latest_closed_date),
    v_latest_closed_date
  );
  if v_cutoff_date < v_launch_date then
    return 0;
  end if;

  for v_day in
    select arena_day::date
    from generate_series(v_launch_date, v_cutoff_date, interval '1 day') arena_day
  loop
    v_season_number := public.multiplayer_arena_season_number(v_day);
    v_arena_number := (v_day - v_launch_date) + 1;
    v_challenge_key := 'multi-daily:' || v_day::text;
    if not exists (
      select 1
      from public.multiplayer_medal_awards award
      where award.medal_key = public.multiplayer_arena_placement_medal_key(
          v_season_number,
          v_arena_number,
          1
        )
        and award.season_key = 'arena-season-' || v_season_number::text
    ) and exists (
      select 1
      from public.multiplayer_results result
      join public.multiplayer_daily_attempts attempt
        on attempt.user_id = result.user_id
        and attempt.room_id = result.room_id
        and attempt.challenge_key = result.daily_challenge_key
        and attempt.attempt_number = result.daily_attempt
      where result.daily_challenge_key = v_challenge_key
        and coalesce(result.season_started_at, result.created_at) >=
          v_day::timestamp at time zone 'America/Sao_Paulo'
        and coalesce(result.season_started_at, result.created_at) <
          (v_day + 1)::timestamp at time zone 'America/Sao_Paulo'
        and result.server_verified is true
        and result.engine_version >= 2
        and result.human_count >= 4
        and result.daily_attempt between 1 and 3
    ) and not public.multiplayer_has_unsettled_rooms(
      v_day::timestamp at time zone 'America/Sao_Paulo',
      (v_day + 1)::timestamp at time zone 'America/Sao_Paulo',
      v_challenge_key
    ) then
      return public.award_multiplayer_daily_arena_champions_with_global_lock(
        p_through_date
      );
    end if;
  end loop;
  return 0;
end;
$$;

revoke all on function public.award_multiplayer_daily_arena_champions(date)
  from public, anon, authenticated;
grant execute on function public.award_multiplayer_daily_arena_champions(date)
  to service_role;

do $$
begin
  if to_regprocedure(
       'public.award_multiplayer_arena_season_rewards()'
     ) is not null
     and to_regprocedure(
       'public.award_multiplayer_arena_season_rewards_with_global_lock()'
     ) is null then
    alter function public.award_multiplayer_arena_season_rewards()
      rename to award_multiplayer_arena_season_rewards_with_global_lock;
  end if;
end;
$$;

alter function public.award_multiplayer_arena_season_rewards_with_global_lock()
  set search_path = '';
revoke all on function public.award_multiplayer_arena_season_rewards_with_global_lock()
  from public, anon, authenticated, service_role;

create or replace function public.award_multiplayer_arena_season_rewards()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settlement_cutoff timestamptz := now() - interval '1 hour';
  v_start timestamptz := '2026-08-06T18:29:39Z'::timestamptz;
  v_end timestamptz := '2026-08-22T03:00:00Z'::timestamptz;
  v_number integer := 1;
  v_key text;
begin
  while v_end <= v_settlement_cutoff loop
    v_key := 'arena-season-' || v_number::text;
    if not exists (
      select 1
      from public.multiplayer_arena_season_closures closure
      where closure.season_key = v_key
    ) then
      if exists (
        select 1
        from public.multiplayer_season_closures passport_closure
        where passport_closure.season_number = v_number
          and passport_closure.season_start = v_start
          and passport_closure.season_end = v_end
      ) or not public.multiplayer_has_unsettled_rooms(v_start, v_end, null) then
        return public.award_multiplayer_arena_season_rewards_with_global_lock();
      end if;
    elsif exists (
      select 1
      from public.multiplayer_arena_season_ranking_snapshots snapshot
      where snapshot.season_key = v_key
        and snapshot.rank <= 10
        and not exists (
          select 1
          from public.multiplayer_medal_awards award
          where award.user_id = snapshot.user_id
            and award.medal_key = public.multiplayer_arena_season_reward_medal_key(
              v_number,
              snapshot.rank::integer
            )
            and award.season_key = v_key
        )
    ) then
      return public.award_multiplayer_arena_season_rewards_with_global_lock();
    end if;
    v_start := v_end;
    v_end := v_end + interval '15 days';
    v_number := v_number + 1;
  end loop;
  return 0;
end;
$$;

revoke all on function public.award_multiplayer_arena_season_rewards()
  from public, anon, authenticated;
grant execute on function public.award_multiplayer_arena_season_rewards()
  to service_role;

select cron.schedule(
  'reconcile-stale-public-multiplayer-rooms',
  '*/5 * * * *',
  $cron$select public.reconcile_stale_public_multiplayer_rooms(now());$cron$
);

select cron.schedule(
  'prune-multiplayer-rooms',
  '*/15 * * * *',
  $cron$select public.prune_multiplayer_rooms(now());$cron$
);
