alter table public.multiplayer_results
  add column human_count integer;

create or replace function public.multiplayer_overall_ranking(
  period text default 'all',
  limit_n integer default 20,
  caller uuid default null,
  offset_n integer default 0
)
returns table (
  rank bigint,
  user_id uuid,
  display_name text,
  is_member boolean,
  total_points bigint,
  titles bigint,
  rooms_played bigint
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case when coalesce($1, 'all') in ('all', 'month', 'week', 'day') then coalesce($1, 'all') else 'all' end as period_name,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  post_cutoff_eligible as (
    select results.*,
      date_trunc('week', results.created_at at time zone 'America/Sao_Paulo') as scoring_week,
      public.multiplayer_result_points(results.final_rank)::numeric
        * greatest(coalesce(results.human_count, 0) - 1, 0)::numeric as raw_points
    from public.multiplayer_results results
    where results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
      and results.created_at >= '2026-07-20 00:00 America/Sao_Paulo'::timestamptz
  ),
  post_cutoff_tiered as (
    select post_cutoff_eligible.*,
      row_number() over (
        partition by post_cutoff_eligible.user_id, post_cutoff_eligible.scoring_week
        order by post_cutoff_eligible.raw_points desc,
          post_cutoff_eligible.created_at asc, post_cutoff_eligible.id asc
      ) as rn
    from post_cutoff_eligible
  ),
  post_cutoff_scoped as (
    select post_cutoff_tiered.*
    from post_cutoff_tiered cross join params
    where params.period_name = 'all'
      or (params.period_name = 'day'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
      or (params.period_name = 'week'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
      or (params.period_name = 'month'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
  ),
  legacy_scoped as (
    select results.*
    from public.multiplayer_results results cross join params
    where params.period_name = 'all'
      and results.server_verified is true
      and results.engine_version >= 2
      and results.created_at < '2026-07-20 00:00 America/Sao_Paulo'::timestamptz
  ),
  post_cutoff_totals as (
    select post_cutoff_scoped.user_id,
      -- Floor once after the numeric sum so fractional room credit is deterministic and no
      -- per-room rounding can accumulate differently across equivalent result sets.
      floor(sum(
        post_cutoff_scoped.raw_points
        * power(0.5::numeric, floor((post_cutoff_scoped.rn - 1)::numeric / 10::numeric))
      ))::bigint as total_points
    from post_cutoff_scoped
    group by post_cutoff_scoped.user_id
  ),
  legacy_totals as (
    select legacy_scoped.user_id,
      least(sum(legacy_scoped.points)::bigint, 50::bigint) as total_points
    from legacy_scoped
    group by legacy_scoped.user_id
  ),
  activity as (
    select post_cutoff_scoped.user_id, post_cutoff_scoped.display_name,
      post_cutoff_scoped.is_member, post_cutoff_scoped.final_rank,
      post_cutoff_scoped.created_at, post_cutoff_scoped.id
    from post_cutoff_scoped
    union all
    select legacy_scoped.user_id, legacy_scoped.display_name,
      legacy_scoped.is_member, legacy_scoped.final_rank,
      legacy_scoped.created_at, legacy_scoped.id
    from legacy_scoped
  ),
  totals as (
    select activity.user_id,
      (coalesce(post_cutoff_totals.total_points, 0)
        + coalesce(legacy_totals.total_points, 0))::bigint as total_points,
      count(*) filter (where activity.final_rank = 1)::bigint as titles,
      count(*)::bigint as rooms_played
    from activity
    left join post_cutoff_totals on post_cutoff_totals.user_id = activity.user_id
    left join legacy_totals on legacy_totals.user_id = activity.user_id
    group by activity.user_id, post_cutoff_totals.total_points, legacy_totals.total_points
  ),
  latest_profile as (
    select distinct on (activity.user_id)
      activity.user_id, activity.display_name, activity.is_member
    from activity
    order by activity.user_id, activity.created_at desc, activity.id desc
  ),
  ranked as (
    select row_number() over (
      order by totals.total_points desc, totals.titles desc, totals.rooms_played asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, latest_profile.display_name, latest_profile.is_member,
    totals.total_points, totals.titles, totals.rooms_played
    from totals join latest_profile on latest_profile.user_id = totals.user_id
  ),
  page_rows as (
    select ranked.*
    from ranked
    order by ranked.rank
    limit (select params.limit_value from params)
    offset (select params.offset_value from params)
  ),
  caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select * from page_rows union all select * from caller_row order by rank;
$$;

revoke execute on function public.multiplayer_overall_ranking(text, integer, uuid, integer) from public;
grant execute on function public.multiplayer_overall_ranking(text, integer, uuid, integer) to anon, authenticated;

create or replace function public.reconcile_multiplayer_room_presence(
  p_room_id uuid,
  p_stale_cutoff timestamptz,
  p_lobby_ready_cutoff timestamptz,
  p_now timestamptz default now(),
  p_leave_player_id uuid default null
)
returns setof public.multiplayer_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_active_count integer;
  v_online_count integer;
  v_host_is_fresh boolean;
  v_outgoing_host_is_creator boolean;
  v_next_host_is_creator boolean;
  v_next_host uuid;
  v_creator_player uuid;
  v_settings jsonb;
  v_init_claimed_at timestamptz;
  v_host_reassigned_at timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_room_id is null or p_stale_cutoff is null or p_lobby_ready_cutoff is null then
    raise exception 'invalid-presence-reconciliation' using errcode = '22000';
  end if;

  -- Use the same per-room lock as seat claiming, then lock the presence rows before deciding that a
  -- player is stale. A concurrent heartbeat either wins first and is observed, or waits until this
  -- reconciliation has made one coherent room decision.
  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found then raise exception 'room-not-found' using errcode = 'P0002'; end if;
  if v_room.status = 'finished' then return next v_room; return; end if;
  if v_room.settings ? 'draftInitialization' then
    begin
      v_init_claimed_at := nullif(v_room.settings#>>'{draftInitialization,claimedAt}', '')::timestamptz;
    exception when invalid_text_representation or datetime_field_overflow then
      v_init_claimed_at := null;
    end;
    -- A normal initializer owns the room without interference. If its Edge invocation disappears,
    -- the lease eventually expires and this same locked transaction removes every partial CPU/fallback
    -- write before reopening the lobby. Fifteen minutes is beyond the function's normal work window.
    if v_init_claimed_at is not null and v_init_claimed_at > p_now - interval '15 minutes' then
      return next v_room;
      return;
    end if;
    perform 1 from public.multiplayer_players where room_id = p_room_id for update;
    perform 1 from public.multiplayer_presence where room_id = p_room_id for update;
    delete from public.multiplayer_players where room_id = p_room_id and is_cpu = true;
    update public.multiplayer_players set
      draft_status = 'joined', picks_count = 0, average = null, xi = null, confirmed_at = null
    where room_id = p_room_id and is_cpu = false and draft_status <> 'left';
    v_settings := coalesce(v_room.settings, '{}'::jsonb)
      - 'draftInitialization' - 'lobbyReadyAt';
    if v_room.status is distinct from 'lobby'
       or v_room.started_at is not null
       or v_room.settings is distinct from v_settings then
      update public.multiplayer_rooms set
        status = 'lobby', started_at = null, settings = v_settings, updated_at = p_now
      where id = p_room_id
        and (
          status is distinct from 'lobby'
          or started_at is not null
          or settings is distinct from v_settings
        )
      returning * into v_room;
    end if;
  else
    perform 1 from public.multiplayer_players where room_id = p_room_id for update;
    perform 1 from public.multiplayer_presence where room_id = p_room_id for update;
  end if;

  if v_room.status = 'lobby' then
    if p_leave_player_id is not null then
      update public.multiplayer_players set draft_status = 'left', last_seen_at = p_now
      where id = p_leave_player_id and room_id = p_room_id and is_cpu = false
        and draft_status <> 'left';
    end if;

    update public.multiplayer_players player set draft_status = 'left', last_seen_at = p_now
    where player.room_id = p_room_id and player.is_cpu = false and player.draft_status <> 'left'
      and coalesce(
        (select case when presence.updated_at >= player.last_seen_at
          then presence.last_seen_at else player.last_seen_at end
         from public.multiplayer_presence presence where presence.player_id = player.id),
        player.last_seen_at
      ) < p_stale_cutoff;
  end if;

  select count(*) into v_active_count
  from public.multiplayer_players player
  where player.room_id = p_room_id and player.is_cpu = false and player.draft_status <> 'left';

  select count(*) into v_online_count
  from public.multiplayer_players player
  left join public.multiplayer_presence presence on presence.player_id = player.id
  where player.room_id = p_room_id and player.is_cpu = false and player.draft_status <> 'left'
    and (case when presence.updated_at >= player.last_seen_at
      then presence.last_seen_at else player.last_seen_at end) >=
      case when v_room.status = 'lobby' then p_lobby_ready_cutoff else p_stale_cutoff end;

  if v_active_count = 0 or (v_room.status <> 'lobby' and v_online_count = 0) then
    if v_room.status is distinct from 'finished' or v_room.host_player_id is not null then
      update public.multiplayer_rooms set
        status = 'finished', host_player_id = null, updated_at = p_now
      where id = p_room_id
        and (status is distinct from 'finished' or host_player_id is not null)
      returning * into v_room;
    end if;
    return next v_room;
    return;
  end if;

  select exists (
    select 1
    from public.multiplayer_players player
    left join public.multiplayer_presence presence on presence.player_id = player.id
    where player.id = v_room.host_player_id and player.room_id = p_room_id
      and player.is_cpu = false and player.draft_status <> 'left'
      and (case when presence.updated_at >= player.last_seen_at
        then presence.last_seen_at else player.last_seen_at end) >= p_stale_cutoff
  ) into v_host_is_fresh;

  select exists (
    select 1
    from public.multiplayer_players player
    where player.id = v_room.host_player_id and player.room_id = p_room_id
      and player.is_cpu = false
      and player.auth_user_id = v_room.creator_auth_user_id
  ) into v_outgoing_host_is_creator;

  if v_host_is_fresh then
    v_next_host := v_room.host_player_id;
  else
    select player.id into v_next_host
    from public.multiplayer_players player
    left join public.multiplayer_presence presence on presence.player_id = player.id
    where player.room_id = p_room_id and player.is_cpu = false and player.draft_status <> 'left'
    order by ((case when presence.updated_at >= player.last_seen_at
      then presence.last_seen_at else player.last_seen_at end) >= p_stale_cutoff) desc,
      player.slot_number, player.joined_at
    limit 1;
  end if;

  select exists (
    select 1
    from public.multiplayer_players player
    where player.id = v_next_host and player.room_id = p_room_id
      and player.is_cpu = false
      and player.auth_user_id = v_room.creator_auth_user_id
  ) into v_next_host_is_creator;

  v_settings := coalesce(v_room.settings, '{}'::jsonb);
  if v_next_host is distinct from v_room.host_player_id
     and v_outgoing_host_is_creator
     and not v_next_host_is_creator then
    v_settings := jsonb_set(v_settings, '{hostReassignedAt}', to_jsonb(p_now), true);
  end if;
  if v_room.status = 'lobby' and v_settings ? 'hostReassignedAt' then
    begin
      v_host_reassigned_at := nullif(v_settings->>'hostReassignedAt', '')::timestamptz;
    exception when invalid_text_representation or datetime_field_overflow then
      v_host_reassigned_at := null;
    end;
    if v_host_reassigned_at is not null
       and v_host_reassigned_at <= p_now
       and v_host_reassigned_at >= p_now - interval '2 minutes' then
      select player.id into v_creator_player
      from public.multiplayer_players player
      where player.room_id = p_room_id and player.is_cpu = false
        and player.auth_user_id = v_room.creator_auth_user_id
        and player.draft_status <> 'left'
      order by player.slot_number, player.joined_at, player.id
      limit 1;
      if v_creator_player is not null then
        v_next_host := v_creator_player;
        v_settings := v_settings - 'hostReassignedAt';
      end if;
    end if;
  end if;
  if v_room.status = 'lobby' then
    if v_online_count >= 4 then
      if nullif(v_settings->>'lobbyReadyAt', '') is null then
        v_settings := jsonb_set(v_settings, '{lobbyReadyAt}', to_jsonb(p_now), true);
      end if;
    else
      v_settings := v_settings - 'lobbyReadyAt';
    end if;
  end if;

  if v_next_host is distinct from v_room.host_player_id or v_settings is distinct from v_room.settings then
    update public.multiplayer_rooms set
      host_player_id = v_next_host, settings = v_settings, updated_at = p_now
    where id = p_room_id
      and (host_player_id is distinct from v_next_host or settings is distinct from v_settings)
    returning * into v_room;
  end if;
  return next v_room;
end;
$$;

revoke execute on function public.reconcile_multiplayer_room_presence(
  uuid, timestamptz, timestamptz, timestamptz, uuid
) from public, anon, authenticated;
grant execute on function public.reconcile_multiplayer_room_presence(
  uuid, timestamptz, timestamptz, timestamptz, uuid
) to service_role;
