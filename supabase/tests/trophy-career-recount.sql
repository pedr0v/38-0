\set ON_ERROR_STOP on
-- Recount of the multiplayer career counters (0176): the competition -> career key map, the recount
-- function (dry run, write, guards, version guard, tombstone, a newer version), its grants and the
-- trigger that keeps trophy_room.career_recount server-only. One transaction, rolled back.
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

-- One bucket of a recount run, as 'users/keys/campaigns/titles'.
create function pg_temp.bucket(p_run jsonb, p_bucket text)
returns text
language sql
as $$
  select format('%s/%s/%s/%s', b->>'users', b->>'keys', b->>'campaigns', b->>'titles')
  from jsonb_array_elements(p_run) b
  where b->>'bucket' = p_bucket
$$;

create function pg_temp.recount(p_version integer, p_dry_run boolean)
returns jsonb
language sql
as $$
  select jsonb_agg(to_jsonb(r)) from public.recount_trophy_room_multiplayer(p_version, p_dry_run) r
$$;

create function pg_temp.recount_of(p_user uuid)
returns jsonb
language sql
as $$
  select career_recount from public.trophy_room where user_id = p_user
$$;

-- The map: every competition multiplayer_results accepts has a career key, and that key is the
-- league and mode multiplayer_rooms_check gives the competition's rooms.
do $$
declare
  v_results text[];
  v_rooms text[];
  v_missing text;
  v_mismatch text;
begin
  select array_agg(m[1] order by m[1])
    into v_results
    from pg_constraint con
   cross join lateral regexp_matches(pg_get_constraintdef(con.oid), '''([a-z0-9_]+)''::text', 'g') as m
   where con.conrelid = 'public.multiplayer_results'::regclass
     and con.conname = 'multiplayer_results_competition_check';
  perform pg_temp.assert_true(cardinality(v_results) >= 13,
    format('multiplayer_results_competition_check lists the competitions, read %s', v_results));
  select string_agg(c, ', ') into v_missing from unnest(v_results) c
   where public.trophy_room_mp_career_key(c) is null;
  perform pg_temp.assert_true(v_missing is null, 'competitions without a career key: ' || coalesce(v_missing, ''));

  select array_agg(room.competition order by room.competition),
         string_agg(format('%s -> %s (rooms: %s|%s)', room.competition,
           public.trophy_room_mp_career_key(room.competition), room.league, room.mode), '; ')
           filter (where public.trophy_room_mp_career_key(room.competition) is distinct from room.league || '|' || room.mode)
    into v_rooms, v_mismatch
    from (
      select substring(part from 'competition = ''([a-z0-9_]+)''') as competition,
             substring(part from 'league = ''([a-z0-9_]+)''') as league,
             substring(part from 'mode = ''([A-Za-z0-9_]+)''') as mode
        from pg_constraint con
       cross join lateral regexp_split_to_table(pg_get_constraintdef(con.oid), ' OR ') as part
       where con.conrelid = 'public.multiplayer_rooms'::regclass
         and con.conname = 'multiplayer_rooms_check'
    ) room
   where room.competition is not null;
  perform pg_temp.assert_true(v_rooms = v_results,
    format('multiplayer_rooms_check covers the competitions of multiplayer_results: %s vs %s', v_rooms, v_results));
  perform pg_temp.assert_true(v_mismatch is null, 'career keys that differ from the room league|mode: ' || coalesce(v_mismatch, ''));

  perform pg_temp.assert_true(public.trophy_room_mp_career_key('weekend') = 'brasileirao|copadobrasil',
    'a Weekend League room counts as Copa do Brasil');
  perform pg_temp.assert_true(public.trophy_room_mp_career_key('futuro') is null, 'an unknown competition has no key');
end;
$$;

