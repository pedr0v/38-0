\set ON_ERROR_STOP on
-- Engine version guards (0202). Every list of engine versions in a function of `public` is the
-- outgoing and the incoming version, and the functions behave so: a room of either version is
-- kept and listed, a room of an older version is closed by the prune. engine_version_starts_at
-- gives the start of the incoming version.
begin;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

create function pg_temp.engine_guard_check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'Engine version guards: %', label; end if;
end $$;

do $$
declare
  v_lists integer;
  v_other text;
  v_old uuid;
  v_previous uuid;
  v_current uuid;
  v_player uuid;
  v_pruned jsonb;
  v_listed jsonb;
begin
  select count(*),
    string_agg(p.oid::regprocedure::text || ' (' || m.list[1] || ')', '; ')
      filter (where regexp_replace(m.list[1], '\s', '', 'g') <> '7,8')
  into v_lists, v_other
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  cross join lateral regexp_matches(p.prosrc, 'engine_version\s+(?:not\s+)?in\s*\(([^)]*)\)', 'g') as m(list)
  where n.nspname = 'public';
  perform pg_temp.engine_guard_check(v_other is null, 'a function lists other engine versions: ' || coalesce(v_other, ''));
  perform pg_temp.engine_guard_check(v_lists = 6, 'six engine version lists in public functions, found ' || v_lists);

  insert into public.multiplayer_rooms(code, visibility, competition, league, mode, capacity, status, seed, engine_version)
  values ('ENGV6OLD', 'public', 'worldcup', 'selecoes', 'worldcup', 48, 'lobby', 1, 6) returning id into v_old;
  insert into public.multiplayer_rooms(code, visibility, competition, league, mode, capacity, status, seed, engine_version)
  values ('ENGV7OUT', 'public', 'worldcup', 'selecoes', 'worldcup', 48, 'lobby', 1, 7) returning id into v_previous;
  insert into public.multiplayer_rooms(code, visibility, competition, league, mode, capacity, status, seed, engine_version)
  values ('ENGV8NEW', 'public', 'worldcup', 'selecoes', 'worldcup', 48, 'lobby', 1, 8) returning id into v_current;
  -- A lobby is listed while a human is online in it.
  insert into public.multiplayer_players(room_id, slot_number, display_name, guest_token_hash, last_seen_at)
  values (v_old, 1, 'Engine 6', 'engine-guard-6', now()),
         (v_previous, 1, 'Engine 7', 'engine-guard-7', now()),
         (v_current, 1, 'Engine 8', 'engine-guard-8', now());

  v_listed := public.list_public_multiplayer_rooms(now(), false)->'rooms';
  perform pg_temp.engine_guard_check(v_listed @> '[{"room":{"code":"ENGV8NEW"}}]'::jsonb, 'the public list has the room of the incoming version');
  perform pg_temp.engine_guard_check(v_listed @> '[{"room":{"code":"ENGV7OUT"}}]'::jsonb, 'the public list has the room of the outgoing version');
  perform pg_temp.engine_guard_check(not v_listed @> '[{"room":{"code":"ENGV6OLD"}}]'::jsonb, 'the public list leaves out the room of an older version');

  select id into v_player from public.multiplayer_players where room_id = v_old;
  begin
    perform public.multiplayer_presence_beat_unbudgeted(v_old, v_player, 'engine-guard-6', false, 0, now());
    perform pg_temp.engine_guard_check(false, 'the presence beat refuses a room of an older version');
  exception when sqlstate '40001' then
    perform pg_temp.engine_guard_check(sqlerrm = 'room-engine-version-mismatch', 'the presence beat names the version mismatch, got ' || sqlerrm);
  end;
  select id into v_player from public.multiplayer_players where room_id = v_current;
  perform pg_temp.engine_guard_check(
    public.multiplayer_presence_beat_unbudgeted(v_current, v_player, 'engine-guard-8', false, 0, now())->>'status' = 'lobby',
    'the presence beat accepts a room of the incoming version');
  select id into v_player from public.multiplayer_players where room_id = v_previous;
  perform pg_temp.engine_guard_check(
    public.multiplayer_presence_beat_unbudgeted(v_previous, v_player, 'engine-guard-7', false, 0, now())->>'status' = 'lobby',
    'the presence beat accepts a room of the outgoing version');

  v_pruned := public.prune_multiplayer_rooms(now());
  perform pg_temp.engine_guard_check((select status from public.multiplayer_rooms where id = v_old) = 'finished', 'the prune closes the room of an older version');
  perform pg_temp.engine_guard_check((select status from public.multiplayer_rooms where id = v_previous) = 'lobby', 'the prune keeps the room of the outgoing version');
  perform pg_temp.engine_guard_check((select status from public.multiplayer_rooms where id = v_current) = 'lobby', 'the prune keeps the room of the incoming version');
  perform pg_temp.engine_guard_check((v_pruned->>'incompatible_closed')::integer >= 1, 'the prune counts the closed room');

  -- When v8 starts: the start of season 7, 0h (Brasília) of Monday 30 November 2026, the same moment
  -- as ENGINE_VERSION_STARTS_AT in src/engine/engineVersion.ts.
  perform pg_temp.engine_guard_check(
    public.engine_version_starts_at(8) = '2026-11-30T03:00:00Z'::timestamptz,
    'engine v8 starts with season 7, got ' || coalesce(public.engine_version_starts_at(8)::text, 'null'));
  perform pg_temp.engine_guard_check(
    (select season_number from public.multiplayer_season_window_at(public.engine_version_starts_at(8))) = 7,
    'the start of engine v8 is in season 7');
  perform pg_temp.engine_guard_check(public.engine_version_starts_at(7) is null, 'no start for another version');
  perform pg_temp.engine_guard_check(
    not has_function_privilege('anon', 'public.engine_version_starts_at(integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.engine_version_starts_at(integer)', 'execute')
      and has_function_privilege('service_role', 'public.engine_version_starts_at(integer)', 'execute'),
    'only the service role reads the engine schedule');
end $$;

rollback;
