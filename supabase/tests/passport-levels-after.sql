\set ON_ERROR_STOP on
-- db:verify runs this right after migration 0265 (Passport levels above 30), with the catalog
-- passport-levels-before.sql kept right before it.
--
-- 1. Only multiplayer_pass_status changed, with the same ACL, owner and metadata; the only new
--    functions are the two of the levels, closed to the browser roles; no table, column, view or
--    trigger moved. So the level of the season (up to 30), the totals, the tie-break, the ranking
--    reads and boards, the standings, the snapshots, the closure, the frames, the medals and the
--    title read exactly what they read before.
-- 2. On accounts that already have the miles, the status of 0225 (an old server) and the status of
--    0265 are read over the same results, with no room in between: every key of the old answer is
--    in the new one with the same value, and the new keys give the levels above 30.
-- 3. The season reads keep level 30 and the ×1.10 for every account at 1,200 miles or more, a tie
--    on points is still broken without the levels above 30, and the Passport frames are the three
--    of 0225, once each, even after the status and the achievements are read again.
-- Everything below rolls back; the kept catalog is dropped at the end.
begin;

create function pg_temp.assert_true(condition boolean, message text)
returns void language plpgsql as $$
begin
  if condition is distinct from true then
    raise exception 'db:verify assertion failed: %', message;
  end if;
end $$;

-- 1. The catalog.
do $$
declare
  v_changed text[];
  v_new text[];
begin
  select array_agg(before.signature order by before.signature) into v_changed
  from db_verify_pass_levels.functions_before before
  left join db_verify_pass_levels.functions() after using (signature)
  where after.signature is null
    or (before.signature <> 'public.multiplayer_pass_status()' and row(before.*) is distinct from row(after.*));
  perform pg_temp.assert_true(v_changed is null,
    format('every function of public other than the status is the same after 0265 (changed or gone: %s)', v_changed));

  perform pg_temp.assert_true(
    (select before.definition <> after.definition
        and (before.acl, before.owner, before.security_definer, before.config, before.volatility, before.parallel, before.result)
          = (after.acl, after.owner, after.security_definer, after.config, after.volatility, after.parallel, after.result)
      from db_verify_pass_levels.functions_before before
      join db_verify_pass_levels.functions() after using (signature)
      where before.signature = 'public.multiplayer_pass_status()'),
    'the status keeps its ACL, owner, security definer, search_path, volatility and return type');

  select array_agg(after.signature order by after.signature) into v_new
  from db_verify_pass_levels.functions() after
  where not exists (select 1 from db_verify_pass_levels.functions_before before where before.signature = after.signature);
  perform pg_temp.assert_true(
    v_new = array['public.multiplayer_pass_progress_level(bigint)', 'public.multiplayer_pass_progress_level_miles(integer)'],
    format('0265 adds the two functions of the levels and nothing else (new: %s)', v_new));
  perform pg_temp.assert_true(
    not exists (
      select 1 from unnest(v_new) signature cross join unnest(array['anon', 'authenticated', 'public']) role_name
      where has_function_privilege(role_name, signature, 'execute'))
      and has_function_privilege('authenticated', 'public.multiplayer_pass_status()', 'execute')
      and not has_function_privilege('anon', 'public.multiplayer_pass_status()', 'execute'),
    'the functions of the levels are the server''s, and the status stays open to a signed-in player only');

  perform pg_temp.assert_true(
    not exists (
      (select item from db_verify_pass_levels.relations_before except select item from db_verify_pass_levels.relations())
      union all
      (select item from db_verify_pass_levels.relations() except select item from db_verify_pass_levels.relations_before)),
    'no table, column, view or trigger of public moved');
end;
$$;

