\set ON_ERROR_STOP on
begin;

create function pg_temp.assert_true(p_ok boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_ok is distinct from true then
    raise exception 'live achievement frames: %', p_message;
  end if;
end;
$$;

select pg_temp.assert_true(to_regprocedure('public.multiplayer_achievements(uuid)') is not null,
  'authenticated achievement read is installed');

create function pg_temp.achievement_user(n integer) returns uuid language sql immutable as $$
  select ('a0257000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.achievement_room(n integer) returns uuid language sql immutable as $$
  select ('a0257aaa-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.achievement_target(p_metric text, p_tier integer default 1)
returns integer language sql stable as $$
  select t.thresholds[p_tier] from public._multiplayer_milestone_targets() t where t.metric = p_metric
$$;
create function pg_temp.achievement_result(
  p_player integer, p_room integer, p_comp text, p_at timestamptz,
  p_gf integer default null, p_wins integer default null, p_rank integer default 2,
  p_scorer boolean default false, p_humans integer default 4, p_engine integer default 2,
  p_verified boolean default true, p_end timestamptz default null
) returns void language sql as $$
  insert into public.multiplayer_results (user_id, room_id, room_code, display_name, competition,
    season_started_at, created_at, gf, wins, final_rank, top_scorer, human_count, engine_version, server_verified)
  values (pg_temp.achievement_user(p_player), pg_temp.achievement_room(p_room), 'DBACHIEVEMENTS',
    'DB achievement ' || p_player, p_comp, p_at, coalesce(p_end, p_at + interval '30 minutes'),
    p_gf, p_wins, p_rank, p_scorer, p_humans, p_engine, p_verified)
  on conflict (room_id, user_id) do nothing
$$;

insert into auth.users (id, email)
select pg_temp.achievement_user(n), 'db-achievement-' || n || '@test.local' from generate_series(1, 11) n;

-- 800 + 200 is not 1000 when the parts belong to different seasons.
-- Scale the split to the configured bronze goal target so calibration is independent.
select pg_temp.achievement_result(8, 81, 'euro', '2026-12-20 12:00Z', pg_temp.achievement_target('goals') * 4 / 5);
select pg_temp.achievement_result(8, 82, 'euro', null, pg_temp.achievement_target('goals') -
  pg_temp.achievement_target('goals') * 4 / 5, p_end := '2026-12-21 03:00Z');
select pg_temp.assert_true(not exists (select 1 from public.multiplayer_medal_awards
  where user_id = pg_temp.achievement_user(8) and medal_key = 'milestone_goals_bronze'),
  'T7 and T8 partial progress must not combine into a goal award');

-- Freeze the two public entrypoints' clocks, not the ranking calendar. Calls still
-- use the real RPC bodies, grants and auth roles. All changes roll back.
do $$
declare
  v_rpc regprocedure;
  v_definition text;
begin
  foreach v_rpc in array array['public.multiplayer_achievements(uuid)'::regprocedure,
    'public.backfill_multiplayer_season_milestones(uuid,integer)'::regprocedure]
  loop
    v_definition := pg_get_functiondef(v_rpc);
    perform pg_temp.assert_true(strpos(v_definition, 'now()') > 0, 'can freeze the achievement clock');
    execute replace(v_definition, 'now()', 'pg_catalog.current_setting(''db_verify.achievement_now'')::timestamptz');
  end loop;
end;
$$;

create function pg_temp.read_achievements(p_player integer, p_room integer default null)
returns jsonb language plpgsql as $$
declare
  v_payload jsonb;
  v_room uuid := pg_temp.achievement_room(p_room);
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', pg_temp.achievement_user(p_player), 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_payload := public.multiplayer_achievements(v_room);
  reset role;
  return v_payload;
end;
$$;

-- Only the new trigger is disabled to represent rows already present at rollout.
-- Player 1 is just short of two T7 milestones and has 199 miles.
-- Player 2 has already earned a T7 goal tier and a T7 Passport tier.
alter table public.multiplayer_results disable trigger multiplayer_result_achievement_frames;
select pg_temp.achievement_result(1, 1, 'worldcup', '2026-12-20 22:00Z', pg_temp.achievement_target('goals') - 1, pg_temp.achievement_target('wins') - 1, 1, true);
select pg_temp.achievement_result(1, 2, 'brasileirao', '2026-12-20 22:00Z');
-- Two large rooms on one day: 160 miles. Three more on the same day: 190.
select pg_temp.achievement_result(1, n, 'worldcup', '2026-12-20 22:00Z', p_rank := 1, p_scorer := true)
from generate_series(3, 5) n;
-- Three small rooms take that to 199 without contributing to career counters.
select pg_temp.achievement_result(1, n, 'worldcup', '2026-12-20 22:00Z', 10000, 10000, 1, true, 2)
from generate_series(6, 8) n;
select pg_temp.achievement_result(2, 10, 'worldcup', '2026-12-01 12:00Z', pg_temp.achievement_target('goals'), 1);
select pg_temp.achievement_result(2, 11, 'brasileirao', '2026-12-01 12:00Z');
select pg_temp.achievement_result(2, 12, 'english', '2026-12-01 12:00Z');
select pg_temp.achievement_result(3, 13, 'euro', '2026-11-30 02:59:59.999999Z', pg_temp.achievement_target('goals'),
  p_end := '2026-11-30 04:00Z');
-- At the T7 read, only the three T7-origin rooms count (including the exact opening).
select pg_temp.achievement_result(4, 29, 'euro', '2026-11-30 02:59:59.999999Z', pg_temp.achievement_target('goals') * 100);
select pg_temp.achievement_result(4, 31, 'worldcup', null, pg_temp.achievement_target('goals'), p_end := '2026-11-30 03:00Z');
select pg_temp.achievement_result(4, 32, 'brasileirao', '2026-12-01 12:00Z');
select pg_temp.achievement_result(4, 33, 'english', '2026-12-02 12:00Z');
select pg_temp.achievement_result(10, 1009, 'euro', '2026-11-30 02:59:59.999999Z', pg_temp.achievement_target('goals') * 100);
select pg_temp.achievement_result(10, 1010, 'euro', '2026-12-20 12:00Z', pg_temp.achievement_target('goals'),
  p_end := '2026-12-21 04:00Z');
select pg_temp.achievement_result(10, 1011, 'euro', '2026-12-21 03:00Z', pg_temp.achievement_target('goals') * 100);
-- Untouched T7 and T8 history must not be bootstrapped by the T8 read.
select pg_temp.achievement_result(11, 1110, 'euro', '2026-12-20 12:00Z', pg_temp.achievement_target('goals'));
select pg_temp.achievement_result(11, 1111, 'euro', '2026-12-21 03:00Z', pg_temp.achievement_target('goals'));
alter table public.multiplayer_results enable trigger multiplayer_result_achievement_frames;

-- Invalid or pre-launch inputs do not create a counter row or unlock milestones.
select pg_temp.achievement_result(3, 16, 'euro', '2026-11-30 02:59:59.999999Z', pg_temp.achievement_target('goals'),
  p_end := '2026-11-30 05:00Z');
select pg_temp.achievement_result(5, 51, 'euro', '2026-12-01 12:00Z', 10000, 5000, 1, true, 4, 1);
select pg_temp.achievement_result(5, 52, 'euro', '2026-12-01 12:00Z', 10000, 5000, 1, true, 4, 2, false);
select pg_temp.achievement_result(5, 53, 'euro', '2026-12-01 12:00Z', 10000, 5000, 1, true, 1, 2);
select pg_temp.assert_true(not exists (select 1 from public.multiplayer_season_milestones
    where user_id in (pg_temp.achievement_user(3), pg_temp.achievement_user(5)))
  and not exists (select 1 from public.multiplayer_medal_awards
    where user_id in (pg_temp.achievement_user(3), pg_temp.achievement_user(5))),
  'invalid and T6 results cannot start milestones or grant awards');

-- At exactly 199 miles a two-human room crosses bronze (but no milestone).
-- It finishes in T8: Passport still uses T7, the season in which the room started.
select pg_temp.assert_true((select miles = 199 from public.multiplayer_pass_rows_for_users(
  '2026-11-30 03:00Z', '2026-12-21 03:00Z', array[pg_temp.achievement_user(1)])), 'Passport boundary fixture is exact');
select pg_temp.achievement_result(1, 9, 'worldcup', '2026-12-21 02:59Z', 10000, 5000, 1, true, 2,
  p_end := '2026-12-21 03:30Z');
select pg_temp.assert_true((select count(*) = 1 and bool_and(medal_key = 'pass_s7_bronze' and season_key = 'pass-season-7')
  from public.multiplayer_medal_awards where user_id = pg_temp.achievement_user(1) and source_room_id = pg_temp.achievement_room(9)),
  'a small room finishing across the season boundary unlocks T7 Passport bronze only');

-- Keep the current-season read fixed in T8 while a late T7 result settles.
select set_config('db_verify.achievement_now', '2026-12-21 05:00Z', true);
create temp table before_late as select pg_temp.read_achievements(1) as payload;
select pg_temp.achievement_result(1, 14, 'weekend', '2026-12-21 02:59Z', 1, 1, 1, true, p_end := '2026-12-21 04:00Z');
select pg_temp.achievement_result(1, 14, 'weekend', '2026-12-21 02:59Z', 9999, 4999, 1, true, p_end := '2026-12-21 04:00Z');
select pg_temp.assert_true((select (payload->>'season_number')::integer = 8
  and (payload->'counts') = pg_temp.read_achievements(1)->'counts' from before_late),
  'a late T7 result does not move T8 counts');
select pg_temp.assert_true((select goals = pg_temp.achievement_target('goals') and wins = pg_temp.achievement_target('wins')
    and titles = 5 and rooms = 6 and scorers = 5 and cardinality(won_competitions) = 2
  from public.multiplayer_season_milestones where user_id = pg_temp.achievement_user(1) and season_number = 7),
  'first touch merges T7 history once, skips small rooms, counts distinct victories and ignores duplicate inserts');
select pg_temp.achievement_result(2, 15, 'brasileirao', '2026-12-02 12:00Z');
select pg_temp.assert_true((select count(*) = 2 and bool_and(source_room_id is null)
  from public.multiplayer_medal_awards where user_id = pg_temp.achievement_user(2)),
  'pre-existing T7 milestone and Passport thresholds have no source room on first live touch');

-- Crossing the same goal target in T8 advances T8 progress but never awards it again.
create temp table goal_before on commit drop as select * from public.multiplayer_medal_awards
where user_id = pg_temp.achievement_user(1) and medal_key = 'milestone_goals_bronze';
select pg_temp.achievement_result(1, 17, 'worldcup', '2026-12-21 03:00Z', pg_temp.achievement_target('goals'));
select pg_temp.assert_true((select count(*) = 1 and bool_and(season_key = 'season-milestones' and source_season_number = 7
    and source_room_id = pg_temp.achievement_room(14))
  from public.multiplayer_medal_awards where user_id = pg_temp.achievement_user(1) and medal_key = 'milestone_goals_bronze')
  and not exists (table goal_before except select * from public.multiplayer_medal_awards),
  'T7 and T8 both cross bronze; one permanent award keeps the original room, season, ID and timestamp');
select pg_temp.assert_true(pg_temp.read_achievements(1, 17)->'awards' = '[]', 'a repeat crossing does not post another room notice');

-- Room notices are private and retain their earned season even when it isn't current.
do $$
declare
  v_caller uuid := pg_temp.achievement_user(3);
  v_owner uuid := pg_temp.achievement_user(1);
  v_award uuid := (select id from goal_before);
  v_payload jsonb;
  v_foreign boolean;
  v_equipped boolean;
begin
  v_payload := pg_temp.read_achievements(3, 14);
  set local role authenticated;
  v_foreign := public.multiplayer_equip_medal(v_award);
  reset role;
  perform pg_temp.assert_true(v_payload->'awards' = '[]' and not v_foreign
    and v_payload->'result_recorded' = 'false',
    'another account sees no notice, no result of its own in the room, and cannot equip the award');

  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_equipped := public.multiplayer_equip_medal(v_award);
  reset role;
  v_payload := pg_temp.read_achievements(1, 14);
  perform pg_temp.assert_true(v_equipped and v_payload@>'{"season_number":8,"result_recorded":true,"equipped_frame_key":"milestone_goals_bronze"}' and
    v_payload->'awards' @> '[{"medal_key":"milestone_goals_bronze","equipped":true,"source_season_number":7},
      {"medal_key":"milestone_wins_bronze","source_season_number":7}]',
    'an old award still equips and the crossing room notices carry the T7 origin in T8');
  perform pg_temp.assert_true((select bool_and(a@>'{"season_key":"season-milestones","source_season_number":7}')
    from jsonb_array_elements(v_payload->'awards') a), 'only origin milestones for this room are returned');
  v_payload := pg_temp.read_achievements(1);
  perform pg_temp.assert_true(v_payload - array['season_number', 'equipped_frame_key', 'result_recorded', 'counts', 'targets', 'awards'] = '{}'
    and v_payload->'result_recorded' = 'null' and
    v_payload->'counts' = jsonb_build_object('goals', pg_temp.achievement_target('goals'),
      'wins', 0, 'titles', 0, 'rooms', 1, 'scorers', 0, 'competitions', 0) and
    v_payload->'awards' @> '[{"medal_key":"milestone_goals_bronze","equipped":true,"source_season_number":7}]',
    'the Passport payload has current counts only and still includes owned awards from prior seasons');
  v_payload := pg_temp.read_achievements(1, 9);
  perform pg_temp.assert_true(v_payload->'awards' @> '[{"medal_key":"pass_s7_bronze","source_season_number":null}]'
    and jsonb_array_length(v_payload->'awards') = 1, 'the Passport award remains room-readable without a live room row');
end;
$$;

-- Run all roster keys in one season. Insert in reverse order to exercise the
-- transition rows' ordering. Weekend must count as one distinct victory.
insert into public.multiplayer_results (user_id, room_id, room_code, display_name, competition,
    created_at, final_rank, human_count, engine_version, server_verified)
select pg_temp.achievement_user(6), pg_temp.achievement_room(100 + n::integer), 'DBACHIEVEMENTS', 'DB achievement 6', c,
  '2026-12-01 12:00Z'::timestamptz + n * interval '1 minute', 1, 4, 2, true
from unnest(array['weekend','worldcup','worldcup2026','brasileirao','brasileirao2026','brasileirao_knockout','copadobrasil',
  'english','champions','libertadores','euro','copaamerica','clubworldcup','sudamericana','bundesliga','seriea',
  'ligue1','ligamx','argentina','mls']) with ordinality as t(c,n)
order by n desc;
select pg_temp.assert_true((select count(*) = 3 and bool_and(source_room_id = case medal_key
    when 'milestone_competitions_bronze' then pg_temp.achievement_room(100 + pg_temp.achievement_target('competitions', 1))
    when 'milestone_competitions_silver' then pg_temp.achievement_room(100 + pg_temp.achievement_target('competitions', 2))
    when 'milestone_competitions_gold' then pg_temp.achievement_room(100 + pg_temp.achievement_target('competitions', 3)) end)
  from public.multiplayer_medal_awards where user_id = pg_temp.achievement_user(6) and medal_key like 'milestone_competitions_%'),
  'competition tiers use the frozen roster including Weekend and the relevant crossing room for each tier');

-- In the same multi-room write, the 3rd, 11th and 20th live results cross the
-- Passport marks. Roll back the write and verify the progress and awards go with it.
savepoint atomic_achievement_results;
insert into public.multiplayer_results (user_id, room_id, room_code, display_name, competition,
    created_at, final_rank, human_count, engine_version, server_verified)
select pg_temp.achievement_user(7), pg_temp.achievement_room(200 + n::integer), 'DBACHIEVEMENTS', 'DB achievement 7', c,
  '2026-12-03 12:00Z'::timestamptz + n * interval '1 minute', 2, 4, 2, true
from unnest(array['worldcup','worldcup2026','brasileirao','brasileirao2026','brasileirao_knockout','copadobrasil',
  'english','champions','libertadores','euro','copaamerica','clubworldcup','sudamericana','bundesliga','seriea',
  'ligue1','ligamx','argentina','mls','weekend']) with ordinality as t(c,n)
order by n desc;
select pg_temp.assert_true((select count(*) = 3 and bool_and(source_room_id = case medal_key
    when 'pass_s7_bronze' then pg_temp.achievement_room(203)
    when 'pass_s7_silver' then pg_temp.achievement_room(211)
    when 'pass_s7_gold' then pg_temp.achievement_room(220) end)
  from public.multiplayer_medal_awards where user_id = pg_temp.achievement_user(7) and season_key = 'pass-season-7'),
  'all three live Passport marks preserve the rooms that crossed them in a single result statement');
rollback to savepoint atomic_achievement_results;
select pg_temp.assert_true(not exists (select 1 from public.multiplayer_season_milestones where user_id = pg_temp.achievement_user(7))
  and not exists (select 1 from public.multiplayer_medal_awards where user_id = pg_temp.achievement_user(7)),
  'rolling back result inserts rolls back both milestone counts and frames');

-- Closure catches up from the snapshot and leaves every earlier award column intact.
create temp table live_pass_before on commit drop as select * from public.multiplayer_medal_awards
where user_id = pg_temp.achievement_user(1) and medal_key = 'pass_s7_bronze';
delete from public.multiplayer_season_closures where season_number = 7 or season_key = '2026-11-30';
insert into public.multiplayer_season_closures (season_key, season_number, season_start, season_end, ranked_players)
values ('2026-11-30', 7, '2026-11-30 03:00Z', '2026-12-21 03:00Z', 1);
insert into public.multiplayer_season_ranking_snapshots (season_key, season_number, season_start, season_end,
  rank, user_id, display_name, is_member, total_points, titles, rooms_played, families_played, passport_complete, passport_level)
values ('2026-11-30', 7, '2026-11-30 03:00Z', '2026-12-21 03:00Z', 1, pg_temp.achievement_user(1),
  'DB achievement 1', false, 1, 1, 20, 20, true, 30);
select pg_temp.assert_true(public.grant_multiplayer_pass_season_medals(7) = 2, 'closure fills all missing attained tiers');
select pg_temp.assert_true(public.grant_multiplayer_pass_season_medals(7) = 0 and not exists (
  table live_pass_before except select a.* from public.multiplayer_medal_awards a),
  'closing is idempotent and preserves the live award identity, timestamp and origin');
select pg_temp.assert_true((select count(*) = 2 and bool_and(source_room_id is null) from public.multiplayer_medal_awards
  where user_id = pg_temp.achievement_user(1) and medal_key in ('pass_s7_silver', 'pass_s7_gold')),
  'closure awards never appear in room notices');

-- No retroactive reads outside T7. During T7 only the unscoped Passport call
-- bootstraps milestones; polling a room must not grant or even scan history.
do $$
declare v_payload jsonb;
begin
  perform set_config('db_verify.achievement_now', '2026-11-30 02:59:59.999999Z', true);
  v_payload := pg_temp.read_achievements(3);
  perform pg_temp.assert_true(v_payload@>'{"season_number":6,"counts":{"rooms":0}}' and v_payload->'awards' = '[]'
    and not exists (select 1 from public.multiplayer_season_milestones where user_id = pg_temp.achievement_user(3)),
    'T6 read stays inactive');

  perform set_config('db_verify.achievement_now', '2026-12-21 03:00Z', true);
  v_payload := pg_temp.read_achievements(11);
  perform pg_temp.assert_true(v_payload@>'{"season_number":8,"counts":{"rooms":0}}'
    and not exists (select 1 from public.multiplayer_season_milestones where user_id = pg_temp.achievement_user(11)),
    'T8 read never retroactively initializes T7 or T8 milestone progress');

  perform set_config('db_verify.achievement_now', '2026-12-03 12:00Z', true);
  v_payload := pg_temp.read_achievements(4, 31);
  perform pg_temp.assert_true(v_payload->'awards' = '[]' and v_payload#>>'{counts,rooms}' = '0'
    and not exists (select 1 from public.multiplayer_season_milestones where user_id = pg_temp.achievement_user(4))
    and not exists (select 1 from public.multiplayer_medal_awards where user_id = pg_temp.achievement_user(4)),
    'room read in T7 never computes historical progress, writes counters or grants either award kind');
  v_payload := pg_temp.read_achievements(4);
  perform pg_temp.assert_true(v_payload@>'{"season_number":7,"counts":{"rooms":3}}'
    and (v_payload#>>'{counts,goals}')::integer = pg_temp.achievement_target('goals')
    and jsonb_array_length(v_payload->'awards') = 2 and v_payload->'awards' @>
      '[{"medal_key":"milestone_goals_bronze","source_season_number":7},{"medal_key":"pass_s7_bronze"}]',
    'the Passport visit bootstraps only T7 from the exact opening without changing Passport awards');
end;
$$;

-- T7 backfill advances by UUID in bounded pages, never recounts a previously
-- initialized row, and exits before the roster scan outside the rollout window.
do $$
declare
  v_page jsonb;
  v_replay jsonb;
  v_third jsonb;
  v_start uuid := pg_temp.achievement_user(9);
  v_expected uuid := pg_temp.achievement_user(10);
  v_done jsonb := '{"processed":0,"next_after":null,"done":true}';
  v_progress tid;
begin
  perform set_config('db_verify.achievement_now', '2026-11-30 02:59:59.999999Z', true);
  set local role service_role;
  v_page := public.backfill_multiplayer_season_milestones(v_start, 1);
  reset role;
  perform pg_temp.assert_true(v_page = v_done, 'backfill does no work before T7');
  perform set_config('db_verify.achievement_now', '2026-12-21 03:00Z', true);
  set local role service_role;
  v_page := public.backfill_multiplayer_season_milestones(v_start, 1);
  reset role;
  perform pg_temp.assert_true(v_page = v_done, 'backfill does no work after T7');

  perform set_config('db_verify.achievement_now', '2026-12-21 02:59:59.999999Z', true);
  set local role service_role;
  v_page := public.backfill_multiplayer_season_milestones(v_start, 0);
  reset role;
  select ctid into v_progress from public.multiplayer_season_milestones where user_id = v_expected and season_number = 7;
  set local role service_role;
  v_replay := public.backfill_multiplayer_season_milestones(v_start, 1);
  v_third := public.backfill_multiplayer_season_milestones('ffffffff-ffff-ffff-ffff-ffffffffffff', 1);
  reset role;
  perform pg_temp.assert_true(v_page = v_replay and v_page = jsonb_build_object('processed', 1, 'next_after', v_expected, 'done', false)
    and v_third = v_done, 'keyset pages clamp the limit, can be replayed, and stop on exhaustion');
  perform pg_temp.assert_true((select count(*) = 1 and bool_and(season_number = 7 and ctid = v_progress
      and goals = pg_temp.achievement_target('goals') and rooms = 1)
    from public.multiplayer_season_milestones where user_id = v_expected),
    'backfill only uses the T7 origin window and an already-initialized page is not rewritten');
  perform pg_temp.assert_true((select count(*) = 1 and bool_and(source_room_id is null and source_season_number = 7)
    from public.multiplayer_medal_awards where user_id = v_expected and medal_key = 'milestone_goals_bronze'),
    'T7 backfill grants once without a room notice');
  perform pg_temp.assert_true(not exists (select 1 from public.multiplayer_season_milestones where user_id = pg_temp.achievement_user(11)),
    'backfill does not touch accounts outside its page');
end;
$$;

-- The Passport's explicit choice replaces the frame other players see: for an active Patrono who
-- wears a Patrono frame and for a plain account whose club hid its frame. The legacy equip keeps
-- its 0116 meaning, and an ID that is not the caller's own achievement is refused.
create function pg_temp.equip_achievement(p_player integer, p_award uuid)
returns jsonb language plpgsql as $$
declare v_result jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', pg_temp.achievement_user(p_player), 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_result := public.multiplayer_equip_achievement_frame(p_award);
  reset role;
  return v_result;
end;
$$;
create function pg_temp.viewed_frame(p_viewer integer, p_player integer)
returns text language plpgsql as $$
declare
  v_profile jsonb;
  v_key text := (select p.user_key from public.profiles p where p.id = pg_temp.achievement_user(p_player));
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', pg_temp.achievement_user(p_viewer), 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_profile := case when p_viewer = p_player then public.club_profile() else public.club_profile(null, v_key) end;
  reset role;
  return v_profile->>'equipped_frame_key';
end;
$$;

do $$
declare
  v_patron uuid := pg_temp.achievement_user(2);
  v_plain uuid := pg_temp.achievement_user(4);
  v_goal uuid;
  v_pass uuid;
  v_plain_goal uuid;
  v_season_medal uuid;
  v_result jsonb;
  v_payload jsonb;
  v_legacy boolean;
  v_error text;
  v_case record;
  v_loadouts_before jsonb;
begin
  select id into strict v_goal from public.multiplayer_medal_awards where user_id = v_patron and medal_key = 'milestone_goals_bronze';
  select id into strict v_pass from public.multiplayer_medal_awards where user_id = v_patron and medal_key = 'pass_s7_bronze';
  select id into strict v_plain_goal from public.multiplayer_medal_awards where user_id = v_plain and medal_key = 'milestone_goals_bronze';
  insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank)
  values (v_patron, 'gold', 'db-achievement-season', 1) returning id into v_season_medal;

  update public.profiles set paid = true, paid_until = now() + interval '30 days', patron_until = now() + interval '30 days'
  where id = v_patron;
  insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key, patron_frame_key)
  values (v_patron, v_pass, 'patron', 'patron_aurora')
  on conflict (user_id) do update set award_id = excluded.award_id, frame_key = 'patron', patron_frame_key = 'patron_aurora';
  perform pg_temp.assert_true((select is_patron and equipped_frame_key = 'patron_aurora'
    from public.multiplayer_player_loadout(v_patron)), 'fixture: an active Patrono wears a Patrono frame');

  -- 0116 unchanged: the legacy equip only swaps the reserve award under the Patrono frame, and
  -- the Passport no longer calls that award "in use".
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_patron, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_legacy := public.multiplayer_equip_medal(v_goal);
  reset role;
  v_payload := pg_temp.read_achievements(2);
  perform pg_temp.assert_true(v_legacy
    and (select frame_key = 'patron' and patron_frame_key = 'patron_aurora' and award_id = v_goal
      from public.multiplayer_medal_loadouts where user_id = v_patron)
    and v_payload->>'equipped_frame_key' = 'patron_aurora'
    and not (v_payload->'awards' @> '[{"equipped":true}]')
    and pg_temp.viewed_frame(2, 2) = 'patron_aurora',
    'the legacy equip keeps the active Patrono frame and the Passport reports the effective frame, not the reserve award');

  v_result := pg_temp.equip_achievement(2, v_goal);
  v_payload := pg_temp.read_achievements(2);
  perform pg_temp.assert_true(v_result = jsonb_build_object('award_id', v_goal, 'equipped_frame_key', 'milestone_goals_bronze')
    -- The row the room seat reads (multiplayer-room readEquippedFrames) and the boards' reader.
    and (select frame_key = 'medal' and award_id = v_goal and patron_frame_key is null
      from public.multiplayer_medal_loadouts where user_id = v_patron)
    and (select is_patron and equipped_frame_key = 'milestone_goals_bronze' from public.mp_api_player_loadout(v_patron))
    and pg_temp.viewed_frame(2, 2) = 'milestone_goals_bronze'
    and pg_temp.viewed_frame(3, 2) = 'milestone_goals_bronze'
    and v_payload->>'equipped_frame_key' = 'milestone_goals_bronze'
    and v_payload->'awards' @> jsonb_build_array(jsonb_build_object('id', v_goal, 'equipped', true))
    and (select count(*) = 1 from jsonb_array_elements(v_payload->'awards') a where a->'equipped' = 'true'),
    'the explicit choice replaces an active Patrono frame on the profile, the boards and the seat, and a new read shows it in use');
  v_result := pg_temp.equip_achievement(2, v_pass);
  perform pg_temp.assert_true(v_result->>'equipped_frame_key' = 'pass_s7_bronze'
    and pg_temp.read_achievements(2)->'awards' @> jsonb_build_array(
      jsonb_build_object('id', v_pass, 'equipped', true), jsonb_build_object('id', v_goal, 'equipped', false)),
    'a Passport miles frame is equipped the same way and the previous one leaves use');

  -- A plain account whose club chose "no frame": the explicit choice shows the frame again.
  update public.profiles set club_identity = club_identity || '{"hideFrame":true}' where id = v_plain;
  delete from public.multiplayer_medal_loadouts where user_id = v_plain;
  perform pg_temp.assert_true(not (select public.is_member(p) or public.is_patron(p) from public.profiles p where p.id = v_plain)
    and pg_temp.read_achievements(4)->>'equipped_frame_key' = 'none', 'fixture: a plain account without a frame');
  v_result := pg_temp.equip_achievement(4, v_plain_goal);
  perform pg_temp.assert_true(v_result->>'equipped_frame_key' = 'milestone_goals_bronze'
    and (select club_identity->>'hideFrame' = 'false' from public.profiles where id = v_plain)
    and (select frame_key = 'medal' and award_id = v_plain_goal from public.multiplayer_medal_loadouts where user_id = v_plain)
    and pg_temp.viewed_frame(4, 4) = 'milestone_goals_bronze'
    and pg_temp.viewed_frame(3, 4) = 'milestone_goals_bronze'
    and pg_temp.read_achievements(4)->'awards' @> jsonb_build_array(jsonb_build_object('id', v_plain_goal, 'equipped', true)),
    'a plain account equips an achievement frame that its profile and seat show');

  -- Another account's award, one's own non-achievement medal and an unknown ID are refused by
  -- the server and leave every loadout as it was.
  select jsonb_agg(to_jsonb(l) order by l.user_id) into v_loadouts_before from public.multiplayer_medal_loadouts l
  where l.user_id in (v_patron, v_plain, pg_temp.achievement_user(3));
  for v_case in select * from (values (3, v_goal), (4, v_goal), (2, v_plain_goal), (2, v_season_medal),
    (2, 'a0257fff-0000-4000-8000-000000000000'::uuid)) c(player, award)
  loop
    begin
      perform pg_temp.equip_achievement(v_case.player, v_case.award);
      v_error := 'accepted';
    exception when insufficient_privilege then
      v_error := sqlerrm;
    end;
    perform pg_temp.assert_true(v_error = 'multiplayer-frame-medal-not-owned',
      format('player %s cannot equip award %s (%s)', v_case.player, v_case.award, v_error));
  end loop;
  perform pg_temp.assert_true(v_loadouts_before = (select jsonb_agg(to_jsonb(l) order by l.user_id)
    from public.multiplayer_medal_loadouts l where l.user_id in (v_patron, v_plain, pg_temp.achievement_user(3))),
    'refused IDs change no loadout');
  perform pg_temp.assert_true(has_function_privilege('authenticated', 'public.multiplayer_equip_achievement_frame(uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.multiplayer_equip_achievement_frame(uuid)', 'EXECUTE')
    and not has_function_privilege('service_role', 'public.multiplayer_equip_achievement_frame(uuid)', 'EXECUTE'),
    'only a signed-in account equips its own achievement frame');
end;
$$;

-- A missing calendar window must also be an inactive no-op, not an exception.
savepoint missing_achievement_window;
create or replace function public.multiplayer_season_window_at(p_at timestamptz)
returns table (season_start timestamptz, season_end timestamptz, season_key text, season_number integer)
language sql immutable set search_path = '' as $$
  select null::timestamptz, null::timestamptz, null::text, null::integer where false
$$;
set local role service_role;
select public.backfill_multiplayer_season_milestones(null, 1) as missing_window_page \gset
reset role;
select pg_temp.assert_true(:'missing_window_page'::jsonb = '{"processed":0,"next_after":null,"done":true}'
  and pg_temp.read_achievements(3) @> '{"season_number":null,"counts":{"rooms":0}}',
  'missing calendar window is safe for both entrypoints');
rollback to savepoint missing_achievement_window;

-- Preserve an existing draft award without rekeying it or duplicating it. This
-- statement also bootstraps two different seasons for the same account.
insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, awarded_at)
values (pg_temp.achievement_user(9), 'milestone_goals_bronze', 'career-milestones', '2026-11-29 12:00Z');
insert into public.multiplayer_medal_loadouts (user_id, award_id)
select user_id, id from public.multiplayer_medal_awards where user_id = pg_temp.achievement_user(9);
insert into public.multiplayer_results (user_id, room_id, room_code, display_name, competition,
  created_at, season_started_at, gf, final_rank, human_count, engine_version, server_verified)