-- Grants: only service_role runs the recount and the map; nobody calls the trigger function.
do $$
begin
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.recount_trophy_room_multiplayer(integer, boolean)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.recount_trophy_room_multiplayer(integer, boolean)', 'EXECUTE')
      and not has_function_privilege('public', 'public.recount_trophy_room_multiplayer(integer, boolean)', 'EXECUTE')
      and has_function_privilege('service_role', 'public.recount_trophy_room_multiplayer(integer, boolean)', 'EXECUTE'),
    'recount_trophy_room_multiplayer is executable by service_role only');
  perform pg_temp.assert_true(
    (select p.prosecdef and p.proconfig = array['search_path=""']
       from pg_proc p where p.oid = 'public.recount_trophy_room_multiplayer(integer, boolean)'::regprocedure),
    'recount_trophy_room_multiplayer is security definer with an empty search_path');
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.trophy_room_mp_career_key(text)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.trophy_room_mp_career_key(text)', 'EXECUTE')
      and has_function_privilege('service_role', 'public.trophy_room_mp_career_key(text)', 'EXECUTE'),
    'trophy_room_mp_career_key is executable by service_role only');
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.trophy_room_keep_career_recount()', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.trophy_room_keep_career_recount()', 'EXECUTE')
      and not has_function_privilege('public', 'public.trophy_room_keep_career_recount()', 'EXECUTE'),
    'the trigger function is closed to the browser roles');
end;
$$;

-- anon and authenticated really get permission denied (42501), not just a false privilege check.
do $$
declare
  v_role text;
  v_state text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    v_state := 'no error';
    begin
      execute format('set local role %I', v_role);
      perform public.recount_trophy_room_multiplayer(1, true);
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate;
    end;
    reset role;
    perform pg_temp.assert_true(v_state = '42501', format('%s calling the recount gets 42501, got %s', v_role, v_state));
  end loop;
end;
$$;

-- Fixtures. Only these rows exist while the test runs.
delete from public.multiplayer_results;
delete from public.trophy_room;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000017601', 'recount-triple@test.local'),
  ('00000000-0000-4000-8000-000000017602', 'recount-g1@test.local'),
  ('00000000-0000-4000-8000-000000017603', 'recount-g2@test.local'),
  ('00000000-0000-4000-8000-000000017604', 'recount-g3@test.local'),
  ('00000000-0000-4000-8000-000000017605', 'recount-wall@test.local'),
  ('00000000-0000-4000-8000-000000017606', 'recount-title-gap@test.local'),
  ('00000000-0000-4000-8000-000000017607', 'recount-tombstone@test.local'),
  ('00000000-0000-4000-8000-000000017608', 'recount-residual@test.local'),
  ('00000000-0000-4000-8000-000000017609', 'recount-v2@test.local'),
  ('00000000-0000-4000-8000-000000017610', 'recount-new-row@test.local'),
  ('00000000-0000-4000-8000-000000017611', 'recount-title-cap@test.local'),
  ('00000000-0000-4000-8000-000000017612', 'recount-g2-first-row@test.local'),
  ('00000000-0000-4000-8000-000000017613', 'recount-anon-row@test.local'),
  ('00000000-0000-4000-8000-000000017614', 'recount-new-role-row@test.local');

create function pg_temp.result(p_user uuid, p_code text, p_competition text, p_rank integer, p_at timestamptz)
returns void
language sql
as $$
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank,
    engine_version, server_verified, human_count, created_at
  ) values (gen_random_uuid(), p_code, p_competition, p_user, 'Recount fixture', p_rank, 7, true, 2, p_at)
$$;

create function pg_temp.card(p_code text, p_league text, p_mode text, p_outcome text, p_date text)
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'kind', 'multiplayer', 'teamName', 'Recount fixture', 'league', p_league, 'mode', p_mode,
    'w', 1, 'd', 0, 'l', 1, 'outcome', p_outcome, 'date', p_date, 'roomCode', p_code)
$$;

-- 601: one World Cup room the old client counted three times, won.
select pg_temp.result('00000000-0000-4000-8000-000000017601', 'TRIPLE', 'worldcup', 1, '2026-11-05 12:00+00');
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000017601',
  jsonb_build_array(pg_temp.card('TRIPLE', 'selecoes', 'worldcup', 'CAMPEÃO', '2026-11-05')),
  '{"campaigns": 4, "games": 28, "wins": 20, "draws": 4, "losses": 4, "titles": 3, "unbeaten": 1, "perfects": 0, "bestStreak": 5,
    "byComp": {"multiplayer|selecoes|worldcup": {"played": 3, "titles": 3}, "single|brasileirao|roundRobin": {"played": 1, "titles": 0}}}');