-- 2 and 3. Accounts of the current season with the miles they already have.
create temporary table level_cases (n integer, rooms integer, small integer, miles integer, name text) on commit drop;
-- A valid room gives 10 miles; the first of the day 10 more, the first of the competition 40 and
-- the week goal 50 (all the rooms of a case end now, in one competition, in one style). A room with
-- 2 or 3 humans gives 3 miles and no point. So `rooms` valid rooms and `small` small rooms make
-- 10 * rooms + 100 + 3 * small miles.
insert into level_cases values
  (1, 0, 0, 0, 'Levels 01'),
  (2, 109, 3, 1199, 'Levels 02'),
  (3, 110, 0, 1200, 'Levels 03'),
  (4, 108, 7, 1201, 'Levels 04'),
  (5, 229, 3, 2399, 'Levels 05'),
  (6, 230, 0, 2400, 'Levels 06'),
  (7, 228, 7, 2401, 'Levels 07'),
  (8, 429, 3, 4399, 'Levels 08'),
  (9, 430, 0, 4400, 'Levels 09'),
  (10, 729, 3, 7399, 'Levels 10'),
  (11, 730, 0, 7400, 'Levels 11'),
  (12, 728, 7, 7401, 'Levels 12'),
  (13, 890, 0, 9000, 'Levels 13'),
  -- A tie on points: the same valid rooms, so the same points, the same level 30 and the same ×1.10;
  -- the small rooms put 14 at level 39 and 15 at level 40. The name decides, and the account with
  -- the higher level above 30 has the later name.
  (14, 229, 0, 2390, 'Levels 14 A'),
  (15, 229, 7, 2411, 'Levels 14 B'),
  -- Miles of the previous season only: none in this one.
  (16, 0, 0, 0, 'Levels 16');

create temporary table level_users on commit drop as
select ('00000000-0000-4000-8000-0000002650' || lpad(n::text, 2, '0'))::uuid as id, n from level_cases;
insert into auth.users (id, email) select id, 'pass-levels-' || n || '@test.local' from level_users;
insert into public.profiles (id, display_name)
select level_users.id, level_cases.name from level_users join level_cases using (n)
on conflict (id) do update set display_name = excluded.display_name;

create function pg_temp.level_user(p_n integer) returns uuid language sql as $$
  select id from level_users where n = p_n
$$;

do $$
declare
  v_start timestamptz;
  v_end timestamptz;
  v_key text;
  v_case record;
  v_new_definition text;
  v_old jsonb;
  v_new jsonb;
  v_old_answers jsonb := '{}'::jsonb;
  v_new_answers jsonb := '{}'::jsonb;
  v_progress_keys text[] := array['progress_level', 'progress_level_miles', 'progress_next_level_miles'];
  v_ranking_before jsonb;
  v_ranking_after jsonb;
  v_frames_before jsonb;
  v_frames_after jsonb;
  v_expected jsonb := '{
    "1":  [0, 0, 0, 20, 1, 0, 0, 20],
    "2":  [1199, 29, 1140, 1200, 1.05, 29, 1140, 1200],
    "3":  [1200, 30, 1200, null, 1.10, 30, 1200, 1320],
    "4":  [1201, 30, 1200, null, 1.10, 30, 1200, 1320],
    "5":  [2399, 30, 1200, null, 1.10, 39, 2280, 2400],
    "6":  [2400, 30, 1200, null, 1.10, 40, 2400, 2600],
    "7":  [2401, 30, 1200, null, 1.10, 40, 2400, 2600],
    "8":  [4399, 30, 1200, null, 1.10, 49, 4200, 4400],
    "9":  [4400, 30, 1200, null, 1.10, 50, 4400, 4700],
    "10": [7399, 30, 1200, null, 1.10, 59, 7100, 7400],
    "11": [7400, 30, 1200, null, 1.10, 60, 7400, null],
    "12": [7401, 30, 1200, null, 1.10, 60, 7400, null],
    "13": [9000, 30, 1200, null, 1.10, 60, 7400, null],
    "14": [2390, 30, 1200, null, 1.10, 39, 2280, 2400],
    "15": [2411, 30, 1200, null, 1.10, 40, 2400, 2600],
    "16": [0, 0, 0, 20, 1, 0, 0, 20]
  }'::jsonb;
