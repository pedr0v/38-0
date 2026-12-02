\set ON_ERROR_STOP on
-- Push notifications (0187, 0223). The browser reads no token and writes only its own through the
-- client functions; the claim enforces the rules (preferences, quiet hours 23:00-08:00 in Brasília,
-- at most 2 pushes per account per Brasília day and 1 of them about friend requests, the invite
-- still pending, a reachable device); push_finish records the result and disables the tokens the
-- provider rejects. Section 11 is the membership notice of 0223 (the fourth category and the push
-- of a one-off payer whose member access ends within 3 days), section 12 the end of the free trial
-- (0260, in that category too), and section 13 applies 0260 again over an outbox that holds both
-- (scripts/verify-migrations.mjs replaces its "@migration" line with the file). Runs as postgres
-- inside one rolled-back transaction. Times are built on
-- tomorrow's date in Brasília (v_at), so the result does not depend on the hour the test runs.
begin;

select set_config('request.jwt.claims', '{"role":"service_role"}', true);

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'Push notification check failed: %', p_name;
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

create function pg_temp.claims(p_user uuid, p_anonymous boolean default false)
returns void
language sql
as $$
  select set_config('request.jwt.claims',
    case when p_user is null then '{"role":"anon"}'
         else json_build_object('role', 'authenticated', 'sub', p_user, 'is_anonymous', p_anonymous)::text end,
    true);
$$;

create function pg_temp.service()
returns void
language sql
as $$ select set_config('request.jwt.claims', '{"role":"service_role"}', true); $$;

-- An instant in Brasília, `p_days` after today.
create function pg_temp.at(p_days integer, p_time time)
returns timestamptz
language sql
stable
as $$
  select ((now() at time zone 'America/Sao_Paulo')::date + p_days + p_time) at time zone 'America/Sao_Paulo';
$$;

-- What the client claims: rows, kinds and devices.
create function pg_temp.claim(p_at timestamptz, p_platforms text[] default array['ios', 'android'])
returns table (outbox_id bigint, kind text, payload jsonb, devices jsonb)
language sql
as $$ select * from public.push_claim_batch(200, p_platforms, p_at); $$;

-- Queued rows of the fixture are due from now and valid for a week, whatever their kind.
create function pg_temp.due_now()
returns void
language sql
as $$
  update public.push_outbox
     set not_before = now() - interval '1 hour', expires_at = now() + interval '7 days'
   where status = 'pending' and user_id::text like '00000000-0000-4000-8000-000000185%';
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000185001', 'push-iphone@example.invalid'),
  ('00000000-0000-4000-8000-000000185002', 'push-android@example.invalid'),
  ('00000000-0000-4000-8000-000000185003', 'push-no-device@example.invalid'),
  ('00000000-0000-4000-8000-000000185004', 'push-owner@example.invalid'),
  ('00000000-0000-4000-8000-000000185005', 'push-guest@example.invalid'),
  ('00000000-0000-4000-8000-000000185006', 'push-weekend@example.invalid'),
  ('00000000-0000-4000-8000-000000185007', 'push-ten-devices@example.invalid'),
  ('00000000-0000-4000-8000-000000185008', 'push-blocked@example.invalid'),
  ('00000000-0000-4000-8000-000000185009', 'push-accepted@example.invalid');
update public.profiles set display_name = 'Dono da Liga' where id = '00000000-0000-4000-8000-000000185004';

-- 1. Grants: the browser holds nothing on the tables, calls the five client functions (a visitor
--    only push_device_release, which finishes a sign-out that did not reach the server), and never
--    the claim or the report.
do $$
begin
  perform pg_temp.assert_true(
    not has_table_privilege('anon', 'public.push_devices', 'select')
    and not has_table_privilege('authenticated', 'public.push_devices', 'select')
    and not has_table_privilege('authenticated', 'public.push_devices', 'insert')
    and not has_table_privilege('authenticated', 'public.push_devices', 'update')
    and not has_table_privilege('authenticated', 'public.push_devices', 'delete')
    and not has_table_privilege('authenticated', 'public.push_preferences', 'select')
    and not has_table_privilege('authenticated', 'public.push_preferences', 'insert')
    and not has_table_privilege('authenticated', 'public.push_preferences', 'update')
    and not has_table_privilege('anon', 'public.push_outbox', 'select')
    and not has_table_privilege('authenticated', 'public.push_outbox', 'select')
    and not has_table_privilege('authenticated', 'public.push_outbox', 'insert'),
    'browser roles hold no privilege on the push tables');
  perform pg_temp.assert_true(
    (select bool_and(relrowsecurity) from pg_class
      where oid in ('public.push_devices'::regclass, 'public.push_preferences'::regclass, 'public.push_outbox'::regclass)),
    'RLS is on for the push tables');
  -- 0223 added a column to push_preferences and redefined the functions of the switches.
  perform pg_temp.assert_true(
    (select bool_and(not has_table_privilege(r.name, t.name, p.name))
       from unnest(array['anon', 'authenticated']) r(name),
            unnest(array['public.push_devices', 'public.push_preferences', 'public.push_outbox']) t(name),
            unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p(name)),
    'browser roles hold no table privilege of any kind on the push tables after 0223');
  perform pg_temp.assert_true(
    not exists (select 1 from information_schema.column_privileges c
                 where c.table_schema = 'public'
                   and c.table_name in ('push_devices', 'push_preferences', 'push_outbox')
                   and c.grantee in ('anon', 'authenticated', 'PUBLIC')),
    'browser roles hold no column privilege on the push tables, the new account column included');
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.push_membership_expiring_until(uuid, timestamp with time zone)', 'execute')
    and not has_function_privilege('authenticated', 'public.push_membership_expiring_until(uuid, timestamp with time zone)', 'execute')
    and not has_function_privilege('anon', 'public.push_category(text)', 'execute')
    and not has_function_privilege('authenticated', 'public.push_category(text)', 'execute')
    and not has_function_privilege('anon', 'public.push_wants(uuid, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.push_wants(uuid, text)', 'execute'),
    'the browser asks nothing about the audience of the membership notice or the categories');
  perform pg_temp.assert_true(
    (select proargnames = array['invites', 'weekend', 'daily', 'account'] from pg_proc
      where oid = 'public.push_preferences_get()'::regprocedure)
    and (select proargnames = array['p_category', 'p_enabled', 'invites', 'weekend', 'daily', 'account'] from pg_proc
          where oid = 'public.push_preference_set(text, boolean)'::regprocedure),
    'the switches answer the three columns of 0187 first, then account');
  perform pg_temp.assert_true(
    has_function_privilege('authenticated', 'public.push_device_register(text, text, text)', 'execute')
    and has_function_privilege('authenticated', 'public.push_device_unregister(text)', 'execute')
    and has_function_privilege('authenticated', 'public.push_preferences_get()', 'execute')
    and has_function_privilege('authenticated', 'public.push_preference_set(text, boolean)', 'execute')
    and not has_function_privilege('anon', 'public.push_device_register(text, text, text)', 'execute')
    and not has_function_privilege('anon', 'public.push_device_unregister(text)', 'execute')
    and not has_function_privilege('anon', 'public.push_preference_set(text, boolean)', 'execute')
    and not has_function_privilege('anon', 'public.push_preferences_get()', 'execute'),
    'accounts call the client functions that act on their own rows, visitors none of them');
  perform pg_temp.assert_true(
    has_function_privilege('anon', 'public.push_device_release(text, uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.push_device_release(text, uuid)', 'execute')
    and (select p.prorettype = 'void'::regtype and p.prosecdef from pg_proc p
          where p.oid = 'public.push_device_release(text, uuid)'::regprocedure),
    'anyone holding a token may release it, signed in or not, and gets no answer');
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.push_finish(jsonb, timestamp with time zone)', 'execute')
    and not has_function_privilege('anon', 'public.push_enqueue_scheduled(timestamp with time zone)', 'execute')
    and not has_function_privilege('anon',
      'public.push_enqueue(uuid, text, text, jsonb, timestamp with time zone, timestamp with time zone)', 'execute')
    and not has_function_privilege('anon', 'public.push_enqueue_friend_request()', 'execute'),
    'a visitor enqueues and reports nothing');
  perform pg_temp.assert_true(
    not has_function_privilege('authenticated', 'public.push_claim_batch(integer, text[], timestamp with time zone)', 'execute')
    and not has_function_privilege('anon', 'public.push_claim_batch(integer, text[], timestamp with time zone)', 'execute')
    and not has_function_privilege('authenticated', 'public.push_finish(jsonb, timestamp with time zone)', 'execute')
    and not has_function_privilege('authenticated', 'public.push_enqueue_scheduled(timestamp with time zone)', 'execute')
    and not has_function_privilege('authenticated',
      'public.push_enqueue(uuid, text, text, jsonb, timestamp with time zone, timestamp with time zone)', 'execute')
    and not has_function_privilege('authenticated', 'public.push_enqueue_friend_request()', 'execute')
    and has_function_privilege('service_role', 'public.push_claim_batch(integer, text[], timestamp with time zone)', 'execute')
    and has_function_privilege('service_role', 'public.push_finish(jsonb, timestamp with time zone)', 'execute')
    and has_function_privilege('service_role', 'public.push_enqueue_scheduled(timestamp with time zone)', 'execute'),
    'only the service role enqueues, claims and reports');
end;
$$;

-- 2. Register: the caller's own row, a strict shape, no guest session. Unregister: the caller's
--    own token. Release: the row of a token and the account it was left on, without a session.
do $$
declare
  v_a uuid := '00000000-0000-4000-8000-000000185001';
  v_b uuid := '00000000-0000-4000-8000-000000185002';
  v_guest uuid := '00000000-0000-4000-8000-000000185005';
  v_many uuid := '00000000-0000-4000-8000-000000185007';
  v_ios text := repeat('A1', 32);
  v_spare text := repeat('B2', 32);
  v_denied integer := 0;
