\set ON_ERROR_STOP on
-- Daily streak shield (0240). Runs as postgres inside one rolled-back transaction.
--
-- The rule (daily_streak_shield_use_at) is tested at fixed São Paulo instants in March 2031, so the
-- result does not depend on the day the test runs; the client RPC and the read run on the real
-- clock and their expectations are computed from it. The tier is read on the real clock too
-- (public.is_patron), so the fixtures hold clocks relative to now().
begin;

select set_config('request.jwt.claims', '{"role":"service_role"}', true);

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'Daily streak shield check failed: %', p_name;
  end if;
end;
$$;

create function pg_temp.claims(p_user uuid, p_anonymous boolean default false)
returns void
language sql
as $$
  select set_config('request.jwt.claims',
    case when p_user is null then '{"role":"anon"}'
         else json_build_object('role', 'authenticated', 'sub', p_user, 'is_anonymous', p_anonymous)::text end,
    true);
$$;

-- A wall-clock instant in São Paulo.
create function pg_temp.sp(p_local text)
returns timestamptz
language sql
stable
as $$ select (p_local::timestamp) at time zone 'America/Sao_Paulo'; $$;

-- The Daily day index of a São Paulo calendar date: days since 1970-01-01.
create function pg_temp.day(p_date date)
returns integer
language sql
immutable
as $$ select p_date - date '1970-01-01'; $$;

create function pg_temp.use_at(p_user uuid, p_missed date, p_at text)
returns jsonb
language sql
as $$ select public.daily_streak_shield_use_at(p_user, pg_temp.day(p_missed), pg_temp.sp(p_at)); $$;

create function pg_temp.rows_of(p_user uuid)
returns integer
language sql
as $$ select count(*)::integer from public.daily_streak_shields where user_id = p_user; $$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000240001', 'shield-patron@example.invalid'),
  ('00000000-0000-4000-8000-000000240002', 'shield-member@example.invalid'),
  ('00000000-0000-4000-8000-000000240003', 'shield-free@example.invalid'),
  ('00000000-0000-4000-8000-000000240004', 'shield-expired@example.invalid'),
  ('00000000-0000-4000-8000-000000240005', 'shield-sunday@example.invalid'),
  ('00000000-0000-4000-8000-000000240006', 'shield-client@example.invalid'),
  ('00000000-0000-4000-8000-000000240007', 'shield-history@example.invalid'),
  ('00000000-0000-4000-8000-000000240008', 'shield-days@example.invalid');

insert into public.profiles (id) select users.id from auth.users users
where users.id::text like '00000000-0000-4000-8000-000000240%'
on conflict (id) do nothing;

update public.profiles profiles
set paid = fixture.paid, paid_until = fixture.paid_until, patron_until = fixture.patron_until
from (values
  ('00000000-0000-4000-8000-000000240001'::uuid, true, now() + interval '40 days', now() + interval '40 days'),
  ('00000000-0000-4000-8000-000000240002'::uuid, true, now() + interval '40 days', null::timestamptz),
  ('00000000-0000-4000-8000-000000240003'::uuid, false, null::timestamptz, null::timestamptz),
  -- Still a member, the Patrono tier ended yesterday.
  ('00000000-0000-4000-8000-000000240004'::uuid, true, now() + interval '40 days', now() - interval '1 day'),
  ('00000000-0000-4000-8000-000000240005'::uuid, true, now() + interval '40 days', now() + interval '40 days'),
  ('00000000-0000-4000-8000-000000240006'::uuid, true, now() + interval '40 days', now() + interval '40 days'),
  ('00000000-0000-4000-8000-000000240007'::uuid, true, now() + interval '40 days', now() + interval '40 days'),
  ('00000000-0000-4000-8000-000000240008'::uuid, true, now() + interval '40 days', now() + interval '40 days')
) as fixture(id, paid, paid_until, patron_until)
where profiles.id = fixture.id;

-- 1. The day and the week, against two known dates and a run of calendar days.
do $$
declare
  v_date date;
