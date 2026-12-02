\set ON_ERROR_STOP on
-- Moderation name resets (0234). The admin and a chat moderator reset the name of an account and
-- the name of its club. The function refuses everyone else, refuses the protected targets to a
-- moderator, and writes one audit row for each reset.
begin;

create function pg_temp.reset_error(
  p_actor uuid,
  p_is_admin boolean,
  p_kind text,
  p_target_user uuid,
  p_room uuid,
  p_target_player uuid,
  p_admin_email text default 'admin-0234@example.invalid'
)
returns text
language plpgsql
as $$
begin
  perform public.moderation_reset_name(p_actor, p_is_admin, p_admin_email, p_kind, p_target_user, p_room, p_target_player);
  return null;
exception when others then
  return sqlerrm;
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000023401', 'admin-0234@example.invalid'),
  ('00000000-0000-4000-8000-000000023402', 'moderator-0234@example.invalid'),
  ('00000000-0000-4000-8000-000000023403', 'other-moderator-0234@example.invalid'),
  ('00000000-0000-4000-8000-000000023404', 'troll-0234@example.invalid'),
  ('00000000-0000-4000-8000-000000023405', 'bystander-0234@example.invalid');

insert into public.profiles (id, display_name) values
  ('00000000-0000-4000-8000-000000023401', 'Admin 0234'),
  ('00000000-0000-4000-8000-000000023402', 'Moderator 0234'),
  ('00000000-0000-4000-8000-000000023403', 'Other Moderator 0234'),
  ('00000000-0000-4000-8000-000000023404', 'Troll 0234'),
  ('00000000-0000-4000-8000-000000023405', 'Bystander 0234')
on conflict (id) do update set display_name = excluded.display_name;

update public.profiles
set club_identity = jsonb_build_object(
  'clubName', 'Bad Club 0234', 'initials', 'BAD', 'stadium', 'Bad Arena 0234',
  'shape', 'round', 'primary', '#112233', 'secondary', '#445566', 'pitch', 'striped',
  'title', 'coach', 'entrance', 'none', 'hideFrame', false, 'featuredMedalKey', null)
where id = '00000000-0000-4000-8000-000000023404';

insert into public.multiplayer_chat_moderators (auth_user_id, created_by) values
  ('00000000-0000-4000-8000-000000023402', 'db-verify'),
  ('00000000-0000-4000-8000-000000023403', 'db-verify');

insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, creator_auth_user_id, engine_version, created_at, updated_at
) values
  ('10000000-0000-4000-8000-000000023400', 'DBNAME', 'public',
   'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby',
   234, '{}', '00000000-0000-4000-8000-000000023404', 8, now(), now()),
  ('10000000-0000-4000-8000-000000023409', 'DBNAM2', 'public',
   'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby',
   234, '{}', '00000000-0000-4000-8000-000000023405', 8, now(), now());

-- Seats of the first room: the admin (without the flag on the seat), another moderator, the troll,
-- a bystander whose seat carries the admin flag, and a CPU. The acting moderator holds no seat: he
-- only watches the room. The second room holds one more seat of the troll.
insert into public.multiplayer_players (
  id, room_id, slot_number, display_name, guest_token_hash, auth_user_id, is_admin, is_cpu,
  last_seen_at, joined_at
) values
  ('20000000-0000-4000-8000-000000023401', '10000000-0000-4000-8000-000000023400', 1, 'Admin 0234', 't1',
   '00000000-0000-4000-8000-000000023401', false, false, now(), now()),
  ('20000000-0000-4000-8000-000000023403', '10000000-0000-4000-8000-000000023400', 3, 'Other Moderator 0234', 't3',
   '00000000-0000-4000-8000-000000023403', false, false, now(), now()),
  ('20000000-0000-4000-8000-000000023404', '10000000-0000-4000-8000-000000023400', 4, 'Troll 0234', 't4',
   '00000000-0000-4000-8000-000000023404', false, false, now(), now()),
  ('20000000-0000-4000-8000-000000023405', '10000000-0000-4000-8000-000000023400', 5, 'Bystander 0234', 't5',
   '00000000-0000-4000-8000-000000023405', true, false, now(), now()),
  ('20000000-0000-4000-8000-000000023406', '10000000-0000-4000-8000-000000023400', 6, 'CPU 06', 'cpu-token',
   null, false, true, now(), now()),
  ('20000000-0000-4000-8000-000000023414', '10000000-0000-4000-8000-000000023409', 1, 'Troll 0234', 't14',
   '00000000-0000-4000-8000-000000023404', false, false, now(), now());

