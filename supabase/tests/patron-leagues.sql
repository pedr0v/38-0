\set ON_ERROR_STOP on
-- Patrono leagues (0205) and their notice (0206). Runs as postgres inside one rolled-back
-- transaction.
--
-- The rule turns on by a date (public.multiplayer_league_patron_rule_starts_at(), the start of
-- season 7). The test does not depend on the day it runs: pg_temp.rule() replaces that function
-- inside the transaction. Three settings are used:
--   old rule   the date is far ahead: an active member manages, every league scores;
--   new rule   the date is long past: only an active Patrono manages, and a league scores only
--              while its owner is a Patrono;
--   the turn   the date is the start of the previous season, so the season before it closed under
--              the old rule and the previous one under the new rule, as seasons 6 and 7 will.
-- The seasons are the real windows of today (current, previous, the one before), so 'current' and
-- 'previous' of the RPCs read the rows the test wrote.
begin;

select set_config('request.jwt.claims', '{"role":"service_role"}', true);

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'Patron leagues check failed: %', p_name;
  end if;
end;
$$;

-- The error message of a statement, '' when it ran.
create function pg_temp.error_of(p_sql text)
returns text
language plpgsql
as $$
begin
  execute p_sql;
  return '';
exception when others then
  return sqlerrm;
end;
$$;

create function pg_temp.claims(p_user uuid)
returns void
language sql
as $$
  select set_config('request.jwt.claims',
    case when p_user is null then '{"role":"anon"}'
         else json_build_object('role', 'authenticated', 'sub', p_user)::text end,
    true);
$$;

create function pg_temp.service()
returns void
language sql
as $$ select set_config('request.jwt.claims', '{"role":"service_role"}', true); $$;