begin
  perform pg_temp.claims(v_a);
  perform pg_temp.assert_true(public.push_device_register('ios', v_ios, 'pt'), 'an account registers its iPhone');
  perform pg_temp.assert_true(
    pg_temp.error_of(format('select public.push_device_register(%L, %L, %L)', 'web', v_ios, 'pt')) = 'push-invalid-platform',
    'web is not a push platform');
  perform pg_temp.assert_true(
    pg_temp.error_of(format('select public.push_device_register(%L, %L, %L)', 'ios', 'short', 'pt')) = 'push-invalid-token',
    'a token too short is refused');
  perform pg_temp.assert_true(
    pg_temp.error_of(format('select public.push_device_register(%L, %L, %L)', 'ios', repeat('a', 40) || ''' or ''1', 'pt')) = 'push-invalid-token',
    'a token with other characters is refused');
  perform pg_temp.assert_true(
    pg_temp.error_of(format('select public.push_device_register(%L, %L, %L)', 'ios', repeat('a', 4097), 'pt')) = 'push-invalid-token',
    'a token too long is refused');
  perform pg_temp.assert_true(
    pg_temp.error_of(format('select public.push_device_register(%L, %L, %L)', 'ios', v_ios, 'fr')) = 'push-invalid-locale',
    'only pt, en and es');

  perform pg_temp.claims(v_guest, true);
  perform pg_temp.assert_true(
    pg_temp.error_of(format('select public.push_device_register(%L, %L, %L)', 'ios', v_spare, 'pt')) = 'push-sign-in-required',
    'a guest session registers nothing');
  perform pg_temp.claims(null);
  perform pg_temp.assert_true(
    pg_temp.error_of(format('select public.push_device_register(%L, %L, %L)', 'ios', v_spare, 'pt')) = 'push-sign-in-required',
    'a visitor registers nothing');

  -- The browser cannot read or write the table itself, even its own row.
  perform pg_temp.claims(v_a);
  set local role authenticated;
  begin
    perform count(*) from public.push_devices;
  exception when insufficient_privilege then
    v_denied := v_denied + 1;
  end;
  begin
    insert into public.push_devices (user_id, platform, token) values (v_b, 'ios', v_spare);
  exception when insufficient_privilege then
    v_denied := v_denied + 1;
  end;
  begin
    perform count(*) from public.push_outbox;
  exception when insufficient_privilege then
    v_denied := v_denied + 1;
  end;
  begin
    update public.push_preferences set daily = true;
  exception when insufficient_privilege then
    v_denied := v_denied + 1;
  end;
  reset role;
  perform pg_temp.assert_true(v_denied = 4, 'the browser reads and writes no push table directly');

  perform pg_temp.service();
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.push_devices
      where user_id = v_a and platform = 'ios' and token = v_ios and locale = 'pt' and disabled_at is null),
    'the token is stored on the caller''s account');
  perform pg_temp.assert_true(not exists (select 1 from public.push_devices where token = v_spare), 'no refused token was stored');

  -- A token on another account moves to the caller (the phone changed hands), then back.
  perform pg_temp.claims(v_b);
  perform pg_temp.assert_true(public.push_device_register('ios', v_ios, 'en'), 'the next account on the phone takes the token');
  perform pg_temp.service();
  perform pg_temp.assert_true(
    (select user_id = v_b and locale = 'en' from public.push_devices where token = v_ios)
    and not exists (select 1 from public.push_devices where user_id = v_a),
    'one token, one account');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.push_devices where token = v_ios),
    'a token that changed account has one row');

  -- The first account signed out offline: its removal arrives late, from the phone the second
  -- account now uses. The row is the second account's and stays.
  perform pg_temp.claims(v_b);
  set local role authenticated;
  perform public.push_device_release(v_ios, v_a);
  reset role;
  perform pg_temp.service();
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.push_devices where token = v_ios and user_id = v_b and disabled_at is null),
    'a late release for the account that left does not remove the row of the account that took the token');
  perform pg_temp.claims(v_a);
  perform public.push_device_register('ios', v_ios, 'pt');
  perform pg_temp.claims(v_b);
  perform public.push_device_register('android', 'fcm-android-b:' || repeat('x', 140), 'es');

  -- Unregister: only the caller's own token.
  perform pg_temp.claims(v_a);
  perform public.push_device_register('ios', v_spare, 'pt');
  perform pg_temp.claims(v_b);
  perform pg_temp.assert_true(not public.push_device_unregister(v_spare), 'another account cannot remove the token');
  perform pg_temp.claims(v_a);
  perform pg_temp.assert_true(public.push_device_unregister(v_spare), 'the owner removes it at sign-out');
  perform pg_temp.service();
  perform pg_temp.assert_true(
    not exists (select 1 from public.push_devices where token = v_spare)
    and exists (select 1 from public.push_devices where token = v_ios and user_id = v_a),
    'sign-out removes only that token');

  -- Release: a sign-out that did not reach the server, finished later with nobody signed in. It
  -- takes the token and the account the device left it on; one without the other removes nothing.
  perform pg_temp.claims(v_a);
  perform public.push_device_register('ios', v_spare, 'pt');
  perform pg_temp.claims(null);
  set local role anon;
  perform public.push_device_release(v_spare, v_b);
  perform public.push_device_release(repeat('C3', 32), v_a);
  perform public.push_device_release(v_spare, null);
  perform public.push_device_release(null, v_a);
  perform public.push_device_release(null, null);
  reset role;
  perform pg_temp.service();
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.push_devices where token = v_spare and user_id = v_a)
    and (select count(*) = 2 from public.push_devices where user_id = v_a)
    and (select count(*) = 1 from public.push_devices where user_id = v_b),
    'a release with another account''s id, another token or a missing argument removes nothing');
  perform pg_temp.claims(null);
  set local role anon;
  perform public.push_device_release('  ' || v_spare || ' ', v_a);
  reset role;
  perform pg_temp.service();
  perform pg_temp.assert_true(
    not exists (select 1 from public.push_devices where token = v_spare)
    and exists (select 1 from public.push_devices where token = v_ios and user_id = v_a)
    and (select count(*) = 1 from public.push_devices where user_id = v_b),
    'a release with the token and its account removes that row, with nobody signed in');

  -- Ten devices per account: the one not seen for the longest goes.
  perform pg_temp.claims(v_many);
  for i in 1..11 loop
    perform public.push_device_register('android', 'fcm-many-' || lpad(i::text, 2, '0') || ':' || repeat('y', 60), 'pt');
  end loop;
  perform pg_temp.service();
  perform pg_temp.assert_true(
    (select count(*) = 10 from public.push_devices where user_id = v_many)
    and not exists (select 1 from public.push_devices where token like 'fcm-many-01:%')
    and exists (select 1 from public.push_devices where token like 'fcm-many-11:%'),
    'ten devices at most, the oldest goes');
end;
$$;

-- 3. Preferences: defaults without a row, one switch at a time, the caller's own.
do $$
declare
  v_a uuid := '00000000-0000-4000-8000-000000185001';
  v_b uuid := '00000000-0000-4000-8000-000000185002';
  v_guest uuid := '00000000-0000-4000-8000-000000185005';
begin
  perform pg_temp.claims(v_a);
  perform pg_temp.assert_true(
    (select invites and weekend and not daily from public.push_preferences_get()),
    'without a row: invites and the Weekend League on, the daily duel off');
  perform pg_temp.assert_true(
    (select invites and weekend and daily from public.push_preference_set('daily', true)),
    'the daily duel is opt-in');
  perform pg_temp.assert_true(
    pg_temp.error_of('select public.push_preference_set(''ads'', true)') = 'push-invalid-preference',
    'only the categories that exist');
  perform pg_temp.claims(v_b);
  perform pg_temp.assert_true(
    (select not invites and weekend and not daily from public.push_preference_set('invites', false)),
    'another account keeps its own switches');
  perform pg_temp.claims(v_guest, true);
  perform pg_temp.assert_true(
    pg_temp.error_of('select public.push_preference_set(''daily'', true)') = 'push-sign-in-required',
    'a guest session has no switches');
  perform pg_temp.claims(v_a);
  perform pg_temp.assert_true((select daily from public.push_preferences_get()), 'A kept the daily duel on');
  perform pg_temp.service();
end;
$$;

-- 4. Triggers: a friend request and a league invite queue a push for the recipient that has a
--    device and wants invites; nothing for the others.
do $$
declare
  v_a uuid := '00000000-0000-4000-8000-000000185001';
  v_b uuid := '00000000-0000-4000-8000-000000185002';
  v_c uuid := '00000000-0000-4000-8000-000000185003';
  v_owner uuid := '00000000-0000-4000-8000-000000185004';
  v_league uuid;
  v_invite uuid;
begin
  insert into public.friendships (user_a_id, user_b_id, status, requested_by) values (v_a, v_owner, 'pending', v_owner);
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.push_outbox
      where user_id = v_a and kind = 'friend_request' and params ->> 'from' = v_owner::text and status = 'pending'),
    'a friend request queues a push for the recipient');
  insert into public.friendships (user_a_id, user_b_id, status, requested_by) values (v_c, v_owner, 'pending', v_owner);
  perform pg_temp.assert_true(not exists (select 1 from public.push_outbox where user_id = v_c),
    'nothing for an account without a device');
  perform pg_temp.assert_true(not exists (select 1 from public.push_outbox where user_id = v_owner),
    'nothing for the one who asked');

  insert into public.multiplayer_leagues (key, name, owner_id) values ('PUSHTEST', 'Liga do Teste', v_owner) returning id into v_league;
  insert into public.league_invites (league_id, recipient_id) values (v_league, v_a) returning id into v_invite;
  perform pg_temp.assert_true(
    exists (select 1 from public.push_outbox
             where user_id = v_a and kind = 'league_invite' and params ->> 'invite' = v_invite::text),
    'a league invite queues a push');
  insert into public.league_invites (league_id, recipient_id) values (v_league, v_b);
  perform pg_temp.assert_true(not exists (select 1 from public.push_outbox where user_id = v_b),
    'nothing for an account that turned invites off');
end;
$$;

-- 5. The claim: quiet hours, the payload, the devices, the report, the retries and the cap.
do $$
declare
  v_a uuid := '00000000-0000-4000-8000-000000185001';
  v_ios text := repeat('A1', 32);
  v_device uuid;
  v_friend bigint;
  v_league bigint;
  v_row record;
begin
  perform pg_temp.due_now();
  select id into v_device from public.push_devices where token = v_ios;

  perform pg_temp.assert_true((select count(*) = 0 from pg_temp.claim(pg_temp.at(1, '23:30'))), 'nothing at 23:30');
  perform pg_temp.assert_true((select count(*) = 0 from pg_temp.claim(pg_temp.at(1, '07:59'))), 'nothing at 07:59');
  perform pg_temp.assert_true(
    (select count(*) = 2 from public.push_outbox where user_id = v_a and status = 'pending'),
    'the quiet hours keep the pushes queued');

  create temp table claimed on commit drop as select * from pg_temp.claim(pg_temp.at(1, '10:00'));
  perform pg_temp.assert_true((select count(*) = 2 from claimed), 'both invites go out at 10:00');
  select outbox_id into v_friend from claimed where kind = 'friend_request';
  select outbox_id into v_league from claimed where kind = 'league_invite';
  perform pg_temp.assert_true(
    (select payload ->> 'name' = 'Dono da Liga' from claimed where kind = 'friend_request'),
    'the friend request names who asked');
  perform pg_temp.assert_true(
    (select payload ->> 'league' = 'Liga do Teste' and payload ->> 'leagueKey' = 'PUSHTEST' and payload ->> 'name' = 'Dono da Liga'
       from claimed where kind = 'league_invite'),
    'the league invite names the league, its key and its owner');
  perform pg_temp.assert_true(
    (select bool_and(devices = jsonb_build_array(jsonb_build_object('id', v_device, 'platform', 'ios', 'token', v_ios, 'locale', 'pt')))
       from claimed),
    'the claim hands push-send the device');
  perform pg_temp.assert_true(
    (select bool_and(status = 'sending' and attempts = 1 and claimed_at = pg_temp.at(1, '10:00'))
       from public.push_outbox where id in (v_friend, v_league)),
    'claimed rows are being sent');

  -- The report: malformed items are ignored, a delivered push is sent, a passing failure retries.
  perform pg_temp.assert_true(
    pg_temp.error_of('select public.push_finish(''{"id": 1}''::jsonb)') = 'push-finish-invalid',
    'the report is an array');
  perform pg_temp.assert_true(
    public.push_finish(jsonb_build_array(
      '"junk"'::jsonb,
      jsonb_build_object('id', 'abc', 'sent', 1),
      jsonb_build_object('id', -5, 'sent', 1),
      jsonb_build_object('id', v_friend, 'sent', 1, 'failed', 0, 'retry', false, 'invalid', '[]'::jsonb),
      jsonb_build_object('id', v_league, 'sent', 0, 'failed', 1, 'retry', true, 'reason', 'http-503', 'invalid', 'nope')
    ), pg_temp.at(1, '10:01')) = 2,
    'two rows reported');
  perform pg_temp.assert_true(
    (select status = 'sent' and devices_sent = 1 and finished_at = pg_temp.at(1, '10:01') from public.push_outbox where id = v_friend),
    'a delivered push is sent');
  perform pg_temp.assert_true(
    (select status = 'pending' and reason = 'http-503' and claimed_at is null and attempts = 1
        and not_before = pg_temp.at(1, '10:06') from public.push_outbox where id = v_league),
    'a provider failure goes back to the queue for 5 minutes');
  perform pg_temp.assert_true(
    public.push_finish(jsonb_build_array(jsonb_build_object('id', v_friend, 'sent', 0, 'retry', true)), pg_temp.at(1, '10:02')) = 0,
    'a row that is not being sent does not change');
  perform pg_temp.assert_true((select status = 'sent' from public.push_outbox where id = v_friend), 'still sent');

  -- The cap: the friend request went out, the league invite is the second push of the day, so
  -- the daily duel queued for 10:10 is skipped.
  perform pg_temp.assert_true(
    public.push_enqueue(v_a, 'daily_ready', 'test:cap', jsonb_build_object('day', (pg_temp.at(1, '12:00') at time zone 'America/Sao_Paulo')::date),
      now() - interval '1 hour', now() + interval '7 days'),
    'a third push is queued');
  perform pg_temp.assert_true(
    (select count(*) = 1 and bool_and(outbox_id = v_league) from pg_temp.claim(pg_temp.at(1, '10:10'))),
    'the invite comes back after its retry delay, before the daily duel');
  perform pg_temp.assert_true(
    (select status = 'skipped' and reason = 'daily_cap' from public.push_outbox where dedupe_key = 'test:cap'),
    'at most 2 pushes per account per day');

  -- Three attempts in all.
  perform public.push_finish(jsonb_build_array(jsonb_build_object('id', v_league, 'sent', 0, 'failed', 1, 'retry', true, 'reason', 'http-500')),
    pg_temp.at(1, '10:11'));
  perform pg_temp.assert_true((select count(*) = 1 from pg_temp.claim(pg_temp.at(1, '10:20'))), 'the third attempt');
  perform public.push_finish(jsonb_build_array(jsonb_build_object('id', v_league, 'sent', 0, 'failed', 1, 'retry', true, 'reason', 'http-500')),
    pg_temp.at(1, '10:21'));
  perform pg_temp.assert_true(
    (select status = 'failed' and attempts = 3 and reason = 'http-500' from public.push_outbox where id = v_league),
    'after three attempts the push fails');

  -- The next day the count starts again.
  perform public.push_enqueue(v_a, 'daily_ready', 'test:next-day', jsonb_build_object('day', (pg_temp.at(2, '12:00') at time zone 'America/Sao_Paulo')::date),
    now() - interval '1 hour', now() + interval '7 days');
  perform pg_temp.assert_true(
    (select count(*) = 1 and bool_and(kind = 'daily_ready') from pg_temp.claim(pg_temp.at(2, '10:00'))),
    'a new day, a new count');
  perform public.push_finish(jsonb_build_array(jsonb_build_object('id',
    (select id from public.push_outbox where dedupe_key = 'test:next-day'), 'sent', 1)), pg_temp.at(2, '10:01'));
end;
$$;

-- 6. Stale and unreachable pushes are skipped with the reason; an unconfigured platform waits.
do $$
declare
  v_a uuid := '00000000-0000-4000-8000-000000185001';
  v_b uuid := '00000000-0000-4000-8000-000000185002';
  v_c uuid := '00000000-0000-4000-8000-000000185003';
  v_blocked uuid := '00000000-0000-4000-8000-000000185008';
  v_accepted uuid := '00000000-0000-4000-8000-000000185009';
begin
  insert into public.friendships (user_a_id, user_b_id, status, requested_by) values (v_a, v_blocked, 'pending', v_blocked);
  insert into public.friendships (user_a_id, user_b_id, status, requested_by) values (v_a, v_accepted, 'pending', v_accepted);
  insert into public.user_blocks (blocker_id, blocked_id) values (v_a, v_blocked);
  update public.friendships set status = 'accepted' where user_a_id = v_a and user_b_id = v_accepted;
  -- C has no device: queued by hand, as if the device went away after the enqueue.
  insert into public.push_outbox (user_id, kind, dedupe_key, params, not_before, expires_at)
  values (v_c, 'daily_ready', 'test:no-device', '{}'::jsonb, now() - interval '1 hour', now() + interval '7 days');
  -- An invite that expired before 08:00.
  insert into public.push_outbox (user_id, kind, dedupe_key, params, not_before, expires_at)
  values (v_a, 'friend_request', 'test:expired', jsonb_build_object('from', v_accepted), now() - interval '2 hours', pg_temp.at(3, '07:00'));
  -- B (Android) turned the daily duel on.
  perform pg_temp.claims(v_b);
  perform public.push_preference_set('daily', true);
  perform pg_temp.service();
  perform public.push_enqueue(v_b, 'daily_ready', 'test:android', jsonb_build_object('day', (pg_temp.at(3, '12:00') at time zone 'America/Sao_Paulo')::date),
    now() - interval '1 hour', now() + interval '7 days');
  perform pg_temp.due_now();
  update public.push_outbox set expires_at = pg_temp.at(3, '07:00') where dedupe_key = 'test:expired';

  -- Only iOS credentials: the Android push waits, the rest is decided.
  perform pg_temp.assert_true((select count(*) = 0 from pg_temp.claim(pg_temp.at(3, '10:00'), array['ios'])), 'nothing to send on iOS');
  perform pg_temp.assert_true(
    (select reason = 'stale' from public.push_outbox where user_id = v_a and kind = 'friend_request' and params ->> 'from' = v_blocked::text),
    'no push about an account the recipient blocked');
  perform pg_temp.assert_true(
    (select reason = 'stale' from public.push_outbox where user_id = v_a and kind = 'friend_request' and params ->> 'from' = v_accepted::text
        and dedupe_key <> 'test:expired'),
    'no push about a request already answered');
  perform pg_temp.assert_true((select reason = 'no_device' from public.push_outbox where dedupe_key = 'test:no-device'), 'no device, no push');
  perform pg_temp.assert_true((select reason = 'expired' from public.push_outbox where dedupe_key = 'test:expired'), 'an expired push is dropped');
  perform pg_temp.assert_true((select status = 'pending' from public.push_outbox where dedupe_key = 'test:android'),
    'a push for a platform without credentials waits');

  -- With Android credentials it goes, to the Android device, in Spanish.
  perform pg_temp.assert_true(
    (select count(*) = 1 and bool_and(devices -> 0 ->> 'platform' = 'android' and devices -> 0 ->> 'locale' = 'es')
       from pg_temp.claim(pg_temp.at(3, '10:01'))),
    'the Android device gets its push');

  -- A switch turned off drops what was queued for it.
  perform public.push_enqueue(v_a, 'daily_ready', 'test:switch-off', jsonb_build_object('day', (pg_temp.at(4, '12:00') at time zone 'America/Sao_Paulo')::date),
    now() - interval '1 hour', now() + interval '7 days');
  perform pg_temp.claims(v_a);
  perform public.push_preference_set('daily', false);
  perform pg_temp.service();
  perform pg_temp.assert_true(
    (select status = 'skipped' and reason = 'preference_off' from public.push_outbox where dedupe_key = 'test:switch-off'),
    'turning the daily duel off drops its queued push');
  perform pg_temp.assert_true(
    not public.push_enqueue(v_a, 'daily_ready', 'test:switch-off-2', '{}'::jsonb, now(), now() + interval '1 day'),
    'and queues no other');
end;
$$;

-- 7. Scheduled pushes: the Weekend League (only for accounts that played an edition) and the
--    daily duel (opt-in, until the account plays).
do $$
declare
  v_a uuid := '00000000-0000-4000-8000-000000185001';
  v_b uuid := '00000000-0000-4000-8000-000000185002';
  v_weekend uuid := '00000000-0000-4000-8000-000000185006';
  v_starts timestamptz := pg_temp.at(5, '08:00');
  v_ends timestamptz := pg_temp.at(7, '21:00');
  v_day date := (pg_temp.at(5, '12:00') at time zone 'America/Sao_Paulo')::date;
  v_claimed jsonb;
begin
  -- Only the test edition is open, whatever day the test runs on.
  update public.weekend_league_events set enabled = false where enabled;
  insert into public.weekend_league_events (id, starts_at, ends_at, patron_cutoff_at)
  values ('test-push', v_starts, v_ends, v_starts);
  -- A played an earlier edition, the weekend account played and already entered this one, B never played.
  insert into public.multiplayer_results (room_id, room_code, competition, user_id, display_name, final_rank,
    engine_version, server_verified, human_count, season_started_at, weekend_event_id)
  values
    (gen_random_uuid(), 'PUSHWKND', 'weekend', v_a, 'Push A', 3, 7, true, 32, now(), 'test-push'),
    (gen_random_uuid(), 'PUSHWKND', 'weekend', v_weekend, 'Push W', 5, 7, true, 32, now(), 'test-push');
  insert into public.weekend_league_entries (event_id, user_id) values ('test-push', v_weekend);
  perform pg_temp.claims(v_weekend);
  perform public.push_device_register('android', 'fcm-weekend:' || repeat('w', 100), 'pt');
  perform pg_temp.service();

  perform public.push_enqueue_scheduled(pg_temp.at(5, '11:00'));
  perform pg_temp.assert_true(
    not exists (select 1 from public.push_outbox where kind = 'weekend_start' and params ->> 'event' = 'test-push'),
    'nothing in the first four hours of the edition');
  perform public.push_enqueue_scheduled(pg_temp.at(5, '12:30'));
  perform pg_temp.assert_true(
    (select array_agg(user_id) = array[v_a] from public.push_outbox where kind = 'weekend_start' and params ->> 'event' = 'test-push'),
    '"the league started" goes to who played an edition and did not enter this one');
  perform pg_temp.assert_true(
    (select array_agg(user_id) = array[v_b] from public.push_outbox
      where kind = 'daily_ready' and params ->> 'day' = v_day::text),
    'the daily duel goes to who turned it on (A turned it off)');
  perform public.push_enqueue_scheduled(pg_temp.at(5, '12:31'));
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.push_outbox where kind = 'weekend_start' and params ->> 'event' = 'test-push'),
    'one push per edition and account');

  -- B plays the duel before the claim: the push is no longer due.
  alter table public.daily_challenge_scores disable trigger user;
  insert into public.daily_challenge_scores (challenge_date, challenge_key, pool, daily_number, league, mode, user_id,
    display_name, points, wins, draws, losses, goal_difference)
  values (v_day, v_day::text || ':br', 'br', 1, 'brasileirao2026', 'roundRobin', v_b, 'Push B', 9, 3, 0, 1, 4);
  alter table public.daily_challenge_scores enable trigger user;

  select jsonb_agg(jsonb_build_object('kind', kind, 'payload', payload)) into v_claimed from pg_temp.claim(pg_temp.at(5, '12:32'));
  perform pg_temp.assert_true(
    v_claimed = jsonb_build_array(jsonb_build_object('kind', 'weekend_start', 'payload',
      jsonb_build_object('event', 'test-push', 'endsAt', v_ends))),
    'the Weekend League push goes out with the closing time');
  perform pg_temp.assert_true(
    (select reason = 'stale' from public.push_outbox where user_id = v_b and kind = 'daily_ready' and params ->> 'day' = v_day::text),
    'no daily duel push after the account played');

  -- Sunday: the last call goes to everyone who played an edition, entered or not.
  perform public.push_enqueue_scheduled(v_ends - interval '4 hours');
  perform pg_temp.assert_true(
    not exists (select 1 from public.push_outbox where kind = 'weekend_last_call' and params ->> 'event' = 'test-push'),
    'no last call before the last three hours');
  perform public.push_enqueue_scheduled(v_ends - interval '2 hours');
  perform pg_temp.assert_true(
    (select array_agg(user_id order by user_id) = array[v_a, v_weekend] from public.push_outbox
      where kind = 'weekend_last_call' and params ->> 'event' = 'test-push'),
    'the last call goes to who played an edition');
  perform pg_temp.assert_true(
    (select count(*) = 2 from pg_temp.claim(v_ends - interval '2 hours' + interval '1 minute') where kind = 'weekend_last_call'),
    'both last calls go out');
end;
$$;

-- 8. A token the provider rejects is disabled; registering it again turns it back on.
do $$
declare
  v_a uuid := '00000000-0000-4000-8000-000000185001';
  v_ios text := repeat('A1', 32);
  v_device uuid;
  v_row bigint;
begin
  select id into v_device from public.push_devices where token = v_ios;
  perform public.push_enqueue(v_a, 'friend_request', 'test:invalid', '{}'::jsonb, now() - interval '1 hour', now() + interval '9 days');
  update public.push_outbox
     set status = 'sending', claimed_at = pg_temp.at(8, '10:00'), attempts = 1
   where dedupe_key = 'test:invalid'
  returning id into v_row;
  perform public.push_finish(jsonb_build_array(jsonb_build_object('id', v_row, 'sent', 0, 'failed', 1, 'retry', false,
    'reason', 'BadDeviceToken', 'invalid', jsonb_build_array(
      jsonb_build_object('device', v_device, 'reason', 'BadDeviceToken'),
      jsonb_build_object('device', 'not-a-uuid', 'reason', 'x')))), pg_temp.at(8, '10:01'));
  perform pg_temp.assert_true(
    (select disabled_at = pg_temp.at(8, '10:01') and disabled_reason = 'BadDeviceToken' from public.push_devices where id = v_device),
    'an invalid token is disabled');
  perform pg_temp.assert_true(
    (select status = 'failed' and reason = 'BadDeviceToken' from public.push_outbox where id = v_row),
    'its push failed and does not count against the cap');
  perform pg_temp.assert_true(
    not public.push_enqueue(v_a, 'friend_request', 'test:after-invalid', '{}'::jsonb, now(), now() + interval '1 day'),
    'an account without an active device gets nothing queued');
  perform pg_temp.claims(v_a);
  perform public.push_device_register('ios', v_ios, 'pt');
  perform pg_temp.service();
  perform pg_temp.assert_true(
    (select disabled_at is null and disabled_reason is null from public.push_devices where id = v_device),
    'registering the token again turns it back on');
end;
$$;

-- 9. Friend requests: one push per account per Brasília day, which speaks for every pending
--    request, so requests from many accounts cannot use up the day's two pushes. Fresh accounts
--    on days no other section uses.

-- The queued pushes of an account are due from now and valid past the days of this section, which
-- are further away than due_now() reaches. A push waiting for a retry keeps its delay.
create function pg_temp.due_for(p_user uuid)
returns void
language sql
as $$
  update public.push_outbox
     set not_before = now() - interval '1 hour', expires_at = pg_temp.at(20, '00:00')
   where status = 'pending' and attempts = 0 and user_id = p_user;
$$;

-- A friend request, with its push due.
create function pg_temp.ask(p_from uuid, p_to uuid)
returns void
language sql
as $$
  insert into public.friendships (user_a_id, user_b_id, status, requested_by)
  values (least(p_from, p_to), greatest(p_from, p_to), 'pending', p_from);
  select pg_temp.due_for(p_to);
$$;

-- Where the push of a friend request stands: 'status:reason'.
create function pg_temp.friend_push(p_from uuid, p_to uuid)
returns text
language sql
as $$
  select string_agg(status || ':' || coalesce(reason, ''), ',')
    from public.push_outbox
   where user_id = p_to and kind = 'friend_request' and params ->> 'from' = p_from::text;
$$;

-- What one run claims for an account, in order: [{ "kind", "payload" }].
create function pg_temp.claimed_for(p_user uuid, p_at timestamptz)
returns jsonb
language plpgsql
as $$
declare
  v_rows jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id', c.outbox_id, 'kind', c.kind, 'payload', c.payload)), '[]'::jsonb)
    into v_rows
    from pg_temp.claim(p_at) c;
  return (
    select coalesce(jsonb_agg(x.value - 'id' order by x.ordinality), '[]'::jsonb)
      from jsonb_array_elements(v_rows) with ordinality x
      join public.push_outbox o on o.id = (x.value ->> 'id')::bigint
     where o.user_id = p_user
  );
end;
$$;

-- Reports every push of an account that is being sent: delivered, or a provider failure that retries.
create function pg_temp.report_for(p_user uuid, p_at timestamptz, p_delivered boolean default true)
returns integer
language sql
as $$
  select public.push_finish(
    (select jsonb_agg(case when p_delivered then jsonb_build_object('id', id, 'sent', 1)
                           else jsonb_build_object('id', id, 'sent', 0, 'failed', 1, 'retry', true, 'reason', 'http-503') end)
       from public.push_outbox where user_id = p_user and status = 'sending'),
    p_at);
$$;

insert into auth.users (id, email)
select ('00000000-0000-4000-8000-0000001850' || n)::uuid, 'push-friends-' || n || '@example.invalid'
  from generate_series(11, 21) n;

do $$
declare
  v_to uuid := '00000000-0000-4000-8000-000000185013';
  -- Two requesters sort before the recipient and six after it, so the recipient is user_b_id of
  -- some requests and user_a_id of the others.
  v_r uuid[] := array[
    '00000000-0000-4000-8000-000000185011', '00000000-0000-4000-8000-000000185012',
    '00000000-0000-4000-8000-000000185014', '00000000-0000-4000-8000-000000185015',
    '00000000-0000-4000-8000-000000185016', '00000000-0000-4000-8000-000000185017',
    '00000000-0000-4000-8000-000000185018', '00000000-0000-4000-8000-000000185019'];
  v_out uuid := '00000000-0000-4000-8000-000000185020';
  v_owner uuid := '00000000-0000-4000-8000-000000185021';
  v_league uuid;
  v_claimed jsonb;
begin
  for i in 1..8 loop
    update public.profiles set display_name = 'Amiga ' || i where id = v_r[i];
  end loop;
  update public.profiles set display_name = 'Dona da Liga' where id = v_owner;
  perform pg_temp.claims(v_to);
  perform public.push_device_register('android', 'fcm-friends:' || repeat('f', 100), 'pt');
  perform pg_temp.service();
  -- Not requests to answer: the recipient's own request to someone, and an accepted friend.
  insert into public.friendships (user_a_id, user_b_id, status, requested_by) values
    (v_to, v_out, 'pending', v_to),
    (v_to, v_owner, 'accepted', v_owner);

  -- Day 10, 10:00: three accounts asked. One push, for the three of them.
  perform pg_temp.ask(v_r[1], v_to);
  perform pg_temp.ask(v_r[2], v_to);
  perform pg_temp.ask(v_r[3], v_to);
  perform pg_temp.assert_true(
    (select count(*) = 3 from public.push_outbox where user_id = v_to and kind = 'friend_request' and status = 'pending'),
    'each friend request queues its push');
  v_claimed := pg_temp.claimed_for(v_to, pg_temp.at(10, '10:00'));
  perform pg_temp.assert_true(
    jsonb_array_length(v_claimed) = 1 and v_claimed -> 0 ->> 'kind' = 'friend_request',
    'three friend requests due in the same run make one push');
  perform pg_temp.assert_true(
    v_claimed -> 0 -> 'payload' = jsonb_build_object('name', 'Amiga 1', 'count', 3)
    and jsonb_typeof(v_claimed -> 0 -> 'payload' -> 'count') = 'number'
    and pg_temp.friend_push(v_r[1], v_to) = 'sending:',
    'the friend push names who asked first and counts the three pending requests');
  perform pg_temp.assert_true(
    pg_temp.friend_push(v_r[2], v_to) = 'skipped:friend_daily_cap'
    and pg_temp.friend_push(v_r[3], v_to) = 'skipped:friend_daily_cap',
    'the other two requests get no push of their own');
  perform pg_temp.assert_true(pg_temp.report_for(v_to, pg_temp.at(10, '10:01')) = 1, 'the friend push is delivered');

  -- 10:05: a fourth request, then a league invite from the accepted friend. The request is ahead
  -- in the queue, and still the day's second push goes to the invite.
  perform pg_temp.ask(v_r[4], v_to);
  insert into public.multiplayer_leagues (key, name, owner_id) values ('PUSHFRND', 'Liga das Amigas', v_owner) returning id into v_league;
  insert into public.league_invites (league_id, recipient_id) values (v_league, v_to);
  perform pg_temp.due_for(v_to);
  perform pg_temp.assert_true(
    (select array_agg(kind order by not_before, id) = array['friend_request', 'league_invite']
       from public.push_outbox where user_id = v_to and status = 'pending'),
    'the fourth request is ahead of the league invite in the queue');
  v_claimed := pg_temp.claimed_for(v_to, pg_temp.at(10, '10:05'));
  perform pg_temp.assert_true(
    v_claimed = jsonb_build_array(jsonb_build_object('kind', 'league_invite', 'payload',
      jsonb_build_object('name', 'Dona da Liga', 'league', 'Liga das Amigas', 'leagueKey', 'PUSHFRND'))),
    'the second push of the day goes to the league invite, not to another friend request');
  perform pg_temp.assert_true(
    pg_temp.friend_push(v_r[4], v_to) = 'skipped:friend_daily_cap',
    'a friend request after the friend push of the day is skipped');
  perform pg_temp.assert_true(pg_temp.report_for(v_to, pg_temp.at(10, '10:06')) = 1, 'the league invite is delivered');

  -- 10:10: both pushes of the day went out. A fifth request is still dropped as a friend request.
  perform pg_temp.ask(v_r[5], v_to);
  v_claimed := pg_temp.claimed_for(v_to, pg_temp.at(10, '10:10'));
  perform pg_temp.assert_true(
    v_claimed = '[]'::jsonb and pg_temp.friend_push(v_r[5], v_to) = 'skipped:friend_daily_cap',
    'a later friend request is skipped by the friend cap, not by the overall cap');

  -- Day 11: a sixth request rings again, for the six requests that wait for an answer.
  perform pg_temp.ask(v_r[6], v_to);
  v_claimed := pg_temp.claimed_for(v_to, pg_temp.at(11, '10:00'));
  perform pg_temp.assert_true(
    v_claimed = jsonb_build_array(jsonb_build_object('kind', 'friend_request', 'payload',
      jsonb_build_object('name', 'Amiga 6', 'count', 6))),
    'the next day a friend request is sent again and counts every request still pending');

  -- The provider fails and the push goes back to the queue: the day has no friend push yet, so
  -- a seventh request gets it.
  perform pg_temp.report_for(v_to, pg_temp.at(11, '10:01'), false);
  perform pg_temp.assert_true(pg_temp.friend_push(v_r[6], v_to) = 'pending:http-503', 'the friend push waits for its retry');
  perform pg_temp.ask(v_r[7], v_to);
  v_claimed := pg_temp.claimed_for(v_to, pg_temp.at(11, '10:02'));
  perform pg_temp.assert_true(
    v_claimed = jsonb_build_array(jsonb_build_object('kind', 'friend_request', 'payload',
      jsonb_build_object('name', 'Amiga 7', 'count', 7))),
    'a friend push waiting for a retry does not use up the friend cap');
  perform pg_temp.assert_true(pg_temp.report_for(v_to, pg_temp.at(11, '10:03')) = 1, 'the seventh request is delivered');
  v_claimed := pg_temp.claimed_for(v_to, pg_temp.at(11, '10:07'));
  perform pg_temp.assert_true(
    v_claimed = '[]'::jsonb and pg_temp.friend_push(v_r[6], v_to) = 'skipped:friend_daily_cap',
    'the retry finds the friend push of the day already sent');

  -- Day 12: the recipient blocked one requester, another blocked the recipient, a third was
  -- accepted. An eighth request counts the five that are left.
  insert into public.user_blocks (blocker_id, blocked_id) values (v_to, v_r[2]), (v_r[3], v_to);
  update public.friendships set status = 'accepted'
   where user_a_id = least(v_to, v_r[4]) and user_b_id = greatest(v_to, v_r[4]);
  perform pg_temp.ask(v_r[8], v_to);
  v_claimed := pg_temp.claimed_for(v_to, pg_temp.at(12, '10:00'));
  perform pg_temp.assert_true(
    v_claimed = jsonb_build_array(jsonb_build_object('kind', 'friend_request', 'payload',
      jsonb_build_object('name', 'Amiga 8', 'count', 5))),
    'blocked requesters and answered requests are not counted');
end;
$$;

-- 10. The end of the league season (0206): one push per account that is in a league, with an
--     active device and invites on, valid until the Patrono rule starts. The claim sends it right
--     after the invites, and only while the season has not turned and the account is still in a
--     league. The start of the rule is moved inside the transaction, so the day the test runs
--     does not matter.
create function pg_temp.league_rule(p_at timestamptz)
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

insert into auth.users (id, email)
select ('00000000-0000-4000-8000-0000001851' || lpad(n::text, 2, '0'))::uuid, 'push-season-' || n || '@example.invalid'
  from generate_series(1, 8) n;

do $$
declare
  v_owner uuid := '00000000-0000-4000-8000-000000185101';
  v_member uuid := '00000000-0000-4000-8000-000000185102';
  v_no_device uuid := '00000000-0000-4000-8000-000000185103';
  v_muted uuid := '00000000-0000-4000-8000-000000185104';
  v_outsider uuid := '00000000-0000-4000-8000-000000185105';
  v_leaver uuid := '00000000-0000-4000-8000-000000185106';
  v_late uuid := '00000000-0000-4000-8000-000000185107';
  v_busy uuid := '00000000-0000-4000-8000-000000185108';
  v_rule timestamptz := pg_temp.at(20, '00:00');
  v_queued_at timestamptz := pg_temp.at(14, '09:00');
  v_league uuid;
  v_other uuid;
  v_count integer;
  v_kinds text[];
begin
  perform pg_temp.service();
  perform pg_temp.league_rule(v_rule);
  update public.profiles set display_name = 'Dona da Temporada' where id = v_owner;
  -- Everyone but v_no_device has a device; v_muted turned invites off.
  insert into public.push_devices (user_id, platform, token)
  select fixture.user_id, 'ios', repeat(fixture.tag, 32)
  from (values (v_owner, 'S1'), (v_member, 'S2'), (v_muted, 'S4'), (v_outsider, 'S5'),
               (v_leaver, 'S6'), (v_late, 'S7'), (v_busy, 'S8')) as fixture(user_id, tag);
  insert into public.push_preferences (user_id, invites, daily) values (v_muted, false, false), (v_busy, true, true);

  insert into public.multiplayer_leagues (key, name, owner_id) values ('PUSHSEAS', 'Liga da Temporada', v_owner)
  returning id into v_league;
  insert into public.multiplayer_league_members (league_id, user_id, role) values
    (v_league, v_owner, 'owner'), (v_league, v_member, 'member'), (v_league, v_no_device, 'member'),
    (v_league, v_muted, 'member'), (v_league, v_leaver, 'member'), (v_league, v_busy, 'member');

  perform pg_temp.assert_true(
    public.push_category('league_season_end') = 'invites' and public.push_category('league_invite') = 'invites'
      and public.push_category('daily_ready') = 'daily' and public.push_category('nope') is null,
    'the league season push is under the invites switch');
  perform pg_temp.assert_true(
    public.multiplayer_league_notice_role(v_owner) = 'owner' and public.multiplayer_league_notice_role(v_member) = 'member'
      and public.multiplayer_league_notice_role(v_outsider) is null and public.multiplayer_league_notice_role(null) is null,
    'the audience: the owner of a league, a member of a league, nobody else');
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.push_enqueue_league_season_end(timestamp with time zone)', 'execute')
      and not has_function_privilege('authenticated', 'public.push_enqueue_league_season_end(timestamp with time zone)', 'execute')
      and has_function_privilege('service_role', 'public.push_enqueue_league_season_end(timestamp with time zone)', 'execute')
      and not has_function_privilege('authenticated', 'public.multiplayer_league_notice_role(uuid)', 'execute')
      and not has_function_privilege('anon', 'public.multiplayer_league_notice_audience()', 'execute')
      and not has_function_privilege('authenticated', 'public.push_claim_batch(integer, text[], timestamp with time zone)', 'execute')
      and has_function_privilege('service_role', 'public.push_claim_batch(integer, text[], timestamp with time zone)', 'execute'),
    'only the service role queues the league season push and claims');

  -- The enqueue.
  v_count := public.push_enqueue_league_season_end(v_queued_at);
  perform pg_temp.assert_true(
    v_count = (select count(*) from public.push_outbox where kind = 'league_season_end') and v_count >= 4,
    'the enqueue answers the number of rows it added');
  perform pg_temp.assert_true(
    (select array_agg(o.user_id order by o.user_id) = array[v_owner, v_member, v_leaver, v_busy]
       from public.push_outbox o
      where o.kind = 'league_season_end' and o.user_id::text like '00000000-0000-4000-8000-0000001851%'),
    'one row per league account with a device and invites on; none without a device, with invites off or outside a league');
  perform pg_temp.assert_true(
    (select o.params = jsonb_build_object('role', 'owner') and o.dedupe_key = 'league_season_end:2026-11:' || v_owner
        and o.not_before = v_queued_at and o.expires_at = v_rule and o.status = 'pending'
       from public.push_outbox o where o.user_id = v_owner and o.kind = 'league_season_end'),
    'the owner row: role owner, one dedupe key per account, valid until the rule starts');
  perform pg_temp.assert_true(
    (select o.params = jsonb_build_object('role', 'member') and o.dedupe_key = 'league_season_end:2026-11:' || v_member
       from public.push_outbox o where o.user_id = v_member and o.kind = 'league_season_end'),
    'the member row: role member');
  perform pg_temp.assert_true(public.push_enqueue_league_season_end(v_queued_at) = 0, 'a second enqueue answers 0');
  perform pg_temp.assert_true(
    (select count(*) = v_count from public.push_outbox where kind = 'league_season_end'),
    'a second enqueue adds nothing');

  -- One account left every league before the send. Another has three pushes due: a daily duel
  -- that is first in the queue, this push and a league invite.
  delete from public.multiplayer_league_members where league_id = v_league and user_id = v_leaver;
  perform pg_temp.assert_true(
    public.push_enqueue(v_busy, 'daily_ready', 'test:season-order',
      jsonb_build_object('day', (pg_temp.at(14, '12:00') at time zone 'America/Sao_Paulo')::date),
      pg_temp.at(14, '08:00'), pg_temp.at(15, '22:00')),
    'a daily duel is queued before the league season push');
  insert into public.multiplayer_leagues (key, name, owner_id) values ('PUSHSEA2', 'Outra Liga', v_owner)
  returning id into v_other;
  insert into public.league_invites (league_id, recipient_id) values (v_other, v_busy);
  update public.push_outbox set not_before = pg_temp.at(14, '09:30'), expires_at = pg_temp.at(16, '00:00')
   where user_id = v_busy and kind = 'league_invite';
  perform pg_temp.assert_true(
    (select array_agg(o.kind order by o.not_before, o.id) = array['daily_ready', 'league_season_end', 'league_invite']
       from public.push_outbox o where o.user_id = v_busy and o.status = 'pending'),
    'in the queue the daily duel is first and the invite last');

  create temp table season_claimed on commit drop as
    select claimed.outbox_id, claimed.kind, claimed.payload, claimed.devices, claimed.ordinality, o.user_id
      from pg_temp.claim(pg_temp.at(14, '10:00')) with ordinality as claimed
      join public.push_outbox o on o.id = claimed.outbox_id;
  perform pg_temp.assert_true(
    (select count(*) = 1 and bool_and(c.kind = 'league_season_end' and c.payload = jsonb_build_object('role', 'owner')
        and jsonb_array_length(c.devices) = 1)
       from season_claimed c where c.user_id = v_owner),
    'the owner gets the push with the role owner');
  perform pg_temp.assert_true(
    (select count(*) = 1 and bool_and(c.kind = 'league_season_end' and c.payload = jsonb_build_object('role', 'member'))
       from season_claimed c where c.user_id = v_member),
    'a member gets the push with the role member');
  perform pg_temp.assert_true(
    (select o.status = 'skipped' and o.reason = 'stale' from public.push_outbox o
      where o.user_id = v_leaver and o.kind = 'league_season_end')
      and not exists (select 1 from season_claimed c where c.user_id = v_leaver),
    'an account that left every league gets nothing');
  select array_agg(c.kind order by c.ordinality) into v_kinds from season_claimed c where c.user_id = v_busy;
  perform pg_temp.assert_true(
    v_kinds = array['league_invite', 'league_season_end'],
    'a run sends the invite first and the league season push second: ' || coalesce(array_to_string(v_kinds, ','), 'nothing'));
  perform pg_temp.assert_true(
    (select o.status = 'skipped' and o.reason = 'daily_cap' from public.push_outbox o where o.dedupe_key = 'test:season-order'),
    'the daily duel, first in the queue, is the one the cap of 2 leaves out');

  -- An account that joins later is queued by a new call, and by nothing after the season turned.
  insert into public.multiplayer_league_members (league_id, user_id, role) values (v_league, v_late, 'member');
  perform pg_temp.assert_true(
    public.push_enqueue_league_season_end(pg_temp.at(14, '10:30')) = 1,
    'a later call queues only the account that had no row');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.push_outbox o
      where o.user_id = v_late and o.kind = 'league_season_end' and o.status = 'pending'),
    'the account that joined later has its row');
  -- The season turns at 10:45. The row of v_late is still valid by its own clock, and the claim
  -- holds it back.
  perform pg_temp.league_rule(pg_temp.at(14, '10:45'));
  perform pg_temp.assert_true(
    not exists (select 1 from pg_temp.claim(pg_temp.at(14, '11:00')) c
                 join public.push_outbox o on o.id = c.outbox_id where o.user_id = v_late),
    'nothing is sent after the season turned');
  perform pg_temp.assert_true(
    (select o.status = 'skipped' and o.reason = 'stale' from public.push_outbox o
      where o.user_id = v_late and o.kind = 'league_season_end'),
    'the row of a season that turned is skipped as stale');
  insert into public.multiplayer_league_members (league_id, user_id, role) values (v_league, v_outsider, 'member');
  perform pg_temp.assert_true(
    public.push_enqueue_league_season_end(pg_temp.at(14, '11:00')) = 0,
    'the enqueue answers 0 after the season turned');
  perform pg_temp.assert_true(
    not exists (select 1 from public.push_outbox o where o.user_id = v_outsider),
    'nothing is queued after the season turned');

  perform pg_temp.assert_true(
    pg_temp.error_of(format(
      'insert into public.push_outbox (user_id, kind, dedupe_key, expires_at) values (%L, %L, %L, now() + interval ''1 day'')',
      v_owner, 'league_season_start', 'test:unknown-kind')) like '%push_outbox_kind_check%',
    'an unknown kind is still refused');
end;
$$;

-- 11. The membership notice (0223). One push when the member access of an account that paid a
--     one-off PIX ends within 3 days: the audience of the e-mail pix-renewal-v1, once per account
--     and paid period, only while the account neither renewed nor turned on a recurring rail.
--     Fresh accounts, on days 14 and 24.

-- A member that paid a one-off PIX (Woovi) and whose access ends at p_until, with alerts on.
create function pg_temp.one_off_member(p_user uuid, p_until timestamptz, p_device boolean default true)
returns void
language plpgsql
as $$
begin
  update public.profiles
     set paid = true, paid_until = p_until,
         woovi_customer_id = 'cus_push_' || right(p_user::text, 2),
         woovi_charge_id = 'chg_push_' || right(p_user::text, 2)
   where id = p_user;
  if p_device then
    perform pg_temp.claims(p_user);
    perform public.push_device_register('android', 'fcm-member-' || right(p_user::text, 2) || ':' || repeat('m', 60), 'pt');
    perform pg_temp.service();
  end if;
end;
$$;

-- Where the membership notices of an account stand, oldest first: 'status:reason', null without one.
create function pg_temp.member_pushes(p_user uuid)
returns text
language sql
as $$
  select string_agg(status || ':' || coalesce(reason, ''), ',' order by id)
    from public.push_outbox
   where user_id = p_user and kind = 'membership_expiring';
$$;

insert into auth.users (id, email)
select ('00000000-0000-4000-8000-0000001850' || n)::uuid, 'push-member-' || n || '@example.invalid'
  from generate_series(31, 46) n;

do $$
declare
  v_in uuid := '00000000-0000-4000-8000-000000185031';
  v_rail uuid := '00000000-0000-4000-8000-000000185032';
  v_life uuid := '00000000-0000-4000-8000-000000185033';
  v_far uuid := '00000000-0000-4000-8000-000000185034';
  v_notrace uuid := '00000000-0000-4000-8000-000000185035';
  v_off uuid := '00000000-0000-4000-8000-000000185036';
  v_nodevice uuid := '00000000-0000-4000-8000-000000185037';
  v_unpaid uuid := '00000000-0000-4000-8000-000000185038';
  v_renew uuid := '00000000-0000-4000-8000-000000185039';
  v_mandate uuid := '00000000-0000-4000-8000-000000185040';
  v_order uuid := '00000000-0000-4000-8000-000000185041';
  v_asker uuid := '00000000-0000-4000-8000-000000185042';
  v_drop uuid := '00000000-0000-4000-8000-000000185043';
  v_capped uuid := '00000000-0000-4000-8000-000000185044';
  v_old uuid := '00000000-0000-4000-8000-000000185045';
  v_shift uuid := '00000000-0000-4000-8000-000000185046';
  v_t0 timestamptz := pg_temp.at(14, '09:00');
  v_until timestamptz := pg_temp.at(14, '09:00') + interval '2 days 12 hours';
  v_day text := to_char(v_until at time zone 'UTC', 'YYYY-MM-DD');
  v_lifetime timestamptz := public.membership_lifetime_until();
  v_set text;
  v_device uuid;
  v_sent bigint;
  v_kinds text[];
  v_queued integer;
begin
  -- The fourth category: on without a row, one switch at a time, and the three of before answer
  -- and are written as before (what a bundle from before 0223 sends and reads).
  perform pg_temp.claims(v_old);
  perform pg_temp.assert_true(
    (select invites and weekend and not daily and account from public.push_preferences_get()),
    'without a row the membership notice is on, next to the defaults of before');
  perform pg_temp.assert_true(
    (select to_jsonb(g) - 'account' = jsonb_build_object('invites', true, 'weekend', true, 'daily', false)
       from public.push_preferences_get() g),
    'a bundle from before 0223 reads the three switches it knows, unchanged');
  perform pg_temp.assert_true(
    (select to_jsonb(s) = jsonb_build_object('invites', true, 'weekend', true, 'daily', true, 'account', true)
       from public.push_preference_set('daily', true) s),
    'an old category creates the row with the membership notice on');
  perform pg_temp.assert_true(
    (select to_jsonb(s) = jsonb_build_object('invites', false, 'weekend', true, 'daily', true, 'account', true)
       from public.push_preference_set('invites', false) s),
    'an old category is written alone, as before: invites');
  perform pg_temp.assert_true(
    (select to_jsonb(s) = jsonb_build_object('invites', false, 'weekend', false, 'daily', true, 'account', true)
       from public.push_preference_set('weekend', false) s),
    'an old category is written alone, as before: weekend');
  perform pg_temp.assert_true(
    (select to_jsonb(s) = jsonb_build_object('invites', false, 'weekend', false, 'daily', true, 'account', false)
       from public.push_preference_set('account', false) s),
    'the membership notice has its own switch');
  perform pg_temp.assert_true(
    (select to_jsonb(s) = jsonb_build_object('invites', true, 'weekend', false, 'daily', true, 'account', false)
       from public.push_preference_set('invites', true) s),
    'an old category written after it leaves the membership switch where it was');
  perform pg_temp.assert_true(
    (select invites and not weekend and daily and not account from public.push_preferences_get()),
    'and the switches read back as they were written');
  perform pg_temp.claims(v_off);
  perform pg_temp.assert_true(
    (select to_jsonb(s) = jsonb_build_object('invites', true, 'weekend', true, 'daily', false, 'account', false)
       from public.push_preference_set('account', false) s),
    'turning the membership notice off first creates the row with the other defaults');
  perform pg_temp.claims(v_old, true);
  perform pg_temp.assert_true(
    pg_temp.error_of('select public.push_preference_set(''account'', true)') = 'push-sign-in-required',
    'a guest session has no membership switch');
  perform pg_temp.service();
  perform pg_temp.assert_true(
    public.push_category('membership_expiring') = 'account'
    and public.push_category('daily_ready') = 'daily' and public.push_category('weekend_start') = 'weekend'
    and public.push_category('friend_request') = 'invites' and public.push_category('promo') is null
    and public.push_wants(v_in, 'account') and not public.push_wants(v_off, 'account')
    and public.push_wants(v_in, 'invites') and public.push_wants(v_in, 'weekend') and not public.push_wants(v_in, 'daily')
    and public.push_wants(v_in, 'ads') is not true,
    'the membership notice belongs to the category account, on by default');
  perform pg_temp.assert_true(
    pg_temp.error_of(format('insert into public.push_outbox (user_id, kind, dedupe_key, expires_at) values (%L, %L, %L, now() + interval ''1 day'')',
      v_in, 'promo', 'test:kind')) like '%push_outbox_kind_check%',
    'the outbox still refuses a kind that does not exist');

  -- The audience. Every account below is a one-off payer in the window, except for one thing.
  perform pg_temp.one_off_member(v_in, v_until);
  perform pg_temp.one_off_member(v_rail, v_until);
  perform pg_temp.one_off_member(v_life, v_lifetime);
  perform pg_temp.one_off_member(v_far, v_t0 + interval '5 days');
  perform pg_temp.one_off_member(v_notrace, v_until);
  perform pg_temp.one_off_member(v_off, v_until);
  perform pg_temp.one_off_member(v_nodevice, v_until, false);
  perform pg_temp.one_off_member(v_unpaid, v_until);
  perform pg_temp.one_off_member(v_renew, v_until);
  perform pg_temp.one_off_member(v_mandate, v_until);
  perform pg_temp.one_off_member(v_order, v_until);
  perform pg_temp.one_off_member(v_drop, v_until);
  perform pg_temp.one_off_member(v_capped, v_until);
  perform pg_temp.one_off_member(v_shift, v_until);

  -- The window: the access ends after now and within 3 days.
  perform pg_temp.assert_true(
    public.push_membership_expiring_until(v_in, v_t0) = v_until
    and public.push_membership_expiring_until(v_in, v_until - interval '3 days') = v_until
    and public.push_membership_expiring_until(v_in, v_until - interval '1 second') = v_until,
    'an account whose access ends within 3 days is in the audience, from the first second to the last');
  perform pg_temp.assert_true(
    public.push_membership_expiring_until(v_in, v_until - interval '3 days 1 second') is null
    and public.push_membership_expiring_until(v_in, v_until) is null
    and public.push_membership_expiring_until(v_in, v_until + interval '1 day') is null
    and public.push_membership_expiring_until(v_far, v_t0) is null
    and public.push_membership_expiring_until(null, v_t0) is null
    and public.push_membership_expiring_until(v_asker, v_t0) is null,
    'not before the 3 days, not once the access ended, not 5 days ahead, not an account that never paid');
  -- A lifetime clock, also seen from 1 day before its timestamp, where a dated clock would count.
  update public.profiles set paid_until = v_lifetime - interval '1 hour' where id = v_life;
  perform pg_temp.assert_true(
    public.push_membership_expiring_until(v_life, v_lifetime - interval '1 day') = v_lifetime - interval '1 hour',
    'a dated clock that ends within 3 days counts, whatever the year');
  update public.profiles set paid_until = v_lifetime where id = v_life;
  perform pg_temp.assert_true(
    public.push_membership_expiring_until(v_life, v_lifetime - interval '1 day') is null
    and public.push_membership_expiring_until(v_life, v_t0) is null,
    'a lifetime clock is never in the audience');
  -- Every recurring rail alone takes the account out.
  foreach v_set in array array[
    'asaas_subscription_id = ''sub_push_asaas''', 'abacatepay_subscription_id = ''sub_push_abacate''',
    'woovi_subscription_id = ''sub_push_woovi''', 'native_store_platform = ''google''', 'native_store_platform = ''apple''']
  loop
    update public.profiles
       set asaas_subscription_id = null, abacatepay_subscription_id = null, woovi_subscription_id = null, native_store_platform = null
     where id = v_rail;
    perform pg_temp.assert_true(public.push_membership_expiring_until(v_rail, v_t0) = v_until, 'without a rail the account is in the audience');
    execute format('update public.profiles set %s where id = %L', v_set, v_rail);
    perform pg_temp.assert_true(public.push_membership_expiring_until(v_rail, v_t0) is null, 'a recurring rail takes the account out: ' || v_set);
  end loop;
  -- Every trace of a one-off payment alone puts the account in; none leaves it out.
  foreach v_set in array array[
    'asaas_customer_id = ''cus_push''', 'asaas_checkout_id = ''chk_push''', 'abacatepay_customer_id = ''cus_push''',
    'abacatepay_checkout_id = ''bill_push''', 'woovi_customer_id = ''cus_push''', 'woovi_charge_id = ''chg_push''']
  loop
    update public.profiles
       set asaas_customer_id = null, asaas_checkout_id = null, abacatepay_customer_id = null,
           abacatepay_checkout_id = null, woovi_customer_id = null, woovi_charge_id = null
     where id = v_notrace;
    perform pg_temp.assert_true(public.push_membership_expiring_until(v_notrace, v_t0) is null, 'no trace of a one-off payment, no notice');
    execute format('update public.profiles set %s where id = %L', v_set, v_notrace);
    perform pg_temp.assert_true(public.push_membership_expiring_until(v_notrace, v_t0) = v_until, 'a one-off trace puts the account in: ' || v_set);
  end loop;
  update public.profiles
     set asaas_customer_id = null, asaas_checkout_id = null, abacatepay_customer_id = null,
         abacatepay_checkout_id = null, woovi_customer_id = null, woovi_charge_id = null
   where id = v_notrace;
  update public.profiles set paid = false where id = v_unpaid;
  perform pg_temp.assert_true(public.push_membership_expiring_until(v_unpaid, v_t0) is null, 'an account that is not paid is out');
  -- A device that the provider rejected is no device.
  perform pg_temp.claims(v_nodevice);
  perform public.push_device_register('android', 'fcm-member-off:' || repeat('m', 60), 'pt');
  perform pg_temp.service();
  update public.push_devices set disabled_at = now(), disabled_reason = 'UNREGISTERED' where user_id = v_nodevice;

  -- v_order: the daily duel is queued first, then the notice, then a friend request.
  perform pg_temp.claims(v_order);
  perform public.push_preference_set('daily', true);
  perform pg_temp.service();
  perform pg_temp.assert_true(
    public.push_enqueue(v_order, 'daily_ready', 'test:member-order',
      jsonb_build_object('day', (v_t0 at time zone 'America/Sao_Paulo')::date), now() - interval '1 hour', pg_temp.at(20, '00:00')),
    'the daily duel of the day is queued first');
  -- v_capped: two pushes already went out that day.
  insert into public.push_outbox (user_id, kind, dedupe_key, not_before, expires_at, status, claimed_at, finished_at, attempts, devices_sent)
  values
    (v_capped, 'daily_ready', 'test:member-cap-1', v_t0 - interval '1 hour', v_t0 + interval '1 day', 'sent', v_t0 - interval '40 minutes', v_t0 - interval '39 minutes', 1, 1),
    (v_capped, 'weekend_start', 'test:member-cap-2', v_t0 - interval '1 hour', v_t0 + interval '1 day', 'sent', v_t0 - interval '30 minutes', v_t0 - interval '29 minutes', 1, 1);

  -- The enqueue, at 09:00 (the daily duel is queued from 10:00 and no edition is open).
  v_queued := public.push_enqueue_scheduled(v_t0);
  perform pg_temp.assert_true(v_queued = 7, 'seven accounts are in the audience with alerts on, got ' || v_queued);
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.push_outbox where user_id = v_in and kind = 'membership_expiring')
    and (select dedupe_key = 'membership_expiring:' || v_day || ':' || v_in
            and params = jsonb_build_object('until', v_day)
            and status = 'pending' and not_before = v_t0 and expires_at = v_until
           from public.push_outbox where user_id = v_in and kind = 'membership_expiring'),
    'an account in the window gets exactly one notice, keyed by the end of its paid period, valid until then');
  perform pg_temp.assert_true(
    pg_temp.member_pushes(v_renew) = 'pending:' and pg_temp.member_pushes(v_mandate) = 'pending:'
    and pg_temp.member_pushes(v_order) = 'pending:' and pg_temp.member_pushes(v_drop) = 'pending:'
    and pg_temp.member_pushes(v_capped) = 'pending:' and pg_temp.member_pushes(v_shift) = 'pending:',
    'every account in the audience gets its notice');
  perform pg_temp.assert_true(pg_temp.member_pushes(v_rail) is null, 'nothing for an account with a recurring rail');
  perform pg_temp.assert_true(pg_temp.member_pushes(v_life) is null, 'nothing for a lifetime clock');
  perform pg_temp.assert_true(pg_temp.member_pushes(v_far) is null, 'nothing for an access that ends in 5 days');
  perform pg_temp.assert_true(pg_temp.member_pushes(v_notrace) is null, 'nothing without the trace of a one-off payment');
  perform pg_temp.assert_true(pg_temp.member_pushes(v_off) is null, 'nothing for an account that turned the membership notice off');
  perform pg_temp.assert_true(pg_temp.member_pushes(v_nodevice) is null, 'nothing for an account without an enabled device');
  perform pg_temp.assert_true(pg_temp.member_pushes(v_unpaid) is null, 'nothing for an account that is not paid');
  perform pg_temp.assert_true(
    (select count(*) = 7 from public.push_outbox where kind = 'membership_expiring'),
    'and nothing for any other account');

  -- A second run, a minute later, adds none.
  v_queued := public.push_enqueue_scheduled(v_t0 + interval '1 minute');
  perform pg_temp.assert_true(
    v_queued = 0 and (select count(*) = 7 from public.push_outbox where kind = 'membership_expiring')
    and pg_temp.member_pushes(v_in) = 'pending:',
    'a second enqueue run adds no notice');

  -- A push-send from before 0223 claims the row and reports it as unreadable. The next enqueue
  -- puts it back, once; a row that failed for another reason, or that was sent, stays as it ended.
  update public.push_outbox set status = 'failed', reason = 'unreadable', claimed_at = v_t0, finished_at = v_t0, attempts = 1
   where user_id = v_in and kind = 'membership_expiring';
  update public.push_outbox set status = 'failed', reason = 'not_delivered', claimed_at = v_t0, finished_at = v_t0, attempts = 1
   where user_id = v_drop and kind = 'membership_expiring';
  v_queued := public.push_enqueue_scheduled(v_t0 + interval '2 minutes');
  perform pg_temp.assert_true(
    v_queued = 1
    and (select status = 'pending' and reason is null and claimed_at is null and finished_at is null
            and not_before = v_t0 + interval '2 minutes' and expires_at = v_until
           from public.push_outbox where user_id = v_in and kind = 'membership_expiring')
    and (select count(*) = 7 from public.push_outbox where kind = 'membership_expiring'),
    'a notice an older push-send could not read goes back to the queue, got ' || v_queued);
  perform pg_temp.assert_true(
    (select status = 'failed' and reason = 'not_delivered' from public.push_outbox where user_id = v_drop and kind = 'membership_expiring'),
    'a notice that failed at the provider is not sent again');
  update public.push_outbox set status = 'pending', reason = null, claimed_at = null, finished_at = null, attempts = 0
   where user_id = v_drop and kind = 'membership_expiring';
  update public.push_outbox set not_before = v_t0, attempts = 0 where user_id = v_in and kind = 'membership_expiring';

  -- Each account left out is one fix away from the audience: with the fix it gets its notice.
  update public.profiles set native_store_platform = null where id = v_rail;
  update public.profiles set asaas_checkout_id = 'chk_push' where id = v_notrace;
  update public.profiles set paid = true where id = v_unpaid;
  update public.push_devices set disabled_at = null, disabled_reason = null where user_id = v_nodevice;
  perform pg_temp.claims(v_off);
  perform public.push_preference_set('account', true);
  perform pg_temp.service();
  v_queued := public.push_enqueue_scheduled(v_t0 + interval '2 minutes');
  perform pg_temp.assert_true(
    v_queued = 5
    and pg_temp.member_pushes(v_rail) = 'pending:' and pg_temp.member_pushes(v_notrace) = 'pending:'
    and pg_temp.member_pushes(v_unpaid) = 'pending:' and pg_temp.member_pushes(v_nodevice) = 'pending:'
    and pg_temp.member_pushes(v_off) = 'pending:'
    and pg_temp.member_pushes(v_life) is null and pg_temp.member_pushes(v_far) is null,
    'the rail, the trace, the paid flag, the device and the switch were each the one thing in the way');

  -- Turning the switch off drops the queued notice.
  perform pg_temp.claims(v_drop);
  perform public.push_preference_set('account', false);
  perform pg_temp.service();
  perform pg_temp.assert_true(pg_temp.member_pushes(v_drop) = 'skipped:preference_off', 'turning the membership notice off drops the queued one');

  -- Before the send: one account renewed (the paid period moved 30 days ahead), another turned on
  -- a mandate (bind_woovi_mandate and the Woovi grant write woovi_subscription_id), and the paid
  -- period of a third now ends a day earlier, still within the 3 days.
  update public.profiles set paid_until = v_until + interval '30 days' where id = v_renew;
  update public.profiles set woovi_subscription_id = 'sub_push_mandate', woovi_canceled = false where id = v_mandate;
  update public.profiles set paid_until = v_until - interval '1 day' where id = v_shift;
  perform pg_temp.ask(v_asker, v_order);
  perform pg_temp.assert_true(
    (select array_agg(kind order by not_before, id) = array['daily_ready', 'membership_expiring', 'friend_request']
       from public.push_outbox where user_id = v_order and status = 'pending'),
    'in the queue of one account: the daily duel, then the notice, then a friend request');

  perform pg_temp.assert_true((select count(*) = 0 from pg_temp.claim(pg_temp.at(14, '23:30'))), 'no notice at 23:30');
  perform pg_temp.assert_true(pg_temp.member_pushes(v_in) = 'pending:', 'the notice waits through the quiet hours');

  create temp table member_claimed on commit drop as
    select row_number() over () as position, c.outbox_id, c.kind, c.payload, c.devices, o.user_id
      from pg_temp.claim(v_t0 + interval '5 minutes') c
      join public.push_outbox o on o.id = c.outbox_id;
  select id into v_device from public.push_devices where user_id = v_in;
  perform pg_temp.assert_true(
    (select count(*) = 1 from member_claimed where user_id = v_in)
    and (select kind = 'membership_expiring' and payload = '{}'::jsonb
            and devices = jsonb_build_array(jsonb_build_object('id', v_device, 'platform', 'android',
                  'token', 'fcm-member-31:' || repeat('m', 60), 'locale', 'pt'))
           from member_claimed where user_id = v_in)
    and pg_temp.member_pushes(v_in) = 'sending:',
    'the notice of an account still in the audience goes out, to its device');
  perform pg_temp.assert_true(
    pg_temp.member_pushes(v_renew) = 'skipped:stale' and not exists (select 1 from member_claimed where user_id = v_renew),
    'an account that renewed before the send gets no notice');
  perform pg_temp.assert_true(
    pg_temp.member_pushes(v_mandate) = 'skipped:stale' and not exists (select 1 from member_claimed where user_id = v_mandate),
    'an account that turned on a mandate before the send gets no notice');
  perform pg_temp.assert_true(
    pg_temp.member_pushes(v_shift) = 'skipped:stale' and not exists (select 1 from member_claimed where user_id = v_shift),
    'a notice queued for a paid period the account no longer has is not sent');
  select array_agg(kind order by position) into v_kinds from member_claimed where user_id = v_order;
  perform pg_temp.assert_true(
    v_kinds = array['friend_request', 'membership_expiring']
    and (select status = 'skipped' and reason = 'daily_cap' from public.push_outbox where dedupe_key = 'test:member-order'),
    'in a run the invite goes first, then the notice; the daily duel is over the cap. Got ' || coalesce(v_kinds::text, 'nothing'));
  perform pg_temp.assert_true(
    pg_temp.member_pushes(v_capped) = 'skipped:daily_cap' and not exists (select 1 from member_claimed where user_id = v_capped),
    'the notice is never a third push of the day');
  perform pg_temp.assert_true(
    not exists (select 1 from member_claimed where user_id = v_drop) and pg_temp.member_pushes(v_drop) = 'skipped:preference_off',
    'a dropped notice stays dropped');

  -- Sent. The same paid period never gets a second notice: not a minute later, not the next day.
  select outbox_id into v_sent from member_claimed where user_id = v_in;
  perform pg_temp.assert_true(pg_temp.report_for(v_in, v_t0 + interval '6 minutes') = 1, 'the notice is delivered');
  perform public.push_enqueue_scheduled(v_t0 + interval '7 minutes');
  perform pg_temp.assert_true(
    pg_temp.member_pushes(v_shift) = 'skipped:stale,pending:'
    and (select params ->> 'until' = to_char((v_until - interval '1 day') at time zone 'UTC', 'YYYY-MM-DD')
           from public.push_outbox where user_id = v_shift and kind = 'membership_expiring' and status = 'pending'),
    'the paid period it has now gets the notice instead');
  perform public.push_enqueue_scheduled(pg_temp.at(15, '09:00'));
  perform pg_temp.assert_true(pg_temp.member_pushes(v_far) is null, 'still nothing 4 days before the access ends');
  perform public.push_enqueue_scheduled(pg_temp.at(16, '09:00'));
  perform pg_temp.assert_true(pg_temp.member_pushes(v_far) = 'pending:', 'the notice is queued when the 3 days begin');
  perform pg_temp.assert_true(
    pg_temp.member_pushes(v_in) = 'sent:'
    and pg_temp.member_pushes(v_renew) = 'skipped:stale' and pg_temp.member_pushes(v_mandate) = 'skipped:stale'
    and pg_temp.member_pushes(v_capped) = 'skipped:daily_cap',
    'one notice per account and paid period, sent or skipped');

  -- The account renews for 10 more days: the next paid period gets its own notice, 3 days before
  -- its end and not earlier.
  update public.profiles set paid_until = v_until + interval '10 days' where id = v_in;
  perform public.push_enqueue_scheduled(pg_temp.at(20, '09:00'));
  perform pg_temp.assert_true(pg_temp.member_pushes(v_in) = 'sent:', 'no notice 6 days before the end of the next paid period');
  perform public.push_enqueue_scheduled(pg_temp.at(24, '09:00'));
  perform pg_temp.assert_true(
    pg_temp.member_pushes(v_in) = 'sent:,pending:'
    and (select dedupe_key = 'membership_expiring:' || to_char((v_until + interval '10 days') at time zone 'UTC', 'YYYY-MM-DD') || ':' || v_in
           from public.push_outbox where user_id = v_in and kind = 'membership_expiring' and status = 'pending'),
    'the next paid period gets its own notice');