select pg_temp.achievement_user(9), pg_temp.achievement_room(90 + n), 'DBACHIEVEMENTS', 'DB achievement 9', 'euro',
  '2026-12-21 04:00Z'::timestamptz + n * interval '1 minute', origin,
  pg_temp.achievement_target('goals'), 2, 4, 2, true
from (values (1, '2026-12-21 02:00Z'::timestamptz), (2, null)) as r(n, origin)
order by n desc;
select pg_temp.assert_true((select count(*) = 2 and bool_and(rooms = 1 and goals = pg_temp.achievement_target('goals'))
  from public.multiplayer_season_milestones where user_id = pg_temp.achievement_user(9)),
  'multiple origins in one result statement initialize separately without double counting');
select pg_temp.assert_true((select count(*) = 1 and bool_and(season_key = 'career-milestones'
    and source_season_number is null and awarded_at = '2026-11-29 12:00Z')
  from public.multiplayer_medal_awards where user_id = pg_temp.achievement_user(9) and medal_key = 'milestone_goals_bronze')
  and pg_temp.read_achievements(9)->'awards' @>
    '[{"medal_key":"milestone_goals_bronze","season_key":"career-milestones","equipped":true,"source_season_number":null}]',
  'legacy award is still owned and equipped, but never duplicated by seasonal thresholds');

