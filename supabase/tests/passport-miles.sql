\set ON_ERROR_STOP on
-- 0225: the Passport miles. The rule room by room, the bonus of the level in the season total, the
-- tie-break by level, the status the screens read, the columns the ranking reads carry and the
-- Passport frames of the closure.
--
-- The miles start with season 7 (public.multiplayer_pass_starts_at). The rule is tested on rooms
-- with fixed dates inside season 7 (2026-11-30 03:00 UTC to 2026-12-21 03:00 UTC), read through
-- the functions that take a window, so nothing here depends on the day of the run. The reads of
-- the current season (the status, the ranking rows) and the closure move the start instead.
begin;

create function pg_temp.assert_true(condition boolean, message text)
returns void language plpgsql as $$
begin
  if condition is distinct from true then
    raise exception 'db:verify assertion failed: %', message;
  end if;
end $$;

-- The start of the miles for the blocks that read the current season or close an old one.
-- null: no season counts miles.
create function pg_temp.pass_starts(p_at timestamptz) returns void language plpgsql as $$
begin
  execute format(
    'create or replace function public.multiplayer_pass_starts_at()
     returns timestamptz language sql stable set search_path = '''' as
     $start$ select %L::timestamptz $start$', p_at);
end;
$$;

create temporary table pass_start_definition on commit drop as
select pg_get_functiondef('public.multiplayer_pass_starts_at()'::regprocedure) as definition;

create temporary table pass_users on commit drop as
select ('00000000-0000-4000-8000-0000002250' || lpad(n::text, 2, '0'))::uuid as id, n
from generate_series(1, 61) n;
insert into auth.users (id, email) select id, 'pass-miles-' || n || '@test.local' from pass_users;
insert into public.profiles (id, display_name) select id, 'Pass ' || lpad(n::text, 2, '0') from pass_users
on conflict (id) do update set display_name = excluded.display_name;

create function pg_temp.pass_user(p_n integer) returns uuid language sql as $$
  select id from pass_users where n = p_n
$$;

-- One room result of one player. The room ends at p_ended and started 30 minutes before, unless
-- p_started says otherwise. Every player is 2nd of the room with the same campaign, so two players
-- with the same rooms have the same points.
create function pg_temp.pass_room(
  p_n integer, p_competition text, p_ended timestamptz,
  p_humans integer default 4, p_stars boolean default false, p_encyclopedia boolean default false,
  p_started timestamptz default null
) returns void language sql as $$
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank, engine_version, server_verified,
    human_count, stars, encyclopedia, season_started_at, created_at,
    wins, draws, losses, gf, ga, camp_pts, camp_max_pts
  ) values (
    gen_random_uuid(), 'DBPASSMILES', p_competition, pg_temp.pass_user(p_n), 'Pass ' || lpad(p_n::text, 2, '0'), 2, 8, true,
    p_humans, p_stars, p_encyclopedia, coalesce(p_started, p_ended - interval '30 minutes'), p_ended,
    5, 2, 1, 20, 7, 17, 24
  )
$$;

create function pg_temp.pass_row(p_n integer) returns jsonb language sql as $$
  select to_jsonb(pass_rows)
  from public.multiplayer_pass_rows_for_users(
    '2026-11-30T03:00:00Z', '2026-12-21T03:00:00Z', array[pg_temp.pass_user(p_n)]
  ) pass_rows
$$;

create function pg_temp.season_row(p_n integer) returns jsonb language sql as $$
  select to_jsonb(ranking)
  from public.multiplayer_season_ranking_rows_for_window('2026-11-30T03:00:00Z', '2026-12-21T03:00:00Z', '2026-11-30') ranking
  where ranking.user_id = pg_temp.pass_user(p_n)
$$;

-- 1. The numbers of the rule, the levels and the bonus.
do $$
declare
  v_rules record;
begin
  select * into v_rules from public.multiplayer_pass_rules();
  perform pg_temp.assert_true(
    (v_rules.room_miles, v_rules.day_miles, v_rules.competition_miles, v_rules.style_miles, v_rules.complete_miles,
      v_rules.week_goal, v_rules.week_bonus, v_rules.small_room_miles, v_rules.small_room_cap)
      = (10, 10, 40, 10, 150, 100, 50, 3, 10),
    'the miles of each source are the ones of the rule');
  perform pg_temp.assert_true(
    v_rules.competition_miles > v_rules.style_miles and v_rules.competition_miles >= 4 * v_rules.room_miles,
    'a new competition pays more than a new style and at least four rooms');
  perform pg_temp.assert_true(
    public.multiplayer_pass_starts_at() = '2026-11-30T03:00:00Z'::timestamptz
      and public.multiplayer_pass_starts_at() = (select season_start from public.multiplayer_season_window_at('2026-12-05T12:00:00Z')),
    'the miles start with season 7, read from the season calendar');
  perform pg_temp.assert_true(
    (select array_agg(public.multiplayer_pass_level(miles) order by ordinality)
      from unnest(array[null, -5, 0, 19, 20, 199, 200, 239, 240, 599, 600, 659, 660, 1199, 1200, 50000]::bigint[]) with ordinality as m(miles, ordinality))
      = array[0, 0, 0, 0, 1, 9, 10, 10, 11, 19, 20, 20, 21, 29, 30, 30],
    'levels 1 to 10 cost 20 miles, 11 to 20 cost 40, 21 to 30 cost 60, and 30 is the last');
  perform pg_temp.assert_true(
    (select bool_and(public.multiplayer_pass_level(public.multiplayer_pass_level_miles(level)) = level
        and (level = 0 or public.multiplayer_pass_level(public.multiplayer_pass_level_miles(level) - 1) = level - 1))
      from generate_series(0, 30) level)
      and public.multiplayer_pass_level_miles(10) = 200
      and public.multiplayer_pass_level_miles(20) = 600
      and public.multiplayer_pass_level_miles(30) = 1200
      and public.multiplayer_pass_level_miles(31) = 1200
      and public.multiplayer_pass_level_miles(null) = 0,
    'each level starts at its miles: 200 at level 10, 600 at 20, 1,200 at 30');
  perform pg_temp.assert_true(
    (select array_agg(public.multiplayer_pass_bonus(level) order by ordinality)
      from unnest(array[null, 0, 9, 10, 19, 20, 29, 30]::integer[]) with ordinality as l(level, ordinality))
      = array[1, 1, 1, 1.02, 1.02, 1.05, 1.05, 1.10]::numeric[],
    'the bonus is x1.02 from level 10, x1.05 from 20 and x1.10 at 30');
  perform pg_temp.assert_true(
    public.multiplayer_pass_required_families('2026-11-30T03:00:00Z') = array[
      'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
      'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup'],
    '"Passaporte completo" asks for the twelve competitions every player creates');
end;
$$;

-- 2. The rule, room by room.
-- Player 1: one competition. Normal, Normal again, Stars: 30 of the rooms, 10 of the day, 40 of
-- the competition, 10 of the new style.
select pg_temp.pass_room(1, 'brasileirao', '2026-12-01T15:00:00Z');
select pg_temp.pass_room(1, 'brasileirao', '2026-12-01T16:00:00Z');
select pg_temp.pass_room(1, 'brasileirao', '2026-12-01T17:00:00Z', 4, true);
-- Player 2: eleven of the twelve required competitions, the seven of season 7 and the Weekend
-- League, six rooms a day. Player 3: the twelve, once each, on two days.
select pg_temp.pass_room(2, family, '2026-12-01T12:00:00Z'::timestamptz + (ordinality - 1) * interval '4 hours')
from unnest(array['worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
  'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup',
  'sudamericana', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls']) with ordinality as f(family, ordinality);
select pg_temp.pass_room(2, 'weekend', '2026-12-05T18:00:00Z', 6, true);
select pg_temp.pass_room(3, family, '2026-12-01T12:00:00Z'::timestamptz + (ordinality - 1) * interval '2 hours')
from unnest(array['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
  'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup']) with ordinality as f(family, ordinality);
-- Player 4: only rooms with 2 or 3 humans, twelve of them.
select pg_temp.pass_room(4, 'english', '2026-12-02T12:00:00Z'::timestamptz + n * interval '10 minutes', 2 + (n % 2)::integer)
from generate_series(1, 12) n;
-- Player 5: a week that reaches the goal with its last room. 60 of the first room, 30 of ten small
-- rooms (four more give nothing), 10 of a repeated room: 100.
select pg_temp.pass_room(5, 'champions', '2026-12-07T12:00:00Z');
select pg_temp.pass_room(5, 'champions', '2026-12-07T13:00:00Z'::timestamptz + n * interval '1 minute', 3)
from generate_series(1, 14) n;
select pg_temp.pass_room(5, 'champions', '2026-12-07T14:00:00Z');
-- Players 6 and 7: the same room result, and ten small rooms for player 7.
select pg_temp.pass_room(6, 'copaamerica', '2026-12-09T12:00:00Z');
select pg_temp.pass_room(7, 'copaamerica', '2026-12-09T12:00:00Z');
select pg_temp.pass_room(7, 'copaamerica', '2026-12-10T12:00:00Z'::timestamptz + n * interval '1 minute', 2)
from generate_series(1, 10) n;
-- Player 8: the 36 stamps of the twelve required competitions, four rooms a day over the three weeks.
select pg_temp.pass_room(8, family,
  ('2026-12-' || (array['01', '02', '03', '08', '09', '10', '15', '16', '17'])[1 + ((ordinality - 1) * 3 / 4)::integer] || 'T12:00:00Z')::timestamptz
    + style * interval '1 hour' + ((ordinality - 1) % 4) * interval '10 minutes',
  5, style = 1, style = 2)
from unnest(array['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
  'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup']) with ordinality as f(family, ordinality)
cross join generate_series(0, 2) style;
-- Player 9: the days and the weeks follow the end of the room. Two rooms on each side of midnight
-- in Brasilia (03:00 UTC), one room that started in season 6 and ended in season 7 (it is of season
-- 6), one that started in the last minute of season 7 and ended after it (last week of season 7),
-- and one of the first week that started after the season began.
select pg_temp.pass_room(9, 'euro', '2026-12-07T02:59:59Z');
select pg_temp.pass_room(9, 'euro', '2026-12-07T03:00:00Z');
select pg_temp.pass_room(9, 'english', '2026-11-30T03:20:00Z', 4, false, false, '2026-11-30T02:50:00Z');
select pg_temp.pass_room(9, 'champions', '2026-12-21T03:40:00Z', 4, false, false, '2026-12-21T02:59:00Z');
select pg_temp.pass_room(9, 'libertadores', '2026-11-30T03:20:00Z', 4, false, false, '2026-11-30T03:00:00Z');
-- Player 61: every page once (the nineteen competitions and the Weekend League), ten rooms a day:
-- 200 of the rooms, 20 of the days, 800 of the competitions, 150 and the 50 of the week. Level 30
-- with 20 stamps of 60.
select pg_temp.pass_room(61, family, '2026-12-01T12:00:00Z'::timestamptz + ((ordinality - 1) / 10) * interval '1 day' + ((ordinality - 1) % 10) * interval '30 minutes')
from unnest(array['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
  'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup',
  'sudamericana', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls', 'weekend']) with ordinality as f(family, ordinality);
-- Player 10: results that do not count: not verified, engine 1, one human, no human count.
select pg_temp.pass_room(10, 'euro', '2026-12-03T12:00:00Z');
update public.multiplayer_results set server_verified = false
where user_id = pg_temp.pass_user(10);
select pg_temp.pass_room(10, 'euro', '2026-12-03T13:00:00Z');
update public.multiplayer_results set engine_version = 1
where user_id = pg_temp.pass_user(10) and server_verified;
select pg_temp.pass_room(10, 'euro', '2026-12-03T14:00:00Z', 1);
select pg_temp.pass_room(10, 'euro', '2026-12-03T15:00:00Z', null);

do $$
declare
  v_row jsonb;
begin
  v_row := pg_temp.pass_row(1);
  perform pg_temp.assert_true(
    (v_row ->> 'miles')::integer = 90 and (v_row ->> 'level')::integer = 4
      and (v_row ->> 'rooms')::integer = 3 and (v_row ->> 'days')::integer = 1
      and (v_row ->> 'competitions')::integer = 1 and (v_row ->> 'styles')::integer = 1
      and (v_row ->> 'room_miles')::integer = 30 and (v_row ->> 'day_miles')::integer = 10
      and (v_row ->> 'competition_miles')::integer = 40 and (v_row ->> 'style_miles')::integer = 10
      and (v_row ->> 'complete_miles')::integer = 0 and (v_row ->> 'week_bonus_miles')::integer = 0
      and v_row -> 'weeks' = '[{"week": 1, "miles": 90, "bonus": 0}]'::jsonb,
    'three rooms of one competition: 10 a room, 10 of the day, 40 of the competition, 10 of the new style');

  v_row := pg_temp.pass_row(2);
  perform pg_temp.assert_true(
    (v_row ->> 'rooms')::integer = 19 and (v_row ->> 'competitions')::integer = 19
      and (v_row ->> 'required_competitions')::integer = 11
      and not (v_row ->> 'all_competitions')::boolean
      and (v_row ->> 'complete_miles')::integer = 0
      and (v_row ->> 'competition_miles')::integer = 19 * 40,
    'eleven required competitions are not "Passaporte completo", whatever else was played; each of the 19 pays its 40');

  v_row := pg_temp.pass_row(3);
  perform pg_temp.assert_true(
    (v_row ->> 'required_competitions')::integer = 12 and (v_row ->> 'all_competitions')::boolean
      and (v_row ->> 'complete_miles')::integer = 150
      -- 120 of the rooms, 20 of the two days, 480 of the competitions, 150, and 50 of the week.
      and (v_row ->> 'miles')::integer = 820 and (v_row ->> 'level')::integer = 23
      and v_row -> 'weeks' = '[{"week": 1, "miles": 770, "bonus": 50}]'::jsonb,
    'the twelve required competitions, once each, are "Passaporte completo": 150 miles, once');

  v_row := pg_temp.pass_row(4);
  perform pg_temp.assert_true(
    (v_row ->> 'miles')::integer = 30 and (v_row ->> 'level')::integer = 1
      and (v_row ->> 'small_rooms')::integer = 10 and (v_row ->> 'small_miles')::integer = 30
      and (v_row ->> 'rooms')::integer = 0 and (v_row ->> 'days')::integer = 0
      and (v_row ->> 'competitions')::integer = 0 and (v_row ->> 'day_miles')::integer = 0,
    'a room with 2 or 3 humans gives 3 miles, ten times a season, and no day, competition or stamp');
  perform pg_temp.assert_true(
    pg_temp.season_row(4) is null,
    'rooms with 2 or 3 humans alone give no row in the season ranking');

  v_row := pg_temp.pass_row(5);
  perform pg_temp.assert_true(
    (v_row ->> 'miles')::integer = 150
      and v_row -> 'weeks' = '[{"week": 2, "miles": 100, "bonus": 50}]'::jsonb
      and (v_row ->> 'small_rooms')::integer = 10,
    'a week with exactly 100 miles gets its 50, and the small rooms count for the goal');

  v_row := pg_temp.pass_row(8);
  perform pg_temp.assert_true(
    -- 360 of the rooms, 90 of nine days, 480 of the competitions, 240 of the 24 other stamps, 150, and 3 x 50.
    (v_row ->> 'miles')::integer = 1470 and (v_row ->> 'level')::integer = 30
      and (v_row ->> 'styles')::integer = 24 and (v_row ->> 'week_bonus_miles')::integer = 150
      and (v_row ->> 'all_competitions')::boolean,
    'the 36 stamps over three weeks: level 30');

  v_row := pg_temp.pass_row(9);
  perform pg_temp.assert_true(
    -- Four rooms of season 7 (the one that started in season 6 is not of it), three competitions,
    -- four days in Brasilia (11-30, 12-06, 12-07 and 12-21, the day the last room ended). Week 1:
    -- two first rooms of 60. Week 2: the second Euro room, 10 and the 10 of its day. Week 3: 60.
    (v_row ->> 'rooms')::integer = 4 and (v_row ->> 'competitions')::integer = 3
      and (v_row ->> 'days')::integer = 4
      and v_row -> 'weeks' = '[{"week": 1, "miles": 120, "bonus": 50}, {"week": 2, "miles": 20, "bonus": 0}, {"week": 3, "miles": 60, "bonus": 0}]'::jsonb,
    'a room counts in the day and the week in which it ended; the season is the one of its start');

  perform pg_temp.assert_true(
    pg_temp.pass_row(10) is null,
    'a result that is not verified, of engine 1, with one human or with no human count gives no miles');
end;
$$;

-- 3. The season total and the ranking order.
do $$
declare
  v_off jsonb;
  v_on jsonb;
  v_n integer;
  v_bonus numeric;
begin
  -- The total without the miles (no start): the sum of the pages, and the old x1.10 for player 8.
  perform pg_temp.pass_starts(null);
  select jsonb_object_agg(n, pg_temp.season_row(n)) into v_off from unnest(array[1, 2, 3, 5, 6, 7, 8, 9, 61]) n;
  execute (select definition from pass_start_definition);
  select jsonb_object_agg(n, pg_temp.season_row(n)) into v_on from unnest(array[1, 2, 3, 5, 6, 7, 8, 9, 61]) n;

  perform pg_temp.assert_true(
    (select bool_and((v_off -> n::text ->> 'passport_miles')::integer = 0
        and (v_off -> n::text ->> 'passport_level')::integer = 0
        and not (v_off -> n::text ->> 'passport_all_competitions')::boolean
        and (v_off -> n::text ->> 'passport_complete')::boolean = (n = 8))
      from unnest(array[1, 2, 3, 5, 6, 7, 8, 9, 61]) n),
    'a season before the miles has no miles in its ranking and keeps the complete Passport of the 36 stamps');

  foreach v_n in array array[1, 2, 3, 5, 6, 7, 9, 61] loop
    v_bonus := public.multiplayer_pass_bonus((v_on -> v_n::text ->> 'passport_level')::integer);
    perform pg_temp.assert_true(
      (v_on -> v_n::text ->> 'total_points')::bigint = floor((v_off -> v_n::text ->> 'total_points')::bigint * v_bonus)
        and (v_on -> v_n::text ->> 'passport_miles')::bigint = (pg_temp.pass_row(v_n) ->> 'miles')::bigint
        and (v_on -> v_n::text ->> 'passport_level')::integer = (pg_temp.pass_row(v_n) ->> 'level')::integer,
      'the season total is the sum of the pages times the bonus of the level (player ' || v_n || ')');
  end loop;
  perform pg_temp.assert_true(
    (v_on -> '1' ->> 'passport_level')::integer = 4 and v_on -> '1' ->> 'total_points' = v_off -> '1' ->> 'total_points'
      and (v_on -> '2' ->> 'passport_level')::integer between 20 and 29
      and (v_on -> '2' ->> 'total_points')::bigint > (v_off -> '2' ->> 'total_points')::bigint
      and (v_on -> '3' ->> 'passport_level')::integer = 23
      and (v_on -> '3' ->> 'passport_all_competitions')::boolean
      and not (v_on -> '3' ->> 'passport_complete')::boolean
      and not (v_on -> '2' ->> 'passport_all_competitions')::boolean,
    'under level 10 the total does not move; from level 20 it gets x1.05; the seal is not level 30');
  perform pg_temp.assert_true(
    (v_on -> '8' ->> 'passport_level')::integer = 30
      and (v_on -> '8' ->> 'passport_complete')::boolean
      and (v_on -> '8' ->> 'passport_all_competitions')::boolean
      -- Both rules give this player x1.10 of the same pages.
      and v_on -> '8' ->> 'total_points' = v_off -> '8' ->> 'total_points',
    'level 30 is the complete Passport and x1.10');
  perform pg_temp.assert_true(
    (v_on -> '61' ->> 'passport_miles')::integer = 1220 and (v_on -> '61' ->> 'passport_level')::integer = 30
      and (v_on -> '61' ->> 'passport_complete')::boolean
      and not (v_off -> '61' ->> 'passport_complete')::boolean
      and (v_on -> '61' ->> 'total_points')::bigint = floor((v_off -> '61' ->> 'total_points')::bigint * 1.10)
      and (v_on -> '61' ->> 'total_points')::bigint > (v_off -> '61' ->> 'total_points')::bigint,
    'every page played once reaches level 30: the complete Passport no longer asks for the 36 stamps');

  -- Players 6 and 7 have the same points; the level of player 7 puts them first. By the name
  -- alone ("Pass 06" before "Pass 07") player 6 would lead.
  perform pg_temp.assert_true(
    v_on -> '6' ->> 'total_points' = v_on -> '7' ->> 'total_points'
      and (v_on -> '7' ->> 'passport_level')::integer > (v_on -> '6' ->> 'passport_level')::integer
      and (v_on -> '7' ->> 'rank')::integer < (v_on -> '6' ->> 'rank')::integer
      and (v_off -> '6' ->> 'rank')::integer < (v_off -> '7' ->> 'rank')::integer,
    'with equal points the higher Passport level ranks first');

  -- One requested player answers like the whole ranking.
  perform pg_temp.assert_true(
    (select bool_and((to_jsonb(requested) - 'user_id') = (v_on -> n::text) - 'rank' - 'user_id')
      from unnest(array[1, 2, 3, 5, 6, 7, 8, 9, 61]) n
      cross join lateral public.multiplayer_season_portfolio_rows_for_users(
        '2026-11-30T03:00:00Z', '2026-12-21T03:00:00Z', '2026-11-30', array[pg_temp.pass_user(n)]) requested),
    'the row of one requested player is the row of the ranking');
  perform pg_temp.assert_true(
    (select total_points from public.multiplayer_ranking_totals_for_users_at(array[pg_temp.pass_user(3)], '2026-12-05T12:00:00Z'))
      = (v_on -> '3' ->> 'total_points')::bigint,
    'the totals read at an instant of season 7 carry the bonus of the level');
end;
$$;

-- 4. The stamps the miles count are the stamps of the pages: random rooms of fifty players,
-- compared with multiplayer_family_portfolio page by page.
select setseed(0.225);
insert into public.multiplayer_results (
  room_id, room_code, competition, user_id, display_name, final_rank, engine_version, server_verified,
  human_count, stars, encyclopedia, season_started_at, created_at, wins, draws, losses, gf, ga, camp_pts, camp_max_pts
)
select gen_random_uuid(), 'DBPASSRANDOM',
  (array['worldcup', 'brasileirao', 'english', 'champions', 'bundesliga', 'weekend', 'euro'])[1 + floor(random() * 7)::integer],
  pass_users.id, 'Pass random', 1 + floor(random() * 4)::integer, 8, true,
  4 + floor(random() * 6)::integer, random() < 0.4, random() < 0.4,
  '2026-11-30T04:00:00Z'::timestamptz + random() * interval '20 days',
  '2026-11-30T05:00:00Z'::timestamptz + random() * interval '20 days',
  5, 2, 1, 20, 7, 17, 24
from pass_users
cross join generate_series(1, 14) room
where pass_users.n between 11 and 60 and room <= 1 + (pass_users.n % 14);

do $$
declare
  v_players integer;
  v_mismatch integer;
  v_stamps integer;
begin
  with pages as (
    select results.user_id, results.competition as family,
      array_agg(1::numeric order by results.created_at, results.id) as scores,
      array_agg(results.stars order by results.created_at, results.id) as stars_flags,
      array_agg(results.encyclopedia order by results.created_at, results.id) as encyclopedia_flags
    from public.multiplayer_results results
    where results.room_code = 'DBPASSRANDOM'
    group by results.user_id, results.competition
  ), page_stamps as (
    select pages.user_id,
      sum(portfolio.normal_completed::integer + portfolio.encyclopedia_completed::integer + portfolio.stars_completed::integer) as stamps
    from pages
    cross join lateral public.multiplayer_family_portfolio(
      pages.family, pages.scores, pages.stars_flags, pages.encyclopedia_flags, '2026-11-30T03:00:00Z') portfolio
    group by pages.user_id
  ), miles as (
    select pass_rows.user_id, pass_rows.competitions + pass_rows.styles as stamps
    from public.multiplayer_pass_rows_for_users(
      '2026-11-30T03:00:00Z', '2026-12-21T03:00:00Z',
      (select array_agg(id) from pass_users where n between 11 and 60)) pass_rows
  )
  select count(*), count(*) filter (where miles.stamps is distinct from page_stamps.stamps), sum(page_stamps.stamps)
  into v_players, v_mismatch, v_stamps
  from page_stamps full join miles using (user_id);
  perform pg_temp.assert_true(
    v_players = 50 and v_mismatch = 0 and v_stamps > 150,
    'the miles count one new competition or style for each stamp of the pages (' || v_mismatch || ' of ' || v_players || ' players differ)');
end;
$$;

-- 5. The current season: the status the screens read and the reads that carry the columns.
do $$
declare
  v_status jsonb;
  v_me uuid := pg_temp.pass_user(1);
  v_key text;
  v_start timestamptz;
  v_end timestamptz;
  v_row jsonb;
begin
  select season_key, season_start, season_end into v_key, v_start, v_end from public.multiplayer_current_season_window();
  -- The rooms of blocks 2 to 4 have fixed dates inside season 7. While season 7 is the current
  -- season (2026-11-30 to 2026-12-21) the reads below would count them next to the rooms of this
  -- block, so they go first: nothing after this block reads them.
  delete from public.multiplayer_results where room_code in ('DBPASSMILES', 'DBPASSRANDOM');
  -- Two valid rooms and a small one that ended now: 20 + 10 + 80 + 3 = 113, and the 50 of the week.
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank, engine_version, server_verified,
    human_count, stars, encyclopedia, season_started_at, created_at, wins, draws, losses, gf, ga, camp_pts, camp_max_pts
  )
  select gen_random_uuid(), 'DBPASSNOW', competition, v_me, 'Pass 01', 2, 8, true, humans, false, false, now(), now(),
    5, 2, 1, 20, 7, 17, 24
  from (values ('euro', 4), ('english', 4), ('english', 3)) as rooms(competition, humans);

  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_me)::text, true);

  -- No season counts miles: the status says so and gives the rule, and nothing of the player.
  perform pg_temp.pass_starts(null);
  v_status := public.multiplayer_pass_status();
  perform pg_temp.assert_true(
    not (v_status ->> 'active')::boolean and v_status -> 'starts_at' = 'null'::jsonb
      and not v_status ? 'miles' and not v_status ? 'level'
      and v_status ->> 'season_key' = v_key
      and (v_status -> 'rules' ->> 'competition_miles')::integer = 40
      and jsonb_array_length(v_status -> 'required_competitions') = 12,
    'before the miles the status is inactive and carries the rule');

  -- The miles start after the current season: still inactive, with the start to announce.
  perform pg_temp.pass_starts(v_end);
  v_status := public.multiplayer_pass_status();
  perform pg_temp.assert_true(
    not (v_status ->> 'active')::boolean and (v_status ->> 'starts_at')::timestamptz = v_end and not v_status ? 'miles',
    'the season before the miles announces their start');
  select to_jsonb(ranking) into v_row from public.multiplayer_season_ranking_rows() ranking where ranking.user_id = v_me;
  perform pg_temp.assert_true(
    (v_row ->> 'passport_miles')::integer = 0 and (v_row ->> 'passport_level')::integer = 0
      and not (v_row ->> 'passport_all_competitions')::boolean,
    'the ranking of a season before the miles has none');

  -- The miles start with the current season.
  perform pg_temp.pass_starts(v_start);
  v_status := public.multiplayer_pass_status();
  perform pg_temp.assert_true(
    (v_status ->> 'active')::boolean
      and (v_status ->> 'miles')::integer = 163 and (v_status ->> 'level')::integer = 8
      and (v_status ->> 'level_miles')::integer = 160 and (v_status ->> 'next_level_miles')::integer = 180
      and (v_status ->> 'bonus')::numeric = 1
      and (v_status ->> 'week_miles')::integer = 113 and (v_status ->> 'week_goal_reached')::boolean
      and (v_status ->> 'rooms')::integer = 2 and (v_status ->> 'small_rooms')::integer = 1
      and (v_status ->> 'competitions')::integer = 2 and (v_status ->> 'required_played')::integer = 2
      and not (v_status ->> 'all_competitions')::boolean
      and v_status -> 'sources' = '{"rooms": 20, "days": 10, "competitions": 80, "styles": 0, "complete": 0, "weeks": 50, "small_rooms": 3}'::jsonb,
    'the status gives the miles of the caller, the level, the week and where the miles came from');
  perform pg_temp.assert_true(
    (v_status ->> 'week')::integer between 1 and (v_status ->> 'weeks')::integer
      and (v_status ->> 'week_ends_at')::timestamptz > now()
      and (v_status ->> 'week_ends_at')::timestamptz <= now() + interval '7 days'
      and (v_status ->> 'season_ends_at')::timestamptz = v_end
      and (v_status -> 'rules' ->> 'week_goal')::integer = 100
      and (v_status -> 'rules' ->> 'max_level')::integer = 30
      and v_status -> 'rules' -> 'marks' = '[{"level": 10, "miles": 200, "bonus": 1.02}, {"level": 20, "miles": 600, "bonus": 1.05}, {"level": 30, "miles": 1200, "bonus": 1.10}]'::jsonb,
    'the status gives the week of the season and the marks of the trail');

  -- A player with no room, and nobody signed in.
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', pg_temp.pass_user(10))::text, true);
  v_status := public.multiplayer_pass_status();
  perform pg_temp.assert_true(
    (v_status ->> 'active')::boolean and (v_status ->> 'miles')::integer = 0 and (v_status ->> 'level')::integer = 0
      and (v_status ->> 'next_level_miles')::integer = 20 and (v_status ->> 'week_miles')::integer = 0
      and not (v_status ->> 'week_goal_reached')::boolean,
    'a player with no room of the season starts at zero');
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  v_status := public.multiplayer_pass_status();
  perform pg_temp.assert_true(
    (v_status ->> 'active')::boolean and (v_status ->> 'miles')::integer = 0,
    'with nobody signed in the status reads no player');

  -- The live ranking of the current season carries the three columns, the profile cache stores
  -- them, and the cached ranking and the season board read them back.
  select to_jsonb(ranking) into v_row from public.multiplayer_season_ranking_rows() ranking where ranking.user_id = v_me;
  perform pg_temp.assert_true(
    (v_row ->> 'passport_miles')::integer = 163 and (v_row ->> 'passport_level')::integer = 8
      and not (v_row ->> 'passport_all_competitions')::boolean and not (v_row ->> 'passport_complete')::boolean,
    'the ranking of the current season carries the miles and the level');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  -- The refresh stores nothing, and says nothing, when another session holds its lock (0148), and
  -- the cron of this database runs it every minute (0207). So the test takes the lock first: it
  -- waits for a refresh in progress to commit, and its own call then finds the lock in its hands
  -- (an advisory lock is reentrant). The wait always ends: up to this line the test wrote only
  -- rows of its own accounts, which no other session sees, so that refresh never waits for it.
  perform pg_advisory_xact_lock(hashtextextended('multiplayer-profile-season-cache', 0));
  perform public.refresh_multiplayer_profile_season_cache();
  perform pg_temp.assert_true(
    (select (current_season ->> 'passport_miles')::integer = 163 and (current_season ->> 'passport_level')::integer = 8
        and current_season ? 'passport_all_competitions'
      from public.multiplayer_profile_season_cache where user_id = v_me),
    'the profile season cache stores the miles, the level and the seal');
  perform pg_temp.assert_true(
    (select cached.passport_miles = 163 and cached.passport_level = 8 and not cached.passport_all_competitions
      from public.multiplayer_season_ranking_rows_cached(v_start, v_end, v_key) cached where cached.user_id = v_me),
    'the cached ranking reads them back');
  -- A cache row written before 0225 has none of the three keys.
  update public.multiplayer_profile_season_cache
  set current_season = current_season - 'passport_miles' - 'passport_level' - 'passport_all_competitions'
  where user_id = v_me;
  perform pg_temp.assert_true(
    (select cached.passport_miles = 0 and cached.passport_level = 0 and cached.passport_all_competitions is false
      from public.multiplayer_season_ranking_rows_cached(v_start, v_end, v_key) cached where cached.user_id = v_me),
    'a cache row from before the miles reads as no miles');
  update public.multiplayer_profile_season_cache
  set current_season = current_season || '{"passport_miles": 1290, "passport_level": 30, "passport_all_competitions": true}'::jsonb
  where user_id = v_me;
  perform pg_temp.assert_true(
    (select board.passport_level = 30 and board.passport_all_competitions
      from public.multiplayer_season_ranking(100, v_me, 0) board where board.user_id = v_me),
    'the season board gives the level and the seal of each row');
  perform pg_temp.assert_true(
    pg_get_function_result('public.multiplayer_season_ranking(integer,uuid,integer)'::regprocedure)
      like '%, series text, passport_level integer, passport_all_competitions boolean)',
    'the season board adds the two Passport columns after the ones it had');

  execute (select definition from pass_start_definition);
end;
$$;

-- 6. The closure: the snapshot keeps the miles, and the level gives the Passport frame. Season 5
-- (2026-10-19 to 2026-11-09) is the season of the miles here; season 4 is before them.
do $$
declare
  v_awarded integer;
  v_again integer;
  v_previous record;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  delete from public.multiplayer_season_closures where season_number >= 4;
  delete from public.multiplayer_medal_awards where season_key in ('pass-season-4', 'pass-season-5');
  delete from public.multiplayer_season_reward_holds where season_number in (4, 5);
  delete from public.multiplayer_series_assignments where season_key in ('2026-10-19', '2026-11-09');
  delete from public.multiplayer_results where room_code in ('DBPASSMILES', 'DBPASSRANDOM', 'DBPASSNOW');
  perform pg_temp.pass_starts('2026-10-19T03:00:00Z');

  -- Season 5. Player 21: the 36 stamps (level 30). Player 22: the twelve competitions (level 23).
  -- Player 23: four competitions (level 11). Player 24: one room (level 3).
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank, engine_version, server_verified,
    human_count, stars, encyclopedia, season_started_at, created_at, wins, draws, losses, gf, ga, camp_pts, camp_max_pts
  )
  select gen_random_uuid(), 'DBPASSCLOSE', family, pg_temp.pass_user(player), 'Pass ' || player, 2, 7, true, 5,
    style = 1, style = 2, '2026-10-20T12:00:00Z', '2026-10-20T12:30:00Z'::timestamptz + ordinality * interval '1 minute' + style * interval '1 second',
    5, 2, 1, 20, 7, 17, 24
  from unnest(array['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
    'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup']) with ordinality as f(family, ordinality)
  cross join generate_series(0, 2) style
  cross join (values (21, 12, 2), (22, 12, 0), (23, 4, 0), (24, 1, 0)) as players(player, families, styles)
  where ordinality <= families and style <= styles;
  -- Season 4, before the miles: the 36 stamps of player 25.
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank, engine_version, server_verified,
    human_count, stars, encyclopedia, season_started_at, created_at, wins, draws, losses, gf, ga, camp_pts, camp_max_pts
  )
  select gen_random_uuid(), 'DBPASSCLOSE', family, pg_temp.pass_user(25), 'Pass 25', 2, 7, true, 5,
    style = 1, style = 2, '2026-09-28T12:00:00Z', '2026-09-28T12:30:00Z', 5, 2, 1, 20, 7, 17, 24
  from unnest(array['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
    'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup']) family
  cross join generate_series(0, 2) style;

  -- Season 5 is held: the closure stores the snapshot and gives no Passport frame yet.
  insert into public.multiplayer_season_reward_holds (season_number) values (5);
  v_awarded := public.award_multiplayer_season_rewards_with_global_lock();
  perform pg_temp.assert_true(
    (select count(*) = 4
        and bool_and(snapshots.passport_complete = (snapshots.passport_level >= 30))
        and array_agg(snapshots.passport_level order by snapshots.user_id) = array[30, 23, 11, 3]
        and array_agg(snapshots.passport_all_competitions order by snapshots.user_id) = array[true, true, false, false]
        and array_agg(snapshots.passport_miles order by snapshots.user_id) = array[1290, 810, 260, 60]::bigint[]
      from public.multiplayer_season_ranking_snapshots snapshots
      where snapshots.season_number = 5 and snapshots.user_id in (select pg_temp.pass_user(n) from generate_series(21, 24) n)),
    'the closure snapshot stores the miles, the level and the seal of a season of the miles');
  perform pg_temp.assert_true(
    (select snapshots.passport_complete and snapshots.passport_level is null and snapshots.passport_miles is null
        and snapshots.passport_all_competitions is null
      from public.multiplayer_season_ranking_snapshots snapshots
      where snapshots.season_number = 4 and snapshots.user_id = pg_temp.pass_user(25)),
    'the snapshot of a season before the miles keeps the complete Passport of the 36 stamps and no miles');
  -- The fixed T7 fixtures above can now have live awards; this block closes T4/T5 only.
  perform pg_temp.assert_true(
    not exists (select 1 from public.multiplayer_medal_awards where season_key in ('pass-season-4', 'pass-season-5')),
    'a held season gets no Passport frame at the closure, and a season before the miles never does');

  -- The release gives them: gold at level 30, silver from 20, bronze from 10, nothing under 10.
  v_awarded := public.release_multiplayer_season_rewards(5);
  perform pg_temp.assert_true(
    (select array_agg(awards.medal_key order by awards.user_id) = array['pass_s5_gold', 'pass_s5_silver', 'pass_s5_bronze']
        and bool_and(awards.season_key = 'pass-season-5' and awards.final_rank is null
          and awards.awarded_at = '2026-11-09T04:00:00Z'::timestamptz)
        and array_agg(awards.user_id order by awards.user_id) = array[pg_temp.pass_user(21), pg_temp.pass_user(22), pg_temp.pass_user(23)]
      from public.multiplayer_medal_awards awards where season_key = 'pass-season-5'),
    'the Passport frame of the season is gold at level 30, silver from 20 and bronze from 10');
  v_again := public.grant_multiplayer_pass_season_medals(5);
  perform pg_temp.assert_true(
    v_again = 0 and public.grant_multiplayer_pass_season_medals(4) = 0
      and (select count(*) = 3 from public.multiplayer_medal_awards where season_key = 'pass-season-5'),
    'a second grant gives nothing, and a season before the miles has no Passport frame of the level');
  -- The grant puts no frame on, not even on a player who wears none (the season medals above
  -- already dressed these players, so their loadouts are cleared first).
  delete from public.multiplayer_medal_loadouts where user_id in (select pg_temp.pass_user(n) from generate_series(21, 24) n);
  delete from public.multiplayer_medal_awards where season_key = 'pass-season-5';
  v_again := public.grant_multiplayer_pass_season_medals(5);
  perform pg_temp.assert_true(
    v_again = 3
      and not exists (
        select 1 from public.multiplayer_medal_loadouts loadouts
        where loadouts.user_id in (select pg_temp.pass_user(n) from generate_series(21, 24) n)),
    'the Passport frame is not put on by itself');

  -- Not held: the frames come with the closure itself.
  delete from public.multiplayer_season_closures where season_number = 5;
  delete from public.multiplayer_medal_awards where season_key in ('pass-season-5', 'passport-season-5');
  delete from public.multiplayer_season_reward_holds where season_number = 5;
  v_awarded := public.award_multiplayer_season_rewards_with_global_lock();
  perform pg_temp.assert_true(
    v_awarded >= 3 and (select count(*) = 3 from public.multiplayer_medal_awards where season_key = 'pass-season-5'),
    'a season that is not held gets its Passport frames at the closure');

  -- The frames the closure gave before the miles keep coming, next to the Passport frame. A season
  -- with no draw of Séries: the season medal of the rank, put on a player who wears nothing.
  perform pg_temp.assert_true(
    (select count(*) = 4 and count(loadouts.user_id) = 4
      from public.multiplayer_medal_awards awards
      left join public.multiplayer_medal_loadouts loadouts
        on loadouts.user_id = awards.user_id and loadouts.award_id = awards.id and loadouts.frame_key = 'medal'
      where awards.season_key = 'passport-season-5' and awards.medal_key like 'passport\_s5\_%'
        and awards.user_id in (select pg_temp.pass_user(n) from generate_series(21, 24) n)),
    'a season of the miles without Séries still gives the season medal of the rank and puts it on');

  -- A season with a draw of Séries: the division frames, given at the draw of the next season
  -- (grant_multiplayer_series_season_medals), and the same three Passport frames at the closure.
  delete from public.multiplayer_season_closures where season_number = 5;
  delete from public.multiplayer_medal_loadouts where user_id in (select pg_temp.pass_user(n) from generate_series(21, 24) n);
  delete from public.multiplayer_medal_awards where season_key in ('pass-season-5', 'passport-season-5', 'series-season-5');
  insert into public.multiplayer_series_assignments (season_key, user_id, series, seed_rank, movement)
  values ('2026-10-19', pg_temp.pass_user(21), 'A', 1, 'seeded'),
    ('2026-10-19', pg_temp.pass_user(22), 'B', 1, 'seeded'),
    ('2026-10-19', pg_temp.pass_user(23), 'C', 1, 'seeded'),
    ('2026-11-09', pg_temp.pass_user(21), 'A', 1, 'stayed');
  v_awarded := public.award_multiplayer_season_rewards_with_global_lock();
  perform pg_temp.assert_true(
    (select count(*) = 3 from public.multiplayer_medal_awards where season_key = 'pass-season-5')
      and not exists (select 1 from public.multiplayer_medal_awards where season_key in ('passport-season-5', 'series-season-5')),
    'a season with Séries gets its Passport frames at the closure and no rank medal');
  v_again := public.grant_multiplayer_series_season_medals(5);
  perform pg_temp.assert_true(
    (select array_agg(awards.medal_key order by awards.user_id)
          = array['series_s5_a_champion', 'series_s5_b_champion', 'series_s5_c_champion']
        and count(loadouts.user_id) = 3
      from public.multiplayer_medal_awards awards
      left join public.multiplayer_medal_loadouts loadouts
        on loadouts.user_id = awards.user_id and loadouts.award_id = awards.id and loadouts.frame_key = 'medal'
      where awards.season_key = 'series-season-5'
        and awards.user_id in (select pg_temp.pass_user(n) from generate_series(21, 23) n))
      and exists (
        select 1 from public.multiplayer_medal_awards awards
        where awards.season_key = 'series-season-5' and awards.user_id = pg_temp.pass_user(24)
          and awards.medal_key like 'series\_s5\_d\_%')
      and (select count(*) = 3 from public.multiplayer_medal_awards where season_key = 'pass-season-5'),
    'a season of the miles with Séries still gives the division frames and puts them on');

  -- A player puts the Passport frame on like any other medal, and takes the division frame back.
  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', pg_temp.pass_user(21))::text, true);
  perform pg_temp.assert_true(
    public.multiplayer_equip_medal((select id from public.multiplayer_medal_awards
      where user_id = pg_temp.pass_user(21) and medal_key = 'pass_s5_gold'))
      and (select count(*) = 2 and bool_or(medals.equipped and medals.medal_key = 'pass_s5_gold')
          and bool_or(not medals.equipped and medals.medal_key = 'series_s5_a_champion')
        from public.multiplayer_my_medals() medals where medals.medal_key in ('pass_s5_gold', 'series_s5_a_champion')),
    'the Passport frame is a medal the player can put on');
  perform pg_temp.assert_true(
    public.multiplayer_equip_medal((select id from public.multiplayer_medal_awards
      where user_id = pg_temp.pass_user(21) and medal_key = 'series_s5_a_champion'))
      and (select bool_or(medals.equipped and medals.medal_key = 'series_s5_a_champion')
        from public.multiplayer_my_medals() medals),
    'the division frame goes back on');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  delete from public.multiplayer_series_assignments where season_key in ('2026-10-19', '2026-11-09');

  -- The title "Mestre do Passaporte" follows passport_complete, which is level 30 here.
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.multiplayer_season_ranking_snapshots snapshots
      where snapshots.season_number = 5 and snapshots.passport_complete
        and snapshots.user_id = pg_temp.pass_user(21)),
    'only level 30 is the complete Passport that earns the title');

  -- The board of the closed season gives the level and the seal each player ended it with. The
  -- previous season is the one before today's, so these rows are written for its window, whatever
  -- the day of the run (the miles start on 2026-10-19 here, before any previous season).
  select * into v_previous from public.multiplayer_previous_season_window();
  -- From the closure snapshot. A row without a level is of a season closed before the miles.
  delete from public.multiplayer_season_closures
  where season_key = v_previous.season_key or season_number = v_previous.season_number;
  insert into public.multiplayer_season_closures (season_key, season_number, season_start, season_end, ranked_players)
  values (v_previous.season_key, v_previous.season_number, v_previous.season_start, v_previous.season_end, 2);
  insert into public.multiplayer_season_ranking_snapshots (
    season_key, season_number, season_start, season_end, rank, user_id, display_name, is_member,
    total_points, titles, rooms_played, families_played, passport_complete,
    passport_miles, passport_level, passport_all_competitions
  ) values
    (v_previous.season_key, v_previous.season_number, v_previous.season_start, v_previous.season_end,
      1, pg_temp.pass_user(27), 'Pass 27', false, 900, 0, 1, 1, false, null, null, null),
    (v_previous.season_key, v_previous.season_number, v_previous.season_start, v_previous.season_end,
      2, pg_temp.pass_user(26), 'Pass 26', false, 100, 0, 12, 12, false, 810, 23, true);
  perform pg_temp.assert_true(
    (select count(*) = 2
        and bool_and(coalesce(case when board.user_id = pg_temp.pass_user(26)
          then board.rank = 2 and board.passport_level = 23 and board.passport_all_competitions
          else board.rank = 1 and board.passport_level = 0 and board.passport_all_competitions is false end, false))
      from public.multiplayer_previous_season_ranking(20, null, 0) board),
    'the board of the closed season gives the level and the seal of the snapshot, and 0 and false for a season before the miles');
  perform pg_temp.assert_true(
    (select count(*) = 2
        and bool_or(board.user_id = pg_temp.pass_user(26) and board.passport_level = 23 and board.passport_all_competitions)
        and bool_or(board.user_id = pg_temp.pass_user(27) and board.passport_level = 0 and board.passport_all_competitions is false)
      from public.multiplayer_previous_season_ranking(1, pg_temp.pass_user(26), 0) board),
    'the caller row outside the page of the closed season carries the two columns too');
  perform pg_temp.assert_true(
    pg_get_function_result('public.multiplayer_previous_season_ranking(integer,uuid,integer)'::regprocedure)
      like '%, equipped_medal_key text, passport_level integer, passport_all_competitions boolean)',
    'the board of the closed season adds the two Passport columns after the ones it had');

  -- From the live ranking, while the season is not closed: a room still open holds the closure.
  -- Player 26 plays the twelve competitions of season 5 on one day, player 27 one room.
  delete from public.multiplayer_season_closures where season_key = v_previous.season_key;
  insert into public.multiplayer_rooms (code, visibility, competition, league, mode, capacity, status, seed, engine_version, started_at)
  values ('DBPASSOPEN', 'private', 'worldcup', 'selecoes', 'worldcup', 48, 'live', 1, 7, v_previous.season_start + interval '1 day');
  perform pg_temp.pass_room(26, family, v_previous.season_start + interval '1 day' + ordinality * interval '1 minute')
  from unnest(array['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
    'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup']) with ordinality as f(family, ordinality);
  perform pg_temp.pass_room(27, 'worldcup', v_previous.season_start + interval '1 day');
  perform pg_temp.assert_true(
    (select count(*) = 2 and min(board.passport_level) > 0
        and max(board.passport_level) filter (where board.user_id = pg_temp.pass_user(26))
          > max(board.passport_level) filter (where board.user_id = pg_temp.pass_user(27))
        and bool_and(coalesce(board.passport_level = live.passport_level
          and board.passport_all_competitions = live.passport_all_competitions, false))
      from public.multiplayer_previous_season_ranking(100, null, 0) board
      join public.multiplayer_season_ranking_rows_for_window(
        v_previous.season_start, v_previous.season_end, v_previous.season_key) live on live.user_id = board.user_id
      where board.user_id in (pg_temp.pass_user(26), pg_temp.pass_user(27)))
      and not exists (
        select 1 from public.multiplayer_season_ranking_snapshots snapshots
        where snapshots.season_key = v_previous.season_key),
    'the board of a season that is not closed yet gives the level and the seal of the live ranking');
  delete from public.multiplayer_rooms where code = 'DBPASSOPEN';
  delete from public.multiplayer_results where room_code = 'DBPASSMILES';
  delete from public.multiplayer_season_closures;
  perform pg_temp.assert_true(
    (select count(*) >= 0 from public.multiplayer_season_ranking_rows_for_window('2026-10-19T03:00:00Z', '2026-11-09T03:00:00Z', '2026-10-19')),
    'the live ranking of a closed season answers');

  execute (select definition from pass_start_definition);
  perform pg_temp.assert_true(
    pg_get_functiondef('public.multiplayer_pass_starts_at()'::regprocedure) = (select definition from pass_start_definition),
    'the test puts back the real start of the miles');
end;
$$;

-- 7. Who may call what.
select pg_temp.assert_true(
  has_function_privilege('authenticated', 'public.multiplayer_pass_status()', 'execute')
    and not has_function_privilege('anon', 'public.multiplayer_pass_status()', 'execute')
    and not exists (
      select 1 from unnest(array[
        'public.multiplayer_pass_starts_at()', 'public.multiplayer_pass_rules()',
        'public.multiplayer_pass_required_families(timestamptz)', 'public.multiplayer_pass_level(bigint)',
        'public.multiplayer_pass_level_miles(integer)', 'public.multiplayer_pass_bonus(integer)',
        'public.multiplayer_pass_rows_for_users(timestamptz, timestamptz, uuid[])',
        'public.grant_multiplayer_pass_season_medals(integer)',
        'public.multiplayer_season_portfolio_rows_for_users(timestamptz, timestamptz, text, uuid[])',
        'public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text)',
        'public.multiplayer_season_ranking_rows()',
        'public.multiplayer_season_ranking_rows_cached(timestamptz, timestamptz, text)',
        'public.release_multiplayer_season_rewards(integer)',
        'public.award_multiplayer_season_rewards_with_global_lock()'
      ]) signature
      cross join unnest(array['anon', 'authenticated']) role_name
      where has_function_privilege(role_name, signature, 'execute')
    )
    and has_function_privilege('anon', 'public.multiplayer_season_ranking(integer, uuid, integer)', 'execute')
    and has_function_privilege('authenticated', 'public.multiplayer_season_ranking(integer, uuid, integer)', 'execute')
    and has_function_privilege('anon', 'public.multiplayer_previous_season_ranking(integer, uuid, integer)', 'execute')
    and has_function_privilege('authenticated', 'public.multiplayer_previous_season_ranking(integer, uuid, integer)', 'execute'),
  'only the status of the caller is open to a signed-in player; the boards stay public and the rest is the server''s');

rollback;