-- Two messages in the seat row of the troll: his own, and one of the bystander, who had the row
-- before him (the lobby gives the row of a player who left to the next one, 0075). A message
-- belongs to its author (0237), not to whoever holds the row.
insert into public.multiplayer_chat_messages (room_id, player_id, author_auth_user_id, display_name, body, created_at)
values
  ('10000000-0000-4000-8000-000000023400', '20000000-0000-4000-8000-000000023404',
   '00000000-0000-4000-8000-000000023404', 'Troll 0234', 'hello', now()),
  ('10000000-0000-4000-8000-000000023400', '20000000-0000-4000-8000-000000023404',
   '00000000-0000-4000-8000-000000023405', 'Bystander 0234', 'written before the troll took the row', now() - interval '1 minute');

do $$
declare
  v_admin uuid := '00000000-0000-4000-8000-000000023401';
  v_mod uuid := '00000000-0000-4000-8000-000000023402';
  v_other_mod uuid := '00000000-0000-4000-8000-000000023403';
  v_troll uuid := '00000000-0000-4000-8000-000000023404';
  v_bystander uuid := '00000000-0000-4000-8000-000000023405';
  v_room uuid := '10000000-0000-4000-8000-000000023400';
  v_room2 uuid := '10000000-0000-4000-8000-000000023409';
  v_admin_seat uuid := '20000000-0000-4000-8000-000000023401';
  v_other_mod_seat uuid := '20000000-0000-4000-8000-000000023403';
  v_troll_seat uuid := '20000000-0000-4000-8000-000000023404';
  v_flagged_seat uuid := '20000000-0000-4000-8000-000000023405';
  v_cpu_seat uuid := '20000000-0000-4000-8000-000000023406';
  v_troll_seat2 uuid := '20000000-0000-4000-8000-000000023414';
  v_sig text := 'public.moderation_reset_name(uuid, boolean, text, text, uuid, uuid, uuid)';
  v_result jsonb;
  v_log public.moderation_name_resets%rowtype;
  v_identity jsonb;
  v_name text;
  v_error text;
  v_found jsonb;
