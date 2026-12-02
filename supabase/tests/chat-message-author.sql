\set ON_ERROR_STOP on
-- 0237: a chat message keeps the account that wrote it.
--
-- The scenario of the bug, with the functions the room uses: A takes a seat of the lobby, writes
-- and leaves; B joins and gets the same seat row (claim_multiplayer_room_seat, 0075). From then on
-- nothing of A's message may point at B:
--   1. multiplayer_chat_send stores the author of each message;
--   2. the migration attributes an existing message to the holder of its seat row only when it was
--      sent after that account took the row, sends no broadcast, and writes nothing when applied again;
--   3. admin_reset_display_name renames the messages the account wrote, not the ones of its seat row;
--   4. deleting an account deletes the messages it wrote and leaves the others of the row.
-- The `@migration` line below applies the migration again inside this transaction, on the fixture.
begin;

select set_config('request.jwt.claims', '{"role":"service_role"}', true);

create function pg_temp.author_check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is not true then
    raise exception 'chat message author: %', label;
  end if;
end;
$$;

create function pg_temp.author_of(p_body text) returns uuid language sql as $$
  select author_auth_user_id from public.multiplayer_chat_messages where body = p_body
$$;

create function pg_temp.name_of(p_body text) returns text language sql as $$
  select display_name from public.multiplayer_chat_messages where body = p_body
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000023701', 'host-0237@example.invalid'),
  ('00000000-0000-4000-8000-000000023702', 'author-a-0237@example.invalid'),
  ('00000000-0000-4000-8000-000000023703', 'occupant-b-0237@example.invalid');

insert into public.profiles (id, display_name) values
  ('00000000-0000-4000-8000-000000023701', 'Host 0237'),
  ('00000000-0000-4000-8000-000000023702', 'Autora A 0237'),
  ('00000000-0000-4000-8000-000000023703', 'Ocupante B 0237')
on conflict (id) do update set display_name = excluded.display_name;

insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, creator_auth_user_id, engine_version, created_at, updated_at
) values
  ('10000000-0000-4000-8000-000000023700', 'DBAUTH', 'public',
   'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby',
   237, '{}', '00000000-0000-4000-8000-000000023701', 8, now() - interval '1 hour', now() - interval '1 hour');

-- A CPU seat with an old message: a CPU has no account, so the message stays without an author.
insert into public.multiplayer_players (
  id, room_id, slot_number, display_name, guest_token_hash, auth_user_id, is_admin, is_cpu,
  last_seen_at, joined_at
) values
  ('20000000-0000-4000-8000-000000023709', '10000000-0000-4000-8000-000000023700', 9, 'CPU 09', 'cpu-token-0237',
   null, false, true, now() - interval '1 hour', now() - interval '1 hour');

-- The ids and the clock of the scenario, for the blocks on both sides of the migration.
create temporary table author_ctx (
  t0 timestamptz not null,
  seat uuid
) on commit drop;
insert into author_ctx (t0) values (now() - interval '30 minutes');

-- Every UPDATE of a chat message, counted: the second application must write nothing.
create temporary table author_writes (message_id uuid not null) on commit drop;
create function pg_temp.count_author_write() returns trigger language plpgsql as $$
begin
  insert into author_writes (message_id) values (new.id);
  return null;
end;
$$;
create trigger zz_count_author_write
  after update on public.multiplayer_chat_messages
  for each row execute function pg_temp.count_author_write();

do $$
declare
  v_host uuid := '00000000-0000-4000-8000-000000023701';
  v_a uuid := '00000000-0000-4000-8000-000000023702';
  v_b uuid := '00000000-0000-4000-8000-000000023703';
  v_room uuid := '10000000-0000-4000-8000-000000023700';
  v_t0 timestamptz := (select t0 from author_ctx);
  v_host_seat public.multiplayer_players%rowtype;
  v_seat_a public.multiplayer_players%rowtype;
  v_seat_b public.multiplayer_players%rowtype;
  v_result jsonb;
