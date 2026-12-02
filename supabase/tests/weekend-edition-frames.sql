\set ON_ERROR_STOP on
-- The frames of the Weekend League editions that settled without them (0190), applied on editions
-- that need it. scripts/verify-migrations.mjs replaces each "@migration" line below with the text of
-- that migration, so what runs here is the migration file itself, not a copy of its statements. Run
-- without that step, nothing is applied and the first assertion after the marker fails.
-- One transaction, rolled back.
begin;
select set_config('request.jwt.claims','{"role":"service_role"}',true);

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'db:verify assertion failed: %', p_name using errcode = 'P0001';
  end if;
end;
$$;

-- The awards and the featured medals, to compare before and after an application.
create function pg_temp.frame_state()
returns table(kind text, id text, owner uuid, key text, season text, rank integer, stamp timestamptz)
language sql
as $$
  select 'award', a.id::text, a.user_id, a.medal_key, a.season_key, a.final_rank, a.awarded_at from public.multiplayer_medal_awards a
  union all
  select 'loadout', l.award_id::text, l.user_id, null, null, null, null from public.multiplayer_medal_loadouts l
  union all
  select 'featured', null, p.id, p.club_identity->>'featuredMedalKey', null, null, null from public.profiles p where p.club_identity ? 'featuredMedalKey'
  union all
  select 'reward', r.event_id, r.user_id, r.reward, null, null, r.granted_at from public.weekend_league_rewards r
$$;

-- The migration already ran once, on the database the migrations built (no settled edition).
do $$
begin
  perform pg_temp.assert_true(
    not exists (select 1 from public.multiplayer_medal_awards where medal_key ~ '^weekend_00[5-8]_'),
    '0190 awarded nothing on a database without settled editions');
  perform pg_temp.assert_true(
    (select count(*) = 1 from pg_trigger where tgrelid = 'public.weekend_league_events'::regclass and tgname = 'weekend_edition_frames_after_settlement' and not tgisinternal),
    '0190 left one settlement trigger');
end;
$$;

-- Fixtures: FDS #5, #6 and #7 as production has them, settled by settle_weekend_league with nothing
-- after it: a reward, the generic weekend_champion award of the champion, and room results. FDS #8
-- is closed and not settled yet.
insert into public.weekend_league_events (id, starts_at, ends_at, patron_cutoff_at, enabled, settled_at) values
  ('weekend-20261030', '2026-10-30 08:00-03', '2026-11-01 21:00-03', '2026-10-30 08:00-03', true, '2026-11-01 21:01-03'),
  ('weekend-20261106', '2026-11-06 08:00-03', '2026-11-08 21:00-03', '2026-11-06 08:00-03', true, '2026-11-08 21:01-03'),
  ('weekend-20261113', '2026-11-13 08:00-03', '2026-11-15 21:00-03', '2026-11-13 08:00-03', true, '2026-11-15 21:01-03'),
  ('weekend-20261120', '2026-11-20 08:00-03', '2026-11-22 21:00-03', '2026-11-20 08:00-03', true, null)
on conflict (id) do update set starts_at = excluded.starts_at, ends_at = excluded.ends_at,
  patron_cutoff_at = excluded.patron_cutoff_at, enabled = true, settled_at = excluded.settled_at;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000019001', 'fds-double-champion@test.local'),
  ('00000000-0000-4000-8000-000000019002', 'fds-champion-7@test.local'),
  ('00000000-0000-4000-8000-000000019003', 'fds-participant@test.local'),
  ('00000000-0000-4000-8000-000000019004', 'fds-queue-only@test.local'),
  ('00000000-0000-4000-8000-000000019005', 'fds-champion-8@test.local');
insert into public.profiles (id)
select id from auth.users where email like 'fds-%@test.local'
on conflict do nothing;

create function pg_temp.result(p_user uuid, p_event text, p_code text, p_rank integer, p_verified boolean)
returns void
language sql
as $$
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank,
    engine_version, server_verified, human_count, weekend_event_id
  ) values (gen_random_uuid(), p_code, 'weekend', p_user, 'FDS fixture', p_rank, 7, p_verified, 2, p_event)
$$;

-- 9001 won FDS #5 and #6, wears the frame of the FDS #5 title and features the generic medal.
insert into public.weekend_league_rewards (event_id, user_id, reward) values
  ('weekend-20261030', '00000000-0000-4000-8000-000000019001', 'pix_50'),
  ('weekend-20261106', '00000000-0000-4000-8000-000000019001', 'patron_month'),
  ('weekend-20261113', '00000000-0000-4000-8000-000000019002', 'member_month');
