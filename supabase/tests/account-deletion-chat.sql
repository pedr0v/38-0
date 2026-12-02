\set ON_ERROR_STOP on
-- 0239: deleting an account deletes the chat messages it wrote, and only those.
--
-- The scenario of the bug, with the functions the room uses: in a lobby, X takes a seat, writes and
-- leaves; Y gets the same seat row (claim_multiplayer_room_seat, 0075), writes and leaves; Z gets it
-- and writes. Z also wrote in another room, in a row W holds now. Deleting Z must:
--   1. keep the messages X and Y wrote in the row Z holds;
--   2. delete the messages Z wrote, also the one in the row of W;
--   3. keep a message without an author in the row of Z (it was sent before Z took the row).
-- prepare_account_deletion is called first on its own, so the cascade of 0237 cannot hide the
-- function; then the auth user is deleted, which runs the function again and the cascade.
-- The `@migration` line below applies the migration again inside this transaction: it must delete
-- and change no message.
begin;

select set_config('request.jwt.claims', '{"role":"service_role"}', true);

create function pg_temp.deletion_check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is not true then
    raise exception 'account deletion chat: %', label;
  end if;
end;
$$;

create function pg_temp.has_message(p_body text) returns boolean language sql as $$
  select exists (select 1 from public.multiplayer_chat_messages where body = p_body)
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000023901', 'host-0239@example.invalid'),
  ('00000000-0000-4000-8000-000000023902', 'x-0239@example.invalid'),
  ('00000000-0000-4000-8000-000000023903', 'y-0239@example.invalid'),
  ('00000000-0000-4000-8000-000000023904', 'z-0239@example.invalid'),
  ('00000000-0000-4000-8000-000000023905', 'w-0239@example.invalid');

insert into public.profiles (id, display_name) values
  ('00000000-0000-4000-8000-000000023901', 'Host 0239'),
  ('00000000-0000-4000-8000-000000023902', 'X 0239'),
  ('00000000-0000-4000-8000-000000023903', 'Y 0239'),
  ('00000000-0000-4000-8000-000000023904', 'Z 0239'),
  ('00000000-0000-4000-8000-000000023905', 'W 0239')
on conflict (id) do update set display_name = excluded.display_name;

insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, creator_auth_user_id, engine_version, created_at, updated_at
) values
  ('10000000-0000-4000-8000-000000023901', 'DELZ01', 'public',
   'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby',
   239, '{}', '00000000-0000-4000-8000-000000023901', 8, now() - interval '2 hours', now() - interval '2 hours'),
  ('10000000-0000-4000-8000-000000023902', 'DELZ02', 'public',
   'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby',
   2391, '{}', '00000000-0000-4000-8000-000000023901', 8, now() - interval '2 hours', now() - interval '2 hours');

-- The seat row of Z in each room, for the blocks after the migration.
create temporary table deletion_ctx (
  row_of_z uuid,
  row_of_w uuid
) on commit drop;

do $$
declare
  v_host uuid := '00000000-0000-4000-8000-000000023901';
  v_x uuid := '00000000-0000-4000-8000-000000023902';
  v_y uuid := '00000000-0000-4000-8000-000000023903';
  v_z uuid := '00000000-0000-4000-8000-000000023904';
  v_w uuid := '00000000-0000-4000-8000-000000023905';
  v_room uuid := '10000000-0000-4000-8000-000000023901';
  v_other_room uuid := '10000000-0000-4000-8000-000000023902';
  v_t0 timestamptz := now() - interval '1 hour';
  v_host_seat public.multiplayer_players%rowtype;
  v_seat public.multiplayer_players%rowtype;
  v_row uuid;
  v_other_row uuid;
