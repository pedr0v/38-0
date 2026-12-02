-- Keep high-frequency multiplayer writes inside one database transaction.
-- The Edge Function remains the only caller for these service-role RPCs.

create or replace function public.multiplayer_room_daily_challenge(p_settings jsonb)
returns jsonb
language plpgsql
immutable
security definer
set search_path = ''
as $$
declare
  v_value jsonb := coalesce(p_settings, '{}'::jsonb)->'dailyChallenge';
  v_key text;
  v_date text;
  v_competition text;
  v_family text;
  v_formation_id text;
  v_play_style text;
  v_number numeric;
  v_capacity numeric;
begin
  if jsonb_typeof(v_value) is distinct from 'object' then
    return null;
  end if;

  v_key := nullif(btrim(v_value->>'key'), '');
  v_date := nullif(btrim(v_value->>'date'), '');
  v_competition := v_value->>'competition';
  v_family := v_value->>'family';
  v_formation_id := nullif(btrim(v_value->>'formationId'), '');
  v_play_style := case
    when v_value->>'playStyle' in ('defensive', 'offensive') then v_value->>'playStyle'
    else 'balanced'
  end;

  if v_competition not in (
       'worldcup', 'brasileirao', 'champions', 'worldcup2026',
       'english', 'libertadores', 'brasileirao2026', 'euro'
     )
     or v_key is null
     or v_date is null
     or v_formation_id is null
     or v_key <> 'multi-daily:' || v_date
     or v_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or jsonb_typeof(v_value->'number') is distinct from 'number'
     or jsonb_typeof(v_value->'capacity') is distinct from 'number' then
    return null;
  end if;

  begin
    v_number := (v_value->>'number')::numeric;
    v_capacity := (v_value->>'capacity')::numeric;
  exception
    when numeric_value_out_of_range or invalid_text_representation then
      return null;
  end;
  if v_number <> trunc(v_number) or v_capacity <> trunc(v_capacity) then
    return null;
  end if;

  if v_family not in (
       'worldcup', 'brasileirao', 'english', 'champions', 'libertadores', 'euro'
     ) then
    v_family := case
      when v_competition in ('worldcup', 'worldcup2026') then 'worldcup'
      when v_competition in ('brasileirao', 'brasileirao2026') then 'brasileirao'
      else v_competition
    end;
  end if;

  return jsonb_build_object(
    'key', v_key,
    'date', v_date,
    'number', v_number,
    'competition', v_competition,
    'family', v_family,
    'capacity', v_capacity,
    'formationId', v_formation_id,
    'playStyle', v_play_style,
    'stars', coalesce(v_value->'stars' = 'true'::jsonb, false),
    'minimumHumans', 4,
    'attemptLimit', 2
  );
end;
$$;

revoke all on function public.multiplayer_room_daily_challenge(jsonb)
  from public, anon, authenticated;
grant execute on function public.multiplayer_room_daily_challenge(jsonb)
  to service_role;

create or replace function public.multiplayer_room_min_humans(p_settings jsonb)
returns integer
language sql
immutable
security definer
set search_path = ''
as $$
  select case
    when public.multiplayer_room_daily_challenge(p_settings) is not null then 4
    else 2
  end;
$$;

revoke all on function public.multiplayer_room_min_humans(jsonb)
  from public, anon, authenticated;
grant execute on function public.multiplayer_room_min_humans(jsonb)
  to service_role;

create or replace function public.multiplayer_draft_ops_valid(p_ops jsonb)
returns boolean
language plpgsql
immutable
security definer
set search_path = ''
as $$
declare
  v_op jsonb;
  v_player_index numeric;
  v_slot_index numeric;
