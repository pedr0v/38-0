\set ON_ERROR_STOP on
-- 0211: the season board (multiplayer_season_ranking) reads the season ranking from the profile
-- season cache, and falls back to the live ranking only while the cache has no row of the season.
-- weekend_league_ranking_cached answers weekend_status from stored rows: it scores an edition
-- once every 15 seconds while it runs and once every 10 minutes after the settlement. A name reset
-- by the moderation and a deleted account do not wait for that: the stored ranking of each edition
-- of the player is deleted with the change (section 3). tests/deno/weekendRankingCacheDb.ts runs
-- the same two changes from a second connection, while the edition is being scored.
begin;

create function pg_temp.assert_true(condition boolean, message text)
returns void language plpgsql as $$
begin
  if condition is distinct from true then
    raise exception 'db:verify assertion failed: %', message;
  end if;
end $$;

-- 1. The season board.
do $$
declare
  v_key text;
  v_users uuid[] := array[
    '00000000-0000-4000-8000-000000210001'::uuid,
    '00000000-0000-4000-8000-000000210002'::uuid
  ];
  v_board jsonb;
begin
  select season_key into v_key from public.multiplayer_current_season_window();
  insert into auth.users (id, email)
  select id, 'ranking-cache-' || n || '@test.local' from unnest(v_users) with ordinality as u(id, n);
  insert into public.profiles (id, display_name)
  select id, 'Board P' || n from unnest(v_users) with ordinality as u(id, n)
  on conflict (id) do update set display_name = excluded.display_name;

  -- The cache says player 2 leads the season with 90 points and player 1 has 40.
  delete from public.multiplayer_profile_season_cache;
  insert into public.multiplayer_profile_season_cache (user_id, season_key, current_season, refreshed_at)
  values
    (v_users[2], v_key, jsonb_build_object('rank', 1, 'display_name', 'Cached Two', 'is_member', true,
      'total_points', 90, 'titles', 2, 'rooms_played', 5, 'families_played', 3, 'passport_complete', false,
      'season_key', v_key, 'season_ends_at', now() + interval '3 days'), now()),
    (v_users[1], v_key, jsonb_build_object('rank', 2, 'display_name', 'Cached One', 'is_member', false,
      'total_points', 40, 'titles', 0, 'rooms_played', 2, 'families_played', 1, 'passport_complete', false,
      'season_key', v_key, 'season_ends_at', now() + interval '3 days'), now());

  -- With the season in the cache, the board may not compute the live ranking.
  alter function public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text)
    rename to ranking_cache_test_live_ranking;
  execute $sql$
    create function public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text)
    returns table (rank bigint, user_id uuid, display_name text, is_member boolean, total_points bigint,
      titles bigint, rooms_played bigint, families_played bigint, passport_complete boolean,
      season_key text, season_ends_at timestamptz,
      passport_miles bigint, passport_level integer, passport_all_competitions boolean)
    language plpgsql as $f$ begin raise exception 'the board computed the live ranking'; end $f$
  $sql$;

  select jsonb_agg(to_jsonb(board) order by board.rank) into v_board
  from public.multiplayer_season_ranking(20, v_users[1], 0) board;
  perform pg_temp.assert_true(
    jsonb_array_length(v_board) = 2
      and v_board -> 0 ->> 'user_id' = v_users[2]::text
      and (v_board -> 0 ->> 'rank')::integer = 1
      and (v_board -> 0 ->> 'total_points')::integer = 90
      and v_board -> 0 ->> 'display_name' = 'Cached Two'
      and (v_board -> 0 ->> 'titles')::integer = 2
      and (v_board -> 0 ->> 'is_member')::boolean
      and v_board -> 1 ->> 'user_id' = v_users[1]::text
      and (v_board -> 1 ->> 'total_points')::integer = 40
      and v_board -> 1 ->> 'season_key' = v_key,
    'the season board reads the season ranking from the cache');

  -- The caller below the page still gets their own row.
  select jsonb_agg(to_jsonb(board) order by board.rank) into v_board
  from public.multiplayer_season_ranking(1, v_users[1], 0) board;
  perform pg_temp.assert_true(
    jsonb_array_length(v_board) = 2
      and v_board -> 0 ->> 'user_id' = v_users[2]::text
      and v_board -> 1 ->> 'user_id' = v_users[1]::text
      and (v_board -> 1 ->> 'rank')::integer = 2,
    'the season board adds the caller row from the cache');

  -- A cache of another season only: the board falls back to the live ranking.
  update public.multiplayer_profile_season_cache set season_key = 'old-season';
  begin
    perform 1 from public.multiplayer_season_ranking(20, null, 0);
    raise exception 'db:verify assertion failed: %', 'the season board falls back to the live ranking';
  exception when raise_exception then
    if sqlerrm <> 'the board computed the live ranking' then raise; end if;
  end;

  drop function public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text);
  alter function public.ranking_cache_test_live_ranking(timestamptz, timestamptz, text)
    rename to multiplayer_season_ranking_rows_for_window;

  perform pg_temp.assert_true(
    has_function_privilege('anon', 'public.multiplayer_season_ranking(integer, uuid, integer)', 'execute')
      and has_function_privilege('authenticated', 'public.multiplayer_season_ranking(integer, uuid, integer)', 'execute'),
    'the season board keeps its grants');