begin
  -- 2026-11-15 is a Sunday, 2026-11-16 a Monday.
  perform pg_temp.assert_true(
    public.daily_streak_shield_day(pg_temp.sp('2026-11-16 00:00:00')) = 20773
      and public.daily_streak_shield_day(pg_temp.sp('2026-11-15 23:59:59.999')) = 20772
      and public.daily_streak_shield_day(pg_temp.sp('2026-11-16 23:59:59.999')) = 20773,
    'the day turns at 00:00 in São Paulo (03:00 UTC)');
  perform pg_temp.assert_true(
    public.daily_streak_shield_day('2026-11-16 03:00:00+00') = 20773
      and public.daily_streak_shield_day('2026-11-16 02:59:59.999+00') = 20772,
    'the day index is challengeDayIndex: floor((epoch ms - 3 h) / 24 h)');
  perform pg_temp.assert_true(
    public.daily_streak_shield_week(20772) = 2967 and public.daily_streak_shield_week(20773) = 2968
      and public.daily_streak_shield_week(pg_temp.day('2031-03-10')) = public.daily_streak_shield_week(pg_temp.day('2031-03-16'))
      and public.daily_streak_shield_week(pg_temp.day('2031-03-17')) = public.daily_streak_shield_week(pg_temp.day('2031-03-16')) + 1,
    'the week turns from Sunday to Monday');
  for v_date in select generate_series(date '2026-10-01', date '2027-03-31', interval '1 day')::date loop
    perform pg_temp.assert_true(
      (public.daily_streak_shield_week(pg_temp.day(v_date)) = public.daily_streak_shield_week(pg_temp.day(v_date) - 1))
        = (extract(isodow from v_date) <> 1),
      'a week runs Monday to Sunday: ' || v_date);
  end loop;
end;
$$;

-- 2. The rule, at fixed instants. 2031-03-12 is a Wednesday of the week Monday 10 - Sunday 16.
do $$
declare
  v_patron constant uuid := '00000000-0000-4000-8000-000000240001';
  v_answer jsonb;
begin
  v_answer := pg_temp.use_at(v_patron, '2031-03-11', '2031-03-12 10:00:00');
  perform pg_temp.assert_true(
    v_answer = jsonb_build_object('ok', true, 'missed_day', pg_temp.day('2031-03-11'),
      'week_index', public.daily_streak_shield_week(pg_temp.day('2031-03-11')),
      'used_at', pg_temp.sp('2031-03-12 10:00:00'), 'repeated', false),
    'a Patrono covers yesterday: ' || v_answer::text);
  perform pg_temp.assert_true(pg_temp.rows_of(v_patron) = 1, 'the shield is one row');

  v_answer := pg_temp.use_at(v_patron, '2031-03-11', '2031-03-12 22:00:00');
  perform pg_temp.assert_true(
    (v_answer ->> 'ok')::boolean and (v_answer ->> 'repeated')::boolean
      and (v_answer ->> 'missed_day')::integer = pg_temp.day('2031-03-11')
      and (v_answer ->> 'used_at')::timestamptz = pg_temp.sp('2031-03-12 10:00:00'),
    'the same day again answers ok, repeated, with the first use: ' || v_answer::text);
  perform pg_temp.assert_true(pg_temp.rows_of(v_patron) = 1, 'a repeat writes no second row');

  v_answer := pg_temp.use_at(v_patron, '2031-03-12', '2031-03-13 10:00:00');
  perform pg_temp.assert_true(
    v_answer ->> 'error' = 'week-used' and not (v_answer ->> 'ok')::boolean,
    'another day of the same week is refused: ' || v_answer::text);
  perform pg_temp.assert_true(pg_temp.rows_of(v_patron) = 1, 'a refusal writes nothing');

  v_answer := pg_temp.use_at(v_patron, '2031-03-17', '2031-03-18 10:00:00');
  perform pg_temp.assert_true(
    (v_answer ->> 'ok')::boolean and not (v_answer ->> 'repeated')::boolean
      and (v_answer ->> 'week_index')::integer = public.daily_streak_shield_week(pg_temp.day('2031-03-11')) + 1,
    'the next week has its own shield: ' || v_answer::text);
  perform pg_temp.assert_true(pg_temp.rows_of(v_patron) = 2, 'one row per week');
