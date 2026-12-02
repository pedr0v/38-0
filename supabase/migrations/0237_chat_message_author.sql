-- Room chat: a message keeps the account that wrote it.
--
-- A chat message pointed at its author only through player_id, the row of the seat. In the lobby
-- that row goes to the next player once its owner leaves: claim_multiplayer_room_seat (0075) reuses
-- the 'left' row of the slot, with another auth_user_id, another display_name and a new joined_at,
-- and keeps the id. Everything that asked "who wrote this message" through the seat then answered
-- with the new occupant: the report of the message (multiplayer_chat_reports.author_auth_user_id),
-- the name reset (it renamed the messages of the account's seats) and the screen (badge, profile
-- link, mute, ban and name reset of the line).
--
-- 1. multiplayer_chat_messages.author_auth_user_id: the account that sent the message. Null means
--    the author is not known (a message from before this migration that could not be attributed).
--    Deleting the account deletes its messages, in whatever seat row they were written.
-- 2. multiplayer_chat_send writes it from the seat row whose token it has just checked.
-- 3. The messages that exist are attributed to the account that holds their seat row only when
--    they were sent after that account took the row (created_at >= joined_at). An older message of
--    the row belongs to someone who had it before, and stays without an author.
-- 4. admin_reset_display_name renames the messages the account wrote, wherever they are, and no
--    longer the messages of the seats the account holds now.
--
-- The file can be applied again: the second application changes nothing.

alter table public.multiplayer_chat_messages
  add column if not exists author_auth_user_id uuid references auth.users(id) on delete cascade;

comment on column public.multiplayer_chat_messages.author_auth_user_id is
  'The account that sent the message. player_id is the seat row, which the lobby gives to the next player. Null: not known.';

-- The name reset and the account deletion find the messages of one account.
create index if not exists multiplayer_chat_messages_author_idx
  on public.multiplayer_chat_messages (author_auth_user_id)
  where author_auth_user_id is not null;

-- The UPDATE would send one chat_changed broadcast per message (row trigger of 0036), and each one
-- makes every open client of the room read its chat again, for a change no client reads. The
-- trigger is off for this one statement. A DO block is one statement: if it fails, the trigger is
-- back on with everything else.
do $$
begin
  alter table public.multiplayer_chat_messages disable trigger broadcast_multiplayer_chat_invalidation;

  update public.multiplayer_chat_messages message
  set author_auth_user_id = seat.auth_user_id
  from public.multiplayer_players seat
  where seat.id = message.player_id
    and message.author_auth_user_id is null
    and seat.is_cpu = false
    and seat.auth_user_id is not null
    and message.created_at >= seat.joined_at;

  alter table public.multiplayer_chat_messages enable trigger broadcast_multiplayer_chat_invalidation;
end;
$$;

-- Previous definition: 0100 (as multiplayer_chat_send; 0105 renamed it and put the request budget
-- in front). The only change is author_auth_user_id in the INSERT.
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

-- Previous definition: 0166. The only change is the chat line: the messages the account wrote
-- (author_auth_user_id), instead of the messages of the seat rows the account holds now. A message
-- without an author keeps its name: nobody knows whose it is.
create or replace function public.admin_reset_display_name(p_user_id uuid, p_actor_id uuid)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_previous text;
  v_name text;
begin
  select display_name into v_previous from public.profiles where id = p_user_id for update;
  if not found then raise exception 'profile-not-found'; end if;
  if p_actor_id is null then raise exception 'invalid-admin-actor'; end if;
  loop
    v_name := 'Jogador' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));
    begin
      update public.profiles set display_name = v_name, display_name_changed_at = null where id = p_user_id;
      exit;
    exception when unique_violation then
      -- Generate another name if a profile already uses this name.
    end;
  end loop;
  update public.multiplayer_chat_messages set display_name = v_name
    where author_auth_user_id = p_user_id;
  update public.multiplayer_players set display_name = v_name where auth_user_id = p_user_id;
  update public.multiplayer_results set display_name = v_name where user_id = p_user_id;
  update public.daily_challenge_scores set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_series_assignments set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_classic_ranking_snapshot set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_season_ranking_snapshots set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_arena_season_ranking_snapshots set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_season_standings set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_arena_standings set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_competition_daily_standings set display_name = v_name where user_id = p_user_id;
  update public.weekend_league_standings set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_user_daily_stats
    set goal_display_name = case when goal_display_name is null then null else v_name end,
        assist_display_name = case when assist_display_name is null then null else v_name end
    where user_id = p_user_id;
  insert into public.display_name_resets(user_id, actor_id, previous_name, replacement_name)
    values (p_user_id, p_actor_id, v_previous, v_name);
  return v_name;
end;
$$;
revoke all on function public.admin_reset_display_name(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_reset_display_name(uuid, uuid) to service_role;