-- 602 (G1): no multiplayer_results row at all, two wall cards.
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000017602',
  jsonb_build_array(pg_temp.card('G1AAAA', 'selecoes', 'worldcup', 'ELIMINADO', '2026-08-01'),
                    pg_temp.card('G1BBBB', 'selecoes', 'worldcup', 'ELIMINADO', '2026-08-02')),
  '{"campaigns": 5, "byComp": {"multiplayer|selecoes|worldcup": {"played": 5, "titles": 0}}}');

-- 603 (G2): an early player with a full wall (20 rooms, 5 of them from 02/07 without a row).
-- Pontos corridos (a pre-table key) keeps its excess; the Premier League key is fixed.
select pg_temp.result('00000000-0000-4000-8000-000000017603', format('E%s', lpad(i::text, 5, '0')), 'brasileirao', 9, '2026-07-10 12:00+00')
  from generate_series(1, 10) i;
select pg_temp.result('00000000-0000-4000-8000-000000017603', format('N%s', lpad(i::text, 5, '0')), 'english', 9, '2026-07-10 12:00+00')
  from generate_series(1, 5) i;
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000017603',
  (select jsonb_agg(card) from (
     select pg_temp.card(format('E%s', lpad(i::text, 5, '0')), 'brasileirao', 'roundRobin', 'SEM TÍTULO', '2026-07-10') as card
       from generate_series(1, 10) i
     union all
     select pg_temp.card(format('N%s', lpad(i::text, 5, '0')), 'english', 'roundRobin', 'SEM TÍTULO', '2026-07-10')
       from generate_series(1, 5) i
     union all
     select pg_temp.card(format('P%s', lpad(i::text, 5, '0')), 'brasileirao', 'roundRobin', 'SEM TÍTULO', '2026-07-02')
       from generate_series(1, 5) i
   ) cards),
  '{"campaigns": 32, "byComp": {"multiplayer|brasileirao|roundRobin": {"played": 25, "titles": 0}, "multiplayer|english|roundRobin": {"played": 7, "titles": 0}}}');

-- 604 (G3): a Euro key with no row and no card; the World Cup key matches its rows.
select pg_temp.result('00000000-0000-4000-8000-000000017604', 'G3AAAA', 'worldcup', 3, '2026-09-01 12:00+00');
select pg_temp.result('00000000-0000-4000-8000-000000017604', 'G3BBBB', 'worldcup', 4, '2026-09-02 12:00+00');
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000017604', '[]',
  '{"campaigns": 4, "byComp": {"multiplayer|selecoes|worldcup": {"played": 2, "titles": 0}, "multiplayer|euro|euro": {"played": 2, "titles": 0}}}');

-- 605: Copa do Brasil with a Weekend League room, two wall-only rooms (one repeated on the wall, one
-- with a lowercase code) and a card of a room that has a row (counted once).
select pg_temp.result('00000000-0000-4000-8000-000000017605', 'CDB001', 'copadobrasil', 1, '2026-09-01 12:00+00');
select pg_temp.result('00000000-0000-4000-8000-000000017605', 'CDB002', 'copadobrasil', 5, '2026-09-02 12:00+00');
select pg_temp.result('00000000-0000-4000-8000-000000017605', 'WKND01', 'weekend', 2, '2026-10-03 12:00+00');
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000017605',
  jsonb_build_array(
    pg_temp.card('CDB001', 'brasileirao', 'copadobrasil', 'CAMPEÃO', '2026-09-01'),
    pg_temp.card('WALL01', 'brasileirao', 'copadobrasil', 'ELIMINADO', '2026-09-10'),
    pg_temp.card('WALL01', 'brasileirao', 'copadobrasil', 'ELIMINADO', '2026-09-11'),
    pg_temp.card('wall02', 'brasileirao', 'copadobrasil', 'ELIMINADO', '2026-09-12')),
  '{"campaigns": 7, "titles": 1, "byComp": {"multiplayer|brasileirao|copadobrasil": {"played": 7, "titles": 1}}}');

