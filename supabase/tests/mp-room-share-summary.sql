\set ON_ERROR_STOP on
-- 0252: the link preview of a room invite (room_share_summary) also describes a Durable Object room,
-- read from the directory (0246), and answers for a legacy room exactly as 0125 did.
--   1. A legacy room: the answer equals 0125's body (kept here as pg_temp.share_0125) on rooms in the
--      lobby and live, with seats online and away, with the host seated and gone; a code held by a
--      legacy room and by a directory row answers the legacy room.
--   2. A directory room: competition and capacity of the row; the status, or 'finished' after the
--      lifetime of a room (6 h); the active seats, none once finished; the host's profile name while
--      the host holds an active seat, whitespace (JavaScript's set, no-break and Unicode spaces too)
--      collapsed and trimmed, then cut to 24 characters; a private room too; a row without
--      competition or capacity, an unknown and a short code answer null.
--   3. Called as anon (the share document calls it with the anon key), which reads no table of the
--      directory; no id, code, request id or e-mail in any answer.
begin;

create function pg_temp.assert_true(condition boolean, message text)
returns void language plpgsql as $$
begin
  if condition is distinct from true then
    raise exception 'db:verify assertion failed: %', message;
  end if;
end $$;

-- 0125's body, verbatim: the answer for a legacy room must not change.
create function pg_temp.share_0125(p_code text)
returns jsonb
language sql
stable
as $$
  with params as (
    select
      left(upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')), 8) as code,
      now() as now_at
  ),
  room as (
    select room.id, room.competition, room.capacity, room.status, room.host_player_id
    from public.multiplayer_rooms room
    cross join params
    where char_length(params.code) >= 4
      and room.code = params.code
    limit 1
  )
  select jsonb_build_object(
    'competition', room.competition,
    'capacity', room.capacity,
    'status', room.status,
    'online_humans', coalesce(humans.online_humans, 0),
    'host_name', host.display_name
  )
  from room
  cross join params
  left join lateral (
    select count(*) filter (
      where case
        when presence.updated_at >= player.last_seen_at then presence.last_seen_at
        else player.last_seen_at
      end >= params.now_at - case
        when room.status = 'lobby' then interval '90 seconds'
        else interval '3 minutes'
      end
    )::integer as online_humans
    from public.multiplayer_players player
    left join public.multiplayer_presence presence on presence.player_id = player.id
    where player.room_id = room.id
      and player.is_cpu = false
      and player.draft_status <> 'left'
  ) humans on true
  left join lateral (
    select player.display_name
    from public.multiplayer_players player
    where player.id = room.host_player_id
      and player.room_id = room.id
      and player.is_cpu = false
      and player.draft_status <> 'left'
    limit 1
  ) host on true;
$$;

create temporary table share_ids on commit drop as
select
  '00000000-0000-4000-8000-000002520001'::uuid as host,
  '00000000-0000-4000-8000-000002520002'::uuid as guest,
  '00000000-0000-4000-8000-000002520003'::uuid as gone,
  '00000000-0000-4000-8000-000002520004'::uuid as nameless,
  '00000000-0000-4000-8000-000002520005'::uuid as spaced;

insert into auth.users (id, email)
select id, 'mp-room-share-' || n || '@test.local'
from share_ids, unnest(array[host, guest, gone, nameless, spaced]) with ordinality as account(id, n);
insert into public.profiles (id, display_name)
select id, name
from share_ids, unnest(
  array[host, guest, gone, nameless, spaced],
  -- spaced: no-break, thin, narrow no-break and ideographic spaces, BOMs (Postgres's own \s leaves
  -- U+FEFF under en_US.UTF-8), a leading no-break space and a trailing BOM, all whitespace to JavaScript; tests/share-links.test.ts reads this literal and
  -- checks that the ticket (ticketDisplayName) cuts it to the same 'Zé Carlos da Silva Perei'.
  array['  Ana   Maria  da Silva Santos Oliveira Souza ', 'Convidada', 'Saiu', null,
    E'\u00a0Zé\u00a0\u00a0\u00a0Carlos\u2009\u2009da\ufeff\u202fSilva\u3000\u3000Pereira Filho\ufeff']
) as account(id, name)
on conflict (id) do update set display_name = excluded.display_name;

-- Legacy rooms: one in the lobby (host online, a seat away, a seat gone), one live whose host left.
insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, engine_version, created_at, updated_at
) values
  ('00000000-0000-4000-8000-00000252000a', 'DBSHL1', 'public', 'brasileirao', 'brasileirao', 'roundRobin', 20,
    'lobby', 2521, '{}', 8, now(), now()),
  ('00000000-0000-4000-8000-00000252000b', 'DBSHL2', 'private', 'worldcup2026', 'wc2026', 'worldcup', 48,
    'live', 2522, '{}', 8, now() - interval '1 hour', now()),
  ('00000000-0000-4000-8000-00000252000c', 'DBSHBOTH', 'public', 'brasileirao', 'brasileirao', 'roundRobin', 20,
    'drafting', 2523, '{}', 8, now(), now());
insert into public.multiplayer_players (
  id, room_id, slot_number, display_name, guest_token_hash, draft_status, last_seen_at, joined_at
) values
  ('00000000-0000-4000-8000-00000252001a', '00000000-0000-4000-8000-00000252000a', 1, 'Anfitrião', 'share-0252-a1', 'joined', now(), now()),
  ('00000000-0000-4000-8000-00000252001b', '00000000-0000-4000-8000-00000252000a', 2, 'Longe', 'share-0252-a2', 'joined', now() - interval '10 minutes', now()),
  ('00000000-0000-4000-8000-00000252001c', '00000000-0000-4000-8000-00000252000a', 3, 'Foi', 'share-0252-a3', 'left', now(), now()),
  ('00000000-0000-4000-8000-00000252002a', '00000000-0000-4000-8000-00000252000b', 1, 'Dono', 'share-0252-b1', 'left', now(), now()),
  ('00000000-0000-4000-8000-00000252002b', '00000000-0000-4000-8000-00000252000b', 2, 'Ao vivo', 'share-0252-b2', 'confirmed', now() - interval '2 minutes', now()),
  ('00000000-0000-4000-8000-00000252003a', '00000000-0000-4000-8000-00000252000c', 1, 'Legado', 'share-0252-c1', 'drafting', now(), now());
update public.multiplayer_rooms set host_player_id = '00000000-0000-4000-8000-00000252001a'
where id = '00000000-0000-4000-8000-00000252000a';
update public.multiplayer_rooms set host_player_id = '00000000-0000-4000-8000-00000252002a'
where id = '00000000-0000-4000-8000-00000252000b';
update public.multiplayer_rooms set host_player_id = '00000000-0000-4000-8000-00000252003a'
where id = '00000000-0000-4000-8000-00000252000c';

-- Directory rooms (written by the effect sink as mp_api_writer; here as postgres).
insert into public.multiplayer_room_directory (
  room_id, code, host_user_id, client_request_id, visibility, competition, capacity, status,
  human_count, created_at, updated_at
)
select v.room_id::uuid, v.code, v.host_user, v.request_id, v.visibility, v.competition, v.capacity, v.status,
  v.human_count, now() - v.age, now()
from share_ids,
  lateral (values
    -- public lobby: host and guest seated, one seat given up
    ('00000000-0000-4000-8000-00000252100a', 'DBSHDO1', host, 'req-0252-lobby', 'public', 'brasileirao', 20, 'lobby', 9, interval '5 minutes'),
    -- private game whose host left
    ('00000000-0000-4000-8000-00000252100b', 'DBSHDO2', host, 'req-0252-private', 'private', 'worldcup2026', 48, 'live', 9, interval '1 hour'),
    -- a lobby older than a room's lifetime: its finish never reached the directory
    ('00000000-0000-4000-8000-00000252100c', 'DBSHDO3', host, 'req-0252-stale', 'public', 'brasileirao', 20, 'lobby', 9, interval '6 hours 1 minute'),
    -- finished
    ('00000000-0000-4000-8000-00000252100d', 'DBSHDO4', host, 'req-0252-done', 'public', 'brasileirao', 20, 'finished', 9, interval '2 hours'),
    -- a row a room_status inserted before the create route (no competition, no capacity)
    ('00000000-0000-4000-8000-00000252100e', 'DBSHDO5', null, null, null, null, null, 'lobby', 9, interval '1 minute'),
    -- the host has no profile name
    ('00000000-0000-4000-8000-00000252100f', 'DBSHDO6', nameless, 'req-0252-nameless', 'public', 'brasileirao', 20, 'drafting', 9, interval '1 minute'),
    -- the same code as a legacy room
    ('00000000-0000-4000-8000-000002521010', 'DBSHBOTH', host, 'req-0252-both', 'public', 'worldcup2026', 48, 'live', 9, interval '1 minute'),
    -- finished, but a seat's leave never reached the directory
    ('00000000-0000-4000-8000-000002521011', 'DBSHDO7', host, 'req-0252-done-seated', 'public', 'brasileirao', 20, 'finished', 9, interval '2 hours'),
    -- a host whose profile name has Unicode spaces
    ('00000000-0000-4000-8000-000002521012', 'DBSHDO8', spaced, 'req-0252-spaced', 'private', 'brasileirao', 20, 'lobby', 9, interval '1 minute')
  ) as v(room_id, code, host_user, request_id, visibility, competition, capacity, status, human_count, age);

insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq, joined_at, left_at)
select v.room_id::uuid, v.user_id, 'seat-' || v.n, v.active, v.n, now(), case when v.active then null else now() end
from share_ids,
  lateral (values
    ('00000000-0000-4000-8000-00000252100a', host, true, 1),
    ('00000000-0000-4000-8000-00000252100a', guest, true, 2),
    ('00000000-0000-4000-8000-00000252100a', gone, false, 3),
    ('00000000-0000-4000-8000-00000252100b', host, false, 4),
    ('00000000-0000-4000-8000-00000252100b', guest, true, 5),
    ('00000000-0000-4000-8000-00000252100c', host, true, 6),
    ('00000000-0000-4000-8000-00000252100d', host, false, 7),
    ('00000000-0000-4000-8000-00000252100f', nameless, true, 8),
    ('00000000-0000-4000-8000-00000252100f', guest, true, 9),
    ('00000000-0000-4000-8000-000002521010', host, true, 10),
    ('00000000-0000-4000-8000-000002521011', host, true, 11),
    ('00000000-0000-4000-8000-000002521011', guest, true, 12),
    ('00000000-0000-4000-8000-000002521012', spaced, true, 13)
  ) as v(room_id, user_id, active, n);