begin
  select season_start, season_end, season_key into v_start, v_end, v_key from public.multiplayer_current_season_window();
  perform pg_temp.assert_true(public.multiplayer_pass_starts_at() <= v_start, 'the current season counts miles');

  -- The rooms ended now, before anything is read: nothing is added between the two reads.
  for v_case in select * from level_cases loop
    insert into public.multiplayer_results (
      room_id, room_code, competition, user_id, display_name, final_rank, engine_version, server_verified,
      human_count, stars, encyclopedia, season_started_at, created_at, wins, draws, losses, gf, ga, camp_pts, camp_max_pts
    )
    select gen_random_uuid(), 'DBPASSLEVELS', 'brasileirao', pg_temp.level_user(v_case.n), v_case.name, 2, 8, true,
      case when room <= v_case.rooms then 4 else 3 end, false, false, now(), now(), 5, 2, 1, 20, 7, 17, 24
    from generate_series(1, v_case.rooms + v_case.small) room;
  end loop;
  -- 16: many rooms, all in the previous season.
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank, engine_version, server_verified,
    human_count, stars, encyclopedia, season_started_at, created_at, wins, draws, losses, gf, ga, camp_pts, camp_max_pts
  )
  select gen_random_uuid(), 'DBPASSLEVELS', 'brasileirao', pg_temp.level_user(16), 'Levels 16', 2, 8, true,
    4, false, false, v_start - interval '2 days', v_start - interval '2 days', 5, 2, 1, 20, 7, 17, 24
  from generate_series(1, 300);

  select to_jsonb(array_agg(to_jsonb(ranking) order by ranking.rank)) into v_ranking_before
  from public.multiplayer_season_ranking_rows_for_window(v_start, v_end, v_key) ranking
  where ranking.user_id in (select id from level_users);
  select coalesce(jsonb_agg(jsonb_build_object('user', a.user_id, 'medal', a.medal_key, 'season', a.season_key, 'id', a.id) order by a.user_id, a.medal_key), '[]')
  into v_frames_before
  from public.multiplayer_medal_awards a where a.user_id in (select id from level_users);

  -- The old server: the status of 0225, kept before the migration.
  select definition into v_new_definition from db_verify_pass_levels.functions() where signature = 'public.multiplayer_pass_status()';
  execute (select definition from db_verify_pass_levels.functions_before where signature = 'public.multiplayer_pass_status()');
  for v_case in select * from level_cases loop
    perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', pg_temp.level_user(v_case.n))::text, true);
    v_old_answers := v_old_answers || jsonb_build_object(v_case.n::text, public.multiplayer_pass_status());
  end loop;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  v_old_answers := v_old_answers || jsonb_build_object('anon', public.multiplayer_pass_status());

  -- The new server, over the same results.
  execute v_new_definition;
  for v_case in select * from level_cases loop
    perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', pg_temp.level_user(v_case.n))::text, true);
    v_new_answers := v_new_answers || jsonb_build_object(v_case.n::text, public.multiplayer_pass_status());
  end loop;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  v_new_answers := v_new_answers || jsonb_build_object('anon', public.multiplayer_pass_status());

  for v_case in select * from level_cases loop
    v_old := v_old_answers -> v_case.n::text;
    v_new := v_new_answers -> v_case.n::text;
    perform pg_temp.assert_true(
      (v_new - v_progress_keys) || jsonb_build_object('rules', (v_new -> 'rules') - 'progress_max_level' - 'progress_marks') = v_old,
      format('case %s: the new status keeps every key of the old one with the same value', v_case.n));
    perform pg_temp.assert_true(
      jsonb_build_array(
        (v_new ->> 'miles')::integer, (v_new ->> 'level')::integer, (v_new ->> 'level_miles')::integer,
        v_new -> 'next_level_miles', (v_new ->> 'bonus')::numeric,
        (v_new ->> 'progress_level')::integer, (v_new ->> 'progress_level_miles')::integer, v_new -> 'progress_next_level_miles')
        = v_expected -> v_case.n::text,
      format('case %s: miles, level of the season, its miles, bonus and the level of the Passport (got %s)', v_case.n,
        jsonb_build_array(v_new -> 'miles', v_new -> 'level', v_new -> 'level_miles', v_new -> 'next_level_miles', v_new -> 'bonus',
          v_new -> 'progress_level', v_new -> 'progress_level_miles', v_new -> 'progress_next_level_miles')));
    perform pg_temp.assert_true(
      (v_new ->> 'progress_level')::integer = public.multiplayer_pass_progress_level((v_new ->> 'miles')::bigint)
        and (v_new ->> 'level')::integer = least(30, (v_new ->> 'progress_level')::integer),
      format('case %s: up to 30 the two levels are one, and the level of the season stops at 30', v_case.n));
  end loop;
  perform pg_temp.assert_true(
    (v_new_answers -> '13' -> 'rules' -> 'progress_max_level') = '60'::jsonb
      and v_new_answers -> '13' -> 'rules' -> 'progress_marks'
        = '[{"level": 40, "miles": 2400}, {"level": 50, "miles": 4400}, {"level": 60, "miles": 7400}]'::jsonb
      and (v_new_answers -> '13' -> 'rules' ->> 'max_level')::integer = 30
      and v_new_answers -> '13' -> 'rules' -> 'marks' = v_old_answers -> '13' -> 'rules' -> 'marks',
    'the rule gives the last level and the marks above 30, and keeps the marks of the bonus');
  perform pg_temp.assert_true(
    (v_new_answers -> 'anon' ->> 'progress_level')::integer = 0 and (v_new_answers -> 'anon' ->> 'miles')::integer = 0,
    'with nobody signed in the status reads no player');

  -- The season reads: level 30, the ×1.10 and the seal of a complete season for every account at
  -- 1,200 miles or more, nothing above 30, and the tie on points broken by the name.
  select to_jsonb(array_agg(to_jsonb(ranking) order by ranking.rank)) into v_ranking_after
  from public.multiplayer_season_ranking_rows_for_window(v_start, v_end, v_key) ranking
  where ranking.user_id in (select id from level_users);
  perform pg_temp.assert_true(v_ranking_after = v_ranking_before, 'reading the status changes no row of the season ranking');
  perform pg_temp.assert_true(
    (select bool_and(ranking.passport_level = public.multiplayer_pass_level(level_cases.miles)
        and ranking.passport_level <= 30
        and ranking.passport_complete = (level_cases.miles >= 1200)
        and ranking.passport_miles = level_cases.miles)
      from public.multiplayer_season_ranking_rows_for_window(v_start, v_end, v_key) ranking
      join level_users on level_users.id = ranking.user_id
      join level_cases using (n)),
    'the season ranking keeps the level of the season, up to 30, and the miles');
  perform pg_temp.assert_true(
    (select array_agg(ranking.user_id order by ranking.rank)
      from public.multiplayer_season_ranking_rows_for_window(v_start, v_end, v_key) ranking
      where ranking.user_id in (pg_temp.level_user(14), pg_temp.level_user(15)))
      = array[pg_temp.level_user(14), pg_temp.level_user(15)]
      and (select count(distinct (ranking.total_points, ranking.passport_level, ranking.passport_complete, ranking.families_played, ranking.titles, ranking.rooms_played))
        from public.multiplayer_season_ranking_rows_for_window(v_start, v_end, v_key) ranking
        where ranking.user_id in (pg_temp.level_user(14), pg_temp.level_user(15))) = 1,
    'a tie on points between level 39 and level 40 of the Passport keeps the same total and bonus and is broken by the name');

  -- The Passport frames: bronze, silver and gold once each from 1,200 miles, whatever the miles above.
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', pg_temp.level_user(13))::text, true);
  perform public.multiplayer_achievements(null);
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', pg_temp.level_user(3))::text, true);
  perform public.multiplayer_achievements(null);
  select coalesce(jsonb_agg(jsonb_build_object('user', a.user_id, 'medal', a.medal_key, 'season', a.season_key, 'id', a.id) order by a.user_id, a.medal_key), '[]')
  into v_frames_after
  from public.multiplayer_medal_awards a where a.user_id in (select id from level_users);
  perform pg_temp.assert_true(v_frames_after = v_frames_before, 'reading the status and the achievements grants nothing new');
  perform pg_temp.assert_true(
    (select bool_and(frames.keys = case
        when level_cases.miles >= 1200 then array['bronze', 'gold', 'silver']
        when level_cases.miles >= 600 then array['bronze', 'silver']
        when level_cases.miles >= 200 then array['bronze']
        else '{}'::text[] end)
      from level_cases
      join level_users using (n)
      cross join lateral (
        select coalesce(array_agg(substring(a.medal_key from '_([a-z]+)$') order by a.medal_key), '{}') as keys
        from public.multiplayer_medal_awards a
        where a.user_id = level_users.id and a.season_key ~ '^pass-season-'
      ) frames
      where level_cases.n <> 16),
    'from 1,200 miles the Passport frames are the three of the season, once each');
end;
$$;

rollback;

drop schema db_verify_pass_levels cascade;