-- Moves the start of the Patrono rule for the rest of the transaction.
create function pg_temp.rule(p_at timestamptz)
returns void
language plpgsql
as $$
begin
  execute format(
    'create or replace function public.multiplayer_league_patron_rule_starts_at() returns timestamptz '
    || 'language sql stable set search_path = '''' as %L',
    format('select timestamptz %L', p_at::text));
end;
$$;

-- The table of a league as one text, in rank order:
-- rank:name:points:rooms:titles:families:goals:wins:games:owner.
create function pg_temp.league_table(p_key text, p_season text)
returns text
language sql
as $$
  select coalesce(string_agg(
    format('%s:%s:%s:%s:%s:%s:%s:%s:%s:%s', standings.rank, standings.display_name, standings.total_points,
      standings.rooms_played, standings.titles, standings.families_played, standings.goals,
      standings.wins_in_league, standings.games_between, case when standings.is_owner then 'owner' else '-' end),
    ' | ' order by standings.rank), '')
  from public.multiplayer_league_standings(p_key, p_season) standings;
$$;

-- The windows of today: the season in progress, the previous one and the one before it.
create temp table test_seasons on commit drop as
with current_window as (
  select 'current'::text as which, w.season_start, w.season_end, w.season_key, w.season_number
  from public.multiplayer_season_window_at(now()) w
), previous_window as (
  select 'previous'::text, w.season_start, w.season_end, w.season_key, w.season_number
  from current_window c
  cross join lateral public.multiplayer_season_window_at(c.season_start - interval '1 microsecond') w
), older_window as (
  select 'older'::text, w.season_start, w.season_end, w.season_key, w.season_number
  from previous_window p
  cross join lateral public.multiplayer_season_window_at(p.season_start - interval '1 microsecond') w
), oldest_window as (
  select 'oldest'::text, w.season_start, w.season_end, w.season_key, w.season_number
  from older_window o
  cross join lateral public.multiplayer_season_window_at(o.season_start - interval '1 microsecond') w
)
select * from current_window
union all select * from previous_window
union all select * from older_window
union all select * from oldest_window;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000204001', 'league-patron@example.invalid'),
  ('00000000-0000-4000-8000-000000204002', 'league-member@example.invalid'),
  ('00000000-0000-4000-8000-000000204003', 'league-free@example.invalid'),
  ('00000000-0000-4000-8000-000000204004', 'league-ana@example.invalid'),
  ('00000000-0000-4000-8000-000000204005', 'league-bia@example.invalid'),
  ('00000000-0000-4000-8000-000000204006', 'league-caio@example.invalid'),
  ('00000000-0000-4000-8000-000000204007', 'league-duda@example.invalid'),
  ('00000000-0000-4000-8000-000000204008', 'league-eva@example.invalid'),
  ('00000000-0000-4000-8000-000000204009', 'league-expired-patron@example.invalid');

insert into public.profiles (id) select users.id from auth.users users
where users.id::text like '00000000-0000-4000-8000-0000002040%'
on conflict (id) do nothing;

update public.profiles profiles
set display_name = fixture.name, paid = fixture.paid, paid_until = fixture.paid_until, patron_until = fixture.patron_until
from (values
  ('00000000-0000-4000-8000-000000204001'::uuid, 'Patrona', true, now() + interval '40 days', now() + interval '40 days'),
  ('00000000-0000-4000-8000-000000204002'::uuid, 'Membro', true, now() + interval '40 days', null::timestamptz),
  ('00000000-0000-4000-8000-000000204003'::uuid, 'Livre', false, null::timestamptz, null::timestamptz),
  ('00000000-0000-4000-8000-000000204004'::uuid, 'Ana', false, null, null),
  ('00000000-0000-4000-8000-000000204005'::uuid, 'Bia', false, null, null),
  ('00000000-0000-4000-8000-000000204006'::uuid, 'Caio', false, null, null),
  ('00000000-0000-4000-8000-000000204007'::uuid, 'Duda', false, null, null),
  ('00000000-0000-4000-8000-000000204008'::uuid, 'Eva', false, null, null),
  -- Still a member, the Patrono tier ended yesterday.
  ('00000000-0000-4000-8000-000000204009'::uuid, 'Xico', true, now() + interval '40 days', now() - interval '1 day')
) as fixture(id, name, paid, paid_until, patron_until)
where profiles.id = fixture.id;

-- 1. The date, the limits, the closed tables, the grants and the columns of the three answers.
do $$
begin
  -- Before any replacement: the date in the migration is the start of season 7.
  perform pg_temp.assert_true(
    (select w.season_number = 7 and w.season_start = public.multiplayer_league_patron_rule_starts_at()
       from public.multiplayer_season_window_at(public.multiplayer_league_patron_rule_starts_at()) w),
    'the rule starts at the start of season 7');
  perform pg_temp.assert_true(
    (select w.season_number = 6 and w.season_end = public.multiplayer_league_patron_rule_starts_at()
       from public.multiplayer_season_window_at(public.multiplayer_league_patron_rule_starts_at() - interval '1 microsecond') w),
    'season 6 ends where the rule starts');
  perform pg_temp.assert_true(
    public.multiplayer_league_patron_rule_starts_at() = timestamptz '2026-11-30T03:00:00Z',
    'the rule starts on 2026-11-30 at 00:00 in Brasília');
  perform pg_temp.assert_true(
    (select p.provolatile = 's' from pg_proc p
      where p.oid = 'public.multiplayer_league_patron_rule_starts_at()'::regprocedure),
    'the date function is stable, so a test can replace it');

  perform pg_temp.assert_true(
    (select (limits.open_leagues_per_owner, limits.members_per_league, limits.leagues_per_member,
             limits.name_min_length, limits.name_max_length) = (3, 100, 10, 3, 32)
       from public.multiplayer_league_limits() limits),
    'the limits are 3 open leagues, 100 members, 10 leagues per account and a name of 3 to 32');

  perform pg_temp.assert_true(
    not exists (
      select 1
      from (values ('anon'), ('authenticated')) as roles(grantee)
      cross join (values ('public.multiplayer_league_seasons'), ('public.multiplayer_league_season_rows')) as tables(name)
      cross join (values ('select'), ('insert'), ('update'), ('delete'), ('truncate'), ('references'), ('trigger')) as privileges(privilege)
      where has_table_privilege(roles.grantee, tables.name, privileges.privilege)
    ),
    'browser roles hold no privilege on the league season tables');
  perform pg_temp.assert_true(
    (select bool_and(c.relrowsecurity) from pg_class c
      where c.oid in ('public.multiplayer_league_seasons'::regclass, 'public.multiplayer_league_season_rows'::regclass)),
    'RLS is on for the league season tables');
  perform pg_temp.assert_true(
    has_table_privilege('service_role', 'public.multiplayer_league_seasons', 'select')
      and has_table_privilege('service_role', 'public.multiplayer_league_season_rows', 'insert'),
    'the service role reads and writes the league season tables');

  perform pg_temp.assert_true(
    not exists (
      select 1
      from (values ('anon'), ('authenticated')) as roles(grantee)
      cross join (values
        ('public.multiplayer_league_limits()'),
        ('public.multiplayer_league_patron_rule_starts_at()'),
        ('public.multiplayer_league_owner_can_manage(uuid)'),
        ('public.multiplayer_league_season_counts(uuid, timestamp with time zone)'),
        ('public._multiplayer_league_season_state(uuid[], text)'),
        ('public._multiplayer_league_season_goals(uuid[], timestamp with time zone, timestamp with time zone)'),
        ('public._multiplayer_league_season_duels(uuid[], timestamp with time zone, timestamp with time zone)'),
        ('public._multiplayer_league_member_ranks(uuid[], text)'),
        ('public.close_multiplayer_league_seasons()'),
        ('public.multiplayer_league_notice_role(uuid)'),
        ('public.multiplayer_league_notice_audience()')
      ) as functions(signature)
      where has_function_privilege(roles.grantee, functions.signature, 'execute')
    ),
    'browser roles call none of the server functions of the leagues');
  perform pg_temp.assert_true(
    has_function_privilege('service_role', 'public.close_multiplayer_league_seasons()', 'execute')
      and has_function_privilege('service_role', 'public.multiplayer_league_owner_can_manage(uuid)', 'execute')
      and has_function_privilege('service_role', 'public.multiplayer_league_season_counts(uuid, timestamp with time zone)', 'execute')
      and has_function_privilege('service_role', 'public.multiplayer_league_patron_rule_starts_at()', 'execute'),
    'the service role calls the rule and the close');
  perform pg_temp.assert_true(
    has_function_privilege('authenticated', 'public.multiplayer_league_standings(text, text)', 'execute')
      and has_function_privilege('authenticated', 'public.multiplayer_my_leagues()', 'execute')
      and has_function_privilege('authenticated', 'public.multiplayer_league_create(text)', 'execute')
      and has_function_privilege('authenticated', 'public.multiplayer_league_rename(text, text)', 'execute')
      and has_function_privilege('authenticated', 'public.multiplayer_league_reopen(text)', 'execute')
      and has_function_privilege('authenticated', 'public.multiplayer_league_public(text)', 'execute')
      and has_function_privilege('anon', 'public.multiplayer_league_public(text)', 'execute')
      and not has_function_privilege('anon', 'public.multiplayer_league_standings(text, text)', 'execute')
      and not has_function_privilege('anon', 'public.multiplayer_my_leagues()', 'execute')
      and not has_function_privilege('anon', 'public.multiplayer_league_create(text)', 'execute'),
    'the re-created RPCs keep their grants: accounts all of them, visitors the public card only');

  -- The old columns keep their order and the new ones come last (a bundle reads them by name).
  perform pg_temp.assert_true(
    (select array_to_string(p.proargnames, ',') from pg_proc p
      where p.oid = 'public.multiplayer_league_public(text)'::regprocedure)
      = 'p_key,key,name,owner_display_name,owner_user_key,member_count,created_at,is_open,viewer_role,'
        || 'member_limit,owner_is_patron,is_frozen,season_number,season_ends_at,champions',
    'the columns of multiplayer_league_public');
  perform pg_temp.assert_true(
    (select array_to_string(p.proargnames, ',') from pg_proc p
      where p.oid = 'public.multiplayer_my_leagues()'::regprocedure)
      = 'key,name,role,member_count,owner_display_name,is_open,created_at,my_rank,is_frozen,member_limit',
    'the columns of multiplayer_my_leagues');
  perform pg_temp.assert_true(
    (select array_to_string(p.proargnames, ',') from pg_proc p
      where p.oid = 'public.multiplayer_league_create(text)'::regprocedure)
      = 'p_name,key,name,role,member_count,owner_display_name,is_open,created_at,my_rank,is_frozen,member_limit',
    'multiplayer_league_create answers the row of multiplayer_my_leagues');
  perform pg_temp.assert_true(
    (select array_to_string(p.proargnames, ',') from pg_proc p
      where p.oid = 'public.multiplayer_league_standings(text, text)'::regprocedure)
      = 'p_key,p_season,rank,user_key,display_name,is_member,is_patron,equipped_frame_key,total_points,'
        || 'rooms_played,titles,families_played,is_owner,is_me,wins_in_league,games_between,goals',
    'the columns of multiplayer_league_standings');
  perform pg_temp.assert_true(
    not exists (select 1 from pg_extension where extname = 'pg_cron')
      or (select count(*) = 1 and bool_and(job.schedule = '25 * * * *')
            from cron.job job where job.jobname = 'close-multiplayer-league-seasons'),
    'the close runs every hour at minute 25');
end;
$$;

-- 2. Old rule: an active member creates, renames and reopens; a free account does not.
do $$
declare
  v_member uuid := '00000000-0000-4000-8000-000000204002';
  v_free uuid := '00000000-0000-4000-8000-000000204003';
  v_row record;
begin
  perform pg_temp.rule(timestamptz '2999-01-01T00:00:00Z');
  perform pg_temp.service();
  perform pg_temp.assert_true(
    public.multiplayer_league_owner_can_manage(v_member)
      and not public.multiplayer_league_owner_can_manage(v_free)
      and not public.multiplayer_league_owner_can_manage(null)
      and not public.multiplayer_league_owner_can_manage(gen_random_uuid()),
    'before the rule an active member manages a league, a free or unknown account does not');

  perform pg_temp.claims(v_free);
  perform pg_temp.assert_true(
    pg_temp.error_of('select public.multiplayer_league_create(''Liga da Livre'')') = 'multiplayer-league-member-only',
    'before the rule a free account gets member-only');

  perform pg_temp.claims(v_member);
  select * into v_row from public.multiplayer_league_create('Liga do Membro');
  perform pg_temp.assert_true(
    v_row.key ~ '^[A-HJ-NP-Z2-9]{8}$' and v_row.role = 'owner' and v_row.member_count = 1 and v_row.is_open
      and v_row.my_rank = 1 and v_row.is_frozen is false and v_row.member_limit = 100,
    'before the rule a member creates a league, and the answer carries is_frozen and member_limit');
  perform pg_temp.assert_true(
    public.multiplayer_league_rename(v_row.key, 'Liga do Membro B'),
    'before the rule a member renames the league');
  perform pg_temp.assert_true(public.multiplayer_league_close(v_row.key), 'the member closes the league');
  perform pg_temp.assert_true(
    public.multiplayer_league_reopen(v_row.key),
    'before the rule a member reopens the league');
  create temp table test_member_league on commit drop as select v_row.key as key;
  perform pg_temp.service();
end;
$$;

-- 3. New rule: only an active Patrono creates, renames and reopens.
do $$
declare
  v_patron uuid := '00000000-0000-4000-8000-000000204001';
  v_member uuid := '00000000-0000-4000-8000-000000204002';
  v_free uuid := '00000000-0000-4000-8000-000000204003';
  v_expired uuid := '00000000-0000-4000-8000-000000204009';
  v_key text := (select key from test_member_league);
  v_row record;
begin
  perform pg_temp.rule(timestamptz '2020-01-01T00:00:00Z');
  perform pg_temp.service();
  perform pg_temp.assert_true(
    public.multiplayer_league_owner_can_manage(v_patron)
      and not public.multiplayer_league_owner_can_manage(v_member)
      and not public.multiplayer_league_owner_can_manage(v_expired)
      and not public.multiplayer_league_owner_can_manage(v_free),
    'from the rule on only an active Patrono manages a league');

  perform pg_temp.claims(v_member);
  perform pg_temp.assert_true(
    pg_temp.error_of('select public.multiplayer_league_create(''Liga Nova'')') = 'multiplayer-league-patron-only',
    'from the rule on a member gets patron-only when creating');
  perform pg_temp.assert_true(
    pg_temp.error_of(format('select public.multiplayer_league_rename(%L, %L)', v_key, 'Liga Outra')) = 'multiplayer-league-patron-only',
    'from the rule on a member gets patron-only when renaming');
  perform pg_temp.assert_true(
    (select leagues.name = 'Liga do Membro B' from public.multiplayer_leagues leagues where leagues.key = v_key),
    'the refused rename changed nothing');
  perform pg_temp.assert_true(public.multiplayer_league_close(v_key), 'a member still closes its league');
  perform pg_temp.assert_true(
    pg_temp.error_of(format('select public.multiplayer_league_reopen(%L)', v_key)) = 'multiplayer-league-patron-only',
    'from the rule on a member gets patron-only when reopening');
  perform pg_temp.assert_true(
    (select leagues.closed_at is not null from public.multiplayer_leagues leagues where leagues.key = v_key),
    'the refused reopen left the league closed');

  perform pg_temp.claims(v_expired);
  perform pg_temp.assert_true(
    pg_temp.error_of('select public.multiplayer_league_create(''Liga do Xico'')') = 'multiplayer-league-patron-only',
    'a member whose Patrono tier ended creates no league');
  perform pg_temp.claims(v_free);
  perform pg_temp.assert_true(
    pg_temp.error_of('select public.multiplayer_league_create(''Liga da Livre'')') = 'multiplayer-league-patron-only',
    'from the rule on a free account gets patron-only');
  perform pg_temp.claims(null);
  perform pg_temp.assert_true(
    pg_temp.error_of('select public.multiplayer_league_create(''Liga Sem Conta'')') = 'multiplayer-league-auth-required',
    'no session creates no league');

  perform pg_temp.claims(v_patron);
  select * into v_row from public.multiplayer_league_create('Liga da Patrona');
  perform pg_temp.assert_true(
    v_row.role = 'owner' and v_row.is_frozen is false and v_row.my_rank = 1 and v_row.member_limit = 100,
    'from the rule on a Patrono creates a league');
  perform pg_temp.assert_true(
    public.multiplayer_league_rename(v_row.key, 'Liga da Patrona B'), 'a Patrono renames the league');
  perform pg_temp.assert_true(public.multiplayer_league_close(v_row.key), 'a Patrono closes the league');
  perform pg_temp.assert_true(public.multiplayer_league_reopen(v_row.key), 'a Patrono reopens the league');
  create temp table test_patron_league on commit drop as select v_row.key as key;

  -- The member becomes a Patrono: the league it could not reopen opens.
  perform pg_temp.service();
  update public.profiles set patron_until = now() + interval '40 days' where id = v_member;
  perform pg_temp.claims(v_member);
  perform pg_temp.assert_true(public.multiplayer_league_reopen(v_key), 'the owner that became a Patrono reopens the league');
  perform pg_temp.service();
  update public.profiles set patron_until = null where id = v_member;
end;
$$;

-- The leagues of the next sections, all older than the three seasons of the test:
--   PATRNAAA  owner Patrona, members Ana, Bia and Caio;
--   PATRNBBB  owner Membro (not a Patrono), member Ana;
--   PATRNCCC  owner Patrona, closed before the oldest of the closed seasons;
--   PATRNFFF  owner Patrona, member Caio.
do $$
declare
  v_patron uuid := '00000000-0000-4000-8000-000000204001';
  v_member uuid := '00000000-0000-4000-8000-000000204002';
  v_free uuid := '00000000-0000-4000-8000-000000204003';
  v_ana uuid := '00000000-0000-4000-8000-000000204004';
  v_bia uuid := '00000000-0000-4000-8000-000000204005';
  v_caio uuid := '00000000-0000-4000-8000-000000204006';
  v_old timestamptz := (select season_start - interval '30 days' from test_seasons where which = 'oldest');
  v_current test_seasons := (select s from test_seasons s where s.which = 'current');
  v_previous test_seasons := (select s from test_seasons s where s.which = 'previous');
  v_a uuid; v_b uuid; v_c uuid; v_f uuid;
begin
  insert into public.multiplayer_leagues (key, name, owner_id, created_at)
  values ('PATRNAAA', 'Liga A', v_patron, v_old) returning id into v_a;
  insert into public.multiplayer_leagues (key, name, owner_id, created_at)
  values ('PATRNBBB', 'Liga B', v_member, v_old) returning id into v_b;
  insert into public.multiplayer_leagues (key, name, owner_id, created_at, closed_at)
  values ('PATRNCCC', 'Liga C', v_patron, v_old, v_old + interval '1 day') returning id into v_c;
  insert into public.multiplayer_leagues (key, name, owner_id, created_at)
  values ('PATRNFFF', 'Liga F', v_patron, v_old) returning id into v_f;
  insert into public.multiplayer_league_members (league_id, user_id, role, joined_at) values
    (v_a, v_patron, 'owner', v_old), (v_a, v_ana, 'member', v_old), (v_a, v_bia, 'member', v_old), (v_a, v_caio, 'member', v_old),
    (v_b, v_member, 'owner', v_old), (v_b, v_ana, 'member', v_old),
    (v_c, v_patron, 'owner', v_old), (v_c, v_ana, 'member', v_old),
    (v_f, v_patron, 'owner', v_old), (v_f, v_caio, 'member', v_old);

  -- The season in progress, as the settlement writes it. Bia and Ana tie on points: Bia leads by
  -- the families, although Ana has more titles. Patrona comes third; Caio has rooms and no row.
  -- Ana's row of another season must not be read.
  insert into public.multiplayer_season_standings (
    season_key, user_id, total_points, titles, rooms_played, families_played, passport_complete,
    display_name, is_member, formula_version, results_counted
  ) values
    (v_current.season_key::date, v_ana, 500, 3, 5, 3, false, 'Ana', false, 4, 5),
    (v_current.season_key::date, v_bia, 500, 2, 5, 4, false, 'Bia', false, 4, 5),
    (v_current.season_key::date, v_patron, 120, 0, 2, 1, false, 'Patrona', true, 4, 2),
    (v_previous.season_key::date, v_ana, 9999, 9, 9, 9, false, 'Ana', false, 4, 9);

  -- Goals: 3 + 4 + 1 count for Ana in the season in progress. The room with 3 humans, the
  -- unverified one, the old engine and the room of the previous season (80 goals) do not.
  insert into public.multiplayer_results (
    room_id, room_code, competition, user_id, display_name, final_rank, engine_version,
    server_verified, human_count, season_started_at, gf
  ) values
    (gen_random_uuid(), 'PATRNLG', 'worldcup', v_ana, 'Ana', 2, 7, true, 8, v_current.season_start + interval '1 hour', 3),
    (gen_random_uuid(), 'PATRNLG', 'worldcup', v_ana, 'Ana', 1, 7, true, 4, v_current.season_start + interval '2 hours', 4),
    (gen_random_uuid(), 'PATRNLG', 'worldcup', v_ana, 'Ana', 1, 7, true, 4, null, 1),
    (gen_random_uuid(), 'PATRNLG', 'worldcup', v_ana, 'Ana', 1, 7, true, 3, v_current.season_start + interval '1 hour', 10),
    (gen_random_uuid(), 'PATRNLG', 'worldcup', v_ana, 'Ana', 1, 7, false, 8, v_current.season_start + interval '1 hour', 20),
    (gen_random_uuid(), 'PATRNLG', 'worldcup', v_ana, 'Ana', 1, 1, true, 8, v_current.season_start + interval '1 hour', 40),
    (gen_random_uuid(), 'PATRNLG', 'worldcup', v_ana, 'Ana', 1, 7, true, 8, v_previous.season_start + interval '1 hour', 80),
    (gen_random_uuid(), 'PATRNLG', 'worldcup', v_caio, 'Caio', 3, 7, true, 8, v_current.season_start + interval '1 hour', 2);

  -- Duels: Ana beat Bia in the season in progress and in the previous one. The match against
  -- Livre, who is in no league, is not a duel of the league.
  insert into public.multiplayer_head_to_head_matches (
    room_id, fixture_id, competition, round_number, user_a_id, user_b_id, user_a_key, user_b_key,
    user_a_display_name, user_b_display_name, user_a_goals, user_b_goals, winner_user_id, played_at
  )
  select gen_random_uuid(), 'patron-league-' || duel.n, 'worldcup', 1, duel.a, duel.b,
    (select user_key from public.profiles where id = duel.a), (select user_key from public.profiles where id = duel.b),
    'A', 'B', 2, 1, duel.winner, duel.played_at
  from (values
    (1, v_ana, v_bia, v_ana, v_current.season_start + interval '3 hours'),
    (2, v_free, v_ana, v_ana, v_current.season_start + interval '3 hours'),
    (3, v_ana, v_bia, v_ana, v_previous.season_start + interval '3 hours')
  ) as duel(n, a, b, winner, played_at);
end;
$$;

-- 4. Old rule: the table of the season in progress reads multiplayer_season_standings and the
--    goals of the season; every league scores, whoever owns it.
do $$
declare
  v_ana uuid := '00000000-0000-4000-8000-000000204004';
  v_table text;
begin
  perform pg_temp.rule(timestamptz '2999-01-01T00:00:00Z');
  perform pg_temp.claims(v_ana);
  v_table := pg_temp.league_table('PATRNAAA', 'current');
  perform pg_temp.assert_true(
    v_table = '1:Bia:500:5:2:4:0:0:1:- | 2:Ana:500:5:3:3:8:1:1:- | 3:Patrona:120:2:0:1:0:0:1:owner | 4:Caio:0:0:0:0:2:0:1:-',
    'the table of the season in progress reads the season standings and the goals: ' || v_table);
  v_table := pg_temp.league_table('PATRNBBB', 'current');
  perform pg_temp.assert_true(
    v_table = '1:Ana:500:5:3:3:8:0:0:- | 2:Membro:0:0:0:0:0:0:0:owner',
    'before the rule the league of a member scores: ' || v_table);
  perform pg_temp.assert_true(
    (select count(*) = 3 and bool_and(not mine.is_frozen) and bool_and(mine.member_limit = 100)
        and bool_and(mine.my_rank is not null)
       from public.multiplayer_my_leagues() mine),
    'before the rule no league is frozen');
  perform pg_temp.assert_true(
    (select mine.my_rank = 2 from public.multiplayer_my_leagues() mine where mine.key = 'PATRNAAA'),
    'my leagues and the league table give the same rank');
  perform pg_temp.assert_true(
    (select not card.is_frozen and not card.owner_is_patron and card.member_limit = 100
       from public.multiplayer_league_public('PATRNBBB') card),
    'before the rule the card of a member''s league is not frozen');
  perform pg_temp.service();
end;
$$;

-- 5. New rule: a league whose owner is not a Patrono is frozen (visible, members listed, no
--    points). It scores again when the owner is a Patrono again.
do $$
declare
  v_patron uuid := '00000000-0000-4000-8000-000000204001';
  v_member uuid := '00000000-0000-4000-8000-000000204002';
  v_ana uuid := '00000000-0000-4000-8000-000000204004';
  v_duda uuid := '00000000-0000-4000-8000-000000204007';
  v_current test_seasons := (select s from test_seasons s where s.which = 'current');
  v_table text;
  v_expected text;
begin
  perform pg_temp.rule(timestamptz '2020-01-01T00:00:00Z');
  perform pg_temp.service();
  perform pg_temp.assert_true(
    public.multiplayer_league_season_counts(v_patron, v_current.season_start)
      and not public.multiplayer_league_season_counts(v_member, v_current.season_start)
      and not public.multiplayer_league_season_counts(null, v_current.season_start)
      and public.multiplayer_league_season_counts(v_member, timestamptz '2019-12-31T23:59:59Z'),
    'a season counts for a Patrono owner, and for any owner when it started before the rule');

  perform pg_temp.claims(v_ana);
  -- Every member with zeros, in user_key order.
  select string_agg(format('%s:%s:0:0:0:0:0:0:0:%s', ordered.position, ordered.display_name,
      case when ordered.id = v_member then 'owner' else '-' end), ' | ' order by ordered.position)
  into v_expected
  from (
    select profiles.id, profiles.display_name, row_number() over (order by profiles.user_key) as position
    from public.profiles profiles where profiles.id in (v_member, v_ana)
  ) ordered;
  v_table := pg_temp.league_table('PATRNBBB', 'current');
  perform pg_temp.assert_true(
    v_table = v_expected,
    'a frozen league lists its members without points, goals or duels: ' || v_table);
  perform pg_temp.assert_true(
    (select card.is_frozen and not card.owner_is_patron and card.member_count = 2 and card.is_open
        and card.viewer_role = 'member' and card.member_limit = 100
       from public.multiplayer_league_public('PATRNBBB') card),
    'the card of a frozen league says so and still shows the league');
  perform pg_temp.assert_true(
    (select mine.is_frozen and mine.my_rank is null and mine.member_count = 2
       from public.multiplayer_my_leagues() mine where mine.key = 'PATRNBBB'),
    'my leagues: a frozen league has no rank');

  -- My leagues marks only an open league as frozen: closed, the same league is listed as closed
  -- (still without a rank), and its card keeps saying that it gives no points.
  perform pg_temp.service();
  update public.multiplayer_leagues set closed_at = now() where key = 'PATRNBBB';
  perform pg_temp.claims(v_ana);
  perform pg_temp.assert_true(
    (select not mine.is_frozen and not mine.is_open and mine.my_rank is null and mine.member_count = 2
       from public.multiplayer_my_leagues() mine where mine.key = 'PATRNBBB'),
    'my leagues: a closed league is not marked as frozen');
  perform pg_temp.assert_true(
    (select card.is_frozen and not card.is_open from public.multiplayer_league_public('PATRNBBB') card),
    'the card of a closed league of an owner that is not a Patrono still says frozen');
  perform pg_temp.assert_true(
    (select count(*) = 3 and count(*) filter (where mine.is_frozen) = 0
        and count(*) filter (where not mine.is_open) = 2
       from public.multiplayer_my_leagues() mine),
    'my leagues: neither closed league is frozen, whoever owns it');
  perform pg_temp.service();
  update public.multiplayer_leagues set closed_at = null where key = 'PATRNBBB';
  perform pg_temp.claims(v_ana);
  perform pg_temp.assert_true(
    (select mine.is_frozen and mine.is_open and mine.my_rank is null
       from public.multiplayer_my_leagues() mine where mine.key = 'PATRNBBB'),
    'my leagues: open again, the league is marked as frozen');

  -- The league of a Patrono keeps scoring.
  v_table := pg_temp.league_table('PATRNAAA', 'current');
  perform pg_temp.assert_true(
    v_table = '1:Bia:500:5:2:4:0:0:1:- | 2:Ana:500:5:3:3:8:1:1:- | 3:Patrona:120:2:0:1:0:0:1:owner | 4:Caio:0:0:0:0:2:0:1:-',
    'from the rule on the league of a Patrono scores: ' || v_table);
  perform pg_temp.assert_true(
    (select not card.is_frozen and card.owner_is_patron from public.multiplayer_league_public('PATRNAAA') card),
    'the card of a Patrono''s league is not frozen');
  perform pg_temp.assert_true(
    (select not mine.is_frozen and mine.my_rank = 2 from public.multiplayer_my_leagues() mine where mine.key = 'PATRNAAA'),
    'my leagues: the league of a Patrono keeps its rank');

  -- One call of the ranker for both leagues: Ana scores in the league of the Patrono and has
  -- nothing in the frozen one.
  perform pg_temp.service();
  perform pg_temp.assert_true(
    (select string_agg(format('%s:%s:%s:%s', leagues.key, ranks.rank, ranks.total_points, ranks.goals), ' ' order by leagues.key)
       from public._multiplayer_league_member_ranks(
         array(select id from public.multiplayer_leagues where key in ('PATRNAAA', 'PATRNBBB')), 'current') ranks
       join public.multiplayer_leagues leagues on leagues.id = ranks.league_id
      where ranks.user_id = v_ana) ~ '^PATRNAAA:2:500:8 PATRNBBB:[12]:0:0$',
    'the ranker gives a frozen league no points, also next to a league that scores');

  -- Joining a frozen league still works.
  perform pg_temp.claims(v_duda);
  perform pg_temp.assert_true(public.multiplayer_league_join('PATRNBBB'), 'an account joins a frozen league');
  perform pg_temp.assert_true(
    (select card.member_count = 3 and card.viewer_role = 'member' and card.is_frozen
       from public.multiplayer_league_public('PATRNBBB') card),
    'the frozen league has one more member');

  -- The owner becomes a Patrono: the points are back, nothing was lost.
  perform pg_temp.service();
  update public.profiles set patron_until = now() + interval '40 days' where id = v_member;
  perform pg_temp.claims(v_ana);
  v_table := pg_temp.league_table('PATRNBBB', 'current');
  perform pg_temp.assert_true(
    v_table like '1:Ana:500:5:3:3:8:0:0:- | 2:%:0:0:0:0:0:0:0:% | 3:%:0:0:0:0:0:0:0:%',
    'the league scores again when its owner is a Patrono again: ' || v_table);
  perform pg_temp.assert_true(
    (select not card.is_frozen and card.owner_is_patron from public.multiplayer_league_public('PATRNBBB') card),
    'the card is no longer frozen');
  perform pg_temp.assert_true(
    (select not mine.is_frozen and mine.my_rank = 1 from public.multiplayer_my_leagues() mine where mine.key = 'PATRNBBB'),
    'my leagues: the rank is back');

  -- And the other way: the Patrono tier of an owner ends and its league freezes.
  perform pg_temp.service();
  update public.profiles set patron_until = null where id = v_member;
  update public.profiles set patron_until = now() - interval '1 minute' where id = v_patron;
  perform pg_temp.claims(v_ana);
  perform pg_temp.assert_true(
    (select card.is_frozen and not card.owner_is_patron from public.multiplayer_league_public('PATRNAAA') card),
    'the league freezes when the Patrono tier of its owner ends');
  perform pg_temp.assert_true(
    (select bool_and(standings.total_points = 0 and standings.goals = 0 and standings.wins_in_league = 0
        and standings.games_between = 0) and count(*) = 4
       from public.multiplayer_league_standings('PATRNAAA', 'current') standings),
    'and its table shows no points');
  perform pg_temp.service();
  update public.profiles set patron_until = now() + interval '40 days' where id = v_patron;
end;
$$;

-- 6. A league holds 100 members. The 98 extra members have no account, so the foreign key is
--    dropped for them and the block undoes itself (a subtransaction) once it has checked.
do $$
declare
  v_patron uuid := '00000000-0000-4000-8000-000000204001';
  v_duda uuid := '00000000-0000-4000-8000-000000204007';
  v_eva uuid := '00000000-0000-4000-8000-000000204008';
  v_league uuid;
  v_checked boolean := false;
begin
  perform pg_temp.rule(timestamptz '2020-01-01T00:00:00Z');
  begin
    alter table public.multiplayer_league_members drop constraint multiplayer_league_members_user_id_fkey;
    insert into public.multiplayer_leagues (key, name, owner_id) values ('PATRNGGG', 'Liga Cheia', v_patron)
    returning id into v_league;
    insert into public.multiplayer_league_members (league_id, user_id, role) values (v_league, v_patron, 'owner');
    insert into public.multiplayer_league_members (league_id, user_id, role)
    select v_league, gen_random_uuid(), 'member' from generate_series(1, 98);

    perform pg_temp.claims(v_duda);
    perform pg_temp.assert_true(public.multiplayer_league_join('PATRNGGG'), 'the 100th member joins');
    perform pg_temp.assert_true(
      (select card.member_count = 100 and card.member_limit = 100 from public.multiplayer_league_public('PATRNGGG') card),
      'the league has 100 members');
    perform pg_temp.claims(v_eva);
    perform pg_temp.assert_true(
      pg_temp.error_of('select public.multiplayer_league_join(''PATRNGGG'')') = 'multiplayer-league-full',
      'the 101st member is refused');
    perform pg_temp.service();
    v_checked := true;
    raise exception 'undo the full league';
  exception when others then
    if sqlerrm <> 'undo the full league' then raise; end if;
  end;
  perform pg_temp.service();
  perform pg_temp.assert_true(v_checked, 'the block of the full league ran to its end');
  perform pg_temp.assert_true(
    not exists (select 1 from public.multiplayer_leagues where key = 'PATRNGGG')
      and exists (select 1 from pg_constraint where conname = 'multiplayer_league_members_user_id_fkey'),
    'the full league and the dropped foreign key are undone');
end;
$$;

-- 7. The close. The rule starts with the previous season: the season before it closed under the
--    old rule (every league counts), the previous one under the new rule.
do $$
declare
  v_patron uuid := '00000000-0000-4000-8000-000000204001';
  v_member uuid := '00000000-0000-4000-8000-000000204002';
  v_ana uuid := '00000000-0000-4000-8000-000000204004';
  v_bia uuid := '00000000-0000-4000-8000-000000204005';
  v_caio uuid := '00000000-0000-4000-8000-000000204006';
  v_duda uuid := '00000000-0000-4000-8000-000000204007';
  v_previous test_seasons := (select s from test_seasons s where s.which = 'previous');
  v_older test_seasons := (select s from test_seasons s where s.which = 'older');
  v_oldest test_seasons := (select s from test_seasons s where s.which = 'oldest');
  v_written integer;
  v_table text;
  v_season public.multiplayer_league_seasons;
begin
  perform pg_temp.service();
  -- The closures of this database, if a suite left any, are out of the way until the rollback.
  delete from public.multiplayer_season_closures;

  -- A season that ended and has no closure yet: its standings rows still answer 'previous'.
  perform pg_temp.rule(timestamptz '2999-01-01T00:00:00Z');
  perform pg_temp.claims(v_ana);
  v_table := pg_temp.league_table('PATRNAAA', 'previous');
  perform pg_temp.assert_true(
    v_table like '1:Ana:9999:9:9:9:80:1:1:- | %',
    'a season that ended and is not closed yet reads its standings rows: ' || v_table);
  perform pg_temp.service();

  perform pg_temp.rule(v_previous.season_start);
  perform pg_temp.assert_true(
    public.close_multiplayer_league_seasons() = 0,
    'without a closed season the close writes nothing');

  -- Season numbers of the test: 5 is before the first season the close stores; 9001 and 9002
  -- stand for seasons 6 and 7.
  insert into public.multiplayer_season_closures (season_key, season_number, season_start, season_end, ranked_players)
  values
    (v_oldest.season_key, 5, v_oldest.season_start, v_oldest.season_end, 0),
    (v_older.season_key, 9001, v_older.season_start, v_older.season_end, 3),
    (v_previous.season_key, 9002, v_previous.season_start, v_previous.season_end, 5);
  insert into public.multiplayer_season_ranking_snapshots (
    season_key, season_number, season_start, season_end, rank, user_id, display_name, is_member,
    total_points, titles, rooms_played, families_played, passport_complete
  ) values
    (v_oldest.season_key, 5, v_oldest.season_start, v_oldest.season_end, 1, v_ana, 'Ana', false, 700, 1, 3, 2, false),
    -- Duda joined the league of Membro today: its points of a closed season are not of the league.
    (v_older.season_key, 9001, v_older.season_start, v_older.season_end, 1, v_duda, 'Duda', false, 999, 3, 9, 5, false),
    (v_older.season_key, 9001, v_older.season_start, v_older.season_end, 2, v_member, 'Membro', true, 90, 0, 2, 1, false),
    (v_older.season_key, 9001, v_older.season_start, v_older.season_end, 3, v_ana, 'Ana', false, 80, 0, 2, 1, false),
    (v_previous.season_key, 9002, v_previous.season_start, v_previous.season_end, 1, v_ana, 'Ana', false, 300, 1, 4, 3, false),
    -- Bia and Patrona tie on points: the families decide, although Patrona has a title.
    (v_previous.season_key, 9002, v_previous.season_start, v_previous.season_end, 2, v_bia, 'Bia', false, 100, 0, 3, 3, false),
    (v_previous.season_key, 9002, v_previous.season_start, v_previous.season_end, 3, v_patron, 'Patrona', true, 100, 1, 3, 2, false),
    (v_previous.season_key, 9002, v_previous.season_start, v_previous.season_end, 4, v_member, 'Membro', true, 50, 0, 1, 1, false);

  v_written := public.close_multiplayer_league_seasons();
  -- Leagues A, B and F in two seasons. Not league C (closed before both), not the leagues
  -- created today, and nothing for season 5.
  perform pg_temp.assert_true(v_written = 6, 'the close writes one row per league and closed season: ' || v_written);
  perform pg_temp.assert_true(
    (select count(*) = 6 and count(*) filter (where seasons.season_number = 5) = 0
       from public.multiplayer_league_seasons seasons),
    'six league seasons, none before season 6');
  perform pg_temp.assert_true(
    not exists (
      select 1 from public.multiplayer_league_seasons seasons
      join public.multiplayer_leagues leagues on leagues.id = seasons.league_id
      where leagues.key not in ('PATRNAAA', 'PATRNBBB', 'PATRNFFF')
    ),
    'a league closed before the season, or created after it, has no row');

  -- League A, the previous season: counted (its owner is a Patrono), three members scored.
  select seasons.* into v_season
  from public.multiplayer_league_seasons seasons
  join public.multiplayer_leagues leagues on leagues.id = seasons.league_id
  where leagues.key = 'PATRNAAA' and seasons.season_key = v_previous.season_key;
  perform pg_temp.assert_true(
    v_season.counted and v_season.ranked_members = 4 and v_season.scoring_members = 3
      and v_season.champion_user_id = v_ana and v_season.trophy
      and v_season.season_number = 9002 and v_season.season_start = v_previous.season_start
      and v_season.season_end = v_previous.season_end,
    'a counted season stores its champion, and three scoring members give a trophy');
  select string_agg(format('%s:%s:%s:%s:%s:%s:%s:%s', final_rows.rank, profiles.display_name, final_rows.total_points,
      final_rows.rooms_played, final_rows.titles, final_rows.families_played, final_rows.goals, final_rows.wins_in_league),
      ' | ' order by final_rows.rank)
  into v_table
  from public.multiplayer_league_season_rows final_rows
  join public.profiles profiles on profiles.id = final_rows.user_id
  where final_rows.league_id = v_season.league_id and final_rows.season_key = v_season.season_key;
  perform pg_temp.assert_true(
    v_table = '1:Ana:300:4:1:3:80:1 | 2:Bia:100:3:0:3:0:0 | 3:Patrona:100:3:1:2:0:0 | 4:Caio:0:0:0:0:0:0',
    'the final table has the snapshot points, the goals and the wins between members: ' || v_table);

  -- League A, the season before: one member scored, so a champion and no trophy.
  select seasons.* into v_season
  from public.multiplayer_league_seasons seasons
  join public.multiplayer_leagues leagues on leagues.id = seasons.league_id
  where leagues.key = 'PATRNAAA' and seasons.season_key = v_older.season_key;
  perform pg_temp.assert_true(
    v_season.counted and v_season.ranked_members = 4 and v_season.scoring_members = 1
      and v_season.champion_user_id = v_ana and not v_season.trophy,
    'fewer than three scoring members: a champion and no trophy');

  -- League B, owner not a Patrono. The season from before the rule counts, as season 6 will.
  select seasons.* into v_season
  from public.multiplayer_league_seasons seasons
  join public.multiplayer_leagues leagues on leagues.id = seasons.league_id
  where leagues.key = 'PATRNBBB' and seasons.season_key = v_older.season_key;
  perform pg_temp.assert_true(
    v_season.counted and v_season.ranked_members = 2 and v_season.scoring_members = 2
      and v_season.champion_user_id = v_member and not v_season.trophy,
    'a season that started before the rule counts for an owner who is not a Patrono');
  perform pg_temp.assert_true(
    not exists (
      select 1 from public.multiplayer_league_season_rows final_rows
      where final_rows.league_id = v_season.league_id and final_rows.user_id = v_duda
    ),
    'a member who joined after the season ended is not in its final table');

  -- League B, the season under the rule: frozen at the close.
  select seasons.* into v_season
  from public.multiplayer_league_seasons seasons
  join public.multiplayer_leagues leagues on leagues.id = seasons.league_id
  where leagues.key = 'PATRNBBB' and seasons.season_key = v_previous.season_key;
  perform pg_temp.assert_true(
    v_season.counted is false and v_season.ranked_members = 0 and v_season.scoring_members = 0
      and v_season.champion_user_id is null and v_season.trophy is false,
    'a frozen league closes the season with counted = false and no champion');
  perform pg_temp.assert_true(
    not exists (
      select 1 from public.multiplayer_league_season_rows final_rows
      where final_rows.league_id = v_season.league_id and final_rows.season_key = v_season.season_key
    ),
    'a frozen league stores no final table');

  -- League F, the season before: it counted and nobody scored.
  perform pg_temp.assert_true(
    (select seasons.counted and seasons.ranked_members = 2 and seasons.scoring_members = 0
        and seasons.champion_user_id is null and not seasons.trophy
       from public.multiplayer_league_seasons seasons
       join public.multiplayer_leagues leagues on leagues.id = seasons.league_id
      where leagues.key = 'PATRNFFF' and seasons.season_key = v_older.season_key),
    'a season in which nobody scored has no champion');
  perform pg_temp.assert_true(
    (select seasons.counted and seasons.scoring_members = 1 and seasons.champion_user_id = v_patron and not seasons.trophy
       from public.multiplayer_league_seasons seasons
       join public.multiplayer_leagues leagues on leagues.id = seasons.league_id
      where leagues.key = 'PATRNFFF' and seasons.season_key = v_previous.season_key),
    'the only member who scored is the champion, without a trophy');

  -- Idempotent.
  create temp table test_league_seasons_before on commit drop as
    select * from public.multiplayer_league_seasons;
  create temp table test_league_rows_before on commit drop as
    select * from public.multiplayer_league_season_rows;
  perform pg_temp.assert_true(public.close_multiplayer_league_seasons() = 0, 'a second close writes nothing');
  perform pg_temp.assert_true(
    not exists (select * from public.multiplayer_league_seasons except select * from test_league_seasons_before)
      and not exists (select * from test_league_seasons_before except select * from public.multiplayer_league_seasons)
      and not exists (select * from public.multiplayer_league_season_rows except select * from test_league_rows_before)
      and not exists (select * from test_league_rows_before except select * from public.multiplayer_league_season_rows),
    'the second close changed no stored season');
end;
$$;

-- 8. 'previous' reads what the close stored, the card lists the champions, and a visitor reads
--    the card.
do $$
declare
  v_patron uuid := '00000000-0000-4000-8000-000000204001';
  v_member uuid := '00000000-0000-4000-8000-000000204002';
  v_ana uuid := '00000000-0000-4000-8000-000000204004';
  v_bia uuid := '00000000-0000-4000-8000-000000204005';
  v_duda uuid := '00000000-0000-4000-8000-000000204007';
  v_current test_seasons := (select s from test_seasons s where s.which = 'current');
  v_previous test_seasons := (select s from test_seasons s where s.which = 'previous');
  v_older test_seasons := (select s from test_seasons s where s.which = 'older');
  v_patron_league text := (select key from test_patron_league);
  v_table text;
  v_expected text;
  v_champions jsonb;
  v_card record;
begin
  perform pg_temp.service();
  -- After the close: Bia leaves league A, Duda joins it with points of that season, the snapshot
  -- of Ana changes and Ana wins one more duel of that season. The stored table does not move.
  delete from public.multiplayer_league_members league_members
  using public.multiplayer_leagues leagues
  where leagues.id = league_members.league_id and leagues.key = 'PATRNAAA' and league_members.user_id = v_bia;
  insert into public.multiplayer_league_members (league_id, user_id, role)
  select leagues.id, v_duda, 'member' from public.multiplayer_leagues leagues where leagues.key = 'PATRNAAA';
  update public.multiplayer_season_ranking_snapshots set total_points = 1
  where season_key = v_previous.season_key and user_id = v_ana;
  insert into public.multiplayer_season_ranking_snapshots (
    season_key, season_number, season_start, season_end, rank, user_id, display_name, is_member,
    total_points, titles, rooms_played, families_played, passport_complete
  ) values (v_previous.season_key, 9002, v_previous.season_start, v_previous.season_end, 5, v_duda, 'Duda', false, 800, 0, 1, 1, false);
  insert into public.multiplayer_head_to_head_matches (
    room_id, fixture_id, competition, round_number, user_a_id, user_b_id, user_a_key, user_b_key,
    user_a_display_name, user_b_display_name, user_a_goals, user_b_goals, winner_user_id, played_at
  )
  select gen_random_uuid(), 'patron-league-late', 'worldcup', 1, v_patron, v_ana,
    (select user_key from public.profiles where id = v_patron), (select user_key from public.profiles where id = v_ana),
    'A', 'B', 0, 1, v_ana, v_previous.season_start + interval '5 hours';

  perform pg_temp.claims(v_ana);
  v_table := pg_temp.league_table('PATRNAAA', 'previous');
  perform pg_temp.assert_true(
    v_table = '1:Ana:300:4:1:3:80:1:2:- | 2:Bia:100:3:0:3:0:0:2:- | 3:Patrona:100:3:1:2:0:0:2:owner | 4:Caio:0:0:0:0:0:0:2:-',
    'the previous season reads the stored table, points, goals and wins: ' || v_table);

  -- A stored season that did not count: the members of today, without points.
  select string_agg(format('%s:%s:0:0:0:0:0:0:0:%s', ordered.position, ordered.display_name,
      case when ordered.id = v_member then 'owner' else '-' end), ' | ' order by ordered.position)
  into v_expected
  from (
    select profiles.id, profiles.display_name, row_number() over (order by profiles.user_key) as position
    from public.profiles profiles where profiles.id in (v_member, v_ana, v_duda)
  ) ordered;
  v_table := pg_temp.league_table('PATRNBBB', 'previous');
  perform pg_temp.assert_true(
    v_table = v_expected,
    'a previous season that did not count lists the members without points: ' || v_table);

  -- A league without a stored row for that season (created after it): the members of today with
  -- the points of the season snapshot (Ana has 1 there now), not of the standings rows (9999).
  perform pg_temp.service();
  insert into public.multiplayer_league_members (league_id, user_id, role)
  select leagues.id, fixture.user_id, 'member'
  from public.multiplayer_leagues leagues cross join (values (v_duda), (v_ana)) as fixture(user_id)
  where leagues.key = v_patron_league;
  perform pg_temp.claims(v_duda);
  v_table := pg_temp.league_table(v_patron_league, 'previous');
  perform pg_temp.assert_true(
    v_table = '1:Duda:800:1:0:1:0:0:1:- | 2:Patrona:100:3:1:2:0:0:1:owner | 3:Ana:1:4:1:3:80:1:1:-',
    'a previous season without a stored table reads the season snapshot: ' || v_table);

  -- The champions on the card, newest season first.
  perform pg_temp.claims(v_ana);
  select card.champions into v_champions from public.multiplayer_league_public('PATRNAAA') card;
  perform pg_temp.assert_true(
    v_champions = jsonb_build_array(
      jsonb_build_object('season_number', 9002, 'season_key', v_previous.season_key, 'display_name', 'Ana',
        'user_key', (select user_key from public.profiles where id = v_ana), 'total_points', 300, 'trophy', true),
      jsonb_build_object('season_number', 9001, 'season_key', v_older.season_key, 'display_name', 'Ana',
        'user_key', (select user_key from public.profiles where id = v_ana), 'total_points', 80, 'trophy', false)),
    'the card lists the champions, newest first: ' || v_champions::text);
  select card.champions into v_champions from public.multiplayer_league_public('PATRNBBB') card;
  perform pg_temp.assert_true(
    v_champions = jsonb_build_array(
      jsonb_build_object('season_number', 9001, 'season_key', v_older.season_key, 'display_name', 'Membro',
        'user_key', (select user_key from public.profiles where id = v_member), 'total_points', 90, 'trophy', false)),
    'a season that did not count has no champion on the card: ' || v_champions::text);
  perform pg_temp.assert_true(
    (select card.champions = '[]'::jsonb from public.multiplayer_league_public(v_patron_league) card),
    'a league without a closed season answers an empty list');

  -- At most 12 champions.
  perform pg_temp.service();
  insert into public.multiplayer_league_seasons (
    league_id, season_key, season_number, season_start, season_end, counted, ranked_members,
    scoring_members, champion_user_id, trophy
  )
  select leagues.id, 'test-' || n, 8000 + n, v_older.season_start, v_older.season_end, true, 1, 1, v_ana, false
  from public.multiplayer_leagues leagues cross join generate_series(1, 12) n
  where leagues.key = 'PATRNAAA';
  perform pg_temp.claims(v_ana);
  select card.champions into v_champions from public.multiplayer_league_public('PATRNAAA') card;
  perform pg_temp.assert_true(
    jsonb_array_length(v_champions) = 12
      and (v_champions -> 0 ->> 'season_number')::integer = 9002
      and (v_champions -> 11 ->> 'season_number')::integer = 8003,
    'the card lists the 12 newest champions');
  perform pg_temp.service();
  delete from public.multiplayer_league_seasons where season_key like 'test-%';

  -- A visitor (no session, role anon) reads the card with the new columns.
  perform pg_temp.claims(null);
  set local role anon;
  select * into v_card from public.multiplayer_league_public('patrnaaa');
  reset role;
  perform pg_temp.service();
  perform pg_temp.assert_true(
    v_card.key = 'PATRNAAA' and v_card.viewer_role is null and v_card.member_limit = 100
      and v_card.owner_is_patron and v_card.is_frozen is false
      and v_card.season_number = v_current.season_number and v_card.season_ends_at = v_current.season_end
      and jsonb_array_length(v_card.champions) = 2 and v_card.member_count = 4,
    'a visitor reads the card with the limit, the owner tier, the season and the champions');

  -- A closed league keeps its history for its own members only, as its table does.
  update public.multiplayer_leagues set closed_at = now() where key = 'PATRNAAA';
  perform pg_temp.claims(null);
  perform pg_temp.assert_true(
    (select card.champions = '[]'::jsonb and not card.is_open from public.multiplayer_league_public('PATRNAAA') card),
    'a visitor does not read the champions of a closed league');
  perform pg_temp.claims(v_ana);
  perform pg_temp.assert_true(
    (select jsonb_array_length(card.champions) = 2 from public.multiplayer_league_public('PATRNAAA') card),
    'a member still reads the champions of its closed league');
  perform pg_temp.service();
  update public.multiplayer_leagues set closed_at = null where key = 'PATRNAAA';
end;
$$;

-- 9. The account notices of 0206. The migration file itself runs here, on the leagues above:
--    Patrona and Membro own leagues; Ana, Caio and Duda are members; Membro is also a plain
--    member of league A; Bia left its only league; Livre, Eva and Xico are in none.
insert into public.multiplayer_league_members (league_id, user_id, role)
select leagues.id, '00000000-0000-4000-8000-000000204002', 'member'
from public.multiplayer_leagues leagues where leagues.key = 'PATRNAAA';

-- @migration 0206_league_patron_notice.sql

do $$
declare
  v_notices text;
begin
  select string_agg(profiles.display_name || '=' || notices.notice_key, ', ' order by profiles.display_name, notices.notice_key)
  into v_notices
  from public.account_notices notices
  join public.profiles profiles on profiles.id = notices.user_id
  where notices.user_id::text like '00000000-0000-4000-8000-0000002040%';
  perform pg_temp.assert_true(
    v_notices = 'Ana=league-patron-member-2026-11, Caio=league-patron-member-2026-11, '
      || 'Duda=league-patron-member-2026-11, Membro=league-patron-owner-2026-11, Patrona=league-patron-owner-2026-11',
    'an owner gets only the owner notice, a member the member notice, the others none: ' || coalesce(v_notices, 'none'));
  perform pg_temp.assert_true(
    (select count(*) = (select count(*) from public.multiplayer_league_notice_audience())
        and bool_and(notices.shown_at is null)
       from public.account_notices notices
      where notices.notice_key in ('league-patron-owner-2026-11', 'league-patron-member-2026-11')),
    'one unseen notice per account of the audience');
  perform pg_temp.assert_true(
    (select count(*) = count(distinct audience.user_id) and bool_and(audience.role in ('owner', 'member'))
       from public.multiplayer_league_notice_audience() audience),
    'the audience names each account once, as an owner or as a member');

  -- The account reads its notice once, through the claim of 0183.
  perform pg_temp.claims('00000000-0000-4000-8000-000000204004');
  perform pg_temp.assert_true(public.claim_account_notice('league-patron-member-2026-11'), 'a member claims its notice');
  perform pg_temp.assert_true(not public.claim_account_notice('league-patron-member-2026-11'), 'a notice is claimed once');
  perform pg_temp.assert_true(not public.claim_account_notice('league-patron-owner-2026-11'), 'a member has no owner notice');
  perform pg_temp.service();

  -- Ana becomes an owner after the first application. It already has its notice, so a second
  -- application gives it no other.
  insert into public.multiplayer_leagues (key, name, owner_id)
  values ('PATRNHHH', 'Liga da Ana', '00000000-0000-4000-8000-000000204004');
  create temp table test_notices_before on commit drop as select * from public.account_notices;
end;
$$;

-- @migration 0206_league_patron_notice.sql

do $$
begin
  perform pg_temp.assert_true(
    not exists (select * from public.account_notices except select * from test_notices_before)
      and not exists (select * from test_notices_before except select * from public.account_notices),
    'a second application of the migration writes no notice');
  perform pg_temp.assert_true(
    (select count(*) = 1 from pg_constraint
      where conrelid = 'public.push_outbox'::regclass and conname = 'push_outbox_kind_check'),
    'the push kind constraint exists once after two applications');
end;
$$;

rollback;