begin
  if jsonb_typeof(p_ops) is distinct from 'array'
     or jsonb_array_length(p_ops) > 80 then
    return false;
  end if;

  for v_op in select value from jsonb_array_elements(p_ops)
  loop
    if jsonb_typeof(v_op) is distinct from 'array' then
      return false;
    end if;
    if v_op->>0 = 'r' and jsonb_array_length(v_op) = 1 then
      continue;
    end if;
    if v_op->>0 is distinct from 'p'
       or jsonb_array_length(v_op) <> 3
       or jsonb_typeof(v_op->1) is distinct from 'number'
       or jsonb_typeof(v_op->2) is distinct from 'number' then
      return false;
    end if;
    v_player_index := (v_op->>1)::numeric;
    v_slot_index := (v_op->>2)::numeric;
    if v_player_index < 0 or v_player_index <> trunc(v_player_index)
       or v_slot_index < 0 or v_slot_index <> trunc(v_slot_index) then
      return false;
    end if;
  end loop;
  return true;
exception
  when numeric_value_out_of_range or invalid_text_representation then
    return false;
end;
$$;

revoke all on function public.multiplayer_draft_ops_valid(jsonb)
  from public, anon, authenticated;
grant execute on function public.multiplayer_draft_ops_valid(jsonb)
  to service_role;

create or replace function public.multiplayer_draft_ops_prefix(
  p_prefix jsonb,
  p_ops jsonb
)
returns boolean
language plpgsql
immutable
security definer
set search_path = ''
as $$
declare
  v_index integer;
begin
  if not public.multiplayer_draft_ops_valid(p_prefix)
     or not public.multiplayer_draft_ops_valid(p_ops)
     or jsonb_array_length(p_prefix) > jsonb_array_length(p_ops) then
    return false;
  end if;
  if jsonb_array_length(p_prefix) = 0 then
    return true;
  end if;
  for v_index in 0..jsonb_array_length(p_prefix) - 1
  loop
    if p_prefix->v_index is distinct from p_ops->v_index then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