begin
  select * into v_host_seat from public.claim_multiplayer_room_seat(
    v_room, v_host, 'Host 0239', '4-3-3', 'token-host-0239', false, false, v_t0);

  -- X, then Y, then Z in one seat row of the lobby.
  select * into v_seat from public.claim_multiplayer_room_seat(
    v_room, v_x, 'X 0239', '4-3-3', 'token-x-0239', false, false, v_t0 + interval '1 minute');
  v_row := v_seat.id;
  perform public.multiplayer_chat_send(
    v_room, v_row, 'token-x-0239', 'X in the row', 'del-0239-x', v_t0 + interval '2 minutes', v_x, 100);
  update public.multiplayer_players set draft_status = 'left' where id = v_row;

  select * into v_seat from public.claim_multiplayer_room_seat(
    v_room, v_y, 'Y 0239', '4-3-3', 'token-y-0239', false, false, v_t0 + interval '3 minutes');
  perform pg_temp.deletion_check(v_seat.id = v_row, 'the lobby did not give the row of X to Y: the scenario of this test is gone');
  perform public.multiplayer_chat_send(
    v_room, v_row, 'token-y-0239', 'Y in the row', 'del-0239-y', v_t0 + interval '4 minutes', v_y, 100);
  update public.multiplayer_players set draft_status = 'left' where id = v_row;

  select * into v_seat from public.claim_multiplayer_room_seat(
    v_room, v_z, 'Z 0239', '4-3-3', 'token-z-0239', false, false, v_t0 + interval '5 minutes');
  perform pg_temp.deletion_check(
    v_seat.id = v_row and v_seat.auth_user_id = v_z,
    'the lobby did not give the row of Y to Z: the scenario of this test is gone');
  perform public.multiplayer_chat_send(
    v_room, v_row, 'token-z-0239', 'Z in the row', 'del-0239-z', v_t0 + interval '6 minutes', v_z, 100);
  perform public.multiplayer_chat_send(
    v_room, v_host_seat.id, 'token-host-0239', 'Host in the room', 'del-0239-h', v_t0 + interval '7 minutes', v_host, 100);
  -- A message from before 0237 in the row, without an author, sent before Z took it.
  insert into public.multiplayer_chat_messages (room_id, player_id, display_name, body, created_at)
    values (v_room, v_row, 'Y 0239', 'old, no author, in the row', v_t0 + interval '4 minutes 30 seconds');

  -- Z writes in another lobby and leaves; W gets the row.
  perform public.claim_multiplayer_room_seat(
    v_other_room, v_host, 'Host 0239', '4-3-3', 'token-host2-0239', false, false, v_t0);
  select * into v_seat from public.claim_multiplayer_room_seat(
    v_other_room, v_z, 'Z 0239', '4-3-3', 'token-z2-0239', false, false, v_t0 + interval '1 minute');
  v_other_row := v_seat.id;
  perform public.multiplayer_chat_send(
    v_other_room, v_other_row, 'token-z2-0239', 'Z in a row of W', 'del-0239-z2', v_t0 + interval '2 minutes', v_z, 100);
  update public.multiplayer_players set draft_status = 'left' where id = v_other_row;
  select * into v_seat from public.claim_multiplayer_room_seat(
    v_other_room, v_w, 'W 0239', '4-3-3', 'token-w-0239', false, false, v_t0 + interval '3 minutes');
  perform pg_temp.deletion_check(
    v_seat.id = v_other_row and v_seat.auth_user_id = v_w,
    'the lobby did not give the row of Z to W: the scenario of this test is gone');
  perform public.multiplayer_chat_send(
    v_other_room, v_other_row, 'token-w-0239', 'W in the row', 'del-0239-w', v_t0 + interval '4 minutes', v_w, 100);

  perform pg_temp.deletion_check(
    (select count(*) from public.multiplayer_chat_messages where room_id in (v_room, v_other_room)) = 7
    and (select count(*) from public.multiplayer_chat_messages where player_id = v_row) = 4,
    'the fixture does not hold the 7 messages, 4 of them in the row of Z');
  insert into deletion_ctx (row_of_z, row_of_w) values (v_row, v_other_row);
end;
$$;

-- Every DELETE and UPDATE of a chat message, counted: the migration must write none.
create temporary table deletion_writes (op text not null) on commit drop;
create function pg_temp.count_chat_write() returns trigger language plpgsql as $$
begin
  insert into deletion_writes (op) values (tg_op);
  return null;
