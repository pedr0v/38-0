\set ON_ERROR_STOP on
begin;

create function pg_temp.assert_silver(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'seasonal milestone silver: %', label; end if;
end $$;

create function pg_temp.silver_user(n integer) returns uuid language sql immutable as $$
  select ('a0263000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.silver_room(n integer) returns uuid language sql immutable as $$
  select ('a0263aaa-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.silver_result(p_player integer, p_room integer, p_competition text,
  p_goals integer, p_wins integer, p_title boolean, p_scorer boolean) returns void language sql as $$
  insert into public.multiplayer_results (user_id, room_id, room_code, display_name, competition,
    season_started_at, created_at, gf, wins, final_rank, top_scorer, human_count, engine_version, server_verified)
  values (pg_temp.silver_user(p_player), pg_temp.silver_room(p_room), 'DBSILVER', 'DB silver ' || p_player, p_competition,
    '2026-12-02 03:00Z', '2026-12-02 04:00Z', p_goals, p_wins, case when p_title then 1 else 2 end,
    p_scorer, 4, 2, true)
  on conflict (room_id, user_id) do nothing
$$;

insert into auth.users (id, email)
select pg_temp.silver_user(n), 'db-silver-' || n || '@test.local' from generate_series(1, 3) n;

-- Earn real awards using the installed pre-change rules, not hand-inserted award rows.
select pg_temp.silver_result(1, 1, 'worldcup', 750, 0, false, false);
select pg_temp.silver_result(2, 2, 'worldcup', 5276, 0, false, false);
do $$
declare
  v_user uuid := pg_temp.silver_user(1);
  v_award uuid;
  v_equipped jsonb;
begin
  select id into strict v_award from public.multiplayer_medal_awards
  where user_id = v_user and medal_key = 'milestone_goals_silver';
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_equipped := public.multiplayer_equip_achievement_frame(v_award);
  reset role;
  perform pg_temp.assert_silver(v_equipped->>'equipped_frame_key' = 'milestone_goals_silver', 'old Silver equipped');
end $$;
create temp table silver_old_awards as
  select ctid as row_location, * from public.multiplayer_medal_awards
  where user_id in (pg_temp.silver_user(1), pg_temp.silver_user(2));
create temp table silver_old_loadout as
  select ctid as row_location, * from public.multiplayer_medal_loadouts where user_id = pg_temp.silver_user(1);

-- @migration 0263_seasonal_milestone_silver.sql

-- Start near each boundary. Eligible result inserts (not direct calls to the
-- grant helper) exercise the thresholds and competition deduplication path.
insert into public.multiplayer_season_milestones
  (user_id, season_number, goals, wins, titles, rooms, scorers, won_competitions)
values (pg_temp.silver_user(3), 7, 898, 238, 3, 33, 3, array['worldcup', 'euro']);
select pg_temp.silver_result(3, 3, 'libertadores', 1, 1, true, true);
select pg_temp.assert_silver((select array_agg(medal_key order by medal_key) = array[
    'milestone_competitions_bronze', 'milestone_goals_bronze', 'milestone_rooms_bronze',
    'milestone_scorers_bronze', 'milestone_titles_bronze', 'milestone_wins_bronze']
  from public.multiplayer_medal_awards where user_id = pg_temp.silver_user(3) and season_key = 'season-milestones'),
  'one below every new Silver target only earns Bronze');
select pg_temp.silver_result(3, 4, 'champions', 1, 1, true, true);
select pg_temp.assert_silver((select array_agg(medal_key order by medal_key) = array[
    'milestone_competitions_silver', 'milestone_goals_silver', 'milestone_rooms_silver',
    'milestone_scorers_silver', 'milestone_titles_silver', 'milestone_wins_silver']
    and bool_and(source_room_id = pg_temp.silver_room(4) and source_season_number = 7)
  from public.multiplayer_medal_awards where user_id = pg_temp.silver_user(3) and medal_key like '%\_silver'),
  'exactly at each target earns Silver in the crossing room');

create temp table silver_progress as select ctid as row_location, * from public.multiplayer_season_milestones;
create temp table silver_awards as select ctid as row_location, * from public.multiplayer_medal_awards;

-- @migration 0263_seasonal_milestone_silver.sql

select pg_temp.silver_result(3, 4, 'champions', 1, 1, true, true);
select pg_temp.assert_silver((select goals = 900 and wins = 240 and titles = 5 and rooms = 35 and scorers = 5
    and cardinality(won_competitions) = 4
  from public.multiplayer_season_milestones where user_id = pg_temp.silver_user(3) and season_number = 7),
  'result replay did not increment any counter');
select pg_temp.assert_silver(
  not exists (select * from silver_progress except select ctid, * from public.multiplayer_season_milestones)
  and (select count(*) from silver_progress) = (select count(*) from public.multiplayer_season_milestones)
  and not exists (select * from silver_awards except select ctid, * from public.multiplayer_medal_awards)
  and (select count(*) from silver_awards) = (select count(*) from public.multiplayer_medal_awards),
  'migration and duplicate result replay leave progress and awards untouched');

-- Keep processing T7 under the new rule while staying below 900 goals.
select pg_temp.silver_result(1, 5, 'worldcup', 1, 0, false, false);
select pg_temp.assert_silver(
  not exists (select * from silver_old_awards except select ctid, * from public.multiplayer_medal_awards)
  and (select count(*) from silver_old_awards) = (select count(*) from public.multiplayer_medal_awards
    where user_id in (pg_temp.silver_user(1), pg_temp.silver_user(2)))
  and not exists (select * from silver_old_loadout except select ctid, * from public.multiplayer_medal_loadouts),
  'pre-change T7 Silver and Gold, their IDs and origin, and the Silver loadout stay untouched');

do $$
declare
  v_user uuid := pg_temp.silver_user(1);
  v_award uuid := (select id from silver_old_awards where user_id = v_user and medal_key = 'milestone_goals_silver');
  v_room uuid := pg_temp.silver_room(1);
  v_achievements jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_achievements := public.multiplayer_achievements(v_room);
  reset role;
  perform pg_temp.assert_silver(v_achievements->'targets' = '{"goals":[200,900,5276],"wins":[50,240,1305],
    "titles":[1,5,19],"rooms":[5,35,182],"scorers":[1,5,24],"competitions":[1,4,8]}',
    'the client sees fixed new Silver targets and unchanged Bronze and Gold');
  perform pg_temp.assert_silver(v_achievements->>'equipped_frame_key' = 'milestone_goals_silver'
    and v_achievements->'awards' @> jsonb_build_array(jsonb_build_object('id', v_award, 'equipped', true,
      'medal_key', 'milestone_goals_silver', 'source_season_number', 7)),
    'the original T7 Silver is still equipped and recognized by the RPC');
end $$;

rollback;
