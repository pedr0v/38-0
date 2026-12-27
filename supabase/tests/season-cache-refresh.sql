\set ON_ERROR_STOP on
-- 0279: the refresh of the season ranking cache computes only when something the ranking is made of
-- changed, writes only the rows that differ, and always leaves the cache equal to the whole
-- computation (multiplayer_season_ranking_rows).
begin;

-- The cron of this database refreshes every minute. The lock of the refresh keeps it away until the
-- rollback, and this session takes it again at no cost.
select pg_advisory_xact_lock(hashtextextended('multiplayer-profile-season-cache', 0));

create function pg_temp.assert_true(condition boolean, message text)
returns void language plpgsql as $$
begin
  if condition is distinct from true then
    raise exception 'db:verify assertion failed: %', message;
  end if;
end $$;

do $$ begin
  perform pg_temp.assert_true(
    not has_table_privilege('anon', 'public.multiplayer_profile_season_cache_state', 'select')
      and not has_table_privilege('authenticated', 'public.multiplayer_profile_season_cache_state', 'select')
      and (select relrowsecurity from pg_class where oid = 'public.multiplayer_profile_season_cache_state'::regclass),
    'the state of the cache is closed to players');
  perform pg_temp.assert_true(
    (select bool_and(functions.prosecdef
        and not has_function_privilege('anon', functions.oid, 'execute')
        and not has_function_privilege('authenticated', functions.oid, 'execute')
        and has_function_privilege('service_role', functions.oid, 'execute')) and count(*) = 3
      from pg_proc functions
      where functions.oid in ('public.refresh_multiplayer_profile_season_cache()'::regprocedure,
        'public._multiplayer_profile_season_cache_version()'::regprocedure,
        'public._multiplayer_season_ranking_inputs_version()'::regprocedure)),
    'the refresh and its helpers run as their owner, for the service role alone');
  perform pg_temp.assert_true(
    (select proconfig = array['search_path=public'] from pg_proc
      where oid = 'public.refresh_multiplayer_profile_season_cache()'::regprocedure),
    'the refresh keeps its search_path');
end $$;

-- The ranking, counted: each computation adds 1. And a clock for the season window alone. Both are in
-- place before the first refresh, because a changed function is itself a reason to compute.
select set_config('cache_test.runs', '0', true), set_config('cache_test.clock', now()::text, true);
alter function public.multiplayer_season_ranking_rows() rename to cache_test_whole_ranking;
create function public.multiplayer_season_ranking_rows()
returns table (rank bigint, user_id uuid, display_name text, is_member boolean, total_points bigint,
  titles bigint, rooms_played bigint, families_played bigint, passport_complete boolean,
  season_key text, season_ends_at timestamptz,
  passport_miles bigint, passport_level integer, passport_all_competitions boolean)
language plpgsql as $$
begin
  perform set_config('cache_test.runs', (current_setting('cache_test.runs')::integer + 1)::text, true);
  return query select * from public.cache_test_whole_ranking();
end $$;
create or replace function public.multiplayer_current_season_window()
returns table (season_start timestamptz, season_end timestamptz, season_key text)
language sql stable set search_path = public as $$
  select window_at.season_start, window_at.season_end, window_at.season_key
  from public.multiplayer_season_window_at(current_setting('cache_test.clock')::timestamptz) window_at;
$$;

create function pg_temp.player(n integer) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-00000279' || lpad(n::text, 4, '0'))::uuid
$$;

-- The rows the cache must hold.
create view pg_temp.whole as
select ranking.user_id, ranking.season_key, to_jsonb(ranking) - 'user_id' as current_season
from public.cache_test_whole_ranking() ranking
join public.profiles profiles on profiles.id = ranking.user_id;

create function pg_temp.cache_is_whole() returns boolean language sql as $$
  select not exists (
    (select user_id, season_key, current_season from public.multiplayer_profile_season_cache
      except select * from pg_temp.whole)
    union all
    (select * from pg_temp.whole
      except select user_id, season_key, current_season from public.multiplayer_profile_season_cache)
  )
$$;

-- Runs the refresh. `computes`: whether it must compute the ranking. In every case the cache ends
-- equal to the whole computation, a row whose content did not change is not written, and one more
-- refresh finds nothing to do.
create function pg_temp.refresh(label text, computes boolean) returns void language plpgsql as $$
declare
  v_runs integer := current_setting('cache_test.runs')::integer;