end;
$$;

-- 3. Only yesterday, on the server's clock.
do $$
declare
  v_patron constant uuid := '00000000-0000-4000-8000-000000240008';
begin
  perform pg_temp.assert_true(
    pg_temp.use_at(v_patron, '2031-03-12', '2031-03-12 10:00:00') ->> 'error' = 'invalid-day',
    'today is refused');
  perform pg_temp.assert_true(
    pg_temp.use_at(v_patron, '2031-03-10', '2031-03-12 10:00:00') ->> 'error' = 'invalid-day',
    'two days ago is refused');
  perform pg_temp.assert_true(
    pg_temp.use_at(v_patron, '2031-03-13', '2031-03-12 10:00:00') ->> 'error' = 'invalid-day',
    'tomorrow is refused');
  perform pg_temp.assert_true(
    public.daily_streak_shield_use_at(v_patron, null, pg_temp.sp('2031-03-12 10:00:00')) ->> 'error' = 'invalid-day',
    'no day is refused');
  -- One millisecond before midnight the 11th is still today.
  perform pg_temp.assert_true(
    pg_temp.use_at(v_patron, '2031-03-11', '2031-03-11 23:59:59.999') ->> 'error' = 'invalid-day',
    'yesterday is read in São Paulo time');
  perform pg_temp.assert_true(pg_temp.rows_of(v_patron) = 0, 'invalid days write nothing');
  perform pg_temp.assert_true(
    (pg_temp.use_at(v_patron, '2031-03-11', '2031-03-12 00:00:00') ->> 'ok')::boolean,
    'at midnight the 11th is yesterday');
end;
$$;

-- 4. The week boundary in São Paulo time: Saturday and Sunday share a week, Monday starts another.
do $$
declare
  v_patron constant uuid := '00000000-0000-4000-8000-000000240005';
begin
  perform pg_temp.assert_true(
    (pg_temp.use_at(v_patron, '2031-03-15', '2031-03-16 23:59:59') ->> 'ok')::boolean,
    'Saturday is covered on Sunday night');
  perform pg_temp.assert_true(
    pg_temp.use_at(v_patron, '2031-03-16', '2031-03-17 00:00:00') ->> 'error' = 'week-used',
    'Sunday is in the week of that Saturday');
  perform pg_temp.assert_true(
    (pg_temp.use_at(v_patron, '2031-03-17', '2031-03-18 00:00:00') ->> 'ok')::boolean,
    'Monday starts a new week');
  perform pg_temp.assert_true(pg_temp.rows_of(v_patron) = 2, 'two weeks, two rows');
end;
$$;

-- 5. Only an active Patrono.
do $$
begin
  perform pg_temp.assert_true(
    pg_temp.use_at('00000000-0000-4000-8000-000000240002', '2031-03-11', '2031-03-12 10:00:00') ->> 'error' = 'patron-only',
    'a member is refused');
  perform pg_temp.assert_true(
    pg_temp.use_at('00000000-0000-4000-8000-000000240003', '2031-03-11', '2031-03-12 10:00:00') ->> 'error' = 'patron-only',
    'a free account is refused');
  perform pg_temp.assert_true(
    pg_temp.use_at('00000000-0000-4000-8000-000000240004', '2031-03-11', '2031-03-12 10:00:00') ->> 'error' = 'patron-only',
    'a Patrono whose tier ended is refused');
  perform pg_temp.assert_true(
    pg_temp.use_at('00000000-0000-4000-8000-0000002409ff', '2031-03-11', '2031-03-12 10:00:00') ->> 'error' = 'patron-only',
    'an account without a profile is refused');
  perform pg_temp.assert_true(
    pg_temp.use_at(null, '2031-03-11', '2031-03-12 10:00:00') ->> 'error' = 'auth-required',
    'no account is refused');
  perform pg_temp.assert_true(
    (select count(*) from public.daily_streak_shields where user_id in (
      '00000000-0000-4000-8000-000000240002', '00000000-0000-4000-8000-000000240003',
      '00000000-0000-4000-8000-000000240004')) = 0,
    'refused accounts have no row');
