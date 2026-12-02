-- The lobby countdown never armed for small rooms: the TS minimum went back to 2
-- players, but this function kept the old hardcoded >= 4, so lobbyReadyAt was never
-- written and the client showed "timer starts when the room syncs" forever.
-- The minimum is now a parameter (default 2) so the two sides cannot drift silently.

-- Kill the 5-arg version first: keeping both would make the named-args RPC call ambiguous.
drop function if exists public.reconcile_multiplayer_room_presence(uuid, timestamptz, timestamptz, timestamptz, uuid);

create or replace function public.reconcile_multiplayer_room_presence(
  p_room_id uuid,
  p_stale_cutoff timestamptz,
  p_lobby_ready_cutoff timestamptz,
  p_now timestamptz default now(),
  p_leave_player_id uuid default null,
  p_min_humans integer default 2)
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
    if v_online_count >= p_min_humans then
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
  uuid, timestamptz, timestamptz, timestamptz, uuid, integer) from public, anon, authenticated;
grant execute on function public.reconcile_multiplayer_room_presence(
  uuid, timestamptz, timestamptz, timestamptz, uuid, integer) to service_role;