end;
$$;
create trigger zz_count_chat_write
  after update or delete on public.multiplayer_chat_messages
  for each row execute function pg_temp.count_chat_write();

-- @migration 0239_account_deletion_chat_by_author.sql

-- @migration 0239_account_deletion_chat_by_author.sql

do $$
begin
  perform pg_temp.deletion_check(
    (select count(*) from deletion_writes) = 0,
    format('applying the migration wrote %s chat messages', (select count(*) from deletion_writes)));
  perform pg_temp.deletion_check(
    (select count(*) from public.multiplayer_chat_messages
      where room_id in ('10000000-0000-4000-8000-000000023901', '10000000-0000-4000-8000-000000023902')) = 7,
    'applying the migration deleted a message');
  perform pg_temp.deletion_check(
    not has_function_privilege('anon', 'public.prepare_account_deletion_internal(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.prepare_account_deletion_internal(uuid)', 'execute')
    and has_function_privilege('service_role', 'public.prepare_account_deletion(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.prepare_account_deletion(uuid)', 'execute'),
    'the grants of the account deletion changed');
end;
$$;

-- 1. The function on its own (the service-role RPC): the cascade of 0237 plays no part here.
select public.prepare_account_deletion('00000000-0000-4000-8000-000000023904');

do $$
declare
  v_row uuid := (select row_of_z from deletion_ctx);
  v_other_row uuid := (select row_of_w from deletion_ctx);
begin
  perform pg_temp.deletion_check(
    pg_temp.has_message('X in the row') and pg_temp.has_message('Y in the row'),
    'deleting Z took a message X or Y wrote in the row Z holds');
  perform pg_temp.deletion_check(
    pg_temp.has_message('old, no author, in the row'),
    'deleting Z took a message without an author from before Z took the row');
  perform pg_temp.deletion_check(
    pg_temp.has_message('Host in the room') and pg_temp.has_message('W in the row'),
    'deleting Z took a message of another seat');
  perform pg_temp.deletion_check(not pg_temp.has_message('Z in the row'), 'the message Z wrote in its row stayed');
  perform pg_temp.deletion_check(
    not pg_temp.has_message('Z in a row of W'),
    'the message Z wrote in a row that is W''s now stayed');
  perform pg_temp.deletion_check(
    (select count(*) from public.multiplayer_chat_messages
      where author_auth_user_id = '00000000-0000-4000-8000-000000023904') = 0,
    'a message of Z stayed');
  -- The rest of the deletion is as before: the row of Z is anonymised and its room ends; the row
  -- of W is untouched.
  perform pg_temp.deletion_check(
    (select auth_user_id is null and display_name = 'Deleted player' from public.multiplayer_players where id = v_row)
    and (select status = 'finished' from public.multiplayer_rooms where id = '10000000-0000-4000-8000-000000023901')
    and (select auth_user_id = '00000000-0000-4000-8000-000000023905' from public.multiplayer_players where id = v_other_row)
    and (select status = 'lobby' from public.multiplayer_rooms where id = '10000000-0000-4000-8000-000000023902'),
    'the deletion of Z changed its seat, its room or the row of W in another way');
end;
$$;

-- 2. The account itself goes (before-delete trigger + cascade): the same messages stay.
delete from auth.users where id = '00000000-0000-4000-8000-000000023904';

do $$
begin
  perform pg_temp.deletion_check(
    (select count(*) from public.multiplayer_chat_messages
      where room_id in ('10000000-0000-4000-8000-000000023901', '10000000-0000-4000-8000-000000023902')) = 5
    and pg_temp.has_message('X in the row') and pg_temp.has_message('Y in the row')
    and pg_temp.has_message('old, no author, in the row')
    and pg_temp.has_message('Host in the room') and pg_temp.has_message('W in the row'),
    'deleting the auth user of Z took a message Z did not write');
end;
$$;

rollback;