end;
$$;

-- 6. The client RPC and the read, as the real roles, on the real clock.
create temp table client_answers (label text primary key, answer jsonb, error text) on commit drop;
grant all on client_answers to anon, authenticated;
-- The browser roles cannot run the day helper: the test reads today here, as postgres.
select set_config('shield_test.today', public.daily_streak_shield_day(now())::text, true);

select pg_temp.claims('00000000-0000-4000-8000-000000240006');
set local role authenticated;
insert into client_answers (label, answer)
values ('use', public.daily_streak_shield_use(current_setting('shield_test.today')::integer - 1));
insert into client_answers (label, answer)
values ('use again', public.daily_streak_shield_use(current_setting('shield_test.today')::integer - 1));
insert into client_answers (label, answer)
values ('today', public.daily_streak_shield_use(current_setting('shield_test.today')::integer));
insert into client_answers (label, answer) values ('mine', public.daily_streak_shields_mine());
do $$
begin
  begin
    insert into public.daily_streak_shields (user_id, week_index, missed_day)
    values ('00000000-0000-4000-8000-000000240006', 0, 0);
    insert into client_answers (label, error) values ('insert', '');
  exception when insufficient_privilege then
    insert into client_answers (label, error) values ('insert', sqlerrm);
  end;
  begin
    perform 1 from public.daily_streak_shields;
    insert into client_answers (label, error) values ('select', '');
  exception when insufficient_privilege then
    insert into client_answers (label, error) values ('select', sqlerrm);
  end;
  begin
    perform public.daily_streak_shield_use_at('00000000-0000-4000-8000-000000240006', 0, now());
    insert into client_answers (label, error) values ('twin', '');
  exception when insufficient_privilege then
    insert into client_answers (label, error) values ('twin', sqlerrm);
  end;
end;
$$;
reset role;

-- A session of an anonymous sign-in is not an account.
select pg_temp.claims('00000000-0000-4000-8000-000000240006', true);
set local role authenticated;
insert into client_answers (label, answer)
values ('anonymous', public.daily_streak_shield_use(current_setting('shield_test.today')::integer - 1));
insert into client_answers (label, answer) values ('anonymous mine', public.daily_streak_shields_mine());
reset role;

-- A member through the client RPC.
select pg_temp.claims('00000000-0000-4000-8000-000000240002');
set local role authenticated;
insert into client_answers (label, answer)
values ('member', public.daily_streak_shield_use(current_setting('shield_test.today')::integer - 1));
insert into client_answers (label, answer) values ('member mine', public.daily_streak_shields_mine());
reset role;

select pg_temp.claims(null);
set local role anon;
do $$
begin
  begin
    perform public.daily_streak_shield_use(0);
    insert into client_answers (label, error) values ('anon use', '');
  exception when insufficient_privilege then
    insert into client_answers (label, error) values ('anon use', sqlerrm);
  end;
  begin
    perform public.daily_streak_shields_mine();
    insert into client_answers (label, error) values ('anon mine', '');
  exception when insufficient_privilege then
    insert into client_answers (label, error) values ('anon mine', sqlerrm);
  end;
  begin
    insert into public.daily_streak_shields (user_id, week_index, missed_day)
    values ('00000000-0000-4000-8000-000000240006', 0, 0);
    insert into client_answers (label, error) values ('anon insert', '');
  exception when insufficient_privilege then
    insert into client_answers (label, error) values ('anon insert', sqlerrm);
  end;
end;
$$;
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

do $$
declare
  v_client constant uuid := '00000000-0000-4000-8000-000000240006';
  v_yesterday constant integer := public.daily_streak_shield_day(now()) - 1;
  v_this_week constant integer := public.daily_streak_shield_week(public.daily_streak_shield_day(now()));
  v_use jsonb := (select answer from client_answers where label = 'use');
  v_mine jsonb := (select answer from client_answers where label = 'mine');