revoke all on function public.multiplayer_draft_ops_prefix(jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.multiplayer_draft_ops_prefix(jsonb, jsonb)
  to service_role;

create or replace function public.record_multiplayer_draft_progress(
  p_room_id uuid,
  p_player_id uuid,
  p_token_hash text,
  p_picks_count integer,
  p_draft_ops jsonb,
  p_expected_engine_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_joined record;
  v_room public.multiplayer_rooms%rowtype;
  v_player public.multiplayer_players%rowtype;
  v_updated public.multiplayer_players%rowtype;
  v_stored_ops jsonb;
  v_next_ops jsonb;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_room_id is null or p_player_id is null or nullif(p_token_hash, '') is null
     or p_picks_count is null or p_expected_engine_version is null then
    raise exception 'invalid-progress' using errcode = '22023';
  end if;

  select room as room_row, player as player_row
  into v_joined
  from public.multiplayer_rooms room
  join public.multiplayer_players player on player.room_id = room.id
  where room.id = p_room_id
    and player.id = p_player_id
    and player.guest_token_hash = p_token_hash
    and player.is_cpu = false
  for update of player;

  if not found then
    raise exception 'player-not-found' using errcode = 'P0002';
  end if;
  v_room := v_joined.room_row;
  v_player := v_joined.player_row;
  if v_room.engine_version <> p_expected_engine_version then
    raise exception 'room-engine-version-mismatch' using errcode = '40001';
  end if;
  if v_room.settings ? 'draftInitialization' then
    raise exception 'draft-initializing' using errcode = '40001';
  end if;
  if v_player.draft_status = 'left' then
    if v_player.slot_number > v_room.capacity then
      raise exception 'draft-abandoned' using errcode = '40001';
    end if;
    raise exception 'player-left' using errcode = '40001';
  end if;
  if v_room.status = 'ready' or v_player.draft_status = 'confirmed' then
    update public.multiplayer_players
    set last_seen_at = now()
    where id = p_player_id and room_id = p_room_id;
    return jsonb_build_object(
      'updated', false,
      'status', v_room.status,
      'draft_status', v_player.draft_status,
      'picks_count', v_player.picks_count
    );
  end if;
  if v_room.status <> 'drafting' then
    raise exception 'room-not-drafting' using errcode = '40001';
  end if;

  v_stored_ops := case
    when public.multiplayer_draft_ops_valid(v_player.draft_ops) then v_player.draft_ops
    else '[]'::jsonb
  end;
  v_next_ops := v_stored_ops;
  if public.multiplayer_draft_ops_valid(p_draft_ops)
     and jsonb_array_length(p_draft_ops) > 0
     and jsonb_array_length(p_draft_ops) > jsonb_array_length(v_stored_ops)
     and public.multiplayer_draft_ops_prefix(v_stored_ops, p_draft_ops) then
    v_next_ops := p_draft_ops;
  end if;

  update public.multiplayer_players player
  set draft_status = 'drafting',
      picks_count = greatest(player.picks_count, greatest(0, least(11, p_picks_count))),
      draft_ops = v_next_ops,
      last_seen_at = now()
  from public.multiplayer_rooms room
  where player.id = p_player_id
    and player.room_id = p_room_id
    and player.guest_token_hash = p_token_hash
    and player.is_cpu = false
    and player.draft_status not in ('left', 'confirmed')
    and room.id = player.room_id
    and room.status = 'drafting'
    and room.engine_version = p_expected_engine_version
    and not (room.settings ? 'draftInitialization')
  returning player.* into v_updated;

  if v_updated.id is null then
    return jsonb_build_object(
      'updated', false,
      'status', v_room.status,
      'draft_status', v_player.draft_status,
      'picks_count', v_player.picks_count
    );
  end if;
  return jsonb_build_object(
    'updated', true,
    'status', 'drafting',
    'draft_status', v_updated.draft_status,
    'picks_count', v_updated.picks_count
  );
end;
$$;

revoke all on function public.record_multiplayer_draft_progress(
  uuid, uuid, text, integer, jsonb, integer
) from public, anon, authenticated;
grant execute on function public.record_multiplayer_draft_progress(
  uuid, uuid, text, integer, jsonb, integer
) to service_role;

-- A caller must hold the standard room advisory lock before it calls this helper.
create or replace function public.set_multiplayer_lobby_readiness(
  p_room_id uuid,
  p_now timestamptz,
  p_min_humans integer
)
returns table (room public.multiplayer_rooms, changed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_settings jsonb;
  v_online_count integer;
begin
  select source.* into v_room
  from public.multiplayer_rooms source
  where source.id = p_room_id
  for update;
  if not found then
    raise exception 'room-not-found' using errcode = 'P0002';
  end if;
  if v_room.status <> 'lobby' then
    room := v_room;
    changed := false;
    return next;
    return;
  end if;

  select count(*) into v_online_count
  from public.multiplayer_players player
  left join public.multiplayer_presence presence on presence.player_id = player.id
  where player.room_id = p_room_id
    and player.is_cpu = false
    and player.draft_status <> 'left'
    and case
      when presence.updated_at >= player.last_seen_at then presence.last_seen_at
      else player.last_seen_at
    end >= p_now - interval '90 seconds';

  v_settings := coalesce(v_room.settings, '{}'::jsonb);
  if v_online_count >= greatest(coalesce(p_min_humans, 2), 1) then
    if nullif(v_settings->>'lobbyReadyAt', '') is null then
      v_settings := jsonb_set(v_settings, '{lobbyReadyAt}', to_jsonb(p_now), true);
    end if;
  else
    v_settings := v_settings - 'lobbyReadyAt';
  end if;

  changed := v_settings is distinct from v_room.settings;
  if changed then
    update public.multiplayer_rooms target
    set settings = v_settings,
        updated_at = p_now
    where target.id = p_room_id
    returning target.* into v_room;
  end if;
  room := v_room;
  return next;
end;
$$;

revoke all on function public.set_multiplayer_lobby_readiness(uuid, timestamptz, integer)
  from public, anon, authenticated;
grant execute on function public.set_multiplayer_lobby_readiness(uuid, timestamptz, integer)
  to service_role;

-- Keep reconciliation and heartbeat on one lobby readiness implementation.
create or replace function public.reconcile_multiplayer_room_presence(
  p_room_id uuid,
  p_stale_cutoff timestamptz,
  p_lobby_ready_cutoff timestamptz,
  p_now timestamptz default now(),
  p_leave_player_id uuid default null,
  p_min_humans integer default 2
)
returns setof public.multiplayer_rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_ready_room public.multiplayer_rooms%rowtype;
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

  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select source.* into v_room
  from public.multiplayer_rooms source
  where source.id = p_room_id
  for update;
  if not found then raise exception 'room-not-found' using errcode = 'P0002'; end if;
  if v_room.status = 'finished' then return next v_room; return; end if;

  if v_room.settings ? 'draftInitialization' then
    begin
      v_init_claimed_at := nullif(
        v_room.settings#>>'{draftInitialization,claimedAt}', ''
      )::timestamptz;
    exception
      when invalid_text_representation or datetime_field_overflow then
        v_init_claimed_at := null;
    end;
    if v_init_claimed_at is not null
       and v_init_claimed_at > p_now - interval '15 minutes' then
      return next v_room;
      return;
    end if;
    perform 1 from public.multiplayer_players where room_id = p_room_id for update;
    perform 1 from public.multiplayer_presence where room_id = p_room_id for update;
    delete from public.multiplayer_players where room_id = p_room_id and is_cpu = true;
    update public.multiplayer_players
    set draft_status = 'joined',
        picks_count = 0,
        average = null,
        xi = null,
        confirmed_at = null
    where room_id = p_room_id and is_cpu = false and draft_status <> 'left';
    v_settings := coalesce(v_room.settings, '{}'::jsonb)
      - 'draftInitialization' - 'lobbyReadyAt';
    if v_room.status is distinct from 'lobby'
       or v_room.started_at is not null
       or v_room.settings is distinct from v_settings then
      update public.multiplayer_rooms target
      set status = 'lobby',
          started_at = null,
          settings = v_settings,
          updated_at = p_now
      where target.id = p_room_id
        and (
          target.status is distinct from 'lobby'
          or target.started_at is not null
          or target.settings is distinct from v_settings
        )
      returning target.* into v_room;
    end if;
  else
    perform 1 from public.multiplayer_players where room_id = p_room_id for update;
    perform 1 from public.multiplayer_presence where room_id = p_room_id for update;
  end if;

  if v_room.status = 'lobby' then
    if p_leave_player_id is not null then
      update public.multiplayer_players
      set draft_status = 'left', last_seen_at = p_now
      where id = p_leave_player_id
        and room_id = p_room_id
        and is_cpu = false
        and draft_status <> 'left';
    end if;

    update public.multiplayer_players player
    set draft_status = 'left', last_seen_at = p_now
    where player.room_id = p_room_id
      and player.is_cpu = false
      and player.draft_status <> 'left'
      and coalesce(
        (
          select case
            when presence.updated_at >= player.last_seen_at then presence.last_seen_at
            else player.last_seen_at
          end
          from public.multiplayer_presence presence
          where presence.player_id = player.id
        ),
        player.last_seen_at
      ) < p_stale_cutoff;
  end if;

  select count(*) into v_active_count
  from public.multiplayer_players player
  where player.room_id = p_room_id
    and player.is_cpu = false
    and player.draft_status <> 'left';

  select count(*) into v_online_count
  from public.multiplayer_players player
  left join public.multiplayer_presence presence on presence.player_id = player.id
  where player.room_id = p_room_id
    and player.is_cpu = false
    and player.draft_status <> 'left'
    and case
      when presence.updated_at >= player.last_seen_at then presence.last_seen_at
      else player.last_seen_at
    end >= case
      when v_room.status = 'lobby' then p_lobby_ready_cutoff
      else p_stale_cutoff
    end;

  if v_active_count = 0 or (v_room.status <> 'lobby' and v_online_count = 0) then
    if v_room.status is distinct from 'finished' or v_room.host_player_id is not null then
      update public.multiplayer_rooms target
      set status = 'finished', host_player_id = null, updated_at = p_now
      where target.id = p_room_id
        and (target.status is distinct from 'finished' or target.host_player_id is not null)
      returning target.* into v_room;
    end if;
    return next v_room;
    return;
  end if;

  select exists (
    select 1
    from public.multiplayer_players player
    left join public.multiplayer_presence presence on presence.player_id = player.id
    where player.id = v_room.host_player_id
      and player.room_id = p_room_id
      and player.is_cpu = false
      and player.draft_status <> 'left'
      and case
        when presence.updated_at >= player.last_seen_at then presence.last_seen_at
        else player.last_seen_at
      end >= p_stale_cutoff
  ) into v_host_is_fresh;

  select exists (
    select 1
    from public.multiplayer_players player
    where player.id = v_room.host_player_id
      and player.room_id = p_room_id
      and player.is_cpu = false
      and player.auth_user_id = v_room.creator_auth_user_id
  ) into v_outgoing_host_is_creator;

  if v_host_is_fresh then
    v_next_host := v_room.host_player_id;
  else
    select player.id into v_next_host
    from public.multiplayer_players player
    left join public.multiplayer_presence presence on presence.player_id = player.id
    where player.room_id = p_room_id
      and player.is_cpu = false
      and player.draft_status <> 'left'
    order by (
      case
        when presence.updated_at >= player.last_seen_at then presence.last_seen_at
        else player.last_seen_at
      end >= p_stale_cutoff
    ) desc,
      player.slot_number,
      player.joined_at
    limit 1;
  end if;

  select exists (
    select 1
    from public.multiplayer_players player
    where player.id = v_next_host
      and player.room_id = p_room_id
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
    exception
      when invalid_text_representation or datetime_field_overflow then
        v_host_reassigned_at := null;
    end;
    if v_host_reassigned_at is not null
       and v_host_reassigned_at <= p_now
       and v_host_reassigned_at >= p_now - interval '2 minutes' then
      select player.id into v_creator_player
      from public.multiplayer_players player
      where player.room_id = p_room_id
        and player.is_cpu = false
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

  if v_next_host is distinct from v_room.host_player_id
     or v_settings is distinct from v_room.settings then
    update public.multiplayer_rooms target
    set host_player_id = v_next_host,
        settings = v_settings,
        updated_at = p_now
    where target.id = p_room_id
      and (
        target.host_player_id is distinct from v_next_host
        or target.settings is distinct from v_settings
      )
    returning target.* into v_room;
  end if;

  if v_room.status = 'lobby' then
    select ready.room into v_ready_room
    from public.set_multiplayer_lobby_readiness(
      p_room_id,
      p_now,
      p_min_humans
    ) ready;
    v_room := v_ready_room;
  end if;
  return next v_room;
end;
$$;

revoke all on function public.reconcile_multiplayer_room_presence(
  uuid, timestamptz, timestamptz, timestamptz, uuid, integer
) from public, anon, authenticated;
grant execute on function public.reconcile_multiplayer_room_presence(
  uuid, timestamptz, timestamptz, timestamptz, uuid, integer
) to service_role;

create or replace function public.multiplayer_presence_beat(
  p_room_id uuid,
  p_player_id uuid,
  p_token_hash text,
  p_idle boolean,
  p_idle_for_ms integer,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_joined record;
  v_readiness record;
  v_room public.multiplayer_rooms%rowtype;
  v_ready_room public.multiplayer_rooms%rowtype;
  v_player public.multiplayer_players%rowtype;
  v_idle_for_ms integer;
  v_last_seen_at timestamptz;
  v_after_online integer := 0;
  v_min_humans integer;
  v_lobby_ready_changed boolean := false;
  v_settle_due boolean;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_room_id is null or p_player_id is null or nullif(p_token_hash, '') is null
     or p_now is null then
    raise exception 'invalid-session' using errcode = '22023';
  end if;

  select room as room_row, player as player_row
  into v_joined
  from public.multiplayer_rooms room
  join public.multiplayer_players player on player.room_id = room.id
  where room.id = p_room_id
    and player.id = p_player_id
    and player.guest_token_hash = p_token_hash
    and player.is_cpu = false;
  if not found then
    raise exception 'player-not-found' using errcode = 'P0002';
  end if;
  v_room := v_joined.room_row;
  v_player := v_joined.player_row;
  if v_room.engine_version <> 5 then
    raise exception 'room-engine-version-mismatch' using errcode = '40001';
  end if;
  if v_player.draft_status = 'left' then
    if v_player.slot_number > v_room.capacity then
      raise exception 'draft-abandoned' using errcode = '40001';
    end if;
    raise exception 'player-left' using errcode = '40001';
  end if;

  -- Reference elapsed milliseconds follow the TypeScript helper.
  -- Active inputs 0, 1, 90000, and 600000 use 0.
  -- Idle inputs -1, 0, 89999, 90000, 120000, and 599999 use 91000.
  -- Idle inputs 600000 and 900000 use 181000.
  v_idle_for_ms := greatest(0, least(coalesce(p_idle_for_ms, 0), 600000));
  v_last_seen_at := case
    when coalesce(p_idle, false) is not true then p_now
    when v_idle_for_ms >= 600000 then p_now - interval '181 seconds'
    else p_now - interval '91 seconds'
  end;
  v_settle_due := coalesce(p_idle, false) and v_idle_for_ms >= 600000;
  v_min_humans := public.multiplayer_room_min_humans(v_room.settings);

  insert into public.multiplayer_presence (
    player_id,
    room_id,
    last_seen_at,
    idle,
    updated_at
  ) values (
    p_player_id,
    p_room_id,
    v_last_seen_at,
    coalesce(p_idle, false),
    p_now
  )
  on conflict (player_id) do update
  set room_id = excluded.room_id,
      last_seen_at = excluded.last_seen_at,
      idle = excluded.idle,
      updated_at = excluded.updated_at;

  if v_room.status = 'lobby' then
    select count(*) into v_after_online
    from public.multiplayer_players player
    left join public.multiplayer_presence presence on presence.player_id = player.id
    where player.room_id = p_room_id
      and player.is_cpu = false
      and player.draft_status <> 'left'
      and case
        when presence.updated_at >= player.last_seen_at then presence.last_seen_at
        else player.last_seen_at
      end >= p_now - interval '90 seconds';

    if (
         nullif(coalesce(v_room.settings, '{}'::jsonb)->>'lobbyReadyAt', '')
           is not null
       ) is distinct from (v_after_online >= v_min_humans) then
      perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
      select ready.room as room_row, ready.changed as changed
      into v_readiness
      from public.set_multiplayer_lobby_readiness(
        p_room_id,
        p_now,
        v_min_humans
      ) ready;
      v_ready_room := v_readiness.room_row;
      v_lobby_ready_changed := v_readiness.changed;
      v_room := v_ready_room;
    end if;
  end if;

  return jsonb_build_object(
    'status', v_room.status,
    'lobby_ready_changed', v_lobby_ready_changed,
    'settle_due', v_settle_due
  );
end;
$$;

revoke all on function public.multiplayer_presence_beat(
  uuid, uuid, text, boolean, integer, timestamptz
) from public, anon, authenticated;
grant execute on function public.multiplayer_presence_beat(
  uuid, uuid, text, boolean, integer, timestamptz
) to service_role;

create or replace function public.multiplayer_chat_send(
  p_room_id uuid,
  p_player_id uuid,
  p_token_hash text,
  p_body text,
  p_client_message_id text,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_joined record;
  v_room public.multiplayer_rooms%rowtype;
  v_player public.multiplayer_players%rowtype;
  v_message public.multiplayer_chat_messages%rowtype;
  v_banned_until timestamptz;
  v_ban_exists boolean;
  v_recent_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_room_id is null or p_player_id is null or nullif(p_token_hash, '') is null
     or nullif(btrim(p_body), '') is null or p_now is null then
    raise exception 'invalid-chat-message' using errcode = '22023';
  end if;

  select room as room_row, player as player_row
  into v_joined
  from public.multiplayer_rooms room
  join public.multiplayer_players player on player.room_id = room.id
  where room.id = p_room_id
    and player.id = p_player_id
    and player.guest_token_hash = p_token_hash
    and player.is_cpu = false;
  if not found then
    raise exception 'player-not-found' using errcode = 'P0002';
  end if;
  v_room := v_joined.room_row;
  v_player := v_joined.player_row;
  if v_player.draft_status = 'left' then
    raise exception 'player-left' using errcode = '40001';
  end if;
  if v_player.auth_user_id is null then
    raise exception 'session-owner-mismatch' using errcode = '42501';
  end if;

  select true, ban.banned_until
  into v_ban_exists, v_banned_until
  from public.multiplayer_chat_bans ban
  where ban.auth_user_id = v_player.auth_user_id;
  if coalesce(v_ban_exists, false)
     and (v_banned_until is null or v_banned_until > p_now) then
    if v_banned_until is null then
      raise exception 'chat_banned' using errcode = '42501';
    end if;
    raise exception 'chat_banned:%', v_banned_until using errcode = '42501';
  end if;
  if coalesce(v_ban_exists, false) and v_banned_until is not null then
    delete from public.multiplayer_chat_bans
    where auth_user_id = v_player.auth_user_id
      and banned_until = v_banned_until;
  end if;

  if p_client_message_id is not null then
    select message.* into v_message
    from public.multiplayer_chat_messages message
    where message.room_id = p_room_id
      and message.client_message_id = p_client_message_id;
    if found then
      return jsonb_build_object('message', to_jsonb(v_message));
    end if;
  end if;

  select count(*) into v_recent_count
  from public.multiplayer_chat_messages message
  where message.player_id = p_player_id
    and message.created_at > p_now - interval '10 seconds';
  if v_recent_count >= 2 then
    raise exception 'chat_rate_limited' using errcode = 'P0001';
  end if;

  insert into public.multiplayer_chat_messages (
    room_id,
    player_id,
    display_name,
    is_member,
    body,
    client_message_id,
    created_at
  ) values (
    p_room_id,
    p_player_id,
    v_player.display_name,
    v_player.is_member,
    p_body,
    p_client_message_id,
    p_now
  )
  on conflict (room_id, client_message_id)
    where client_message_id is not null
  do nothing
  returning * into v_message;

  if v_message.id is null and p_client_message_id is not null then
    select message.* into v_message
    from public.multiplayer_chat_messages message
    where message.room_id = p_room_id
      and message.client_message_id = p_client_message_id;
  end if;
  if v_message.id is null then
    raise exception 'chat-send-failed' using errcode = 'P0001';
  end if;

  update public.multiplayer_players
  set last_seen_at = p_now
  where id = p_player_id and room_id = p_room_id;
  return jsonb_build_object('message', to_jsonb(v_message));
end;
$$;

revoke all on function public.multiplayer_chat_send(
  uuid, uuid, text, text, text, timestamptz
) from public, anon, authenticated;
grant execute on function public.multiplayer_chat_send(
  uuid, uuid, text, text, text, timestamptz
) to service_role;

create unique index if not exists multiplayer_chat_messages_client_message_idx
  on public.multiplayer_chat_messages (room_id, client_message_id)
  where client_message_id is not null;

create index if not exists multiplayer_chat_messages_room_created_id_idx
  on public.multiplayer_chat_messages (room_id, created_at, id);

drop index if exists public.multiplayer_chat_messages_room_created_idx;

drop trigger if exists broadcast_multiplayer_player_state on public.multiplayer_players;
create trigger broadcast_multiplayer_player_state
  after update of slot_number, display_name, formation_id, draft_status,
    average, xi, confirmed_at, is_member, is_admin on public.multiplayer_players
  for each row
  when (
    old.slot_number is distinct from new.slot_number
    or old.display_name is distinct from new.display_name
    or old.formation_id is distinct from new.formation_id
    or old.draft_status is distinct from new.draft_status
    or old.average is distinct from new.average
    or old.xi is distinct from new.xi
    or old.confirmed_at is distinct from new.confirmed_at
    or old.is_member is distinct from new.is_member
    or old.is_admin is distinct from new.is_admin
  )
  execute function public.broadcast_multiplayer_invalidation();
