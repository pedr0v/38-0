\set ON_ERROR_STOP on
-- 0212: multiplayer_passport_status reads only the rooms of the caller.
--   1. It answers what the body of 0210 answers, for every player of the fixture and on both sides
--      of the start of season 7. The body of 0210 is not copied here: the `@migration` line below
--      applies that migration again inside this transaction, and the rollback takes it away.
--   2. It does not walk the results of the rooms the caller did not play, which is what 0210 did.
begin;

create function pg_temp.passport_check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'Passport own rooms: %', label; end if;
end $$;

-- The start of season 7 moves, so the test does not depend on the day of the run (now() does not
-- move inside this transaction).
create function pg_temp.passport_engine_v8_starts(p_from_now interval) returns void language plpgsql as $$
begin
  execute format(
    'create or replace function public.engine_version_starts_at(p_engine_version integer)
     returns timestamptz language sql stable set search_path = '''' as
     $start$ select case when p_engine_version = 8 then now() + %L::interval end $start$',
    p_from_now);
end;
$$;

-- Players 1 to 12 play. Player 13 has no result. Player 14 only has results that do not count.
-- Player 15 played three rooms: the read of a light player is measured on it.
create temporary table passport_players on commit drop as
select ('00000000-0000-4000-8000-0000002120' || lpad(i::text, 2, '0'))::uuid as id, i
from generate_series(1, 15) i;
insert into auth.users (id, email)
select id, 'passport-own-rooms-' || i || '@test.local' from passport_players;
insert into public.profiles (id, display_name)
select id, 'Own rooms ' || i from passport_players
on conflict (id) do update set display_name = excluded.display_name;

create temporary table passport_window on commit drop as
select season_start, season_end from public.multiplayer_current_season_window();

-- Twenty competitions (the pages of the Passport), ten rooms each.
create temporary table passport_rooms on commit drop as
select md5('passport-own-room-' || competition || '-' || n)::uuid as id, competition, n,
  abs(hashtext('passport-own-room-' || competition || '-' || n)) as room_hash
from unnest(array['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
  'english', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls', 'champions', 'libertadores', 'euro',
  'copaamerica', 'clubworldcup', 'sudamericana', 'weekend']) competition
cross join generate_series(1, 10) n;

-- The triggers of the table (the Weekend multiplier stamp, the e-mail queue) would rewrite or
-- follow these synthetic rows, and the rows of the last block belong to no account.
set local session_replication_role = replica;

-- A seat is a player in a room. About half of the players sit in each room. The shapes that the
-- old read and the new one must treat alike, by room number:
--   n = 1: the whole room has 3 humans, so none of its results counts;
--   n = 2: the room started in the previous season;
--   n = 3: some seats have no season start and take the date of the result; one in three of those
--          fell in the previous season, so one room has results of two seasons;
--   n = 4: some seats are not verified, or come from engine 1, with the best finishes of the room:
--          a result that does not count must not push the others down;
--   n = 6: some seats were stored with 3 humans, again with the best finishes of the room;
--   any n: final ranks from 1 to 6, so ties are common.
insert into public.multiplayer_results (room_id, room_code, user_id, display_name, competition, final_rank, human_count,
  engine_version, server_verified, season_started_at, created_at, stars, encyclopedia, wins, draws, losses, gf, ga,
  camp_pts, camp_max_pts, top_scorer, top_assister, best_squad, weekend_points_multiplier)
select room.id, 'OWNROOMS', player.id, 'Own rooms ' || player.i, room.competition,
  case when (room.n = 4 and seat.h % 3 = 0) or (room.n = 6 and seat.h % 4 = 0) then 1 else 1 + (seat.h / 7) % 6 end,
  case when room.n = 1 or (room.n = 6 and seat.h % 4 = 0) then 3 else 4 + room.room_hash % 20 end,
  case when room.n = 4 and seat.h % 3 = 0 and seat.h % 2 = 0 then 1 else 7 end,
  not (room.n = 4 and seat.h % 3 = 0 and seat.h % 2 = 1),
  case
    when room.n = 2 then season.season_start - interval '5 days'
    when room.n = 3 and seat.h % 2 = 0 then null
    else season.season_start + make_interval(hours => room.n)
  end,
  case
    when room.n = 2 then season.season_start - interval '5 days' + make_interval(mins => seat.h % 50)
    when room.n = 3 and seat.h % 6 = 0 then season.season_start - interval '2 hours'
    else season.season_start + make_interval(hours => room.n, mins => seat.h % 50)
  end,
  (room.n / 2) % 4 in (1, 3), (room.n / 2) % 4 in (2, 3),
  seat.h % 7, (seat.h / 11) % 3, (seat.h / 13) % 3, seat.h % 25, (seat.h / 3) % 15,
  (seat.h % 7) * 3 + (seat.h / 11) % 3, 24,
  seat.h % 5 = 0, seat.h % 9 = 0, seat.h % 4 = 0,
  case when room.competition = 'weekend' then 1.5 else 1 end
from passport_rooms room
cross join passport_players player
cross join passport_window season
cross join lateral (select abs(hashtext(room.id::text || player.id::text)) as h) seat
where (player.i <= 12 and seat.h % 100 < 55)
  -- Player 14: only rooms of 3 humans and rooms of the previous season.
  or (player.i = 14 and room.n in (1, 2))
  -- Player 15: three rooms of the season.
  or (player.i = 15 and room.competition in ('worldcup', 'champions', 'mls') and room.n = 5);

-- Rooms that no fixture player sat in: results of the season that count, on which the old read spent
-- its time. No account owns them (the foreign key is off with the triggers above).
insert into public.multiplayer_results (room_id, room_code, user_id, display_name, competition, final_rank, human_count,
  engine_version, server_verified, season_started_at, created_at, stars, encyclopedia, wins, draws, losses, gf, ga,
  camp_pts, camp_max_pts)
select md5('passport-other-room-' || (n / 8))::uuid, 'OTHERS', md5('passport-other-player-' || n)::uuid, 'Other ' || n,
  'worldcup', 1 + n % 8, 8, 7, true,
  season.season_start + interval '1 hour', season.season_start + interval '2 hours',
  false, false, 5, 2, 1, 20, 7, 17, 24
from generate_series(1, 60000) n
cross join passport_window season;

set local session_replication_role = origin;

-- The planner reads the statistics of the table, as it does in production: without them it takes
-- these rows for a handful and picks its indexes blindly.
analyze public.multiplayer_results;

-- The fixture has the shapes above.
select pg_temp.passport_check(
  (select count(*) from public.multiplayer_results where room_code = 'OWNROOMS') > 800,
  'the fixture has more than 800 results');
select pg_temp.passport_check(
  exists (
    select 1 from public.multiplayer_results results cross join passport_window season
    where results.room_code = 'OWNROOMS'
    group by results.room_id
    having count(*) filter (where coalesce(results.season_started_at, results.created_at) >= season.season_start) > 0
      and count(*) filter (where coalesce(results.season_started_at, results.created_at) < season.season_start) > 0
  ),
  'the fixture has a room with results of two seasons');
select pg_temp.passport_check(
  exists (
    select 1 from public.multiplayer_results results
    where results.room_code = 'OWNROOMS'
    group by results.room_id
    having count(*) filter (where results.final_rank = 1 and results.server_verified is not true) > 0
      and count(*) filter (where results.final_rank = 1 and results.engine_version < 2) > 0
      and count(*) filter (where results.server_verified is true and results.engine_version >= 2) > 1
  ),
  'the fixture has a room where results that are not verified and results of engine 1 finished first');
select pg_temp.passport_check(
  exists (
    select 1 from public.multiplayer_results results
    where results.room_code = 'OWNROOMS'
    group by results.room_id
    having count(*) filter (where results.final_rank = 1 and results.human_count < 4) > 0
      and count(*) filter (where results.human_count >= 4) > 1
  ),
  'the fixture has a room where a result stored with 3 humans finished first');
select pg_temp.passport_check(
  exists (
    select 1 from public.multiplayer_results results
    where results.room_code = 'OWNROOMS' and results.server_verified is true and results.engine_version >= 2
    group by results.room_id, results.final_rank
    having count(*) > 1
  ),
  'the fixture has ties');

-- One answer per player and side of the start of season 7. A caller with no session is the last one.
create temporary table passport_answers (
  body text not null,
  gate text not null,
  player integer not null,
  page bigint not null,
  answer jsonb not null
) on commit drop;

create function pg_temp.passport_collect(p_body text) returns void language plpgsql as $$
declare
  v_gate text;
  v_player record;
begin
  foreach v_gate in array array['closed', 'open'] loop
    perform pg_temp.passport_engine_v8_starts(case v_gate when 'closed' then interval '1 day' else interval '-1 day' end);
    for v_player in
      select players.i, players.id from passport_players players
      union all select 0, null
      order by 1
    loop
      perform set_config('request.jwt.claims',
        case when v_player.id is null then '{"role":"authenticated"}'
          else json_build_object('role', 'authenticated', 'sub', v_player.id)::text end,
        true);
      insert into passport_answers (body, gate, player, page, answer)
      select p_body, v_gate, v_player.i, answered.page, to_jsonb(answered) - 'page'
      from public.multiplayer_passport_status() with ordinality as answered(
        family, best_points, second_points, third_points, contribution_points, rooms_played, titles,
        normal_completed, encyclopedia_completed, stars_completed, completed, mastered, season_key, season_ends_at, page);
    end loop;
  end loop;
end;
$$;

-- How many pages of the database one call reads, for one player. The first call fills the caches
-- of the session, so the count is the one of the read itself.
create function pg_temp.passport_pages_read(p_player integer) returns bigint language plpgsql as $$
declare
  v_plan json;
begin
  perform set_config('request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', (select id from passport_players where i = p_player))::text, true);
  perform count(*) from public.multiplayer_passport_status();
  execute 'explain (analyze, buffers, format json) select * from public.multiplayer_passport_status()' into v_plan;
  return coalesce((v_plan -> 0 -> 'Plan' ->> 'Shared Hit Blocks')::bigint, 0)
    + coalesce((v_plan -> 0 -> 'Plan' ->> 'Shared Read Blocks')::bigint, 0);
end;
$$;

create temporary table passport_reads (body text primary key, light_player bigint not null, busy_player bigint not null) on commit drop;

-- 0212, as the migrations left it.
select pg_temp.passport_collect('0212');
insert into passport_reads select '0212', pg_temp.passport_pages_read(15), pg_temp.passport_pages_read(1);

-- The body before 0212. 0210 also re-creates multiplayer_season_portfolio_rows_for_users with the
-- columns it had then, and 0225 gave that function three more: it is dropped first, so the
-- CREATE OR REPLACE of 0210 can run (the rollback brings the one of 0225 back). This test reads
-- only the Passport status.
drop function public.multiplayer_season_portfolio_rows_for_users(timestamptz, timestamptz, text, uuid[]);
-- @migration 0210_league_room_passport_pages.sql

select pg_temp.passport_collect('0210');
insert into passport_reads select '0210', pg_temp.passport_pages_read(15), pg_temp.passport_pages_read(1);

do $$
declare
  -- The pages that hold the results of this fixture (the table of a database that ran this file
  -- before also holds the pages of the rows rolled back then).
  v_result_pages bigint := (select count(distinct (results.ctid::text::point)[0]) from public.multiplayer_results results);
  v_new record;
  v_old record;
begin
  -- 1. The same answer, row by row and in the same page order.
  perform pg_temp.passport_check(
    (select count(*) from passport_answers where body = '0212') = (select count(*) from passport_answers where body = '0210')
      and not exists (
        select gate, player, page, answer from passport_answers where body = '0212'
        except
        select gate, player, page, answer from passport_answers where body = '0210')
      and not exists (
        select gate, player, page, answer from passport_answers where body = '0210'
        except
        select gate, player, page, answer from passport_answers where body = '0212'),
    'every player gets the answer of the body of 0210');

  -- What was compared: 15 players with a session on each side of the start of season 7 (13 and 20
  -- pages), nothing for a caller with no session, and real scores.
  perform pg_temp.passport_check(
    (select count(*) from passport_answers where body = '0212') = 15 * 13 + 15 * 20
      and not exists (select 1 from passport_answers where player = 0),
    'the answers hold 13 pages before season 7 and 20 from it on, and none without a session');
  perform pg_temp.passport_check(
    (select count(*) from passport_answers
      where body = '0212' and gate = 'open' and (answer ->> 'rooms_played')::integer > 0) > 200
      and (select count(distinct answer ->> 'contribution_points') from passport_answers where body = '0212') > 100
      and (select count(distinct answer ->> 'family') from passport_answers
        where body = '0212' and (answer ->> 'rooms_played')::integer > 0) = 20
      and exists (select 1 from passport_answers where body = '0212' and (answer ->> 'mastered')::boolean)
      and exists (select 1 from passport_answers where body = '0212' and (answer ->> 'titles')::integer > 0)
      and exists (select 1 from passport_answers where body = '0212' and (answer ->> 'third_points')::integer > 0),
    'the compared answers have rooms on every page, scores, titles and a mastered page');
  perform pg_temp.passport_check(
    not exists (
      select 1 from passport_answers
      where body = '0212' and player in (13, 14) and (answer ->> 'rooms_played')::integer > 0)
      and (select sum((answer ->> 'rooms_played')::integer) from passport_answers
        where body = '0212' and gate = 'open' and player = 15) = 3,
    'a player without a counted result has empty pages, and the light player has three rooms');

  -- 2. The read. 0210 walked every result of the table whatever the player. 0212 reads the rooms
  -- of the caller: far fewer pages for a player of three rooms, and still fewer for a player of
  -- some ninety rooms.
  select * into v_new from passport_reads where body = '0212';
  select * into v_old from passport_reads where body = '0210';
  perform pg_temp.passport_check(v_result_pages > 1000, 'the results of the fixture fill more than 1000 pages');
  perform pg_temp.passport_check(
    v_old.light_player >= v_result_pages and v_old.busy_player >= v_result_pages,
    format('the body of 0210 reads every page of results (%s and %s pages read, %s pages of results)',
      v_old.light_player, v_old.busy_player, v_result_pages));
  perform pg_temp.passport_check(
    v_new.light_player * 4 < v_result_pages,
    format('a player of three rooms reads less than a quarter of the pages of results (%s pages read, %s pages of results)',
      v_new.light_player, v_result_pages));
  perform pg_temp.passport_check(
    v_new.busy_player * 2 < v_result_pages,
    format('a player of many rooms reads less than half of the pages of results (%s pages read, %s pages of results)',
      v_new.busy_player, v_result_pages));
end;
$$;

rollback;