create temp table progress_before_replay on commit drop as select ctid as original_ctid, * from public.multiplayer_season_milestones;
create temp table awards_before_replay on commit drop as select ctid as original_ctid, * from public.multiplayer_medal_awards;
create temp table loadouts_before_replay on commit drop as select ctid as original_ctid, * from public.multiplayer_medal_loadouts;
-- @migration 0257_live_achievement_frames.sql
select pg_temp.assert_true(not exists (table progress_before_replay except select ctid, * from public.multiplayer_season_milestones)
  and not exists (select ctid, * from public.multiplayer_season_milestones except table progress_before_replay)
  and not exists (table awards_before_replay except select ctid, * from public.multiplayer_medal_awards)
  and not exists (select ctid, * from public.multiplayer_medal_awards except table awards_before_replay)
  and not exists (table loadouts_before_replay except select ctid, * from public.multiplayer_medal_loadouts)
  and not exists (select ctid, * from public.multiplayer_medal_loadouts except table loadouts_before_replay)
  and (select count(*) = 1 from pg_trigger where tgrelid = 'public.multiplayer_results'::regclass
    and tgname = 'multiplayer_result_achievement_frames' and tgenabled = 'O'),
  'reapplying 0257 leaves progress, awards and loadouts untouched and installs exactly one active trigger');