begin
  create temp table before as
    select user_id, season_key, current_season, refreshed_at, xmin::text || ctid::text as version
    from public.multiplayer_profile_season_cache;

  perform public.refresh_multiplayer_profile_season_cache();
  perform pg_temp.assert_true(
    current_setting('cache_test.runs')::integer = v_runs + computes::integer,
    label || case when computes then ': the refresh computes the ranking once' else ': the refresh does not compute the ranking' end);
  perform pg_temp.assert_true(pg_temp.cache_is_whole(), label || ': the cache is equal to the whole computation');
  perform pg_temp.assert_true(
    not exists (
      select 1 from pg_temp.before
      join public.multiplayer_profile_season_cache cache using (user_id, season_key, current_season)
      where cache.xmin::text || cache.ctid::text <> before.version or cache.refreshed_at <> before.refreshed_at),
    label || ': a row that did not change is not written');

  drop table pg_temp.before;
  create temp table before as
    select user_id, xmin::text || ctid::text as version from public.multiplayer_profile_season_cache
    union all select null, xmin::text || ctid::text from public.multiplayer_profile_season_cache_state;
  perform public.refresh_multiplayer_profile_season_cache();
  perform pg_temp.assert_true(
    current_setting('cache_test.runs')::integer = v_runs + computes::integer,
    label || ': a second refresh does not compute again');
  perform pg_temp.assert_true(
    not exists (
      select version from pg_temp.before
      except (select xmin::text || ctid::text from public.multiplayer_profile_season_cache
        union all select xmin::text || ctid::text from public.multiplayer_profile_season_cache_state)),
    label || ': a second refresh writes nothing');
  drop table pg_temp.before;
end $$;

-- After a change of the results: the cache is behind until the refresh, and the refresh computes.
create function pg_temp.changed(label text) returns void language plpgsql as $$
begin
  perform pg_temp.assert_true(not pg_temp.cache_is_whole(), label || ': the change moves the ranking (the case tests something)');
  perform pg_temp.refresh(label, true);
end $$;

-- One room: the players in the order they finished. `started`: whether its results keep the time the
-- room started, or only the one they were created at, like the older ones.
create function pg_temp.room(code text, players integer[], at timestamptz, verified boolean default true, members boolean default false, started boolean default true)
returns uuid language sql as $$
  insert into public.multiplayer_results (room_id, room_code, competition, user_id, display_name, is_member,
    final_rank, engine_version, server_verified, human_count, season_started_at, created_at,
    wins, draws, losses, gf, ga, camp_pts, camp_max_pts)
  select md5(code)::uuid, code, 'brasileirao2026', pg_temp.player(seat.n), 'Cache P' || seat.n, members,
    seat.place, 7, verified, 4, case when started then at end, at, 7 - seat.place, 0, seat.place, 12, 4, 3 * (7 - seat.place), 21
  from unnest(players) with ordinality as seat(n, place);
  select md5(code)::uuid;
$$;

insert into auth.users (id, email)
select pg_temp.player(n), 'season-cache-' || n || '@test.local' from generate_series(1, 9) n;
insert into public.profiles (id, display_name)
select pg_temp.player(n), 'Cache P' || n from generate_series(1, 9) n
on conflict (id) do update set display_name = excluded.display_name;

do $$
declare
  v_start timestamptz;
  v_end timestamptz;
  v_next_key text;
  v_name text;
  v_rows integer;
