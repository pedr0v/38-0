\set ON_ERROR_STOP on
-- "Jogar agora": the prune keeps the anchor of the lobby chain (0258).
--
-- The queue opens its next lobby under a code that follows from the newest room with its mark
-- (newestQuickRoom in multiplayer-room/index.ts: public, any status, `settings->'quickPlay'`
-- present, newest created_at, then lowest code). prune_multiplayer_rooms never deletes that room,
-- and a room of the queue it closes keeps its mark. tests/deno/quickPlayPruneAnchorDb.ts compares
-- the function with the 0202 one on every other room and runs the race on two connections.
begin;

create function pg_temp.anchor_check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'db:verify assertion failed: quick play prune anchor: %', label; end if;
end $$;

-- A room of the queue, a hosted room and a private room with the mark (no such room exists; the
-- prune must still not take it for the queue's).
create function pg_temp.anchor_room(
  p_code text, p_visibility text, p_quick boolean, p_status text, p_created interval, p_updated interval,
  p_engine integer default 8, p_live_state jsonb default null, p_settings jsonb default '{}'::jsonb
) returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into public.multiplayer_rooms (code, visibility, competition, league, mode, capacity, status, seed, engine_version, settings, live_state, created_at, updated_at)
  values (p_code, p_visibility, 'worldcup', 'selecoes', 'worldcup', 48, p_status, 1, p_engine,
    case when p_quick then p_settings || jsonb_build_object('quickPlay', jsonb_build_object('key', 'quick:2026-12-01T06:00:00.000Z', 'version', 2, 'competition', 'worldcup'))
      else p_settings end,
    p_live_state, now() + p_created, now() + p_updated)
  returning id into v_id;
  return v_id;
end $$;

create function pg_temp.anchor_exists(p_code text) returns boolean language sql as $$
  select exists (select 1 from public.multiplayer_rooms where code = p_code)
$$;

-- The room newestQuickRoom reads (the same filters and order).
create function pg_temp.anchor_code() returns text language sql as $$
  select code from public.multiplayer_rooms
  where visibility = 'public'
    and status in ('lobby', 'drafting', 'ready', 'live', 'finished')
    and settings->'quickPlay' is not null
  order by created_at desc, code asc
  limit 1
$$;

-- The rooms of the queue this database already holds would compete for the anchor: this
-- transaction (rolled back) starts the queue empty.
delete from public.multiplayer_rooms where settings->'quickPlay' is not null;

do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000025801';
  v_q2 uuid;
  v_pruned jsonb;
begin
  insert into auth.users (id, email) values (v_user, 'quick-prune-0258@example.invalid');

  -- 1. The newest room of the queue is finished and every rule of the prune would delete it.
  perform pg_temp.anchor_room('QPA0258A', 'public', true, 'finished', interval '-3 hours', interval '-2 hours');
  v_q2 := pg_temp.anchor_room('QPA0258B', 'public', true, 'finished', interval '-150 minutes', interval '-1 hour',
    p_live_state := '{"tournamentComplete": true}'::jsonb);
  insert into public.multiplayer_results (room_id, room_code, competition, user_id, display_name, final_rank, human_count)
  values (v_q2, 'QPA0258B', 'worldcup', v_user, 'Prune 0258', 1, 2);
  perform pg_temp.anchor_room('QPA0258C', 'public', true, 'finished', interval '-2 hours', interval '-30 hours');
  -- Newer rooms that are not the queue's: a hosted public room and a private room with a mark.
  perform pg_temp.anchor_room('QPA0258H', 'public', false, 'finished', interval '-1 minute', interval '-1 hour');
  perform pg_temp.anchor_room('QPA0258P', 'private', true, 'finished', interval '-1 minute', interval '-1 hour');
  perform pg_temp.anchor_check(pg_temp.anchor_code() = 'QPA0258C', 'the fixture anchors on the newest finished room of the queue');

  v_pruned := public.prune_multiplayer_rooms(now());
  perform pg_temp.anchor_check(pg_temp.anchor_exists('QPA0258C'), 'the prune keeps the newest room of the queue');
  perform pg_temp.anchor_check(pg_temp.anchor_code() = 'QPA0258C', 'the chain reads the same room after the prune');
  perform pg_temp.anchor_check(not pg_temp.anchor_exists('QPA0258A'), 'the prune deletes an older finished room of the queue');
  perform pg_temp.anchor_check(not pg_temp.anchor_exists('QPA0258B'), 'the prune deletes an older room of the queue with results');
  perform pg_temp.anchor_check(not pg_temp.anchor_exists('QPA0258H'), 'the prune deletes a newer hosted room');
  perform pg_temp.anchor_check(not pg_temp.anchor_exists('QPA0258P'), 'the prune deletes a newer private room with a mark');
  perform pg_temp.anchor_check(exists (select 1 from public.multiplayer_results where room_code = 'QPA0258B'), 'results outlive the room');
  perform pg_temp.anchor_check((v_pruned->>'finished_deleted')::integer >= 4, 'the prune counts the rooms it deleted');

  -- Again: still the anchor.
  perform public.prune_multiplayer_rooms(now());
  perform pg_temp.anchor_check(pg_temp.anchor_exists('QPA0258C'), 'a second prune keeps the newest room of the queue');

  -- 2. A newer room of the queue opens: the next prune deletes the old anchor and leaves the lobby.
  perform pg_temp.anchor_room('QPA0258D', 'public', true, 'lobby', interval '0', interval '0');
  perform public.prune_multiplayer_rooms(now());
  perform pg_temp.anchor_check(not pg_temp.anchor_exists('QPA0258C'), 'the prune deletes the old anchor once a newer room of the queue exists');
  perform pg_temp.anchor_check(pg_temp.anchor_code() = 'QPA0258D', 'the lobby is the anchor');
  perform pg_temp.anchor_check((select status from public.multiplayer_rooms where code = 'QPA0258D') = 'lobby', 'the prune leaves the new lobby alone');

  -- 3. Two rooms of the queue created at the same instant: the lowest code is the anchor (the order
  -- of newestQuickRoom), and the other one is deleted.
  delete from public.multiplayer_rooms where settings->'quickPlay' is not null;
  perform pg_temp.anchor_room('QPA0258T2', 'public', true, 'finished', interval '-1 hour', interval '-2 hours');
  perform pg_temp.anchor_room('QPA0258T1', 'public', true, 'finished', interval '-1 hour', interval '-2 hours');
  perform public.prune_multiplayer_rooms(now());
  perform pg_temp.anchor_check(pg_temp.anchor_exists('QPA0258T1'), 'a tie keeps the room with the lowest code');
  perform pg_temp.anchor_check(not pg_temp.anchor_exists('QPA0258T2'), 'a tie deletes the other room');

  -- 4. Closing keeps the mark of a room of the queue, and only its mark.
  delete from public.multiplayer_rooms where settings->'quickPlay' is not null;
  perform pg_temp.anchor_room('QPA0258L1', 'public', true, 'lobby', interval '-8 hours', interval '-7 hours',
    p_settings := '{"members": ["x"], "liveDraft": true}'::jsonb);
  perform pg_temp.anchor_room('QPA0258L2', 'public', false, 'lobby', interval '-8 hours', interval '-7 hours',
    p_settings := '{"members": ["x"]}'::jsonb);
  perform pg_temp.anchor_room('QPA0258L3', 'public', true, 'live', interval '-9 hours', interval '-1 minute', p_engine := 6);
  perform pg_temp.anchor_room('QPA0258L4', 'public', false, 'lobby', interval '-9 hours', interval '-1 minute', p_engine := 6,
    p_settings := '{"members": ["x"]}'::jsonb);
  perform pg_temp.anchor_room('QPA0258L5', 'private', true, 'lobby', interval '-8 hours', interval '-7 hours');
  v_pruned := public.prune_multiplayer_rooms(now());
  perform pg_temp.anchor_check(
    (select status = 'finished' and settings = '{"quickPlay": {"key": "quick:2026-12-01T06:00:00.000Z", "version": 2, "competition": "worldcup"}}'::jsonb
       and host_player_id is null and live_state is null and updated_at = now()
     from public.multiplayer_rooms where code = 'QPA0258L1'),
    'an abandoned room of the queue closes with its mark alone');
  perform pg_temp.anchor_check(
    (select status = 'finished' and settings = '{"quickPlay": {"key": "quick:2026-12-01T06:00:00.000Z", "version": 2, "competition": "worldcup"}}'::jsonb
     from public.multiplayer_rooms where code = 'QPA0258L3'),
    'a room of the queue of an older engine closes with its mark');
  perform pg_temp.anchor_check(
    (select status = 'finished' and settings = '{}'::jsonb from public.multiplayer_rooms where code = 'QPA0258L2'),
    'an abandoned hosted room closes with no settings');
  perform pg_temp.anchor_check(
    (select status = 'finished' and settings = '{}'::jsonb from public.multiplayer_rooms where code = 'QPA0258L4'),
    'a hosted room of an older engine closes with no settings');
  perform pg_temp.anchor_check(
    (select status = 'finished' and settings = '{}'::jsonb from public.multiplayer_rooms where code = 'QPA0258L5'),
    'a private room closes with no settings');
  perform pg_temp.anchor_check((v_pruned->>'incompatible_closed')::integer >= 2 and (v_pruned->>'abandoned_closed')::integer >= 3,
    'the prune counts the rooms it closed');

  -- 5. The newest room of the queue was closed by the prune (6 h without use) and then sat finished:
  -- it is still the anchor, because it kept its mark.
  update public.multiplayer_rooms set created_at = now() + interval '1 minute' where code = 'QPA0258L1';
  update public.multiplayer_rooms set updated_at = now() - interval '25 hours'
  where code in ('QPA0258L1', 'QPA0258L2', 'QPA0258L3', 'QPA0258L5');
  perform pg_temp.anchor_check(pg_temp.anchor_code() = 'QPA0258L1', 'the closed room is the newest of the queue');
  perform public.prune_multiplayer_rooms(now());
  perform pg_temp.anchor_check(pg_temp.anchor_exists('QPA0258L1'), 'the prune keeps the anchor it closed itself');
  perform pg_temp.anchor_check(not pg_temp.anchor_exists('QPA0258L3'), 'the prune deletes the other room of the queue it closed');
  perform pg_temp.anchor_check(not pg_temp.anchor_exists('QPA0258L2') and not pg_temp.anchor_exists('QPA0258L5'),
    'the prune deletes the closed rooms that are not the queue''s');

  -- The function keeps the posture of 0036: definer, empty search_path, service role only.
  perform pg_temp.anchor_check(
    (select prosecdef and proconfig = array['search_path=""'] from pg_proc where oid = 'public.prune_multiplayer_rooms(timestamptz)'::regprocedure),
    'definer with an empty search_path');
  perform pg_temp.anchor_check(
    not has_function_privilege('anon', 'public.prune_multiplayer_rooms(timestamptz)', 'execute')
      and not has_function_privilege('authenticated', 'public.prune_multiplayer_rooms(timestamptz)', 'execute')
      and has_function_privilege('service_role', 'public.prune_multiplayer_rooms(timestamptz)', 'execute'),
    'only the service role runs the prune');
end $$;

rollback;