begin
  perform pg_temp.assert_true(
    (v_use ->> 'ok')::boolean and not (v_use ->> 'repeated')::boolean and (v_use ->> 'missed_day')::integer = v_yesterday,
    'the client RPC covers yesterday for a Patrono: ' || coalesce(v_use::text, 'null'));
  perform pg_temp.assert_true(
    (select (answer ->> 'repeated')::boolean from client_answers where label = 'use again'),
    'the client RPC answers a repeat as repeated');
  perform pg_temp.assert_true(
    (select answer ->> 'error' from client_answers where label = 'today') = 'invalid-day',
    'the client RPC refuses today');
  perform pg_temp.assert_true(pg_temp.rows_of(v_client) = 1, 'the client RPC wrote one row');
  perform pg_temp.assert_true(
    v_mine ->> 'ok' = 'true'
      and (v_mine ->> 'week_index')::integer = v_this_week
      -- Yesterday is in the week of today, except on a Monday.
      and (v_mine ->> 'week_free')::boolean = (public.daily_streak_shield_week(v_yesterday) <> v_this_week)
      and v_mine -> 'uses' = jsonb_build_array(jsonb_build_object('missed_day', v_yesterday, 'used_at', v_use -> 'used_at')),
    'the read lists the use and the week: ' || coalesce(v_mine::text, 'null'));
  perform pg_temp.assert_true(
    (select error from client_answers where label = 'insert') like 'permission denied%'
      and (select error from client_answers where label = 'select') like 'permission denied%'
      and (select error from client_answers where label = 'twin') like 'permission denied%',
    'a signed-in client cannot write or read the table, nor call the rule with its own clock');
  perform pg_temp.assert_true(
    (select answer ->> 'error' from client_answers where label = 'anonymous') = 'auth-required'
      and (select answer ->> 'error' from client_answers where label = 'anonymous mine') = 'auth-required',
    'an anonymous session is refused');
  perform pg_temp.assert_true(
    (select answer ->> 'error' from client_answers where label = 'member') = 'patron-only',
    'the client RPC refuses a member');
  perform pg_temp.assert_true(
    (select answer from client_answers where label = 'member mine')
      = jsonb_build_object('ok', true, 'week_index', v_this_week, 'week_free', true, 'uses', '[]'::jsonb),
    'the read of an account without shields');
  perform pg_temp.assert_true(
    (select error from client_answers where label = 'anon use') like 'permission denied%'
      and (select error from client_answers where label = 'anon mine') like 'permission denied%'
      and (select error from client_answers where label = 'anon insert') like 'permission denied%',
    'anon cannot call the RPCs nor write the table');
end;
$$;

-- 7. The read keeps the newest 8, newest first, and sees a use in the week of today.
do $$
declare
  v_user constant uuid := '00000000-0000-4000-8000-000000240007';
  v_today constant integer := public.daily_streak_shield_day(now());
  v_mine jsonb;
  v_days integer[];
begin
  -- Ten weeks: this one (today, a stand-in for a covered day of this week) and nine before it.
  insert into public.daily_streak_shields (user_id, week_index, missed_day, used_at)
  select v_user, public.daily_streak_shield_week(v_today - 7 * back), v_today - 7 * back, now() - make_interval(days => 7 * back)
  from generate_series(0, 9) as back;
  perform pg_temp.claims(v_user);
  v_mine := public.daily_streak_shields_mine();
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  select array_agg((use ->> 'missed_day')::integer order by ordinality) into v_days
  from jsonb_array_elements(v_mine -> 'uses') with ordinality as uses(use, ordinality);
  perform pg_temp.assert_true(
    not (v_mine ->> 'week_free')::boolean
      and v_days = array(select v_today - 7 * back from generate_series(0, 7) as back order by back),
    'the read: week used, the 8 newest days newest first: ' || v_mine::text);
end;
$$;

-- 8. A deleted account takes its shields with it.
do $$
begin
  delete from auth.users where id = '00000000-0000-4000-8000-000000240001';
  perform pg_temp.assert_true(pg_temp.rows_of('00000000-0000-4000-8000-000000240001') = 0, 'shields go with the account');
end;
$$;

rollback;