do $$
declare
  v_lobby jsonb;
  v_private jsonb;
  v_stale jsonb;
  v_done jsonb;
  v_done_seated jsonb;
  v_spaced jsonb;
  v_no_competition jsonb;
  v_nameless jsonb;
  v_both jsonb;
  v_legacy_lobby jsonb;
  v_legacy_live jsonb;
  v_unknown jsonb;
  v_short jsonb;
  v_all text;
begin
  -- As the share document calls it: the anon key, role anon.
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  v_lobby := public.room_share_summary(' dbshdo1 ');
  v_private := public.room_share_summary('DBSHDO2');
  v_stale := public.room_share_summary('DBSHDO3');
  v_done := public.room_share_summary('DBSHDO4');
  v_done_seated := public.room_share_summary('DBSHDO7');
  v_spaced := public.room_share_summary('DBSHDO8');
  v_no_competition := public.room_share_summary('DBSHDO5');
  v_nameless := public.room_share_summary('DBSHDO6');
  v_both := public.room_share_summary('DBSHBOTH');
  v_legacy_lobby := public.room_share_summary('dbshl1');
  v_legacy_live := public.room_share_summary('DBSHL2');
  v_unknown := public.room_share_summary('DBSHNO9');
  v_short := public.room_share_summary('db');
  reset role;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  perform pg_temp.assert_true(
    not has_table_privilege('anon', 'public.multiplayer_room_directory', 'select')
      and not has_table_privilege('anon', 'public.multiplayer_room_members', 'select')
      and has_function_privilege('anon', 'public.room_share_summary(text)', 'execute')
      and has_function_privilege('authenticated', 'public.room_share_summary(text)', 'execute'),
    '0252: anon reads no directory table and may still execute room_share_summary'
  );

  -- 1. Legacy rooms: 0125's answer, unchanged.
  perform pg_temp.assert_true(
    v_legacy_lobby = pg_temp.share_0125('dbshl1')
      and v_legacy_lobby = jsonb_build_object('competition', 'brasileirao', 'capacity', 20, 'status', 'lobby',
        'online_humans', 1, 'host_name', 'Anfitrião'),
    '0252: a legacy lobby answers as 0125 (one seat online, host name)'
  );
  perform pg_temp.assert_true(
    v_legacy_live = pg_temp.share_0125('DBSHL2')
      and v_legacy_live = jsonb_build_object('competition', 'worldcup2026', 'capacity', 48, 'status', 'live',
        'online_humans', 1, 'host_name', null),
    '0252: a legacy live room whose host left answers as 0125'
  );
  perform pg_temp.assert_true(
    v_both = pg_temp.share_0125('DBSHBOTH')
      and v_both->>'competition' = 'brasileirao'
      and v_both->>'host_name' = 'Legado',
    '0252: a code held by a legacy room and a directory row answers the legacy room'
  );

  -- 2. Directory rooms.
  perform pg_temp.assert_true(
    v_lobby = jsonb_build_object('competition', 'brasileirao', 'capacity', 20, 'status', 'lobby',
      'online_humans', 2, 'host_name', 'Ana Maria da Silva Santo'),
    '0252: a directory lobby reports competition, capacity, status, active seats and the host name cut to 24'
  );
  perform pg_temp.assert_true(
    v_private = jsonb_build_object('competition', 'worldcup2026', 'capacity', 48, 'status', 'live',
      'online_humans', 1, 'host_name', null),
    '0252: a private directory room is described, without a host who left'
  );
  perform pg_temp.assert_true(
    v_stale = jsonb_build_object('competition', 'brasileirao', 'capacity', 20, 'status', 'finished',
      'online_humans', 0, 'host_name', 'Ana Maria da Silva Santo'),
    '0252: a directory room older than 6 h reads finished, with no player though its host is seated'
  );
  perform pg_temp.assert_true(
    v_done = jsonb_build_object('competition', 'brasileirao', 'capacity', 20, 'status', 'finished',
      'online_humans', 0, 'host_name', null),
    '0252: a finished directory room reads finished with no seat and no host'
  );
  perform pg_temp.assert_true(
    v_done_seated = jsonb_build_object('competition', 'brasileirao', 'capacity', 20, 'status', 'finished',
      'online_humans', 0, 'host_name', 'Ana Maria da Silva Santo'),
    '0252: a finished directory room with active seats counts no player'
  );
  perform pg_temp.assert_true(
    v_spaced = jsonb_build_object('competition', 'brasileirao', 'capacity', 20, 'status', 'lobby',
      'online_humans', 1, 'host_name', 'Zé Carlos da Silva Perei'),
    '0252: no-break and Unicode spaces of the host name collapse and trim as the ticket does, then the cut'
  );
  perform pg_temp.assert_true(
    v_nameless = jsonb_build_object('competition', 'brasileirao', 'capacity', 20, 'status', 'drafting',
      'online_humans', 2, 'host_name', null),
    '0252: a host without a profile name gives no host name'
  );
  perform pg_temp.assert_true(
    v_no_competition is null and v_unknown is null and v_short is null,
    '0252: a directory row without competition or capacity, an unknown and a short code answer null'
  );

  -- 3. Nothing that identifies a room, an account or a request.
  v_all := concat_ws(' ', v_lobby, v_private, v_stale, v_done, v_done_seated, v_spaced, v_nameless, v_both,
    v_legacy_lobby, v_legacy_live);
  perform pg_temp.assert_true(
    v_all not like '%00000000-0000-4000-8000-0000025%'
      and v_all not like '%req-0252%'
      and v_all not like '%seat-%'
      and v_all not like '%@test.local%'
      and v_all not like '%DBSH%'
      and v_all not like '%share-0252%',
    '0252: no room, account, seat, request id, code or e-mail in the answers'
  );
end;
$$;

rollback;