end;
$$;

-- 12. The end of the free trial (0260): one push per trial still running, from 2 days before its
--     first charge until the charge, under the switch "Minha assinatura" (account, 0223), not the
--     invites one. The claim asks the audience of 0259 (membership_trial_reminders_due) again and
--     sends it before every other kind, invites included. The first charge
--     is at 09:00 here, so the enqueue at the opening of the window runs before the daily duel
--     (10:00) and the claim days are days no other section uses.
insert into auth.users (id, email)
select ('00000000-0000-4000-8000-0000001853' || lpad(n::text, 2, '0'))::uuid, 'push-trial-' || n || '@example.invalid'
  from generate_series(1, 8) n;

do $$
declare
  v_due uuid := '00000000-0000-4000-8000-000000185301';
  v_canceled uuid := '00000000-0000-4000-8000-000000185302';
  v_converted uuid := '00000000-0000-4000-8000-000000185303';
  v_no_device uuid := '00000000-0000-4000-8000-000000185304';
  v_muted uuid := '00000000-0000-4000-8000-000000185305';
  v_late_cancel uuid := '00000000-0000-4000-8000-000000185306';
  v_later uuid := '00000000-0000-4000-8000-000000185307';
  v_late_paid uuid := '00000000-0000-4000-8000-000000185308';
  v_charge timestamptz := pg_temp.at(18, '09:00');
  v_window timestamptz := pg_temp.at(16, '09:00');
  v_day text := to_char(pg_temp.at(18, '09:00') at time zone 'America/Sao_Paulo', 'YYYY-MM-DD');
  v_claim_day date := (pg_temp.at(16, '12:00') at time zone 'America/Sao_Paulo')::date;
  v_all uuid[];
  v_kinds text[];