insert into public.multiplayer_medal_awards (id, user_id, medal_key, season_key, final_rank, awarded_at) values
  ('00000000-0000-4000-8000-0000000190a5', '00000000-0000-4000-8000-000000019001', 'weekend_champion', 'weekend-20261030', 1, '2026-11-01 21:01-03'),
  ('00000000-0000-4000-8000-0000000190a6', '00000000-0000-4000-8000-000000019001', 'weekend_champion', 'weekend-20261106', 1, '2026-11-08 21:01-03'),
  -- 9002 won FDS #7, wears and features a medal of another kind.
  ('00000000-0000-4000-8000-0000000190a7', '00000000-0000-4000-8000-000000019002', 'weekend_champion', 'weekend-20261113', 1, '2026-11-15 21:01-03'),
  ('00000000-0000-4000-8000-0000000190b7', '00000000-0000-4000-8000-000000019002', 'v3_participant', 'pre-passport-v3', null, '2026-08-01 12:00-03'),
  -- 9003 holds the generic award of an edition from outside the series. It must stay as it is.
  ('00000000-0000-4000-8000-0000000190c3', '00000000-0000-4000-8000-000000019003', 'weekend_champion', 'weekend-qa-other', 1, '2026-10-20 12:00-03');
insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key) values
  ('00000000-0000-4000-8000-000000019001', '00000000-0000-4000-8000-0000000190a5', 'medal'),
  ('00000000-0000-4000-8000-000000019002', '00000000-0000-4000-8000-0000000190b7', 'medal');
update public.profiles set club_identity = '{"featuredMedalKey":"weekend_champion"}'::jsonb where id = '00000000-0000-4000-8000-000000019001';
update public.profiles set club_identity = '{"featuredMedalKey":"v3_participant"}'::jsonb where id = '00000000-0000-4000-8000-000000019002';
update public.profiles set club_identity = '{"featuredMedalKey":"weekend_champion"}'::jsonb where id = '00000000-0000-4000-8000-000000019003';

-- Rooms: 9001 played #5 (two rooms) and #6, 9002 played #5 and #7, 9003 played #5 (a result that
-- was not verified) and #7, and FDS #8 already has results. 9004 only queued.
select pg_temp.result('00000000-0000-4000-8000-000000019001', 'weekend-20261030', 'FDS5A', 1, true);
select pg_temp.result('00000000-0000-4000-8000-000000019001', 'weekend-20261030', 'FDS5B', 2, true);
select pg_temp.result('00000000-0000-4000-8000-000000019002', 'weekend-20261030', 'FDS5A', 2, true);
select pg_temp.result('00000000-0000-4000-8000-000000019003', 'weekend-20261030', 'FDS5A', 16, false);
select pg_temp.result('00000000-0000-4000-8000-000000019001', 'weekend-20261106', 'FDS6A', 1, true);
select pg_temp.result('00000000-0000-4000-8000-000000019002', 'weekend-20261113', 'FDS7A', 1, true);
select pg_temp.result('00000000-0000-4000-8000-000000019003', 'weekend-20261113', 'FDS7A', 2, true);
select pg_temp.result('00000000-0000-4000-8000-000000019005', 'weekend-20261120', 'FDS8A', 1, true);
select pg_temp.result('00000000-0000-4000-8000-000000019003', 'weekend-20261120', 'FDS8A', 2, true);
insert into public.weekend_league_entries (event_id, user_id) values
  ('weekend-20261030', '00000000-0000-4000-8000-000000019004'),
  ('weekend-20261113', '00000000-0000-4000-8000-000000019004');

-- @migration 0190_weekend_edition_frames_on_settlement.sql