select pg_temp.assert_true(has_function_privilege('authenticated', 'public.multiplayer_achievements(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.multiplayer_achievements(uuid)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.multiplayer_achievements(uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.backfill_multiplayer_season_milestones(uuid,integer)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.backfill_multiplayer_season_milestones(uuid,integer)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.backfill_multiplayer_season_milestones(uuid,integer)', 'EXECUTE')
  and to_regprocedure('public.backfill_multiplayer_career_milestones(uuid,integer)') is null
  and not has_table_privilege('authenticated', 'public.multiplayer_season_milestones', 'SELECT,INSERT,UPDATE,DELETE')
  and not has_table_privilege('anon', 'public.multiplayer_season_milestones', 'SELECT,INSERT,UPDATE,DELETE')
  and not has_table_privilege('service_role', 'public.multiplayer_season_milestones', 'SELECT,INSERT,UPDATE,DELETE'),
  'own achievements are authenticated-only, backfill is service-only and counters have no direct grants');
delete from auth.users where id = pg_temp.achievement_user(1);
select pg_temp.assert_true(not exists (select 1 from public.multiplayer_season_milestones where user_id = pg_temp.achievement_user(1))
  and not exists (select 1 from public.multiplayer_medal_awards where user_id = pg_temp.achievement_user(1)),
  'account deletion cascades both seasons of progress and permanent awards');

rollback;
