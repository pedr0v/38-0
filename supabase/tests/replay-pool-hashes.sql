\set ON_ERROR_STOP on
-- 0220: the replay pool a multiplayer room and a Daily day were played on. The hashes come only from
-- the edge functions (service role): no client can write or read them.
begin;

create function pg_temp.pool_hash_check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'Replay pool hashes: %', label; end if;
end $$;

do $$
declare
  v_first constant text := repeat('a', 64);
  v_second constant text := repeat('b', 64);
  v_role text;
  v_answer text;
  v_room uuid;
begin
  -- The Daily table: RLS on, nothing for the browser roles.
  perform pg_temp.pool_hash_check(
    (select relrowsecurity from pg_class where oid = 'public.daily_replay_pool_hashes'::regclass),
    'daily_replay_pool_hashes has RLS on');
  foreach v_role in array array['anon', 'authenticated'] loop
    perform pg_temp.pool_hash_check(
      not has_table_privilege(v_role, 'public.daily_replay_pool_hashes', 'select')
      and not has_table_privilege(v_role, 'public.daily_replay_pool_hashes', 'insert')
      and not has_table_privilege(v_role, 'public.daily_replay_pool_hashes', 'update')
      and not has_table_privilege(v_role, 'public.daily_replay_pool_hashes', 'delete'),
      v_role || ' has no privilege on daily_replay_pool_hashes');
    perform pg_temp.pool_hash_check(
      not has_function_privilege(v_role, 'public.record_daily_replay_pool_hash(date, integer, text, text)', 'execute'),
      v_role || ' cannot record a Daily pool hash');
  end loop;
  perform pg_temp.pool_hash_check(
    has_function_privilege('service_role', 'public.record_daily_replay_pool_hash(date, integer, text, text)', 'execute'),
    'service_role records the Daily pool hash');
  perform pg_temp.pool_hash_check(
    not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'daily_replay_pool_hashes'),
    'daily_replay_pool_hashes has no policy');

  -- Without the service role claim the function refuses.
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  begin
    perform public.record_daily_replay_pool_hash(date '2026-12-10', 8, 'br', v_first);
    perform pg_temp.pool_hash_check(false, 'record_daily_replay_pool_hash refuses another role');
  exception when insufficient_privilege then
    perform pg_temp.pool_hash_check(sqlerrm = 'service-role-only', 'the refusal says service-role-only, got ' || sqlerrm);
  end;

  -- The first record of a day, version and group wins; every call answers it.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_answer := public.record_daily_replay_pool_hash(date '2026-12-10', 8, 'br', v_first);
  perform pg_temp.pool_hash_check(v_answer = v_first, 'the first call records its hash');
  v_answer := public.record_daily_replay_pool_hash(date '2026-12-10', 8, 'br', v_second);
  perform pg_temp.pool_hash_check(v_answer = v_first, 'a later call with another pool gets the first hash back');
  perform pg_temp.pool_hash_check(
    (select pool_hash from public.daily_replay_pool_hashes where challenge_date = date '2026-12-10' and engine_version = 8 and pool_group = 'br') = v_first,
    'the stored hash stays the first one');
  perform pg_temp.pool_hash_check(
    public.record_daily_replay_pool_hash(date '2026-12-11', 8, 'br', v_second) = v_second
    and public.record_daily_replay_pool_hash(date '2026-12-10', 7, 'br', v_second) = v_second
    and public.record_daily_replay_pool_hash(date '2026-12-10', 8, 'multi-brasileirao2026', v_second) = v_second,
    'another day, version or group has its own record');
  perform pg_temp.pool_hash_check(
    (select count(*) from public.daily_replay_pool_hashes where challenge_date between date '2026-12-10' and date '2026-12-11') = 4,
    'four records');
  begin
    perform public.record_daily_replay_pool_hash(date '2026-12-12', 8, 'br', 'not-a-hash');
    perform pg_temp.pool_hash_check(false, 'a hash that is not 64 hex digits is refused');
  exception when check_violation then
    null;
  end;

  -- The room column: only the service role writes rooms (RLS on, no write policy).
  perform pg_temp.pool_hash_check(
    (select relrowsecurity from pg_class where oid = 'public.multiplayer_rooms'::regclass),
    'multiplayer_rooms has RLS on');
  perform pg_temp.pool_hash_check(
    not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = 'multiplayer_rooms' and cmd in ('INSERT', 'UPDATE', 'ALL')
    ),
    'no policy lets a browser role write multiplayer_rooms');
  insert into public.multiplayer_rooms(code, visibility, competition, league, mode, capacity, status, seed, engine_version)
  values ('POOLHASH', 'private', 'brasileirao', 'brasileirao', 'roundRobin', 20, 'lobby', 1, 8) returning id into v_room;
  perform pg_temp.pool_hash_check(
    (select replay_pool_hash from public.multiplayer_rooms where id = v_room) is null,
    'a new room has no pool hash');
  update public.multiplayer_rooms set replay_pool_hash = v_first where id = v_room;
  perform pg_temp.pool_hash_check(
    (select replay_pool_hash from public.multiplayer_rooms where id = v_room) = v_first,
    'the start claim stores the hash');
  begin
    update public.multiplayer_rooms set replay_pool_hash = 'XYZ' where id = v_room;
    perform pg_temp.pool_hash_check(false, 'the room refuses a hash that is not 64 hex digits');
  exception when check_violation then
    null;
  end;
end $$;

rollback;
