-- A refusal that will not change on a new attempt must not use errcode 40001. PostgREST takes 40001
-- as a serialization failure and runs the transaction again with no limit, also after the caller
-- has gone: one heartbeat of a player who left held a connection and never got its answer.
--
-- PT409 makes PostgREST answer HTTP 409 at once. It is also the status that
-- record_multiplayer_draft_progress already sets for the refusals it returns as data (0151).
--
-- Every function below is its previous definition with 40001 changed to PT409 and nothing else.
-- The catch in record_multiplayer_draft_progress follows the code that its inner function raises. A
-- real serialization failure still has 40001 from PostgreSQL, and PostgREST still retries it.

-- Previous definition: 0202.
create or replace function public.multiplayer_presence_beat_unbudgeted(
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
  if v_room.engine_version not in (7, 8) then
    raise exception 'room-engine-version-mismatch' using errcode = 'PT409';
  end if;
  if v_player.draft_status = 'left' then
    if v_player.slot_number > v_room.capacity then
      raise exception 'draft-abandoned' using errcode = 'PT409';
    end if;
    raise exception 'player-left' using errcode = 'PT409';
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

revoke all on function public.multiplayer_presence_beat_unbudgeted(
  uuid, uuid, text, boolean, integer, timestamptz
) from public, anon, authenticated, service_role;

-- Previous definition: 0100 (as record_multiplayer_draft_progress; 0105 renamed it).
create or replace function public.record_multiplayer_draft_progress_unbudgeted(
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
    raise exception 'room-engine-version-mismatch' using errcode = 'PT409';
  end if;
  if v_room.settings ? 'draftInitialization' then
    raise exception 'draft-initializing' using errcode = 'PT409';
  end if;
  if v_player.draft_status = 'left' then
    if v_player.slot_number > v_room.capacity then
      raise exception 'draft-abandoned' using errcode = 'PT409';
    end if;
    raise exception 'player-left' using errcode = 'PT409';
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
    raise exception 'room-not-drafting' using errcode = 'PT409';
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

revoke all on function public.record_multiplayer_draft_progress_unbudgeted(
  uuid, uuid, text, integer, jsonb, integer
) from public, anon, authenticated, service_role;

-- Previous definition: 0151.
create or replace function public.record_multiplayer_draft_progress(
  p_room_id uuid,
  p_player_id uuid,
  p_token_hash text,
  p_picks_count integer,
  p_draft_ops jsonb,
  p_expected_engine_version integer,
  p_user_id uuid,
  p_now timestamptz,
  p_budget_limit integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_over boolean;
begin
  select budget.over into v_over
  from public.consume_multiplayer_user_budget(p_user_id, p_now, p_budget_limit) budget;
  if v_over then
    perform set_config('response.status', '429', true);
    return jsonb_build_object('error', 'rate-limit', 'message', 'rate-limit', 'code', 'P0001');
  end if;

  begin
    return public.record_multiplayer_draft_progress_unbudgeted(
    p_room_id,
    p_player_id,
    p_token_hash,
    p_picks_count,
    p_draft_ops,
    p_expected_engine_version
  );
  exception when sqlstate 'PT409' or sqlstate 'P0002' then
    if sqlerrm in ('draft-abandoned', 'player-left', 'player-not-found', 'room-engine-version-mismatch') then
      perform set_config('response.status', '409', true);
      return jsonb_build_object('error', sqlerrm, 'message', sqlerrm, 'code', sqlstate);
    end if;
    raise;
  end;
end;
$$;

revoke all on function public.record_multiplayer_draft_progress(
  uuid, uuid, text, integer, jsonb, integer, uuid, timestamptz, integer
) from public, anon, authenticated;
grant execute on function public.record_multiplayer_draft_progress(
  uuid, uuid, text, integer, jsonb, integer, uuid, timestamptz, integer
) to service_role;

-- Previous definition: 0043.
create or replace function public.commit_multiplayer_draft_confirmation(
  p_room_id uuid,
  p_player_id uuid,
  p_user_id uuid,
  p_started_at timestamptz,
  p_xi jsonb,
  p_average integer,
  p_now timestamptz default now()
)
returns setof public.multiplayer_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_player_id uuid;
  v_active_count integer;
  v_confirmed_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or p_average is null or p_average < 1 or p_average > 100
     or not (case when jsonb_typeof(p_xi) = 'array' then jsonb_array_length(p_xi) = 11 else false end) then
    raise exception 'invalid-draft-confirmation' using errcode = '22000';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found then raise exception 'room-not-found' using errcode = 'P0002'; end if;
  if v_room.status not in ('drafting', 'ready') or v_room.started_at is distinct from p_started_at
     or v_room.settings ? 'draftInitialization' or v_room.settings ? 'simulationClaim' then
    raise exception 'draft-confirmation-window-closed' using errcode = 'PT409';
  end if;

  update public.multiplayer_players set
    draft_status = 'confirmed', picks_count = 11, average = p_average, xi = p_xi,
    confirmed_at = p_now, last_seen_at = p_now
  where id = p_player_id and room_id = p_room_id and auth_user_id = p_user_id
    and is_cpu = false and draft_status <> 'left' and draft_status <> 'confirmed'
  returning id into v_player_id;
  if v_player_id is null then
    raise exception 'draft-confirmation-player-lost' using errcode = 'PT409';
  end if;

  if v_room.status = 'drafting' then
    select count(*), count(*) filter (where draft_status = 'confirmed')
    into v_active_count, v_confirmed_count
    from public.multiplayer_players
    where room_id = p_room_id and is_cpu = false and draft_status <> 'left';
    if v_active_count > 0 and v_confirmed_count >= v_active_count then
      update public.multiplayer_rooms set status = 'ready', updated_at = p_now
      where id = p_room_id
      returning * into v_room;
    end if;
  end if;
  return next v_room;
end;
$$;

revoke all on function public.commit_multiplayer_draft_confirmation(
  uuid, uuid, uuid, timestamptz, jsonb, integer, timestamptz
) from public, anon, authenticated;
grant execute on function public.commit_multiplayer_draft_confirmation(
  uuid, uuid, uuid, timestamptz, jsonb, integer, timestamptz
) to service_role;

-- Previous definition: 0036.
create or replace function public.complete_multiplayer_draft_initialization(
  p_room_id uuid, p_claim_token uuid, p_now timestamptz default now()
)
returns setof public.multiplayer_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_active_count integer;
  v_invalid_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found then raise exception 'room-not-found' using errcode = 'P0002'; end if;
  if v_room.status <> 'drafting'
     or v_room.settings#>>'{draftInitialization,token}' is distinct from p_claim_token::text then
    raise exception 'draft-initialization-lost' using errcode = 'PT409';
  end if;
  perform 1 from public.multiplayer_players where room_id = p_room_id for update;

  select count(*), count(*) filter (where not (
    case when jsonb_typeof(player.xi) = 'array' then jsonb_array_length(player.xi) >= 11 else false end
  ))
  into v_active_count, v_invalid_count
  from public.multiplayer_players player
  where player.room_id = p_room_id and player.draft_status <> 'left';

  if v_active_count <> v_room.capacity or v_invalid_count <> 0 then
    raise exception 'draft-initialization-incomplete' using errcode = '23514';
  end if;

  update public.multiplayer_players set
    draft_status = 'drafting', picks_count = 0, confirmed_at = null, last_seen_at = p_now
  where room_id = p_room_id and is_cpu = false and draft_status <> 'left';

  update public.multiplayer_rooms set
    settings = settings - 'draftInitialization', updated_at = p_now
  where id = p_room_id
  returning * into v_room;
  return next v_room;
end;
$$;

revoke all on function public.complete_multiplayer_draft_initialization(
  uuid, uuid, timestamptz
) from public, anon, authenticated;
grant execute on function public.complete_multiplayer_draft_initialization(
  uuid, uuid, timestamptz
) to service_role;

-- Previous definition: 0237.
create or replace function public.multiplayer_chat_send_unbudgeted(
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
    raise exception 'player-left' using errcode = 'PT409';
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

  -- The author is the account of the seat row read above, the one whose token was checked.
  insert into public.multiplayer_chat_messages (
    room_id,
    player_id,
    author_auth_user_id,
    display_name,
    is_member,
    body,
    client_message_id,
    created_at
  ) values (
    p_room_id,
    p_player_id,
    v_player.auth_user_id,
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

revoke all on function public.multiplayer_chat_send_unbudgeted(
  uuid, uuid, text, text, text, timestamptz
) from public, anon, authenticated, service_role;