begin
  -- The browser roles never read the column (the table is closed to them since 0036).
  perform pg_temp.author_check(
    not has_column_privilege('anon', 'public.multiplayer_chat_messages', 'author_auth_user_id', 'select')
    and not has_column_privilege('authenticated', 'public.multiplayer_chat_messages', 'author_auth_user_id', 'select'),
    'a browser role reads the author of a message');
  perform pg_temp.author_check(
    not has_function_privilege('service_role', 'public.multiplayer_chat_send_unbudgeted(uuid, uuid, text, text, text, timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public.multiplayer_chat_send_unbudgeted(uuid, uuid, text, text, text, timestamptz)', 'execute')
    and has_function_privilege('service_role', 'public.multiplayer_chat_send(uuid, uuid, text, text, text, timestamptz, uuid, integer)', 'execute')
    and not has_function_privilege('authenticated', 'public.multiplayer_chat_send(uuid, uuid, text, text, text, timestamptz, uuid, integer)', 'execute'),
    'the grants of the chat send changed');
  perform pg_temp.author_check(
    has_function_privilege('service_role', 'public.admin_reset_display_name(uuid, uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.admin_reset_display_name(uuid, uuid)', 'execute')
    and not has_function_privilege('anon', 'public.admin_reset_display_name(uuid, uuid)', 'execute'),
    'the grants of the name reset changed');

  select * into v_host_seat from public.claim_multiplayer_room_seat(
    v_room, v_host, 'Host 0237', '4-3-3', 'token-host-0237', false, false, v_t0);
  select * into v_seat_a from public.claim_multiplayer_room_seat(
    v_room, v_a, 'Autora A 0237', '4-3-3', 'token-a-0237', false, false, v_t0 + interval '1 second');
  perform pg_temp.author_check(v_seat_a.slot_number = 2 and v_seat_a.auth_user_id = v_a, 'A did not get the second seat');
  update author_ctx set seat = v_seat_a.id;

  -- 1. A writes: the message carries A, in the row and in the answer of the function.
  v_result := public.multiplayer_chat_send(
    v_room, v_seat_a.id, 'token-a-0237', 'written by A', 'author-0237-a1', v_t0 + interval '1 minute', v_a, 100);
  perform pg_temp.author_check(
    (v_result#>>'{message,author_auth_user_id}')::uuid = v_a and pg_temp.author_of('written by A') = v_a,
    'the send did not store A as the author');
  -- The same client message id answers the stored message, author included.
  v_result := public.multiplayer_chat_send(
    v_room, v_seat_a.id, 'token-a-0237', 'written by A', 'author-0237-a1', v_t0 + interval '61 seconds', v_a, 100);
  perform pg_temp.author_check(
    (v_result#>>'{message,author_auth_user_id}')::uuid = v_a
    and (select count(*) from public.multiplayer_chat_messages where room_id = v_room) = 1,
    'the repeated send did not answer the stored message');

  -- A leaves the lobby and B joins: B gets the row A had.
  update public.multiplayer_players set draft_status = 'left' where id = v_seat_a.id;
  select * into v_seat_b from public.claim_multiplayer_room_seat(
    v_room, v_b, 'Ocupante B 0237', '4-3-3', 'token-b-0237', true, false, v_t0 + interval '5 minutes');
  perform pg_temp.author_check(
    v_seat_b.id = v_seat_a.id and v_seat_b.auth_user_id = v_b and v_seat_b.joined_at = v_t0 + interval '5 minutes',
    'the lobby did not give the row of A to B: the scenario of this test is gone');

  v_result := public.multiplayer_chat_send(
    v_room, v_seat_b.id, 'token-b-0237', 'written by B', 'author-0237-b1', v_t0 + interval '6 minutes', v_b, 100);
  perform pg_temp.author_check(
    (v_result#>>'{message,author_auth_user_id}')::uuid = v_b and pg_temp.author_of('written by B') = v_b
    and pg_temp.author_of('written by A') = v_a,
    'the send of B did not store B, or moved the message of A');
  perform pg_temp.author_check(
    (select count(distinct player_id) = 1 and count(*) = 2 from public.multiplayer_chat_messages where room_id = v_room),
    'the two messages are not in the same seat row');

  -- Messages from before the migration: no author. One from the time A had the row, one from the
  -- time of B, one sent at the instant B took the row, one of the CPU seat.
  insert into public.multiplayer_chat_messages (room_id, player_id, display_name, body, created_at) values
    (v_room, v_seat_a.id, 'Autora A 0237', 'old, time of A', v_t0 + interval '2 minutes'),
    (v_room, v_seat_a.id, 'Ocupante B 0237', 'old, time of B', v_t0 + interval '7 minutes'),
    (v_room, v_seat_a.id, 'Ocupante B 0237', 'old, the instant B joined', v_t0 + interval '5 minutes'),
    (v_room, v_seat_a.id, 'Autora A 0237', 'old, just before B joined', v_t0 + interval '5 minutes' - interval '1 microsecond'),
    (v_room, '20000000-0000-4000-8000-000000023709', 'CPU 09', 'old, CPU seat', v_t0 + interval '8 minutes');
  -- A message that already has its author is never attributed again, whatever its time says.
  insert into public.multiplayer_chat_messages (room_id, player_id, author_auth_user_id, display_name, body, created_at) values
    (v_room, v_seat_a.id, v_a, 'Autora A 0237', 'of A, with a late time', v_t0 + interval '9 minutes');
end;
$$;

create temporary table author_broadcasts on commit drop as
select count(*)::bigint as sent from realtime.messages;

-- @migration 0237_chat_message_author.sql

do $$
declare
  v_a uuid := '00000000-0000-4000-8000-000000023702';
  v_b uuid := '00000000-0000-4000-8000-000000023703';
begin
  perform pg_temp.author_check(
    pg_temp.author_of('old, time of B') = v_b and pg_temp.author_of('old, the instant B joined') = v_b,
    'a message sent after B took the row was not attributed to B');
  perform pg_temp.author_check(
    pg_temp.author_of('old, time of A') is null and pg_temp.author_of('old, just before B joined') is null,
    'a message from before B took the row was attributed to someone');
  perform pg_temp.author_check(pg_temp.author_of('old, CPU seat') is null, 'a message of a CPU seat got an author');
  perform pg_temp.author_check(
    pg_temp.author_of('written by A') = v_a and pg_temp.author_of('of A, with a late time') = v_a
    and pg_temp.author_of('written by B') = v_b,
    'the migration changed a message that had its author');
  perform pg_temp.author_check(
    (select count(*) from author_writes) = 2,
    format('the migration wrote %s messages, expected the 2 it attributed', (select count(*) from author_writes)));
  perform pg_temp.author_check(
    (select count(*) from realtime.messages) = (select sent from author_broadcasts),
    'the migration sent a broadcast for the messages it attributed');
  perform pg_temp.author_check(
    (select tgenabled = 'O' from pg_trigger
      where tgrelid = 'public.multiplayer_chat_messages'::regclass and tgname = 'broadcast_multiplayer_chat_invalidation'),
    'the broadcast trigger of the chat stayed off');
end;
$$;

-- The trigger is back: a write of the chat sends its broadcast again.
update public.multiplayer_chat_messages set body = body where body = 'old, CPU seat';
do $$
begin
  perform pg_temp.author_check(
    (select count(*) from realtime.messages) = (select sent from author_broadcasts) + 1,
    'a chat write after the migration sent no broadcast');
  delete from author_writes;
end;
$$;

-- Applied again: nothing is written.
-- @migration 0237_chat_message_author.sql

do $$
declare
  v_host uuid := '00000000-0000-4000-8000-000000023701';
  v_a uuid := '00000000-0000-4000-8000-000000023702';
  v_b uuid := '00000000-0000-4000-8000-000000023703';
  v_room uuid := '10000000-0000-4000-8000-000000023700';
  v_seat uuid := (select seat from author_ctx);
  v_name_b text;
  v_name_a text;
begin
  perform pg_temp.author_check(
    (select count(*) from author_writes) = 0,
    format('the second application wrote %s messages', (select count(*) from author_writes)));
  perform pg_temp.author_check(
    (select count(*) from pg_trigger
      where tgrelid = 'public.multiplayer_chat_messages'::regclass and not tgisinternal
        and tgname = 'broadcast_multiplayer_chat_invalidation' and tgenabled = 'O') = 1,
    'the broadcast trigger of the chat is not on after the second application');

  -- 3. The name of B is reset. B holds the row where A wrote: the messages of A keep their name.
  v_name_b := public.admin_reset_display_name(v_b, v_host);
  perform pg_temp.author_check(
    (select display_name from public.multiplayer_players where id = v_seat) = v_name_b
    and pg_temp.name_of('written by B') = v_name_b
    and pg_temp.name_of('old, time of B') = v_name_b
    and pg_temp.name_of('old, the instant B joined') = v_name_b,
    'the reset of B left a copy of the old name of B');
  perform pg_temp.author_check(
    pg_temp.name_of('written by A') = 'Autora A 0237'
    and pg_temp.name_of('of A, with a late time') = 'Autora A 0237'
    and pg_temp.name_of('old, time of A') = 'Autora A 0237'
    and pg_temp.name_of('old, just before B joined') = 'Autora A 0237',
    'the reset of B renamed a message B did not write');
  perform pg_temp.author_check(pg_temp.name_of('old, CPU seat') = 'CPU 09', 'the reset of B renamed the message of a CPU seat');

  -- The name of A is reset. A holds no seat now: the messages A wrote follow all the same, and the
  -- ones without an author do not (nobody knows whose they are).
  v_name_a := public.admin_reset_display_name(v_a, v_host);
  perform pg_temp.author_check(
    pg_temp.name_of('written by A') = v_name_a and pg_temp.name_of('of A, with a late time') = v_name_a,
    'the reset of A did not rename the messages A wrote');
  perform pg_temp.author_check(
    pg_temp.name_of('old, time of A') = 'Autora A 0237'
    and pg_temp.name_of('written by B') = v_name_b
    and (select display_name from public.multiplayer_players where id = v_seat) = v_name_b,
    'the reset of A renamed a message without an author, or something of B');

  -- 4. The account of A is deleted: its messages go, the others of the row stay.
  delete from auth.users where id = v_a;
  perform pg_temp.author_check(
    not exists (select 1 from public.multiplayer_chat_messages where body in ('written by A', 'of A, with a late time')),
    'a message of the deleted account stayed');
  perform pg_temp.author_check(
    (select count(*) from public.multiplayer_chat_messages where room_id = v_room) = 6
    and pg_temp.author_of('written by B') = v_b
    and (select auth_user_id from public.multiplayer_players where id = v_seat) = v_b,
    'deleting the account of A took a message A did not write, or the seat of B');
end;
$$;

rollback;
