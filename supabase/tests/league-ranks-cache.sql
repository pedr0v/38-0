\set ON_ERROR_STOP on
-- 0213: "my leagues" and the league table read the season ranking from the profile season cache,
-- and fall back to the live ranking only while the cache has no row of the season asked for.
--
-- PR #157 (0205) replaces the ranker with one that reads multiplayer_season_standings; 0213 then
-- leaves it alone. With that ranker in the database, this file checks only what holds for both:
-- neither read computes the live season ranking.
begin;

create function pg_temp.league_cache_check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'League ranks cache: %', label; end if;
end $$;

do $$
declare
  v_key text;
  v_league_key constant text := 'CACHEL2G';
  v_league uuid;
  v_users uuid[] := array[
    '00000000-0000-4000-8000-000000213001'::uuid,
    '00000000-0000-4000-8000-000000213002'::uuid,
    '00000000-0000-4000-8000-000000213003'::uuid
  ];
  v_cached_ranker boolean := position(
    'multiplayer_season_ranking_rows_cached(' in
    pg_get_functiondef('public._multiplayer_league_member_ranks(uuid[], text)'::regprocedure)) > 0;
  v_rank bigint;
  v_rows jsonb;
begin
  select season_key into v_key from public.multiplayer_current_season_window();
  insert into auth.users (id, email)
  select id, 'league-cache-' || n || '@test.local' from unnest(v_users) with ordinality as u(id, n);
  insert into public.profiles (id, display_name)
  select id, 'League cache ' || n from unnest(v_users) with ordinality as u(id, n)
  on conflict (id) do update set display_name = excluded.display_name;
  -- From season 7 (0205, 2026-11-30) a league counts in a season only while its owner is a
  -- Patrono. The owner is one, so the reads answer the same on both sides of that date.
  update public.profiles
  set paid = true, paid_until = now() + interval '40 days', patron_until = now() + interval '40 days'
  where id = v_users[1];

  -- Player 1 owns the league; players 2 and 3 joined it.
  insert into public.multiplayer_leagues (key, name, owner_id)
  values (v_league_key, 'Liga do Cache', v_users[1])
  returning id into v_league;
  insert into public.multiplayer_league_members (league_id, user_id, role)
  values (v_league, v_users[1], 'owner'), (v_league, v_users[2], 'member'), (v_league, v_users[3], 'member');

  -- The cache says player 3 leads the season with 90 points, then player 1 with 40. Player 2 has
  -- no row (no room in the season). The standings say the same, for the ranker of 0205.
  delete from public.multiplayer_profile_season_cache;
  insert into public.multiplayer_profile_season_cache (user_id, season_key, current_season, refreshed_at)
  values
    (v_users[3], v_key, jsonb_build_object('rank', 1, 'display_name', 'League cache 3', 'is_member', false,
      'total_points', 90, 'titles', 2, 'rooms_played', 5, 'families_played', 3, 'passport_complete', false,
      'season_key', v_key, 'season_ends_at', now() + interval '3 days'), now()),
    (v_users[1], v_key, jsonb_build_object('rank', 2, 'display_name', 'League cache 1', 'is_member', false,
      'total_points', 40, 'titles', 0, 'rooms_played', 2, 'families_played', 1, 'passport_complete', false,
      'season_key', v_key, 'season_ends_at', now() + interval '3 days'), now());
  delete from public.multiplayer_season_standings where season_key = v_key::date and user_id = any(v_users);
  insert into public.multiplayer_season_standings (season_key, user_id, total_points, titles, rooms_played,
    families_played, passport_complete, display_name, is_member, formula_version, results_counted)
  values (v_key::date, v_users[3], 90, 2, 5, 3, false, 'League cache 3', false, 1, 5),
    (v_key::date, v_users[1], 40, 0, 2, 1, false, 'League cache 1', false, 1, 2);

  -- With the season in the cache, neither read may compute the live ranking.
  alter function public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text)
    rename to league_cache_test_live_ranking;
  execute $sql$
    create function public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text)
    returns table (rank bigint, user_id uuid, display_name text, is_member boolean, total_points bigint,
      titles bigint, rooms_played bigint, families_played bigint, passport_complete boolean,
      season_key text, season_ends_at timestamptz,
      passport_miles bigint, passport_level integer, passport_all_competitions boolean)
    language plpgsql as $f$ begin raise exception 'league read computed the live ranking'; end $f$
  $sql$;

  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_users[1])::text, true);
  select mine.my_rank into v_rank from public.multiplayer_my_leagues() mine where mine.key = v_league_key;
  select jsonb_agg(jsonb_build_object('rank', standings.rank, 'points', standings.total_points,
      'rooms', standings.rooms_played, 'titles', standings.titles, 'families', standings.families_played,
      'me', standings.is_me) order by standings.rank)
  into v_rows
  from public.multiplayer_league_standings(v_league_key, 'current') standings;

  if v_cached_ranker then
    perform pg_temp.league_cache_check(v_rank = 2, 'my leagues ranks the caller from the cache');
    perform pg_temp.league_cache_check(
      v_rows = jsonb_build_array(
        jsonb_build_object('rank', 1, 'points', 90, 'rooms', 5, 'titles', 2, 'families', 3, 'me', false),
        jsonb_build_object('rank', 2, 'points', 40, 'rooms', 2, 'titles', 0, 'families', 1, 'me', true),
        jsonb_build_object('rank', 3, 'points', 0, 'rooms', 0, 'titles', 0, 'families', 0, 'me', false)),
      'the league table takes points, rooms, titles and families from the cache, and a member without a row has zeros');

    -- A cache of another season only: the reads fall back to the live ranking.
    update public.multiplayer_profile_season_cache set season_key = 'old-season';
    begin
      perform count(*) from public.multiplayer_my_leagues();
      raise exception 'League ranks cache: %', 'a cache of another season falls back to the live ranking';
    exception when raise_exception then
      if sqlerrm <> 'league read computed the live ranking' then raise; end if;
    end;
  else
    -- 0205: the standings ranker answers without the live ranking too.
    perform pg_temp.league_cache_check(v_rank is not null and jsonb_array_length(v_rows) = 3,
      'the standings ranker of 0205 answers without the live ranking');
  end if;

  drop function public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text);
  alter function public.league_cache_test_live_ranking(timestamptz, timestamptz, text)
    rename to multiplayer_season_ranking_rows_for_window;

  if v_cached_ranker then
    -- The live fallback answers like the ranker did before 0213: no result in the season, so every
    -- member has zeros and the order falls to the user key.
    select jsonb_agg(standings.total_points order by standings.rank) into v_rows
    from public.multiplayer_league_standings(v_league_key, 'current') standings;
    perform pg_temp.league_cache_check(v_rows = '[0, 0, 0]'::jsonb, 'the live fallback answers like the ranker of 0117');
  end if;

  perform pg_temp.league_cache_check(
    not has_function_privilege('anon', 'public._multiplayer_league_member_ranks(uuid[], text)', 'execute')
      and not has_function_privilege('authenticated', 'public._multiplayer_league_member_ranks(uuid[], text)', 'execute')
      and has_function_privilege('authenticated', 'public.multiplayer_my_leagues()', 'execute')
      and not has_function_privilege('anon', 'public.multiplayer_my_leagues()', 'execute'),
    'the ranker stays private and my leagues stays a signed-in read');
end;
$$;

rollback;