begin
  v_all := array[v_due, v_canceled, v_converted, v_no_device, v_muted, v_late_cancel, v_later, v_late_paid];
  perform pg_temp.service();
  insert into public.membership_trials (user_id, provider, plan, subscription_id, first_charge_at, access_until, canceled_at, converted_at)
  select fixture.user_id, 'asaas', 'card', 'sub_push_trial_' || right(fixture.user_id::text, 2),
         fixture.charge, fixture.charge + interval '3 days', fixture.canceled, fixture.converted
  from (values
    (v_due, v_charge, null::timestamptz, null::timestamptz),
    (v_canceled, v_charge, now(), null),
    (v_converted, v_charge, null, now()),
    (v_no_device, v_charge, null, null),
    (v_muted, v_charge, null, null),
    (v_late_cancel, v_charge, null, null),
    (v_later, pg_temp.at(19, '09:00'), null, null),
    (v_late_paid, v_charge, null, null)
  ) as fixture(user_id, charge, canceled, converted);
  -- Everyone but v_no_device has a device; v_muted turned invites and Minha assinatura off; v_due
  -- turned the daily duel on.
  insert into public.push_devices (user_id, platform, token)
  select fixture.user_id, 'android', repeat(fixture.tag, 32)
  from (values (v_due, 'T1'), (v_canceled, 'T2'), (v_converted, 'T3'), (v_muted, 'T5'),
               (v_late_cancel, 'T6'), (v_later, 'T7'), (v_late_paid, 'T8')) as fixture(user_id, tag);
  insert into public.push_preferences (user_id, invites, daily, account) values (v_muted, false, false, false), (v_due, true, true, true);

  perform pg_temp.assert_true(
    public.push_category('trial_ending') = 'account' and public.push_category('membership_expiring') = 'account',
    'the trial warning is under the switch Minha assinatura, with the membership notice');
  perform pg_temp.assert_true(
    pg_temp.error_of(format('insert into public.push_outbox (user_id, kind, dedupe_key, expires_at) values (%L, %L, %L, now() + interval ''1 day''), (%L, %L, %L, now() + interval ''1 day'')',
      v_later, 'trial_ending', 'test:both-kinds-1', v_later, 'membership_expiring', 'test:both-kinds-2')) = '',
    'the outbox takes the trial warning and the membership notice');
  delete from public.push_outbox where dedupe_key in ('test:both-kinds-1', 'test:both-kinds-2');

  -- Before the window: 2 days and 1 minute before the first charge.
  perform public.push_enqueue_scheduled(v_window - interval '1 minute');
  perform pg_temp.assert_true(
    not exists (select 1 from public.push_outbox where kind = 'trial_ending'),
    'no trial warning before the last 2 days of the trial');

  -- The window opens: only the trials still running, of accounts with a device and Minha assinatura on.
  perform public.push_enqueue_scheduled(v_window);
  perform pg_temp.assert_true(
    (select array_agg(o.user_id order by o.user_id) = array[v_due, v_late_cancel, v_late_paid]
       from public.push_outbox o where o.kind = 'trial_ending'),
    'one trial warning per running trial in its window; none for a cancelled or converted trial, without a device, with Minha assinatura off or a later charge');
  perform pg_temp.assert_true(
    (select o.dedupe_key = 'trial_ending:' || v_day || ':' || v_due
        and o.params = jsonb_build_object('firstCharge', v_day)
        and o.not_before = v_window and o.expires_at = v_charge and o.status = 'pending'
       from public.push_outbox o where o.user_id = v_due and o.kind = 'trial_ending'),
    'the trial warning row: the first charge day in the key and the params, valid until the charge');
  perform public.push_enqueue_scheduled(v_window + interval '5 minutes');
  perform pg_temp.assert_true(
    (select count(*) = 3 from public.push_outbox where kind = 'trial_ending'),
    'a second enqueue adds no second warning to a trial');

  -- A push-send from before 0260 claims the row and reports it as unreadable. The next enqueue
  -- puts it back; a row that failed for another reason stays as it ended.
  update public.push_outbox set status = 'failed', reason = 'unreadable', claimed_at = v_window, finished_at = v_window, attempts = 1
   where user_id = v_due and kind = 'trial_ending';
  update public.push_outbox set status = 'failed', reason = 'not_delivered', claimed_at = v_window, finished_at = v_window, attempts = 1
   where user_id = v_late_cancel and kind = 'trial_ending';
  perform public.push_enqueue_scheduled(v_window + interval '7 minutes');
  perform pg_temp.assert_true(
    (select o.status = 'pending' and o.reason is null and o.claimed_at is null and o.finished_at is null
        and o.not_before = v_window + interval '7 minutes' and o.expires_at = v_charge
       from public.push_outbox o where o.user_id = v_due and o.kind = 'trial_ending')
    and (select count(*) = 3 from public.push_outbox where kind = 'trial_ending'),
    'a trial warning an older push-send could not read goes back to the queue');
  perform pg_temp.assert_true(
    (select o.status = 'failed' and o.reason = 'not_delivered' from public.push_outbox o
      where o.user_id = v_late_cancel and o.kind = 'trial_ending'),
    'a trial warning that failed at the provider is not sent again');
  update public.push_outbox set status = 'pending', reason = null, claimed_at = null, finished_at = null, attempts = 0
   where user_id = v_late_cancel and kind = 'trial_ending';
  update public.push_outbox set not_before = v_window, attempts = 0 where user_id = v_due and kind = 'trial_ending';

  -- Each account that got nothing differs from v_due by one thing. Fixed, it gets its row.
  update public.membership_trials set canceled_at = null where user_id = v_canceled;
  update public.membership_trials set converted_at = null where user_id = v_converted;
  insert into public.push_devices (user_id, platform, token) values (v_no_device, 'android', repeat('T4', 32));
  -- Minha assinatura back on; invites stay off, which is no difference for this push.
  update public.push_preferences set account = true where user_id = v_muted;
  perform public.push_enqueue_scheduled(v_window + interval '10 minutes');
  perform pg_temp.assert_true(
    (select array_agg(o.user_id order by o.user_id) = array[v_due, v_canceled, v_converted, v_no_device, v_muted, v_late_cancel, v_late_paid]
       from public.push_outbox o where o.kind = 'trial_ending'),
    'each account left out gets its warning once its one difference is gone');

  -- After the enqueue one trial is cancelled and one is paid. v_due also has two daily duel
  -- pushes and two league invites due before the warning.
  update public.membership_trials set canceled_at = v_window + interval '20 minutes' where user_id = v_late_cancel;
  update public.membership_trials set converted_at = v_window + interval '20 minutes' where user_id = v_late_paid;
  perform pg_temp.assert_true(
    public.push_enqueue(v_due, 'daily_ready', 'test:trial-order-1', jsonb_build_object('day', v_claim_day),
      pg_temp.at(16, '08:00'), pg_temp.at(17, '00:00'))
    and public.push_enqueue(v_due, 'daily_ready', 'test:trial-order-2', jsonb_build_object('day', v_claim_day),
      pg_temp.at(16, '08:01'), pg_temp.at(17, '00:00')),
    'two daily duel pushes are queued before the trial warning');
  insert into public.multiplayer_leagues (key, name, owner_id) values ('PUSHTRA2', 'Liga Um', v_later), ('PUSHTRA3', 'Liga Dois', v_later);
  insert into public.league_invites (league_id, recipient_id)
  select l.id, v_due from public.multiplayer_leagues l where l.key in ('PUSHTRA2', 'PUSHTRA3');
  update public.push_outbox o
     set not_before = pg_temp.at(16, '08:02') + (select count(*) from public.push_outbox x
                                                  where x.user_id = v_due and x.kind = 'league_invite' and x.id < o.id) * interval '1 minute',
         expires_at = pg_temp.at(17, '00:00')
   where o.user_id = v_due and o.kind = 'league_invite';
  perform pg_temp.assert_true(
    (select array_agg(o.kind order by o.not_before, o.id) = array['daily_ready', 'daily_ready', 'league_invite', 'league_invite', 'trial_ending']
       from public.push_outbox o where o.user_id = v_due and o.status = 'pending'),
    'in the queue of v_due the trial warning is last');

  create temp table trial_claimed on commit drop as
    select claimed.outbox_id, claimed.kind, claimed.payload, claimed.ordinality, o.user_id
      from pg_temp.claim(pg_temp.at(16, '12:00')) with ordinality as claimed
      join public.push_outbox o on o.id = claimed.outbox_id
     where o.user_id = any (v_all);
  select array_agg(c.kind order by c.ordinality) into v_kinds from trial_claimed c where c.user_id = v_due;
  perform pg_temp.assert_true(
    v_kinds = array['trial_ending', 'league_invite'],
    'the trial warning goes out first, before the invites, so the cap of 2 leaves out an invite: ' || coalesce(array_to_string(v_kinds, ','), 'nothing'));
  perform pg_temp.assert_true(
    (select c.payload = jsonb_build_object('firstCharge', v_day) from trial_claimed c
      where c.user_id = v_due and c.kind = 'trial_ending'),
    'the claimed warning carries the first charge day');
  perform pg_temp.assert_true(
    (select array_agg(o.kind order by o.not_before, o.id) = array['daily_ready', 'daily_ready', 'league_invite']
       from public.push_outbox o where o.user_id = v_due and o.status = 'skipped' and o.reason = 'daily_cap'),
    'the cap leaves out the second invite and both daily duels');
  perform pg_temp.assert_true(
    (select bool_and(o.status = 'skipped' and o.reason = 'stale') from public.push_outbox o
      where o.kind = 'trial_ending' and o.user_id in (v_late_cancel, v_late_paid))
      and not exists (select 1 from trial_claimed c where c.user_id in (v_late_cancel, v_late_paid)),
    'a trial cancelled or paid after the enqueue gets no warning');
  perform pg_temp.assert_true(
    (select array_agg(c.user_id order by c.user_id) = array[v_due, v_canceled, v_converted, v_no_device, v_muted]
       from trial_claimed c where c.kind = 'trial_ending'),
    'every running trial in the window gets its warning');

  -- The later trial is queued on its own day, and nothing is queued for a charge that passed.
  perform public.push_enqueue_scheduled(pg_temp.at(17, '09:00'));
  perform pg_temp.assert_true(
    (select array_agg(o.user_id) = array[v_later] from public.push_outbox o
      where o.kind = 'trial_ending' and o.status = 'pending'),
    'a trial charged a day later is warned a day later');
  delete from public.push_outbox where kind = 'trial_ending' and user_id = v_due;
  perform public.push_enqueue_scheduled(v_charge);
  perform pg_temp.assert_true(
    not exists (select 1 from public.push_outbox o where o.kind = 'trial_ending' and o.user_id = v_due),
    'nothing is queued once the first charge is due');