end;
$$;

-- 2. The Weekend League ranking of weekend_status.
-- A stand-in replaces the live ranking: it records each call and answers the rows of a temp table,
-- so every step below can say exactly when the edition was scored again.
create temp table weekend_live_rows (
  event_id text, rank bigint, user_id uuid, display_name text, total_points bigint, titles bigint, rooms_played bigint
);
create temp table weekend_live_calls (event_id text);

do $$
declare
  v_users uuid[] := array[
    '00000000-0000-4000-8000-000000210011'::uuid,
    '00000000-0000-4000-8000-000000210012'::uuid
  ];
  v_rows jsonb;
  v_calls bigint;
  v_stored jsonb;
  v_stored_at timestamptz;
begin
  insert into auth.users (id, email)
  select id, 'weekend-cache-' || n || '@test.local' from unnest(v_users) with ordinality as u(id, n);
  -- Player 1 is a Patron and player 2 has no plan.
  insert into public.profiles (id, display_name, paid, paid_until, patron_until)
  values
    (v_users[1], 'Weekend One', true, now() + interval '20 days', now() + interval '20 days'),
    (v_users[2], 'Weekend Two', false, null, null)
  on conflict (id) do update set display_name = excluded.display_name, paid = excluded.paid,
    paid_until = excluded.paid_until, patron_until = excluded.patron_until;

  insert into public.weekend_league_events (id, starts_at, ends_at, patron_cutoff_at, settled_at) values
    ('test-cache-running', now() - interval '1 hour', now() + interval '1 hour', now() - interval '1 hour', null),
    ('test-cache-settled', now() - interval '3 days', now() - interval '1 day', now() - interval '3 days', now() - interval '20 hours'),
    ('test-cache-empty', now() - interval '1 hour', now() + interval '1 hour', now() - interval '1 hour', null);

  alter function public.weekend_league_ranking(text) rename to ranking_cache_test_weekend_live;
  execute $sql$
    create function public.weekend_league_ranking(p_event_id text)
    returns table (rank bigint, user_id uuid, display_name text, total_points bigint, titles bigint,
      rooms_played bigint, is_member boolean, is_patron boolean)
    language plpgsql as $f$
    begin
      insert into pg_temp.weekend_live_calls values (p_event_id);
      -- The stand-in answers the opposite of the profiles in the two membership columns: the
      -- cached ranking must take them from the profile, never from the scored rows.
      return query
      select live.rank, live.user_id, live.display_name, live.total_points, live.titles, live.rooms_played,
        live.user_id <> '00000000-0000-4000-8000-000000210011'::uuid,
        live.user_id <> '00000000-0000-4000-8000-000000210011'::uuid
      from pg_temp.weekend_live_rows live
      where live.event_id = p_event_id;
    end $f$
  $sql$;

  insert into pg_temp.weekend_live_rows values
    ('test-cache-running', 1, v_users[1], 'Weekend One', 300, 2, 4),
    ('test-cache-running', 2, v_users[2], 'Weekend Two', 120, 0, 3),
    ('test-cache-settled', 1, v_users[2], 'Weekend Two', 500, 3, 6),
    ('test-cache-settled', 2, v_users[1], 'Weekend One', 480, 2, 6);

  -- An edition nobody asked for yet is scored once and stored.
  select jsonb_agg(to_jsonb(ranking) order by ranking.rank) into v_rows
  from public.weekend_league_ranking_cached('test-cache-running') ranking;
  select count(*) into v_calls from pg_temp.weekend_live_calls;
  perform pg_temp.assert_true(
    v_calls = 1
      and jsonb_array_length(v_rows) = 2
      and v_rows -> 0 = jsonb_build_object('rank', 1, 'user_id', v_users[1], 'display_name', 'Weekend One',
        'total_points', 300, 'titles', 2, 'rooms_played', 4, 'is_member', true, 'is_patron', true)
      and v_rows -> 1 = jsonb_build_object('rank', 2, 'user_id', v_users[2], 'display_name', 'Weekend Two',
        'total_points', 120, 'titles', 0, 'rooms_played', 3, 'is_member', false, 'is_patron', false),
    'the cached ranking answers the columns of the live ranking, with the membership of the profile');
  select cache.ranking into v_stored
  from public.weekend_league_ranking_cache cache where cache.event_id = 'test-cache-running';
  perform pg_temp.assert_true(
    jsonb_array_length(v_stored) = 2
      and v_stored -> 0 = jsonb_build_object('rank', 1, 'user_id', v_users[1], 'display_name', 'Weekend One',
        'total_points', 300, 'titles', 2, 'rooms_played', 4),
    'the stored rows hold no membership column');

  -- Within 15 seconds the stored rows answer: a new result does not show and nothing is scored.
  update pg_temp.weekend_live_rows set total_points = 310 where event_id = 'test-cache-running' and rank = 1;
  select jsonb_agg(to_jsonb(ranking) order by ranking.rank) into v_rows
  from public.weekend_league_ranking_cached('test-cache-running') ranking;
  select count(*) into v_calls from pg_temp.weekend_live_calls;
  perform pg_temp.assert_true(
    v_calls = 1 and (v_rows -> 0 ->> 'total_points')::integer = 300,
    'a running edition is not scored again within 15 seconds');

  -- The membership is read on each call, also beside stored rows.
  update public.profiles set patron_until = null where id = v_users[1];
  select jsonb_agg(to_jsonb(ranking) order by ranking.rank) into v_rows
  from public.weekend_league_ranking_cached('test-cache-running') ranking;
  select count(*) into v_calls from pg_temp.weekend_live_calls;
  perform pg_temp.assert_true(
    v_calls = 1 and (v_rows -> 0 ->> 'is_member')::boolean and not (v_rows -> 0 ->> 'is_patron')::boolean,
    'stored rows carry the membership of the moment of the call');

  -- After 15 seconds the edition is scored again.
  update public.weekend_league_ranking_cache set refreshed_at = clock_timestamp() - interval '16 seconds'
  where event_id = 'test-cache-running';
  select jsonb_agg(to_jsonb(ranking) order by ranking.rank) into v_rows
  from public.weekend_league_ranking_cached('test-cache-running') ranking;
  select count(*) into v_calls from pg_temp.weekend_live_calls;
  perform pg_temp.assert_true(
    v_calls = 2 and (v_rows -> 0 ->> 'total_points')::integer = 310,
    'a running edition is scored again after 15 seconds');

  -- A settled edition: rows stored after the settlement answer for 10 minutes.
  perform 1 from public.weekend_league_ranking_cached('test-cache-settled');
  update public.weekend_league_ranking_cache set refreshed_at = clock_timestamp() - interval '9 minutes'
  where event_id = 'test-cache-settled';
  update pg_temp.weekend_live_rows set total_points = 505 where event_id = 'test-cache-settled' and rank = 1;
  select jsonb_agg(to_jsonb(ranking) order by ranking.rank) into v_rows
  from public.weekend_league_ranking_cached('test-cache-settled') ranking;
  select count(*) into v_calls from pg_temp.weekend_live_calls;
  perform pg_temp.assert_true(
    v_calls = 3
      and v_rows -> 0 ->> 'user_id' = v_users[2]::text
      and (v_rows -> 0 ->> 'total_points')::integer = 500
      and not (v_rows -> 0 ->> 'is_member')::boolean
      and (v_rows -> 1 ->> 'is_member')::boolean,
    'a settled edition is not scored again within 10 minutes');

  update public.weekend_league_ranking_cache set refreshed_at = clock_timestamp() - interval '11 minutes'
  where event_id = 'test-cache-settled';
  select jsonb_agg(to_jsonb(ranking) order by ranking.rank) into v_rows
  from public.weekend_league_ranking_cached('test-cache-settled') ranking;
  select count(*) into v_calls from pg_temp.weekend_live_calls;
  perform pg_temp.assert_true(
    v_calls = 4 and (v_rows -> 0 ->> 'total_points')::integer = 505,
    'a settled edition is scored again after 10 minutes');

  -- Rows stored before the settlement are the ranking of an edition in progress: the last rooms
  -- may be missing, so they answer for 15 seconds, not for 10 minutes.
  update public.weekend_league_events set settled_at = clock_timestamp() - interval '30 seconds'
  where id = 'test-cache-settled';
  update public.weekend_league_ranking_cache set refreshed_at = clock_timestamp() - interval '1 minute'
  where event_id = 'test-cache-settled';
  update pg_temp.weekend_live_rows set total_points = 510 where event_id = 'test-cache-settled' and rank = 1;
  select jsonb_agg(to_jsonb(ranking) order by ranking.rank) into v_rows
  from public.weekend_league_ranking_cached('test-cache-settled') ranking;
  select count(*) into v_calls from pg_temp.weekend_live_calls;
  select cache.refreshed_at into v_stored_at
  from public.weekend_league_ranking_cache cache where cache.event_id = 'test-cache-settled';
  perform pg_temp.assert_true(
    v_calls = 5 and (v_rows -> 0 ->> 'total_points')::integer = 510
      and v_stored_at > clock_timestamp() - interval '5 seconds',
    'rows stored before the settlement are scored again after it');

  -- An edition without results stores an empty ranking and is not scored on the next call.
  select jsonb_agg(to_jsonb(ranking)) into v_rows
  from public.weekend_league_ranking_cached('test-cache-empty') ranking;
  perform pg_temp.assert_true(v_rows is null, 'an edition without results answers no row');
  select jsonb_agg(to_jsonb(ranking)) into v_rows
  from public.weekend_league_ranking_cached('test-cache-empty') ranking;
  select count(*) into v_calls from pg_temp.weekend_live_calls;
  select cache.ranking into v_stored
  from public.weekend_league_ranking_cache cache where cache.event_id = 'test-cache-empty';
  perform pg_temp.assert_true(
    v_rows is null and v_calls = 6 and v_stored = '[]'::jsonb,
    'an empty ranking is stored like any other');

  -- An unknown edition answers no row, is not scored and stores nothing.
  select jsonb_agg(to_jsonb(ranking)) into v_rows
  from public.weekend_league_ranking_cached('test-cache-unknown') ranking;
  select count(*) into v_calls from pg_temp.weekend_live_calls;
  perform pg_temp.assert_true(
    v_rows is null and v_calls = 6
      and not exists (select 1 from public.weekend_league_ranking_cache cache where cache.event_id = 'test-cache-unknown'),
    'an unknown edition is not scored and stores nothing');

  -- The cache row goes with its edition.
  delete from public.weekend_league_events where id = 'test-cache-empty';
  perform pg_temp.assert_true(
    not exists (select 1 from public.weekend_league_ranking_cache cache where cache.event_id = 'test-cache-empty'),
    'deleting an edition deletes its stored ranking');

  drop function public.weekend_league_ranking(text);
  alter function public.ranking_cache_test_weekend_live(text) rename to weekend_league_ranking;

  perform pg_temp.assert_true(
    has_function_privilege('service_role', 'public.weekend_league_ranking_cached(text)', 'execute')
      and not has_function_privilege('anon', 'public.weekend_league_ranking_cached(text)', 'execute')
      and not has_function_privilege('authenticated', 'public.weekend_league_ranking_cached(text)', 'execute')
      and not has_table_privilege('anon', 'public.weekend_league_ranking_cache', 'select')
      and not has_table_privilege('authenticated', 'public.weekend_league_ranking_cache', 'select')
      and (select relrowsecurity from pg_class where oid = 'public.weekend_league_ranking_cache'::regclass),
    'the stored Weekend ranking is for the service role only');