-- 606: a title gap alone (2 rooms, 2 titles in the career, 1 champion row): no played excess.
select pg_temp.result('00000000-0000-4000-8000-000000017606', 'CHMP01', 'champions', 1, '2026-09-01 12:00+00');
select pg_temp.result('00000000-0000-4000-8000-000000017606', 'CHMP02', 'champions', 2, '2026-09-02 12:00+00');
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000017606', '[]',
  '{"campaigns": 2, "titles": 2, "byComp": {"multiplayer|champions|champions": {"played": 2, "titles": 2}}}');

-- 607: already holds a v1 record but needs no fix any more.
select pg_temp.result('00000000-0000-4000-8000-000000017607', 'TOMB01', 'worldcup', 3, '2026-09-01 12:00+00');
insert into public.trophy_room (user_id, records, career, career_recount) values (
  '00000000-0000-4000-8000-000000017607', '[]',
  '{"campaigns": 1, "byComp": {"multiplayer|selecoes|worldcup": {"played": 1, "titles": 0}}}',
  '{"version": 1, "at": "2026-11-01T00:00:00Z", "byComp": {"multiplayer|selecoes|worldcup": {"played": {"base": 2, "fix": 1}, "titles": {"base": 0, "fix": 0}}}}');

-- 608: 10 counted, 7 rooms. 609: 6 counted, 4 rooms.
select pg_temp.result('00000000-0000-4000-8000-000000017608', format('RS%s', lpad(i::text, 4, '0')), 'worldcup', 5, '2026-09-01 12:00+00')
  from generate_series(1, 7) i;
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000017608', '[]',
  '{"campaigns": 10, "byComp": {"multiplayer|selecoes|worldcup": {"played": 10, "titles": 0}}}');
select pg_temp.result('00000000-0000-4000-8000-000000017609', format('VT%s', lpad(i::text, 4, '0')), 'libertadores', 5, '2026-09-01 12:00+00')
  from generate_series(1, 4) i;
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000017609', '[]',
  '{"campaigns": 6, "byComp": {"multiplayer|libertadores|libertadores": {"played": 6, "titles": 0}}}');

-- 611: one Euro room counted three times as a title, but its row says 2nd: the titles drop by the
-- 2 repeats only (the gap left is the final_rank vs client champion tie-break).
select pg_temp.result('00000000-0000-4000-8000-000000017611', 'CAPCAP', 'euro', 2, '2026-09-01 12:00+00');
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000017611', '[]',
  '{"campaigns": 3, "titles": 3, "byComp": {"multiplayer|euro|euro": {"played": 3, "titles": 3}}}');

-- 612 (G2 through the first row): a Champions row on 03/07 before midnight in Sao Paulo, a full
-- wall of later cards (10 of them without a row).
select pg_temp.result('00000000-0000-4000-8000-000000017612', format('K%s', lpad(i::text, 5, '0')), 'champions', 9,
  case when i = 1 then timestamptz '2026-07-04 02:00+00' else timestamptz '2026-08-01 12:00+00' end)
  from generate_series(1, 10) i;
insert into public.trophy_room (user_id, records, career) values (
  '00000000-0000-4000-8000-000000017612',
  (select jsonb_agg(pg_temp.card(format('K%s', lpad(i::text, 5, '0')), 'champions', 'champions', 'ELIMINADO', '2026-08-01'))
     from generate_series(1, 20) i),
  '{"campaigns": 25, "byComp": {"multiplayer|champions|champions": {"played": 25, "titles": 0}}}');

-- Invalid versions raise; a null p_dry_run is a dry run.
do $$
declare
  v_message text;
begin
  begin
    perform public.recount_trophy_room_multiplayer(0, true);
    v_message := 'no error';
  exception when others then
    get stacked diagnostics v_message = message_text;
  end;
  perform pg_temp.assert_true(v_message = 'recount-invalid-version', 'version 0 raises, got ' || v_message);
  begin
    perform public.recount_trophy_room_multiplayer(null, true);
    v_message := 'no error';
  exception when others then
    get stacked diagnostics v_message = message_text;
  end;
  perform pg_temp.assert_true(v_message = 'recount-invalid-version', 'a null version raises, got ' || v_message);
  perform public.recount_trophy_room_multiplayer(1, null);
  perform pg_temp.assert_true(
    (select count(*) from public.trophy_room where career_recount is not null) = 1,
    'a null p_dry_run writes nothing');