begin
  select season_start, season_end into v_start, v_end from public.multiplayer_current_season_window();
  perform pg_temp.room('CACHE1', array[1, 2, 3, 4], v_start + interval '1 hour');
  perform pg_temp.changed('first run');
  perform pg_temp.refresh('nothing changed', false);

  perform pg_temp.room('CACHE2', array[5, 1, 6, 7], v_start + interval '2 hours');
  perform pg_temp.changed('new result');

  -- An old row, so neither the newest created_at nor the number of rows moves.
  update public.multiplayer_results set final_rank = case final_rank when 1 then 4 when 4 then 1 else final_rank end
  where room_code = 'CACHE1';
  perform pg_temp.changed('corrected result');

  perform pg_temp.room('CACHE3', array[7, 6, 5, 2], v_start + interval '3 hours', verified => false);
  perform pg_temp.refresh('result still to be verified', true);
  update public.multiplayer_results set server_verified = true where room_code = 'CACHE3';
  perform pg_temp.changed('verified result');

  delete from public.multiplayer_results where room_code = 'CACHE2' and user_id = pg_temp.player(5);
  perform pg_temp.changed('deleted result');

  -- A result of another season is not an input of this one.
  perform pg_temp.room('CACHE0', array[1, 2, 3, 4], v_start - interval '1 hour');
  perform pg_temp.refresh('result of the previous season', false);

  -- Without a start, the season of a result is the one it was created in.
  perform pg_temp.room('CACHE7', array[6, 2, 1, 3], v_start + interval '3 hours', started => false);
  perform pg_temp.changed('result without a start');
  perform pg_temp.room('CACHE8', array[1, 2, 3, 4], v_start - interval '1 hour', started => false);
  perform pg_temp.refresh('result without a start of the previous season', false);

  -- The name. A reset (0242) writes the cache itself; the next refresh must keep what it wrote.
  update public.multiplayer_results set display_name = 'Renamed P2' where user_id = pg_temp.player(2);
  perform pg_temp.changed('changed name');
  v_name := public.admin_reset_display_name(pg_temp.player(3), pg_temp.player(9));
  perform pg_temp.refresh('name reset', true);
  perform pg_temp.assert_true(
    (select current_season ->> 'display_name' = v_name from public.multiplayer_profile_season_cache
      where user_id = pg_temp.player(3)),
    'name reset: the cache keeps the new name');

  -- The member badge is the one of the latest result. A member whose time ends in the profile keeps
  -- it, in the whole computation too, until a result of theirs says otherwise.
  perform pg_temp.room('CACHE4', array[4, 3, 2, 1], v_start + interval '4 hours', members => true);
  perform pg_temp.changed('players become members');
  update public.profiles set paid = true, paid_until = now() + interval '1 day' where id = pg_temp.player(4);
  perform pg_temp.assert_true((select public.is_member(profiles) from public.profiles where id = pg_temp.player(4)), 'the player is a member');
  perform pg_temp.refresh('membership running', false);
  update public.profiles set paid_until = now() - interval '1 day' where id = pg_temp.player(4);
  perform pg_temp.assert_true((select not public.is_member(profiles) from public.profiles where id = pg_temp.player(4)), 'the membership ended');
  perform pg_temp.refresh('membership ended by the clock', false);
  perform pg_temp.room('CACHE5', array[4, 5, 6, 7], v_start + interval '5 hours');
  perform pg_temp.changed('first result after the membership');
  perform pg_temp.assert_true(
    (select current_season ->> 'is_member' = 'false' from public.multiplayer_profile_season_cache
      where user_id = pg_temp.player(4)),
    'first result after the membership: the badge is gone');

  delete from auth.users where id = pg_temp.player(7);
  perform pg_temp.assert_true(
    not exists (select 1 from public.multiplayer_profile_season_cache where user_id = pg_temp.player(7)),
    'deleted account: its cache row went with it');
  perform pg_temp.changed('deleted account');

  delete from public.profiles where id = pg_temp.player(6);
  perform pg_temp.refresh('player without a profile', true);
  insert into public.profiles (id, display_name) values (pg_temp.player(6), 'Cache P6');
  perform pg_temp.changed('player with a profile again');

  -- The cache itself, changed by something else than the refresh.
  delete from public.multiplayer_profile_season_cache where user_id = pg_temp.player(1);
  perform pg_temp.changed('cache row deleted');
  update public.multiplayer_profile_season_cache set current_season = current_season || '{"rank": 99}' where user_id = pg_temp.player(1);
  perform pg_temp.changed('cache row edited');

  -- The turn of the season, by the clock alone: a room of the next season is already there.
  perform pg_temp.room('CACHE6', array[2, 8, 9, 1], v_end + interval '1 hour');
  perform pg_temp.refresh('result of the next season', false);
  perform set_config('cache_test.clock', v_end::text, true);
  select season_key into v_next_key from public.multiplayer_current_season_window();
  perform pg_temp.changed('turn of the season');
  select count(*) into v_rows from public.multiplayer_profile_season_cache;
  perform pg_temp.assert_true(
    v_rows = 4 and (select bool_and(season_key = v_next_key) from public.multiplayer_profile_season_cache),
    'turn of the season: only the players of the new season are left');
  -- And a season without any result after it.
  select season_end into v_end from public.multiplayer_current_season_window();
  perform set_config('cache_test.clock', v_end::text, true);
  perform pg_temp.changed('season without results');
  perform pg_temp.assert_true(not exists (select 1 from public.multiplayer_profile_season_cache), 'season without results: the cache is empty');
  perform set_config('cache_test.clock', now()::text, true);
  perform pg_temp.changed('back to the current season');
end $$;

-- The rule changes with a migration: here, the season the Passport miles start.
create or replace function public.multiplayer_pass_starts_at()
returns timestamptz language sql stable set search_path = '' as $$ select 'infinity'::timestamptz $$;
select pg_temp.changed('changed start of the miles');

-- Without the lock (another session is refreshing or resetting a name) it stores nothing: see
-- tests/deno/weekendRankingCacheDb.ts, which needs two connections.
rollback;
