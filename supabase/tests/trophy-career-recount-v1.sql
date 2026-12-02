\set ON_ERROR_STOP on
-- The first recount of the multiplayer career counters (0189), applied on accounts that need it.
-- scripts/verify-migrations.mjs replaces each "@migration" line below with the text of that
-- migration, so what runs here is the migration file itself, not a copy of its statement. Run
-- without that step, nothing is applied and the first assertion after the marker fails.
-- One transaction, rolled back.
begin;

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

create function pg_temp.recount_of(p_user uuid)
returns jsonb
language sql
as $$
  select career_recount from public.trophy_room where user_id = p_user
$$;

-- The migration already ran once, on the database the migrations built (no multiplayer rooms).
do $$
begin
  perform pg_temp.assert_true(
    not exists (select 1 from public.trophy_room where career_recount is not null),
    '0189 wrote no record on a database without multiplayer rooms');
end;
$$;

-- Fixtures. Only these rows exist while the test runs.
delete from public.multiplayer_results;
delete from public.trophy_room;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000018901', 'recount-v1-triple@test.local'),
  ('00000000-0000-4000-8000-000000018902', 'recount-v1-clean@test.local'),
  ('00000000-0000-4000-8000-000000018903', 'recount-v1-double@test.local');

create function pg_temp.result(p_user uuid, p_code text, p_competition text, p_rank integer)
returns void
language sql
as $$
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank,
    engine_version, server_verified, human_count, created_at
  ) values (gen_random_uuid(), p_code, p_competition, p_user, 'Recount v1 fixture', p_rank, 7, true, 2, '2026-11-05 12:00+00')
$$;

-- 901: one World Cup room the old client counted three times, won. A solo key next to it.
select pg_temp.result('00000000-0000-4000-8000-000000018901', 'TRIPLE', 'worldcup', 1);
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000018901', '[]',
  '{"campaigns": 4, "titles": 3, "byComp": {"multiplayer|selecoes|worldcup": {"played": 3, "titles": 3}, "single|brasileirao|roundRobin": {"played": 1, "titles": 0}}}');

-- 902: two rooms, two counted. Nothing to fix.
select pg_temp.result('00000000-0000-4000-8000-000000018902', 'CLEAN1', 'champions', 2);
select pg_temp.result('00000000-0000-4000-8000-000000018902', 'CLEAN2', 'champions', 3);
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000018902', '[]',
  '{"campaigns": 2, "titles": 0, "byComp": {"multiplayer|champions|champions": {"played": 2, "titles": 0}}}');

-- 903: one Premier League room counted twice, lost.
select pg_temp.result('00000000-0000-4000-8000-000000018903', 'DOUBLE', 'english', 4);
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000018903', '[]',
  '{"campaigns": 2, "titles": 0, "byComp": {"multiplayer|english|roundRobin": {"played": 2, "titles": 0}}}');

-- Every UPDATE of a trophy_room row from here on, whoever makes it.
create temp table recount_v1_writes (user_id uuid) on commit drop;

create function pg_temp.note_trophy_room_write()
returns trigger
language plpgsql
as $$
begin
  insert into pg_temp.recount_v1_writes (user_id) values (new.user_id);
  return null;
end;
$$;

create trigger recount_v1_test_writes
  after update on public.trophy_room
  for each row execute function pg_temp.note_trophy_room_write();

create temp table recount_v1_careers on commit drop as
  select user_id, career, records from public.trophy_room;

-- First application.
-- @migration 0189_trophy_room_career_recount_v1.sql

do $$
declare
  v_record jsonb := pg_temp.recount_of('00000000-0000-4000-8000-000000018901');
begin
  perform pg_temp.assert_true(
    (select count(*) from pg_temp.recount_v1_writes) = 2,
    format('0189 writes the 2 accounts that need a fix, wrote %s', (select count(*) from pg_temp.recount_v1_writes)));
  perform pg_temp.assert_true(v_record->'version' = '1'::jsonb, '0189 writes version 1: ' || coalesce(v_record::text, 'null'));
  perform pg_temp.assert_true(v_record->>'at' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$', '0189 record time: ' || coalesce(v_record->>'at', 'null'));
  perform pg_temp.assert_true(v_record->'byComp' =
    '{"multiplayer|selecoes|worldcup": {"played": {"base": 3, "fix": 1}, "titles": {"base": 3, "fix": 1}}}'::jsonb,
    'a room counted 3 times gets {base 3, fix 1}: ' || v_record::text);
  perform pg_temp.assert_true(
    pg_temp.recount_of('00000000-0000-4000-8000-000000018903') - 'at' =
      '{"version": 1, "byComp": {"multiplayer|english|roundRobin": {"played": {"base": 2, "fix": 1}, "titles": {"base": 0, "fix": 0}}}}'::jsonb,
    'a room counted twice gets {base 2, fix 1}: ' || coalesce(pg_temp.recount_of('00000000-0000-4000-8000-000000018903')::text, 'null'));
  perform pg_temp.assert_true(pg_temp.recount_of('00000000-0000-4000-8000-000000018902') is null,
    'an account with nothing to fix gets no record');
  perform pg_temp.assert_true(
    not exists (
      select 1 from public.trophy_room t
        join pg_temp.recount_v1_careers b on b.user_id = t.user_id
       where t.career is distinct from b.career or t.records is distinct from b.records),
    '0189 never rewrites career or records');
end;
$$;

create temp table recount_v1_records on commit drop as
  select user_id, career_recount from public.trophy_room;
delete from pg_temp.recount_v1_writes;

-- Second application: the version guard.
-- @migration 0189_trophy_room_career_recount_v1.sql

do $$
begin
  perform pg_temp.assert_true(
    (select count(*) from pg_temp.recount_v1_writes) = 0,
    format('0189 applied again writes 0 rows, wrote %s', (select count(*) from pg_temp.recount_v1_writes)));
  perform pg_temp.assert_true(
    not exists (
      select 1 from public.trophy_room t
        join pg_temp.recount_v1_records b on b.user_id = t.user_id
       where t.career_recount is distinct from b.career_recount),
    '0189 applied again keeps every record');
  perform pg_temp.assert_true(
    (select r.users = 0 from public.recount_trophy_room_multiplayer(1, true) r where r.bucket = 'rows_to_write'),
    'after 0189 a dry run of version 1 has nothing to write');
end;
$$;

rollback;