end;
$$;

-- An unknown competition in the table stops the recount instead of leaving its rooms out.
do $$
declare
  v_message text;
begin
  begin
    alter table public.multiplayer_results drop constraint multiplayer_results_competition_check;
    perform pg_temp.result('00000000-0000-4000-8000-000000017601', 'FUTURO', 'futuro', 1, '2026-11-05 12:00+00');
    perform public.recount_trophy_room_multiplayer(1, true);
    raise exception 'recount-did-not-stop';
  exception when others then
    get stacked diagnostics v_message = message_text;
  end;
  perform pg_temp.assert_true(v_message = 'recount-unmapped-competition: futuro',
    'an unmapped competition stops the recount, got ' || v_message);
  perform pg_temp.assert_true(
    (select count(*) from pg_constraint where conname = 'multiplayer_results_competition_check') = 1
      and not exists (select 1 from public.multiplayer_results where competition = 'futuro'),
    'the probe of the unmapped competition rolled back');
end;
$$;

-- v1, dry run: aggregates only, nothing written.
do $$
declare
  v_run jsonb := pg_temp.recount(1, true);
begin
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'fix') = '6/6/13/4', 'v1 dry run fix bucket: ' || pg_temp.bucket(v_run, 'fix'));
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'skip_g1_no_results') = '1/1/3/0', 'G1 bucket: ' || pg_temp.bucket(v_run, 'skip_g1_no_results'));
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'skip_g2_early_full_wall') = '2/2/15/0', 'G2 bucket: ' || pg_temp.bucket(v_run, 'skip_g2_early_full_wall'));
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'skip_g3_no_evidence') = '1/1/2/0', 'G3 bucket: ' || pg_temp.bucket(v_run, 'skip_g3_no_evidence'));
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'keep_title_only') = '1/1/0/1', 'title gap bucket: ' || pg_temp.bucket(v_run, 'keep_title_only'));
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'tombstone') = '0/0/0/0', '607 already holds v1: ' || pg_temp.bucket(v_run, 'tombstone'));
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'rows_to_write') = '6/0/0/0', 'v1 rows to write: ' || pg_temp.bucket(v_run, 'rows_to_write'));
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'rows_written') = '0/0/0/0', 'a dry run writes nothing: ' || pg_temp.bucket(v_run, 'rows_written'));
  perform pg_temp.assert_true(
    (select count(*) from public.trophy_room where career_recount is not null) = 1,
    'the dry run left every career_recount as it was');
  perform pg_temp.assert_true(not (v_run::text ~ '0000-4000-8000'), 'the result carries no user id');
end;
$$;

-- v1, write.
do $$
declare
  v_run jsonb := pg_temp.recount(1, false);
  v_record jsonb;