end;
$$;

-- 13. 0260 applied again over an outbox that already holds both notices: what a database where 0223
--     queued membership notices sees when 0260 arrives. The kind check takes every row, no row
--     changes, and the functions still know both kinds.
create temp table outbox_before on commit drop as
  select id, kind, status, reason, dedupe_key from public.push_outbox;

do $$
begin
  perform pg_temp.assert_true(
    exists (select 1 from outbox_before where kind = 'membership_expiring')
    and exists (select 1 from outbox_before where kind = 'trial_ending'),
    'before 0260 is applied again the outbox holds both notices');
end;
$$;

-- @migration 0260_member_trial_reminders.sql

do $$
begin
  perform pg_temp.assert_true(
    not exists (select o.id, o.kind, o.status, o.reason, o.dedupe_key from public.push_outbox o
                except select * from outbox_before)
    and not exists (select * from outbox_before
                    except select o.id, o.kind, o.status, o.reason, o.dedupe_key from public.push_outbox o),
    'applying 0260 again keeps every outbox row as it was');
  perform pg_temp.assert_true(
    (select pg_get_constraintdef(c.oid) like '%''membership_expiring''%' and pg_get_constraintdef(c.oid) like '%''trial_ending''%'
       from pg_constraint c where c.conname = 'push_outbox_kind_check' and c.conrelid = 'public.push_outbox'::regclass),
    'the kind check keeps both notices');
  perform pg_temp.assert_true(
    public.push_category('membership_expiring') = 'account' and public.push_category('trial_ending') = 'account'
    and pg_get_functiondef('public.push_enqueue_scheduled(timestamptz)'::regprocedure) like '%select d.user_id, ''membership_expiring''%'
    and pg_get_functiondef('public.push_enqueue_scheduled(timestamptz)'::regprocedure) like '%select due.user_id, ''trial_ending''%'
    and pg_get_functiondef('public.push_claim_batch(integer, text[], timestamptz)'::regprocedure) like '%elsif r.kind = ''membership_expiring'' then%'
    and pg_get_functiondef('public.push_claim_batch(integer, text[], timestamptz)'::regprocedure) like '%elsif r.kind = ''trial_ending'' then%',
    'push_category, the enqueue and the claim still know both notices');
end;
$$;

rollback;
\echo 'All push notification assertions passed.'
