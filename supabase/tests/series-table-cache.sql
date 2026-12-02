\set ON_ERROR_STOP on
-- 0207: the série table reads the season ranking from the profile season cache, and falls back to
-- the live ranking only while the cache has no row of the current season.
begin;

create function pg_temp.assert_true(condition boolean, message text)
returns void language plpgsql as $$
begin
  if condition is distinct from true then
    raise exception 'db:verify assertion failed: %', message;
  end if;
end $$;

do $$
declare
  v_key text;
  v_users uuid[] := array[
    '00000000-0000-4000-8000-000000207001'::uuid,
    '00000000-0000-4000-8000-000000207002'::uuid,
    '00000000-0000-4000-8000-000000207003'::uuid
  ];
  v_result jsonb;
  v_live integer;
begin
  select season_key into v_key from public.multiplayer_current_season_window();
  insert into auth.users (id, email)
  select id, 'series-cache-' || n || '@test.local' from unnest(v_users) with ordinality as u(id, n);
  insert into public.profiles (id, display_name)
  select id, 'Cache P' || n from unnest(v_users) with ordinality as u(id, n)
  on conflict (id) do update set display_name = excluded.display_name;

  -- The draw of the current season: players 1 and 2 in A, player 3 in B.
  delete from public.multiplayer_series_assignments where season_key = v_key;
  insert into public.multiplayer_series_assignments (season_key, user_id, series, seed_rank, movement, display_name)
  values (v_key, v_users[1], 'A', 1, 'seeded', 'Cache P1'),
    (v_key, v_users[2], 'A', 2, 'seeded', 'Cache P2'),
    (v_key, v_users[3], 'B', 3, 'seeded', 'Cache P3');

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

  -- With the season in the cache, the table must not compute the live ranking.
  alter function public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text)
    rename to series_cache_test_live_ranking;
  execute $sql$
    create function public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text)
    returns table (rank bigint, user_id uuid, display_name text, is_member boolean, total_points bigint,
      titles bigint, rooms_played bigint, families_played bigint, passport_complete boolean,
      season_key text, season_ends_at timestamptz,
      passport_miles bigint, passport_level integer, passport_all_competitions boolean)
    language plpgsql as $f$ begin raise exception 'series table computed the live ranking'; end $f$
  $sql$;

  v_result := public.multiplayer_series_table(null, 30, v_users[1]);
  perform pg_temp.assert_true(
    (v_result ->> 'ready')::boolean
      and v_result ->> 'series' = 'A'
      and jsonb_array_length(v_result -> 'rows') = 2
      and v_result -> 'rows' -> 0 ->> 'user_id' = v_users[2]::text
      and (v_result -> 'rows' -> 0 ->> 'total_points')::integer = 90
      and v_result -> 'rows' -> 0 ->> 'display_name' = 'Cached Two'
      and (v_result -> 'rows' -> 0 ->> 'titles')::integer = 2
      and (v_result -> 'rows' -> 0 ->> 'rooms_played')::integer = 5
      and (v_result -> 'rows' -> 0 ->> 'is_member')::boolean
      and (v_result -> 'caller' ->> 'position')::integer = 2
      and (v_result -> 'caller' ->> 'total_points')::integer = 40,
    'the série table reads the season ranking from the cache');

  v_result := public.multiplayer_series_table('B', 30, v_users[3]);
  perform pg_temp.assert_true(
    v_result ->> 'series' = 'B'
      and jsonb_array_length(v_result -> 'rows') = 1
      and (v_result -> 'rows' -> 0 ->> 'total_points')::integer = 0
      and v_result -> 'rows' -> 0 ->> 'zone' = 'relegation',
    'a player missing from the cache stays in the série table without points');

  -- A cache of another season only: the table falls back to the live ranking.
  update public.multiplayer_profile_season_cache set season_key = 'old-season';
  begin
    perform public.multiplayer_series_table(null, 30, v_users[1]);
    raise exception 'db:verify assertion failed: %', 'a cache of another season falls back to the live ranking';
  exception when raise_exception then
    if sqlerrm <> 'series table computed the live ranking' then raise; end if;
  end;

  drop function public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text);
  alter function public.series_cache_test_live_ranking(timestamptz, timestamptz, text)
    rename to multiplayer_season_ranking_rows_for_window;
  v_result := public.multiplayer_series_table(null, 30, v_users[1]);
  select count(*) into v_live
  from public.multiplayer_current_season_window() w,
    public.multiplayer_season_ranking_rows_for_window(w.season_start, w.season_end, w.season_key) live
  where live.user_id = any(v_users);
  perform pg_temp.assert_true(
    (v_result ->> 'ready')::boolean
      and v_live = 0
      and (v_result -> 'rows' -> 0 ->> 'total_points')::integer = 0
      and v_result -> 'rows' -> 0 ->> 'display_name' like 'Cache P%',
    'the live fallback answers like the table did before 0207');

  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.multiplayer_season_ranking_rows_cached(timestamptz, timestamptz, text)', 'execute')
      and not has_function_privilege('authenticated', 'public.multiplayer_season_ranking_rows_cached(timestamptz, timestamptz, text)', 'execute')
      and has_function_privilege('anon', 'public.multiplayer_series_table(text, integer, uuid)', 'execute')
      and has_function_privilege('authenticated', 'public.multiplayer_series_table(text, integer, uuid)', 'execute'),
    'only the série table is public, the cached ranking reader is not');
end;
$$;

rollback;