begin
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'rows_written') = '6/0/0/0', 'v1 writes 6 rows: ' || pg_temp.bucket(v_run, 'rows_written'));

  -- The room counted three times: one room, one title.
  v_record := pg_temp.recount_of('00000000-0000-4000-8000-000000017601');
  perform pg_temp.assert_true(v_record->'version' = '1'::jsonb, 'v1 record version');
  perform pg_temp.assert_true(v_record->>'at' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$', 'v1 record time: ' || coalesce(v_record->>'at', 'null'));
  perform pg_temp.assert_true(v_record->'byComp' =
    '{"multiplayer|selecoes|worldcup": {"played": {"base": 3, "fix": 1}, "titles": {"base": 3, "fix": 1}}}'::jsonb,
    'a room counted 3 times gets {base 3, fix 1}: ' || v_record::text);

  perform pg_temp.assert_true(pg_temp.recount_of('00000000-0000-4000-8000-000000017602') is null, 'G1 user untouched');
  perform pg_temp.assert_true(pg_temp.recount_of('00000000-0000-4000-8000-000000017603')->'byComp' =
    '{"multiplayer|english|roundRobin": {"played": {"base": 7, "fix": 5}, "titles": {"base": 0, "fix": 0}}}'::jsonb,
    'G2 keeps the pre-table key and fixes the others: ' || pg_temp.recount_of('00000000-0000-4000-8000-000000017603')::text);
  perform pg_temp.assert_true(pg_temp.recount_of('00000000-0000-4000-8000-000000017604') is null, 'G3 user untouched');
  perform pg_temp.assert_true(pg_temp.recount_of('00000000-0000-4000-8000-000000017605')->'byComp' =
    '{"multiplayer|brasileirao|copadobrasil": {"played": {"base": 7, "fix": 5}, "titles": {"base": 1, "fix": 1}}}'::jsonb,
    'rows + Weekend + wall-only rooms once each: ' || pg_temp.recount_of('00000000-0000-4000-8000-000000017605')::text);
  perform pg_temp.assert_true(pg_temp.recount_of('00000000-0000-4000-8000-000000017606') is null, 'a title gap alone is left as is');
  perform pg_temp.assert_true(pg_temp.recount_of('00000000-0000-4000-8000-000000017607')->>'at' = '2026-11-01T00:00:00Z',
    'a row that already holds the version is not written');
  perform pg_temp.assert_true(pg_temp.recount_of('00000000-0000-4000-8000-000000017608')->'byComp' =
    '{"multiplayer|selecoes|worldcup": {"played": {"base": 10, "fix": 7}, "titles": {"base": 0, "fix": 0}}}'::jsonb,
    '608 v1 record');
  perform pg_temp.assert_true(pg_temp.recount_of('00000000-0000-4000-8000-000000017611')->'byComp' =
    '{"multiplayer|euro|euro": {"played": {"base": 3, "fix": 1}, "titles": {"base": 3, "fix": 1}}}'::jsonb,
    'the title excess is capped at the played excess: ' || pg_temp.recount_of('00000000-0000-4000-8000-000000017611')::text);
  perform pg_temp.assert_true(
    (select career->'byComp'->'multiplayer|selecoes|worldcup'->>'played' = '3'
       from public.trophy_room where user_id = '00000000-0000-4000-8000-000000017601'),
    'the recount never rewrites the career counters');
end;
$$;

-- v1 again: the version guard writes nothing and keeps the records as they are.
do $$
declare
  v_before jsonb := pg_temp.recount_of('00000000-0000-4000-8000-000000017601');
  v_run jsonb := pg_temp.recount(1, false);
begin
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'rows_to_write') = '0/0/0/0', 'v1 again has nothing to write: ' || pg_temp.bucket(v_run, 'rows_to_write'));
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'rows_written') = '0/0/0/0', 'v1 again writes 0 rows: ' || pg_temp.bucket(v_run, 'rows_written'));
  perform pg_temp.assert_true(pg_temp.recount_of('00000000-0000-4000-8000-000000017601') = v_before, 'v1 again keeps the record');
end;
$$;

-- Weeks later. 608: a device that never saw the inflation played 3 rooms (raw still 10, now 10
-- rooms). 609: 3 more rooms, still one counted twice somewhere (raw 9, 7 rooms).
select pg_temp.result('00000000-0000-4000-8000-000000017608', format('RS%s', lpad(i::text, 4, '0')), 'worldcup', 5, '2026-11-20 12:00+00')
  from generate_series(8, 10) i;
select pg_temp.result('00000000-0000-4000-8000-000000017609', format('VT%s', lpad(i::text, 4, '0')), 'libertadores', 5, '2026-11-20 12:00+00')
  from generate_series(5, 7) i;
update public.trophy_room
   set career = '{"campaigns": 9, "byComp": {"multiplayer|libertadores|libertadores": {"played": 9, "titles": 0}}}'
 where user_id = '00000000-0000-4000-8000-000000017609';

-- v2 recomputes from the raw counters: 608 gets its 3 rooms back (empty record), 609 a new fix,
-- 607 an empty record over its v1.
do $$
declare
  v_run jsonb := pg_temp.recount(2, false);