begin
  -- Clients get no access to the table or the functions.
  if has_table_privilege('anon', 'public.moderation_name_resets', 'select')
     or has_table_privilege('authenticated', 'public.moderation_name_resets', 'select')
     or has_table_privilege('authenticated', 'public.moderation_name_resets', 'insert') then
    raise exception 'moderation name resets: the log is visible to clients';
  end if;
  if has_function_privilege('anon', v_sig, 'execute')
     or has_function_privilege('authenticated', v_sig, 'execute')
     or has_function_privilege('anon', 'public.moderation_find_users(text)', 'execute')
     or has_function_privilege('authenticated', 'public.moderation_find_users(text)', 'execute') then
    raise exception 'moderation name resets: clients can call the functions';
  end if;
  if not has_function_privilege('service_role', v_sig, 'execute')
     or not has_function_privilege('service_role', 'public.moderation_find_users(text)', 'execute') then
    raise exception 'moderation name resets: the edge functions cannot call the functions';
  end if;

  -- An ordinary account is refused, for both names, by seat and by account id.
  v_error := pg_temp.reset_error(v_bystander, false, 'display_name', null, v_room, v_troll_seat);
  if v_error is distinct from 'forbidden' then raise exception 'moderation name resets: a non-moderator reset a name: %', v_error; end if;
  v_error := pg_temp.reset_error(v_bystander, false, 'club_name', null, v_room, v_troll_seat);
  if v_error is distinct from 'forbidden' then raise exception 'moderation name resets: a non-moderator reset a club name: %', v_error; end if;
  v_error := pg_temp.reset_error(v_bystander, false, 'display_name', v_troll, null, null);
  if v_error is distinct from 'forbidden' then raise exception 'moderation name resets: a non-moderator reset a name by account id: %', v_error; end if;
  -- The admin flag of the request alone is not enough: the account must be the admin account.
  v_error := pg_temp.reset_error(v_bystander, true, 'display_name', v_troll, null, null);
  if v_error is distinct from 'forbidden' then raise exception 'moderation name resets: the admin flag alone reset a name: %', v_error; end if;
  if exists (select 1 from public.moderation_name_resets where target_auth_user_id = v_troll)
     or (select display_name from public.profiles where id = v_troll) <> 'Troll 0234' then
    raise exception 'moderation name resets: a refused reset wrote something';
  end if;

  -- Bad requests.
  v_error := pg_temp.reset_error(v_mod, false, 'nickname', null, v_room, v_troll_seat);
  if v_error is distinct from 'invalid-reset-name' then raise exception 'moderation name resets: unknown kind accepted: %', v_error; end if;
  v_error := pg_temp.reset_error(v_mod, false, 'display_name', null, v_room, v_troll_seat, '  ');
  if v_error is distinct from 'invalid-admin-email' then raise exception 'moderation name resets: empty admin e-mail accepted: %', v_error; end if;
  v_error := pg_temp.reset_error(v_mod, false, 'display_name', null, v_room, v_cpu_seat);
  if v_error is distinct from 'invalid-reset-name-target' then raise exception 'moderation name resets: CPU seat accepted: %', v_error; end if;
  v_error := pg_temp.reset_error(v_mod, false, 'display_name', null, v_room2, v_troll_seat);
  if v_error is distinct from 'invalid-reset-name-target' then raise exception 'moderation name resets: seat of another room accepted: %', v_error; end if;
  -- A moderator acts on a seat, never on an account id.
  v_error := pg_temp.reset_error(v_mod, false, 'display_name', v_troll, null, null);
  if v_error is distinct from 'forbidden' then raise exception 'moderation name resets: a moderator reset a name by account id: %', v_error; end if;

  -- Protected targets of a moderator: the admin (by e-mail), a seat with the admin flag, another
  -- moderator.
  v_error := pg_temp.reset_error(v_mod, false, 'display_name', null, v_room, v_admin_seat);
  if v_error is distinct from 'chat-moderation-protected-target' then raise exception 'moderation name resets: a moderator reset the admin: %', v_error; end if;
  v_error := pg_temp.reset_error(v_mod, false, 'club_name', null, v_room, v_flagged_seat);
  if v_error is distinct from 'chat-moderation-protected-target' then raise exception 'moderation name resets: a moderator reset an admin seat: %', v_error; end if;
  v_error := pg_temp.reset_error(v_mod, false, 'display_name', null, v_room, v_other_mod_seat);
  if v_error is distinct from 'chat-moderation-protected-target' then raise exception 'moderation name resets: a moderator reset a moderator: %', v_error; end if;
  v_error := pg_temp.reset_error(v_other_mod, false, 'club_name', null, v_room, v_other_mod_seat);
  if v_error is distinct from 'chat-moderation-protected-target' then raise exception 'moderation name resets: a moderator reset himself: %', v_error; end if;

  -- A moderator who only watches the room (no seat) resets the club name of a seated player.
  v_result := public.moderation_reset_name(v_mod, false, 'admin-0234@example.invalid', 'club_name', null, v_room, v_troll_seat);
  select club_identity into v_identity from public.profiles where id = v_troll;
  if v_identity->>'clubName' <> '' or v_identity->>'initials' <> '' or v_identity->>'stadium' <> '' then
    raise exception 'moderation name resets: the club name was not emptied: %', v_identity;
  end if;
  if v_identity->>'shape' <> 'round' or v_identity->>'primary' <> '#112233' or v_identity->>'pitch' <> 'striped' then
    raise exception 'moderation name resets: the club reset changed more than the texts: %', v_identity;
  end if;
  if (v_result->>'changed')::boolean is not true or v_result->>'auth_user_id' <> v_troll::text then
    raise exception 'moderation name resets: wrong club reset answer: %', v_result;
  end if;
  select * into v_log from public.moderation_name_resets where id = (v_result->>'log_id')::bigint;
  if not found
     or v_log.actor_auth_user_id <> v_mod or v_log.actor_role <> 'moderator'
     or v_log.actor_email <> 'moderator-0234@example.invalid'
     or v_log.target_auth_user_id <> v_troll or v_log.kind <> 'club_name'
     or v_log.previous <> jsonb_build_object('clubName', 'Bad Club 0234', 'initials', 'BAD', 'stadium', 'Bad Arena 0234')
     or v_log.replacement <> '' or v_log.room_id <> v_room or v_log.room_code <> 'DBNAME'
     or v_log.target_player_id <> v_troll_seat or v_log.created_at is null then
    raise exception 'moderation name resets: wrong club reset log row: %', to_jsonb(v_log);
  end if;
  -- The second reset of an empty club changes nothing and logs nothing.
  v_result := public.moderation_reset_name(v_mod, false, 'admin-0234@example.invalid', 'club_name', null, v_room, v_troll_seat);
  if (v_result->>'changed')::boolean is not false or v_result->>'log_id' is not null
     or (select count(*) from public.moderation_name_resets where target_auth_user_id = v_troll) <> 1 then
    raise exception 'moderation name resets: an empty club was reset again: %', v_result;
  end if;

  -- The moderator resets the name: the account, every seat and the chat follow.
  v_result := public.moderation_reset_name(v_mod, false, 'admin-0234@example.invalid', 'display_name', null, v_room, v_troll_seat);
  v_name := v_result->>'display_name';
  if v_name is null or v_name !~ '^Jogador[0-9A-F]{16}$' then
    raise exception 'moderation name resets: the new name is not the neutral default: %', v_result;
  end if;
  if (select display_name from public.profiles where id = v_troll) <> v_name
     or exists (select 1 from public.multiplayer_players where auth_user_id = v_troll and display_name <> v_name)
     or (select count(*) from public.multiplayer_players where auth_user_id = v_troll) <> 2
     or exists (select 1 from public.multiplayer_chat_messages where author_auth_user_id = v_troll and display_name <> v_name)
     or not exists (select 1 from public.multiplayer_chat_messages where author_auth_user_id = v_troll) then
    raise exception 'moderation name resets: a copy of the old name stayed';
  end if;
  -- The message another account wrote in the row the troll holds now keeps the name of its author.
  if (select display_name from public.multiplayer_chat_messages
      where player_id = v_troll_seat and author_auth_user_id = v_bystander) is distinct from 'Bystander 0234' then
    raise exception 'moderation name resets: the reset renamed a message its target did not write';
  end if;
  select * into v_log from public.moderation_name_resets where id = (v_result->>'log_id')::bigint;
  if not found
     or v_log.actor_auth_user_id <> v_mod or v_log.actor_role <> 'moderator'
     or v_log.target_auth_user_id <> v_troll or v_log.kind <> 'display_name'
     or v_log.previous <> jsonb_build_object('display_name', 'Troll 0234')
     or v_log.replacement <> v_name or v_log.room_code <> 'DBNAME' then
    raise exception 'moderation name resets: wrong name reset log row: %', to_jsonb(v_log);
  end if;
  if not exists (
    select 1 from public.display_name_resets
    where user_id = v_troll and actor_id = v_mod and previous_name = 'Troll 0234' and replacement_name = v_name
  ) then
    raise exception 'moderation name resets: display_name_resets has no row';
  end if;

  -- A removed moderator loses the power at once.
  delete from public.multiplayer_chat_moderators where auth_user_id = v_mod;
  v_error := pg_temp.reset_error(v_mod, false, 'display_name', null, v_room, v_troll_seat);
  if v_error is distinct from 'forbidden' then raise exception 'moderation name resets: a removed moderator reset a name: %', v_error; end if;

  -- The admin resets by account id (the dashboard), with no room, and on a moderator too.
  update public.profiles
  set club_identity = jsonb_build_object('clubName', 'Mod Club 0234', 'initials', 'MC')
  where id = v_other_mod;
  v_result := public.moderation_reset_name(v_admin, true, ' Admin-0234@Example.invalid ', 'club_name', v_other_mod, null, null);
  select * into v_log from public.moderation_name_resets where id = (v_result->>'log_id')::bigint;
  if not found or v_log.actor_role <> 'admin' or v_log.actor_auth_user_id <> v_admin
     or v_log.target_auth_user_id <> v_other_mod or v_log.room_id is not null or v_log.target_player_id is not null
     or v_log.previous <> jsonb_build_object('clubName', 'Mod Club 0234', 'initials', 'MC', 'stadium', '')
     or (select club_identity->>'clubName' from public.profiles where id = v_other_mod) <> '' then
    raise exception 'moderation name resets: wrong admin club reset: %', to_jsonb(v_log);
  end if;
  -- ... and by seat, from a room the admin only watches.
  v_result := public.moderation_reset_name(v_admin, true, 'admin-0234@example.invalid', 'display_name', null, v_room2, v_troll_seat2);
  if v_result->>'display_name' is null or v_result->>'display_name' = v_name
     or (select display_name from public.multiplayer_players where id = v_troll_seat) <> v_result->>'display_name' then
    raise exception 'moderation name resets: wrong admin name reset by seat: %', v_result;
  end if;
  -- An account that does not exist.
  v_error := pg_temp.reset_error(v_admin, true, 'display_name', '00000000-0000-4000-8000-0000000234ff', null, null);
  if v_error is distinct from 'invalid-reset-name-target' then raise exception 'moderation name resets: unknown account accepted: %', v_error; end if;

  -- The search of the dashboard.
  v_found := public.moderation_find_users(v_bystander::text);
  if jsonb_array_length(v_found) <> 1 or v_found->0->>'display_name' <> 'Bystander 0234' then
    raise exception 'moderation name resets: search by id failed: %', v_found;
  end if;
  v_found := public.moderation_find_users(' Bystander-0234@EXAMPLE.invalid ');
  if jsonb_array_length(v_found) <> 1 or v_found->0->>'auth_user_id' <> v_bystander::text then
    raise exception 'moderation name resets: search by e-mail failed: %', v_found;
  end if;
  v_found := public.moderation_find_users('nobody-0234@example.invalid');
  if jsonb_array_length(v_found) <> 0 then raise exception 'moderation name resets: unknown e-mail found: %', v_found; end if;
  v_found := public.moderation_find_users('STANDER 02');
  if jsonb_array_length(v_found) <> 1 or v_found->0->>'auth_user_id' <> v_bystander::text then
    raise exception 'moderation name resets: search by part of the name failed: %', v_found;
  end if;
  update public.profiles set club_identity = jsonb_build_object('clubName', 'Zebra%_Club 0234') where id = v_bystander;
  v_found := public.moderation_find_users('zebra%_club');
  if jsonb_array_length(v_found) <> 1 or v_found->0->>'club_name' <> 'Zebra%_Club 0234' then
    raise exception 'moderation name resets: search by club name failed: %', v_found;
  end if;
  if jsonb_array_length(public.moderation_find_users('a')) <> 0 or jsonb_array_length(public.moderation_find_users(null)) <> 0 then
    raise exception 'moderation name resets: a short search answered rows';
  end if;
end;
$$;

rollback;