end;
$$;

-- 3. The stored Weekend ranking follows a name reset and a deleted account. Real results and the
-- real live ranking: three settled editions, all stored a moment ago (they would answer for 10
-- minutes). Player 1 gets a new name from the moderation, player 2 deletes the account, player 3
-- stays. Editions "last" and "old" have the three players; edition "away" has player 3 only.
do $$
declare
  v_users uuid[] := array[
    '00000000-0000-4000-8000-000000210021'::uuid,
    '00000000-0000-4000-8000-000000210022'::uuid,
    '00000000-0000-4000-8000-000000210023'::uuid
  ];
  v_rows jsonb;
  v_new_name text;
  v_away_stored_at timestamptz;
begin
  insert into auth.users (id, email)
  select id, 'weekend-follow-' || n || '@test.local' from unnest(v_users) with ordinality as u(id, n);
  insert into public.profiles (id, display_name)
  select id, 'Follow P' || n from unnest(v_users) with ordinality as u(id, n)
  on conflict (id) do update set display_name = excluded.display_name;

  insert into public.weekend_league_events (id, starts_at, ends_at, patron_cutoff_at, settled_at) values
    ('test-follow-last', now() - interval '3 days', now() - interval '1 day', now() - interval '3 days', now() - interval '20 hours'),
    ('test-follow-old', now() - interval '10 days', now() - interval '8 days', now() - interval '10 days', now() - interval '8 days'),
    ('test-follow-away', now() - interval '17 days', now() - interval '15 days', now() - interval '17 days', now() - interval '15 days');

  -- One room per edition: player 3 wins, player 1 is second, player 2 third.
  insert into public.multiplayer_results (room_id, room_code, competition, user_id, display_name, final_rank,
    engine_version, server_verified, human_count, season_started_at, weekend_event_id)
  select room.id, room.code, 'weekend', v_users[seat.n], 'Follow P' || seat.n, seat.final_rank,
    7, true, 4, event.starts_at + interval '1 hour', event.id
  from public.weekend_league_events event
  cross join lateral (select gen_random_uuid() as id, 'FOL' || upper(substr(md5(event.id), 1, 5)) as code) room
  cross join (values (3, 1), (1, 2), (2, 3)) as seat(n, final_rank)
  where event.id in ('test-follow-last', 'test-follow-old', 'test-follow-away')
    and (event.id <> 'test-follow-away' or seat.n = 3);

  perform 1 from public.weekend_league_ranking_cached('test-follow-last');
  perform 1 from public.weekend_league_ranking_cached('test-follow-old');
  perform 1 from public.weekend_league_ranking_cached('test-follow-away');
  select cache.refreshed_at into v_away_stored_at
  from public.weekend_league_ranking_cache cache where cache.event_id = 'test-follow-away';
  perform pg_temp.assert_true(
    (select count(*) from public.weekend_league_ranking_cache cache
      where cache.event_id in ('test-follow-last', 'test-follow-old')
        and cache.ranking @> jsonb_build_array(
          jsonb_build_object('rank', 1, 'user_id', v_users[3], 'display_name', 'Follow P3'),
          jsonb_build_object('rank', 2, 'user_id', v_users[1], 'display_name', 'Follow P1'),
          jsonb_build_object('rank', 3, 'user_id', v_users[2], 'display_name', 'Follow P2'))) = 2
      and v_away_stored_at is not null,
    'the three editions are stored with the names of their players');

  -- A change that touches no name keeps the stored rows: the settlement writer updates results too.
  update public.multiplayer_results set is_member = not is_member, display_name = display_name
  where weekend_event_id = 'test-follow-last';
  perform pg_temp.assert_true(
    (select count(*) from public.weekend_league_ranking_cache cache
      where cache.event_id in ('test-follow-last', 'test-follow-old', 'test-follow-away')) = 3,
    'a result update that changes no name keeps the stored ranking');

  -- Path 1: the moderation resets the name of player 1.
  v_new_name := public.admin_reset_display_name(v_users[1], v_users[3]);
  perform pg_temp.assert_true(
    not exists (select 1 from public.weekend_league_ranking_cache cache
      where cache.event_id in ('test-follow-last', 'test-follow-old')),
    'a name reset deletes the stored ranking of every edition of the player');
  perform pg_temp.assert_true(
    (select cache.refreshed_at from public.weekend_league_ranking_cache cache
      where cache.event_id = 'test-follow-away') = v_away_stored_at,
    'a name reset keeps the stored ranking of an edition the player is not in');
  select jsonb_agg(to_jsonb(ranking) order by ranking.rank) into v_rows
  from public.weekend_league_ranking_cached('test-follow-last') ranking;
  perform pg_temp.assert_true(
    v_new_name <> 'Follow P1'
      and jsonb_array_length(v_rows) = 3
      and v_rows -> 1 ->> 'user_id' = v_users[1]::text
      and v_rows -> 1 ->> 'display_name' = v_new_name
      and not v_rows::text like '%Follow P1%',
    'the Weekend ranking answers the new name on the first call after a name reset');
  -- Edition "old" is not read again: nothing of it is stored, so nothing keeps the old name.
  perform pg_temp.assert_true(
    not exists (select 1 from public.weekend_league_ranking_cache cache where cache.ranking::text like '%Follow P1%')
      and not exists (select 1 from public.weekend_league_ranking_cache cache where cache.event_id = 'test-follow-old'),
    'no stored ranking keeps a name the moderation reset');

  -- Path 2: player 2 deletes the account. Both editions are stored again first.
  perform 1 from public.weekend_league_ranking_cached('test-follow-old');
  perform pg_temp.assert_true(
    (select count(*) from public.weekend_league_ranking_cache cache
      where cache.event_id in ('test-follow-last', 'test-follow-old')
        and cache.ranking @> jsonb_build_array(jsonb_build_object('user_id', v_users[2], 'display_name', 'Follow P2'))) = 2,
    'both editions are stored with the account that is about to be deleted');
  delete from auth.users where id = v_users[2];
  perform pg_temp.assert_true(
    not exists (select 1 from public.weekend_league_ranking_cache cache
      where cache.event_id in ('test-follow-last', 'test-follow-old')),
    'a deleted account deletes the stored ranking of every edition it played');
  perform pg_temp.assert_true(
    (select cache.refreshed_at from public.weekend_league_ranking_cache cache
      where cache.event_id = 'test-follow-away') = v_away_stored_at,
    'a deleted account keeps the stored ranking of an edition it did not play');
  select jsonb_agg(to_jsonb(ranking) order by ranking.rank) into v_rows
  from public.weekend_league_ranking_cached('test-follow-last') ranking;
  perform pg_temp.assert_true(
    jsonb_array_length(v_rows) = 2
      and v_rows -> 0 ->> 'user_id' = v_users[3]::text and (v_rows -> 0 ->> 'rank')::integer = 1
      and v_rows -> 1 ->> 'user_id' = v_users[1]::text and (v_rows -> 1 ->> 'rank')::integer = 2
      and not v_rows::text like '%' || v_users[2]::text || '%'
      and not v_rows::text like '%Follow P2%',
    'the Weekend ranking drops a deleted account on the first call after the deletion');
  -- Edition "old" is not read again, and no stored row of any edition holds the account.
  perform pg_temp.assert_true(
    not exists (select 1 from public.weekend_league_ranking_cache cache
      where cache.ranking::text like '%' || v_users[2]::text || '%' or cache.ranking::text like '%Follow P2%')
      and not exists (select 1 from public.weekend_league_ranking_cache cache where cache.event_id = 'test-follow-old'),
    'no stored ranking keeps the id or the name of a deleted account');

  -- Results outside the Weekend League are not the business of the stored ranking.
  insert into public.multiplayer_results (room_id, room_code, competition, user_id, display_name, final_rank,
    engine_version, server_verified, human_count, season_started_at)
  values (gen_random_uuid(), 'FOLWORLD', 'worldcup', v_users[3], 'Follow P3', 1, 7, true, 4, now() - interval '1 hour');
  update public.multiplayer_results set display_name = 'Follow P3 renamed'
  where user_id = v_users[3] and weekend_event_id is null;
  delete from public.multiplayer_results where user_id = v_users[3] and weekend_event_id is null;
  perform pg_temp.assert_true(
    (select count(*) from public.weekend_league_ranking_cache cache
      where cache.event_id in ('test-follow-last', 'test-follow-away')) = 2
      and (select cache.refreshed_at from public.weekend_league_ranking_cache cache
        where cache.event_id = 'test-follow-away') = v_away_stored_at,
    'a result outside the Weekend League leaves the stored rankings alone');

  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.forget_weekend_league_ranking_cache()', 'execute')
      and not has_function_privilege('authenticated', 'public.forget_weekend_league_ranking_cache()', 'execute')
      and (select count(*) from pg_trigger tg
        where tg.tgrelid = 'public.multiplayer_results'::regclass
          and tg.tgfoid = 'public.forget_weekend_league_ranking_cache()'::regprocedure
          and not tg.tgisinternal) = 2,
    'the rename and the delete triggers are in place, and their function is not callable by players');
end;
$$;

rollback;