begin
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'tombstone') = '2/0/0/0', 'v2 tombstones: ' || pg_temp.bucket(v_run, 'tombstone'));
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'rows_written') = '7/0/0/0', 'v2 writes 7 rows: ' || pg_temp.bucket(v_run, 'rows_written'));
  perform pg_temp.assert_true(
    pg_temp.recount_of('00000000-0000-4000-8000-000000017608') - 'at' = '{"version": 2, "byComp": {}}'::jsonb,
    'v2 gives the residual back with an empty record: ' || pg_temp.recount_of('00000000-0000-4000-8000-000000017608')::text);
  perform pg_temp.assert_true(
    pg_temp.recount_of('00000000-0000-4000-8000-000000017607') - 'at' = '{"version": 2, "byComp": {}}'::jsonb,
    'an older record that is no longer needed gets the empty record');
  perform pg_temp.assert_true(
    pg_temp.recount_of('00000000-0000-4000-8000-000000017609') - 'at' = '{"version": 2, "byComp": {"multiplayer|libertadores|libertadores": {"played": {"base": 9, "fix": 7}, "titles": {"base": 0, "fix": 0}}}}'::jsonb,
    'v2 recomputes from the current raw counter: ' || pg_temp.recount_of('00000000-0000-4000-8000-000000017609')::text);
  perform pg_temp.assert_true(pg_temp.recount_of('00000000-0000-4000-8000-000000017601')->'version' = '2'::jsonb, 'v2 replaces v1');
end;
$$;

-- An older version never overwrites a newer one.
do $$
declare
  v_run jsonb := pg_temp.recount(1, false);
begin
  perform pg_temp.assert_true(pg_temp.bucket(v_run, 'rows_written') = '0/0/0/0', 'v1 after v2 writes nothing: ' || pg_temp.bucket(v_run, 'rows_written'));
  perform pg_temp.assert_true(
    (select count(*) from public.trophy_room where career_recount->'version' = '2'::jsonb) = 7,
    'every v2 record stays');
end;
$$;

-- The column guard. A signed-in player pushes as the client does (PostgREST upsert of the payload
-- columns), then tries to set the column directly: career changes, career_recount does not.
select set_config('request.jwt.claims',
  '{"role": "authenticated", "sub": "00000000-0000-4000-8000-000000017601"}', true);
create temp table recount_before on commit drop as
  select career_recount from public.trophy_room where user_id = '00000000-0000-4000-8000-000000017601';
set local role authenticated;
insert into public.trophy_room (user_id, records, career, daily_streak, daily_played, updated_at)
values ('00000000-0000-4000-8000-000000017601', '[]',
  '{"campaigns": 5, "byComp": {"multiplayer|selecoes|worldcup": {"played": 4, "titles": 3}}}', null, null, now())
on conflict (user_id) do update set
  records = excluded.records, career = excluded.career, daily_streak = excluded.daily_streak,
  daily_played = excluded.daily_played, updated_at = excluded.updated_at;
insert into public.trophy_room (user_id, records, career, career_recount)
values ('00000000-0000-4000-8000-000000017601', '[]',
  '{"campaigns": 6, "byComp": {"multiplayer|selecoes|worldcup": {"played": 5, "titles": 3}}}',
  '{"version": 99, "at": "x", "byComp": {}}')
on conflict (user_id) do update set career = excluded.career, career_recount = excluded.career_recount;
update public.trophy_room set career_recount = '{"version": 100, "byComp": {}}'
 where user_id = '00000000-0000-4000-8000-000000017601';
reset role;

select set_config('request.jwt.claims',
  '{"role": "authenticated", "sub": "00000000-0000-4000-8000-000000017610"}', true);
set local role authenticated;
insert into public.trophy_room (user_id, records, career, career_recount)
values ('00000000-0000-4000-8000-000000017610', '[]', '{"campaigns": 0, "byComp": {}}', '{"version": 7, "byComp": {}}');
reset role;

do $$
begin
  perform pg_temp.assert_true(
    (select t.career_recount = b.career_recount
       from public.trophy_room t, recount_before b
      where t.user_id = '00000000-0000-4000-8000-000000017601'),
    'authenticated upserts and updates never change career_recount');
  perform pg_temp.assert_true(
    (select career->'byComp'->'multiplayer|selecoes|worldcup'->>'played' = '5'
       from public.trophy_room where user_id = '00000000-0000-4000-8000-000000017601'),
    'the same pushes still saved the career');
  perform pg_temp.assert_true(
    (select career_recount is null from public.trophy_room where user_id = '00000000-0000-4000-8000-000000017610'),
    'an authenticated insert starts career_recount empty');