do $$
begin
  -- Champions: the generic award becomes the frame of its edition and keeps its ID, rank and date.
  perform pg_temp.assert_true(
    (select array_agg(medal_key || ' ' || season_key || ' ' || final_rank || ' ' || to_char(awarded_at at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') order by id)
      = array['weekend_005_champion weekend-20261030 1 01/11 21:01', 'weekend_006_champion weekend-20261106 1 08/11 21:01', 'weekend_007_champion weekend-20261113 1 15/11 21:01']
     from public.multiplayer_medal_awards
     where id in ('00000000-0000-4000-8000-0000000190a5', '00000000-0000-4000-8000-0000000190a6', '00000000-0000-4000-8000-0000000190a7')),
    'each champion award of FDS #5, #6 and #7 becomes the frame of its edition, same ID, rank and date');
  perform pg_temp.assert_true(
    (select count(*) = 3 from public.multiplayer_medal_awards where medal_key ~ '^weekend_\d{3}_champion$'),
    'one champion frame per settled edition, none for FDS #8');
  perform pg_temp.assert_true(
    not exists (select 1 from public.multiplayer_medal_awards where medal_key = 'weekend_champion' and season_key in ('weekend-20261030', 'weekend-20261106', 'weekend-20261113')),
    'no generic champion award left in FDS #5, #6 and #7');
  perform pg_temp.assert_true(
    (select medal_key = 'weekend_champion' and season_key = 'weekend-qa-other' from public.multiplayer_medal_awards where id = '00000000-0000-4000-8000-0000000190c3'),
    'the generic award of another edition stays');
  -- Loadouts and featured medals.
  perform pg_temp.assert_true(
    (select award_id = '00000000-0000-4000-8000-0000000190a5' from public.multiplayer_medal_loadouts where user_id = '00000000-0000-4000-8000-000000019001')
    and (select award_id = '00000000-0000-4000-8000-0000000190b7' from public.multiplayer_medal_loadouts where user_id = '00000000-0000-4000-8000-000000019002'),
    'the equipped frames stay equipped');
  perform pg_temp.assert_true(
    (select club_identity->>'featuredMedalKey' = 'weekend_005_champion' from public.profiles where id = '00000000-0000-4000-8000-000000019001'),
    'the featured generic medal of a two-time champion takes its first edition');
  perform pg_temp.assert_true(
    (select club_identity->>'featuredMedalKey' = 'v3_participant' from public.profiles where id = '00000000-0000-4000-8000-000000019002'),
    'a featured medal of another kind stays');
  perform pg_temp.assert_true(
    (select club_identity->>'featuredMedalKey' = 'weekend_champion' from public.profiles where id = '00000000-0000-4000-8000-000000019003'),
    'the featured generic medal of a player who won none of these editions stays');
  -- Participants: every recorded result, verified or not, once per edition, without a rank.
  perform pg_temp.assert_true(
    (select array_agg(medal_key || ' ' || right(user_id::text, 4) order by medal_key, user_id)
      = array['weekend_005_participant 9001', 'weekend_005_participant 9002', 'weekend_005_participant 9003',
              'weekend_006_participant 9001', 'weekend_007_participant 9002', 'weekend_007_participant 9003']
     from public.multiplayer_medal_awards where medal_key ~ '^weekend_\d{3}_participant$' and final_rank is null),
    'every player with a recorded result gets the participant frame of each edition played, once');
  perform pg_temp.assert_true(
    not exists (select 1 from public.multiplayer_medal_awards where medal_key ~ '^weekend_\d{3}_participant$'
      and season_key <> 'weekend-2026' || case substr(medal_key, 9, 3) when '005' then '1030' when '006' then '1106' when '007' then '1113' end),
    'each participant frame carries the event of its edition');
  perform pg_temp.assert_true(
    not exists (select 1 from public.multiplayer_medal_awards where user_id = '00000000-0000-4000-8000-000000019004'),
    'a queue-only player gets no frame');
  perform pg_temp.assert_true(
    not exists (select 1 from public.multiplayer_medal_awards where season_key = 'weekend-20261120'),
    'FDS #8 gets nothing before it settles');
  -- No financial reward changes.
  perform pg_temp.assert_true(
    (select array_agg(event_id || ' ' || right(user_id::text, 4) || ' ' || reward || ' ' || (pix_paid_at is null) order by event_id)
      = array['weekend-20261030 9001 pix_50 true', 'weekend-20261106 9001 patron_month true', 'weekend-20261113 9002 member_month true']
     from public.weekend_league_rewards where event_id ~ '^weekend-202611|^weekend-20261030$'),
    'the rewards of the editions stay as they were');
end;
$$;

-- FDS #8 settles after the migration: the trigger the migration created gives its frames.
do $$
begin
  insert into public.weekend_league_rewards (event_id, user_id, reward) values ('weekend-20261120', '00000000-0000-4000-8000-000000019005', 'member_month');
  insert into public.multiplayer_medal_awards (id, user_id, medal_key, season_key, final_rank)
  values ('00000000-0000-4000-8000-0000000190a8', '00000000-0000-4000-8000-000000019005', 'weekend_champion', 'weekend-20261120', 1);
  update public.weekend_league_events set settled_at = now() where id = 'weekend-20261120';
  perform pg_temp.assert_true(
    (select medal_key = 'weekend_008_champion' from public.multiplayer_medal_awards where id = '00000000-0000-4000-8000-0000000190a8'),
    'the settlement of FDS #8 turns its champion award into the FDS #8 frame');
  perform pg_temp.assert_true(
    (select array_agg(right(user_id::text, 4) order by user_id) = array['9003', '9005']
     from public.multiplayer_medal_awards where medal_key = 'weekend_008_participant' and season_key = 'weekend-20261120'),
    'the settlement of FDS #8 gives its participant frames');
end;
$$;

-- A second application changes nothing: no award, loadout, featured medal or reward is written.
create temp table frame_state_before as select * from pg_temp.frame_state();

-- @migration 0190_weekend_edition_frames_on_settlement.sql

do $$
begin
  perform pg_temp.assert_true(
    not exists (select * from frame_state_before except select * from pg_temp.frame_state())
    and not exists (select * from pg_temp.frame_state() except select * from frame_state_before)
    and (select count(*) from frame_state_before) = (select count(*) from pg_temp.frame_state()),
    'a second application of 0190 changes no award, loadout, featured medal or reward');
  perform pg_temp.assert_true(
    (select count(*) = 1 from pg_trigger where tgrelid = 'public.weekend_league_events'::regclass and tgname = 'weekend_edition_frames_after_settlement' and not tgisinternal),
    'a second application of 0190 leaves one settlement trigger');
end;
$$;

rollback;