end;
$$;

-- Every other role keeps the column too: the guard lists who may write it, not who may not. anon
-- (given a sub, so the row policies let it reach the trigger) and a role added later that inherits
-- authenticated's grants and policies (a custom JWT role, say) push, update and insert as the client
-- does: career changes, career_recount does not.
create role trophy_room_new_role nologin;
grant authenticated to trophy_room_new_role;
grant trophy_room_new_role to postgres;

do $$
declare
  v_user constant uuid := '00000000-0000-4000-8000-000000017601';
  v_role text;
  v_new_user uuid;
  v_before jsonb;
  v_played integer := 5;
begin
  foreach v_role in array array['anon', 'trophy_room_new_role'] loop
    v_new_user := case v_role
      when 'anon' then '00000000-0000-4000-8000-000000017613'::uuid
      else '00000000-0000-4000-8000-000000017614'::uuid
    end;
    v_before := pg_temp.recount_of(v_user);
    v_played := v_played + 1;
    perform set_config('request.jwt.claims', jsonb_build_object('role', v_role, 'sub', v_user)::text, true);
    execute format('set local role %I', v_role);
    insert into public.trophy_room (user_id, records, career, career_recount)
    values (v_user, '[]',
      jsonb_build_object('campaigns', v_played + 1, 'byComp',
        jsonb_build_object('multiplayer|selecoes|worldcup', jsonb_build_object('played', v_played, 'titles', 3))),
      '{"version": 99, "at": "x", "byComp": {}}')
    on conflict (user_id) do update set career = excluded.career, career_recount = excluded.career_recount;
    update public.trophy_room set career_recount = '{"version": 100, "byComp": {}}' where user_id = v_user;
    perform set_config('request.jwt.claims', jsonb_build_object('role', v_role, 'sub', v_new_user)::text, true);
    insert into public.trophy_room (user_id, records, career, career_recount)
    values (v_new_user, '[]', '{"campaigns": 0, "byComp": {}}', '{"version": 7, "byComp": {}}');
    reset role;

    perform pg_temp.assert_true(pg_temp.recount_of(v_user) = v_before,
      format('%s upserts and updates never change career_recount, got %s', v_role, pg_temp.recount_of(v_user)));
    perform pg_temp.assert_true(
      (select (career->'byComp'->'multiplayer|selecoes|worldcup'->>'played')::integer = v_played
         from public.trophy_room where user_id = v_user),
      format('the %s pushes still saved the career', v_role));
    perform pg_temp.assert_true(pg_temp.recount_of(v_new_user) is null,
      format('a %s insert starts career_recount empty, got %s', v_role, pg_temp.recount_of(v_new_user)));
  end loop;
end;
$$;

-- The two roles that write it: service_role, and postgres, which owns the recount function (a
-- security definer, so it runs as postgres) and runs the migrations (a rollback writes directly).
select set_config('request.jwt.claims', '{"role": "service_role"}', true);
set local role service_role;
update public.trophy_room set career_recount = '{"version": 3, "at": "2026-12-01T00:00:00Z", "byComp": {}}'
 where user_id = '00000000-0000-4000-8000-000000017610';
reset role;
update public.trophy_room set career_recount = '{"version": 4, "at": "2026-12-02T00:00:00Z", "byComp": {}}'
 where user_id = '00000000-0000-4000-8000-000000017613';

do $$
begin
  perform pg_temp.assert_true(
    pg_temp.recount_of('00000000-0000-4000-8000-000000017610')->'version' = '3'::jsonb,
    'service_role writes career_recount');
  perform pg_temp.assert_true(
    pg_temp.recount_of('00000000-0000-4000-8000-000000017613')->'version' = '4'::jsonb,
    'postgres writes career_recount');
  perform pg_temp.assert_true(
    (select pg_get_userbyid(p.proowner) = 'postgres'
       from pg_proc p where p.oid = 'public.recount_trophy_room_multiplayer(integer, boolean)'::regprocedure),
    'the recount function is owned by postgres, a role the guard lets write');
end;
$$;

rollback;
