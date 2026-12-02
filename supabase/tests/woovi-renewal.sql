\set ON_ERROR_STOP on
-- Pix Automático renewals (0182). A Woovi installment other than the first adds one calendar month
-- to the running period (the three-day grace kept after it), once per installment; a lapsed period
-- restarts from the payment and never ends before a month from now. Every other grant keeps its
-- 0115 behaviour. The guard (repair_woovi_renewal_gaps) raises an account whose newest paid
-- installment did not extend the access, once, and touches nothing else. Runs as postgres inside
-- one rolled-back transaction, on the real clock: every expectation that reads now() must hold on any
-- day (a month is added to the charge date, the clock minus the grace, never to the clock). The last
-- block takes payments at fixed instants around the ends of months, on a frozen copy of the grant.
-- The guard blocks raise seven `[woovi-renewal-gap]` WARNINGs on purpose (one per account they
-- repair); db:verify shows the output of a test file only when it fails, next to the ERROR.
begin;

do $$ begin perform set_config('request.jwt.claims', '{"role":"service_role"}', true); end $$;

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

-- A Woovi installment grant, as processWooviPayment makes it. A renewal sends the flag and the
-- floor of one month and the grace from the payment; the first installment sends only its period.
create function pg_temp.installment(
  p_user uuid, p_key text, p_renewal boolean, p_paid_until timestamptz, p_tier text default 'member'
)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'woovi', 'installment:' || p_key, p_key, 'PIX_AUTOMATIC_COBR_COMPLETED', p_user,
    33 * 86400, p_paid_until - interval '3 days',
    jsonb_strip_nulls(jsonb_build_object(
      'woovi_subscription_id', 'sub_' || p_user::text,
      'woovi_canceled', 'false',
      '_membership_paid_until', p_paid_until,
      '_membership_renewal', case when p_renewal then 'true' end
    )),
    p_tier, false
  );
$$;

-- What the webhook asks for a renewal paid at p_at: one month and the grace from the payment
-- (wooviRecurringPeriod in _shared/woovi.ts).
create function pg_temp.floor_at(p_at timestamptz)
returns timestamptz
language sql
as $$
  select ((p_at at time zone 'UTC') + interval '1 month' + interval '3 days') at time zone 'UTC';
$$;

create function pg_temp.floor_now()
returns timestamptz
language sql
as $$
  select pg_temp.floor_at(now());
$$;

-- Where a renewal takes a running clock (0182): the charge date is the clock minus the three-day
-- grace, the month is added to it and the grace kept after it. The anchor is never the clock
-- itself: "clock + 1 month" differs from it by up to three days whenever the grace crosses the end
-- of a month of another length (28/11 -> 01/12, 29/01 -> 01/02, 28/02 -> 02/03).
create function pg_temp.month_after(p_clock timestamptz)
returns timestamptz
language sql
as $$
  select ((p_clock at time zone 'UTC') - interval '3 days' + interval '1 month' + interval '3 days') at time zone 'UTC';
$$;

-- A day two years ahead, so the running period always wins over the floor.
create function pg_temp.ahead(p_month integer, p_day integer)
returns timestamptz
language sql
as $$
  select make_timestamptz(extract(year from now())::integer + 2, p_month, p_day, 12, 0, 0, 'UTC');
$$;

do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000018301';
  v_end_of_month uuid := '00000000-0000-4000-8000-000000018302';
  v_lapsed uuid := '00000000-0000-4000-8000-000000018303';
  v_bogus uuid := '00000000-0000-4000-8000-000000018304';
  v_first uuid := '00000000-0000-4000-8000-000000018305';
  v_lifetime uuid := '00000000-0000-4000-8000-000000018306';
  v_open uuid := '00000000-0000-4000-8000-000000018307';
  v_patron uuid := '00000000-0000-4000-8000-000000018308';
  v_member_of_patron uuid := '00000000-0000-4000-8000-000000018309';
  v_asaas uuid := '00000000-0000-4000-8000-000000018310';
  v_new uuid := '00000000-0000-4000-8000-000000018311';
  v_profile public.profiles%rowtype;
  v_before timestamptz;
begin
  insert into auth.users (id, email)
  select id, 'renewal-sql-' || right(id::text, 4) || '@example.invalid'
  from unnest(array[v_user, v_end_of_month, v_lapsed, v_bogus, v_first, v_lifetime, v_open, v_patron,
    v_member_of_patron, v_asaas, v_new]) as id;
  insert into public.profiles (id, paid, paid_until, patron_until)
  values
    (v_user, true, pg_temp.ahead(5, 20), null),
    (v_end_of_month, true, pg_temp.ahead(3, 31), null),
    (v_lapsed, true, now() - interval '2 days', null),
    (v_bogus, true, now() - interval '20 days', null),
    (v_first, true, pg_temp.ahead(5, 20), null),
    (v_lifetime, true, public.membership_lifetime_until(), null),
    (v_open, true, null, null),
    (v_patron, true, pg_temp.ahead(5, 20), pg_temp.ahead(5, 18)),
    (v_member_of_patron, true, pg_temp.ahead(5, 20), pg_temp.ahead(6, 1)),
    (v_asaas, true, pg_temp.ahead(5, 20), null),
    (v_new, false, null, null)
  on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
    patron_until = excluded.patron_until;

  -- The running period gets one calendar month: 20/05 -> 20/06, same time.
  perform pg_temp.assert_true(
    pg_temp.installment(v_user, 'sql_user_2', true, pg_temp.floor_now()),
    'a renewal installment is granted'
  );
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(v_profile.paid_until = pg_temp.ahead(6, 20),
    'a renewal adds one calendar month to the running period');
  perform pg_temp.assert_true(v_profile.paid is true and v_profile.renews_at = pg_temp.floor_now() - interval '3 days',
    'a renewal keeps the account paid and moves the next charge');

  -- The same installment again (webhook resend, reconcile replay): nothing moves.
  perform pg_temp.assert_true(
    not pg_temp.installment(v_user, 'sql_user_2', true, pg_temp.floor_now())
      and (select paid_until = pg_temp.ahead(6, 20) from public.profiles where id = v_user),
    'an installment is granted once'
  );
  -- The next installment adds the next month.
  perform pg_temp.installment(v_user, 'sql_user_3', true, pg_temp.floor_now());
  perform pg_temp.assert_true(
    (select paid_until = pg_temp.ahead(7, 20) from public.profiles where id = v_user),
    'each installment adds its own month'
  );

  -- The grace stays after the charge date: 31/03 (charge 28/03) -> 01/05 (charge 28/04), never
  -- 30/04 (a month after the access end).
  perform pg_temp.installment(v_end_of_month, 'sql_eom_2', true, pg_temp.floor_now());
  perform pg_temp.assert_true(
    (select paid_until = pg_temp.ahead(5, 1) from public.profiles where id = v_end_of_month),
    'the month is added to the charge date and the grace kept after it'
  );

  -- A lapsed period restarts from the payment.
  perform pg_temp.installment(v_lapsed, 'sql_lapsed_2', true, pg_temp.floor_now());
  perform pg_temp.assert_true(
    (select paid_until = pg_temp.floor_now() from public.profiles where id = v_lapsed),
    'a lapsed period restarts from the payment, with the grace'
  );

  -- Whatever the request says, a renewal never ends before one calendar month from now.
  perform public.grant_billing_entitlement(
    'woovi', 'installment:sql_bogus_2', 'sql_bogus_2', 'PIX_AUTOMATIC_COBR_COMPLETED', v_bogus,
    33 * 86400, null, jsonb_build_object('_membership_renewal', 'true', '_membership_paid_until', now() - interval '9 days'),
    'member', false
  );
  perform pg_temp.assert_true(
    (select paid_until = ((now() at time zone 'UTC') + interval '1 month') at time zone 'UTC'
      from public.profiles where id = v_bogus),
    'a renewal with a past floor still gives a month from now'
  );
  perform public.grant_billing_entitlement(
    'woovi', 'installment:sql_new_2', 'sql_new_2', 'PIX_AUTOMATIC_COBR_COMPLETED', v_new,
    33 * 86400, null, '{"_membership_renewal":"true"}'::jsonb, 'member', false
  );
  perform pg_temp.assert_true(
    (select paid is true and paid_until = ((now() at time zone 'UTC') + interval '1 month') at time zone 'UTC'
      from public.profiles where id = v_new),
    'a renewal without a floor opens a month from now'
  );

  -- The first installment keeps its 0115 period: the larger clock, no month on top.
  perform pg_temp.installment(v_first, 'sql_first_1', false, pg_temp.floor_now());
  perform pg_temp.assert_true(
    (select paid_until = pg_temp.ahead(5, 20) from public.profiles where id = v_first),
    'the first installment keeps the larger clock'
  );

  -- A lifetime clock never moves, and an open member clock stays open.
  perform pg_temp.installment(v_lifetime, 'sql_lifetime_2', true, pg_temp.floor_now());
  perform pg_temp.installment(v_open, 'sql_open_2', true, pg_temp.floor_now());
  perform pg_temp.assert_true(
    (select paid_until = public.membership_lifetime_until() from public.profiles where id = v_lifetime)
      and (select paid is true and paid_until is null from public.profiles where id = v_open),
    'a renewal leaves a lifetime clock and an open member clock alone'
  );

  -- A patron installment renews both clocks; a member installment leaves the patron clock alone.
  perform pg_temp.installment(v_patron, 'sql_patron_2', true, pg_temp.floor_now(), 'patron');
  select * into v_profile from public.profiles where id = v_patron;
  perform pg_temp.assert_true(
    v_profile.paid_until = pg_temp.ahead(6, 20) and v_profile.patron_until = pg_temp.ahead(6, 18),
    'a patron renewal adds the month to both clocks'
  );
  perform pg_temp.installment(v_member_of_patron, 'sql_member_of_patron_2', true, pg_temp.floor_now());
  select * into v_profile from public.profiles where id = v_member_of_patron;
  perform pg_temp.assert_true(
    v_profile.paid_until = pg_temp.ahead(6, 20) and v_profile.patron_until = pg_temp.ahead(6, 1),
    'a member renewal leaves the patron clock alone'
  );

  -- The flag is Woovi's: another provider keeps its additive grant.
  v_before := (select paid_until from public.profiles where id = v_asaas);
  perform public.grant_billing_entitlement(
    'asaas', 'payment:sql_asaas', 'sql_asaas', 'PAYMENT_RECEIVED', v_asaas,
    3600, null, '{"_membership_renewal":"true"}'::jsonb, 'member', false
  );
  perform pg_temp.assert_true(
    (select paid_until = v_before + interval '1 hour' from public.profiles where id = v_asaas),
    'another provider ignores the renewal flag'
  );
end;
$$;

-- The guard.
do $$
declare
  v_stuck uuid := '00000000-0000-4000-8000-000000018321';
  v_fixed uuid := '00000000-0000-4000-8000-000000018322';
  v_revoked uuid := '00000000-0000-4000-8000-000000018323';
  v_old uuid := '00000000-0000-4000-8000-000000018324';
  v_lifetime uuid := '00000000-0000-4000-8000-000000018325';
  v_open uuid := '00000000-0000-4000-8000-000000018326';
  v_patron uuid := '00000000-0000-4000-8000-000000018327';
  v_member_of_patron uuid := '00000000-0000-4000-8000-000000018328';
  v_two uuid := '00000000-0000-4000-8000-000000018329';
  v_second uuid := '00000000-0000-4000-8000-000000018330';
  v_granted timestamptz := now() - interval '3 days';
  v_target timestamptz := ((now() - interval '3 days') at time zone 'UTC' + interval '1 month' + interval '3 days') at time zone 'UTC';
  v_repaired jsonb;
  v_profile public.profiles%rowtype;
  v_error text;
begin
  insert into auth.users (id, email)
  select id, 'renewal-guard-sql-' || right(id::text, 4) || '@example.invalid'
  from unnest(array[v_stuck, v_fixed, v_revoked, v_old, v_lifetime, v_open, v_patron, v_member_of_patron,
    v_two, v_second]) as id;
  insert into public.profiles (id, paid, paid_until, patron_until, renews_at)
  values
    -- What the old webhook left: installment 2 granted three days ago, the access ending now.
    (v_stuck, true, now(), null, now() - interval '3 days'),
    -- The same account after the manual fix (+1 month).
    (v_fixed, true, now() + interval '1 month', null, now() - interval '3 days'),
    -- Access revoked by hand.
    (v_revoked, false, now(), null, now() - interval '3 days'),
    -- An installment whose month is long over: too late to give anything back.
    (v_old, true, now() - interval '20 days', null, null),
    (v_lifetime, true, public.membership_lifetime_until(), null, null),
    (v_open, true, null, null, null),
    -- A patron installment that moved the member clock but not the patron clock.
    (v_patron, true, now() + interval '40 days', now(), null),
    -- A member installment on an account whose patron clock ends now.
    (v_member_of_patron, true, now() + interval '40 days', now(), null),
    -- Two installments that did not extend: the newest one sets the repair.
    (v_two, true, now(), null, null),
    (v_second, true, now(), null, null)
  on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
    patron_until = excluded.patron_until, renews_at = excluded.renews_at;
  insert into public.billing_webhook_events (provider, grant_key, event_id, event_type, user_id, created_at)
  values
    ('woovi', 'installment:g_stuck', 'g_stuck', 'PIX_AUTOMATIC_COBR_COMPLETED', v_stuck, v_granted),
    ('woovi', 'installment:g_fixed', 'g_fixed', 'PIX_AUTOMATIC_COBR_COMPLETED', v_fixed, v_granted),
    ('woovi', 'installment:g_revoked', 'g_revoked', 'PIX_AUTOMATIC_COBR_COMPLETED', v_revoked, v_granted),
    ('woovi', 'installment:g_old', 'g_old', 'PIX_AUTOMATIC_COBR_COMPLETED', v_old, now() - interval '40 days'),
    ('woovi', 'installment:g_lifetime', 'g_lifetime', 'PIX_AUTOMATIC_COBR_COMPLETED', v_lifetime, v_granted),
    ('woovi', 'installment:g_open', 'g_open', 'PIX_AUTOMATIC_COBR_COMPLETED', v_open, v_granted),
    ('woovi', 'installment:g_patron', 'g_patron', 'PIX_AUTOMATIC_COBR_COMPLETED', v_patron, v_granted),
    ('woovi', 'installment:g_member_of_patron', 'g_member_of_patron', 'PIX_AUTOMATIC_COBR_COMPLETED',
      v_member_of_patron, v_granted),
    ('woovi', 'installment:g_two_2', 'g_two_2', 'PIX_AUTOMATIC_COBR_COMPLETED', v_two, now() - interval '33 days'),
    ('woovi', 'installment:g_two_3', 'g_two_3', 'PIX_AUTOMATIC_COBR_COMPLETED', v_two, now() - interval '2 days'),
    ('woovi', 'installment:g_second', 'g_second', 'PIX_AUTOMATIC_COBR_COMPLETED', v_second, v_granted + interval '1 second'),
    -- A one-off Pix charge is no installment.
    ('woovi', 'charge:g_one_off', 'g_one_off', 'OPENPIX:CHARGE_COMPLETED', v_old, v_granted);
  insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, plan, status, tier)
  values
    ('woovi', 'payment:g_patron', v_patron, 'g_patron', 'patron-pix-recurring', 'approved', 'patron'),
    ('woovi', 'payment:g_member_of_patron', v_member_of_patron, 'g_member_of_patron', 'pix-recurring', 'approved', 'member');

  -- One per call when asked for one: the oldest gap first.
  v_repaired := public.repair_woovi_renewal_gaps(1);
  perform pg_temp.assert_true(
    jsonb_array_length(v_repaired) = 1 and v_repaired->0->>'userId' = v_stuck::text
      and v_repaired->0->>'grantKey' = 'installment:g_stuck'
      and (v_repaired->0->>'paidUntilAfter')::timestamptz = v_target,
    'the guard repairs the oldest gap first, up to its limit'
  );
  select * into v_profile from public.profiles where id = v_stuck;
  perform pg_temp.assert_true(
    v_profile.paid_until = v_target
      and v_profile.renews_at = ((v_granted at time zone 'UTC') + interval '1 month') at time zone 'UTC',
    'a stuck installment gets its month and the grace from the grant'
  );

  v_repaired := public.repair_woovi_renewal_gaps();
  perform pg_temp.assert_true(
    jsonb_array_length(v_repaired) = 3
      and (select array_agg(item->>'userId' order by item->>'userId') from jsonb_array_elements(v_repaired) item)
        = array[v_patron::text, v_two::text, v_second::text],
    'the next run repairs the remaining gaps, and only them'
  );
  perform pg_temp.assert_true(
    (select paid_until = ((now() - interval '2 days') at time zone 'UTC' + interval '1 month' + interval '3 days') at time zone 'UTC'
      from public.profiles where id = v_two)
      and (select item->>'grantKey' from jsonb_array_elements(v_repaired) item where item->>'userId' = v_two::text)
        = 'installment:g_two_3',
    'the newest installment sets the repair'
  );
  select * into v_profile from public.profiles where id = v_patron;
  perform pg_temp.assert_true(
    v_profile.patron_until = v_target and v_profile.paid_until > v_target,
    'a patron installment repairs the patron clock and never lowers the member clock'
  );
  perform pg_temp.assert_true(
    jsonb_array_length(public.repair_woovi_renewal_gaps()) = 0,
    'a repaired account is not repaired again'
  );

  perform pg_temp.assert_true(
    (select paid_until > now() + interval '27 days' from public.profiles where id = v_fixed)
      and (select paid is false and paid_until <= now() from public.profiles where id = v_revoked)
      and (select paid_until = now() - interval '20 days' from public.profiles where id = v_old)
      and (select paid_until = public.membership_lifetime_until() from public.profiles where id = v_lifetime)
      and (select paid_until is null from public.profiles where id = v_open)
      and (select patron_until <= now() from public.profiles where id = v_member_of_patron),
    'the guard leaves covered, revoked, expired, lifetime and open clocks alone'
  );

  begin
    perform public.repair_woovi_renewal_gaps(0);
    v_error := 'accepted';
  exception when sqlstate '22000' then v_error := 'rejected';
  end;
  perform pg_temp.assert_true(v_error = 'rejected', 'the guard rejects a limit below one');

  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  begin
    perform public.repair_woovi_renewal_gaps();
    v_error := 'accepted';
  exception when sqlstate '42501' then v_error := 'rejected';
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(v_error = 'rejected', 'only the service role runs the guard');
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.repair_woovi_renewal_gaps(integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.repair_woovi_renewal_gaps(integer)', 'execute')
      and has_function_privilege('service_role', 'public.repair_woovi_renewal_gaps(integer)', 'execute'),
    'the guard is executable by the service role only'
  );
  -- The guard trusts the grant rows and the payment audit rows: no client role may write them.
  perform pg_temp.assert_true(
    (select bool_and(c.relrowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname in ('billing_webhook_events', 'billing_attempts'))
      and not exists (
        select 1 from pg_policies
        where schemaname = 'public' and tablename in ('billing_webhook_events', 'billing_attempts')
          and cmd in ('INSERT', 'UPDATE', 'ALL')
      ),
    'only the server writes the rows the guard trusts'
  );
end;
$$;

-- The guard counts the month of a subscription's first installment from its payment: the grant does
-- (0115 branch, period from the installment's createdAt), so a first installment granted days after
-- it was paid (webhook lost, reconcile late) is no gap. Every renewal still counts from its grant.
do $$
declare
  v_late_first uuid := '00000000-0000-4000-8000-000000018341';
  v_short_first uuid := '00000000-0000-4000-8000-000000018342';
  v_resubscribed uuid := '00000000-0000-4000-8000-000000018343';
  v_old_row uuid := '00000000-0000-4000-8000-000000018344';
  v_new_row uuid := '00000000-0000-4000-8000-000000018345';
  v_paid timestamptz := now() - interval '5 days';
  v_paid_end timestamptz := ((now() - interval '5 days') at time zone 'UTC' + interval '1 month' + interval '3 days') at time zone 'UTC';
  v_granted timestamptz := now() - interval '3 days';
  v_grant_end timestamptz := ((now() - interval '3 days') at time zone 'UTC' + interval '1 month' + interval '3 days') at time zone 'UTC';
  -- Installment 1 of a renewed subscription, paid and granted a month before its installment 2.
  v_first_paid timestamptz := now() - interval '33 days';
  v_stuck_end timestamptz := ((now() - interval '33 days') at time zone 'UTC' + interval '1 month' + interval '3 days') at time zone 'UTC';
  v_repaired jsonb;
begin
  insert into auth.users (id, email)
  select id, 'renewal-anchor-sql-' || right(id::text, 4) || '@example.invalid'
  from unnest(array[v_late_first, v_short_first, v_resubscribed, v_old_row, v_new_row]) as id;
  insert into public.profiles (id, paid, paid_until, patron_until, renews_at)
  values
    -- A new subscriber, and one whose earlier subscription lapsed: both get installment 1 below.
    (v_late_first, false, null, null, null),
    (v_resubscribed, true, now() - interval '10 days', null, null),
    -- A first installment whose clock fell short of a month from its payment.
    (v_short_first, true, now(), null, null),
    -- Renewals left where the old webhook left them: the clock of installment 1.
    (v_old_row, true, v_stuck_end, null, null),
    (v_new_row, true, v_stuck_end, null, null)
  on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
    patron_until = excluded.patron_until, renews_at = excluded.renews_at;

  -- The payment audit rows, as processWooviPayment writes them before the grant: created_at is the
  -- installment's createdAt for installment 1, its charge date (dateGenerateCharge) for a renewal
  -- since 0182, and its createdAt (inside the month already paid) for a renewal written before 0182.
  insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, subscription_id, plan, status, tier, created_at)
  values
    ('woovi', 'payment:a_late_first_1', v_late_first, 'a_late_first_1', 'sub_late_first', 'pix-recurring', 'approved', 'member', v_paid),
    ('woovi', 'payment:a_short_first_1', v_short_first, 'a_short_first_1', 'sub_short_first', 'pix-recurring', 'approved', 'member', v_paid),
    ('woovi', 'payment:a_resub_old_1', v_resubscribed, 'a_resub_old_1', 'sub_resub_old', 'pix-recurring', 'approved', 'member', now() - interval '70 days'),
    ('woovi', 'payment:a_resub_old_2', v_resubscribed, 'a_resub_old_2', 'sub_resub_old', 'pix-recurring', 'approved', 'member', now() - interval '70 days' + interval '56 milliseconds'),
    ('woovi', 'payment:a_resub_new_1', v_resubscribed, 'a_resub_new_1', 'sub_resub_new', 'pix-recurring', 'approved', 'member', v_paid),
    ('woovi', 'payment:a_old_row_1', v_old_row, 'a_old_row_1', 'sub_old_row', 'pix-recurring', 'approved', 'member', v_first_paid),
    ('woovi', 'payment:a_old_row_2', v_old_row, 'a_old_row_2', 'sub_old_row', 'pix-recurring', 'approved', 'member', v_first_paid + interval '56 milliseconds'),
    ('woovi', 'payment:a_new_row_1', v_new_row, 'a_new_row_1', 'sub_new_row', 'pix-recurring', 'approved', 'member', v_first_paid),
    ('woovi', 'payment:a_new_row_2', v_new_row, 'a_new_row_2', 'sub_new_row', 'pix-recurring', 'approved', 'member', v_granted - interval '2 days');
  insert into public.billing_webhook_events (provider, grant_key, event_id, event_type, user_id, created_at)
  values
    ('woovi', 'installment:a_short_first_1', 'a_short_first_1', 'PIX_AUTOMATIC_COBR_COMPLETED', v_short_first, v_granted),
    ('woovi', 'installment:a_resub_old_1', 'a_resub_old_1', 'PIX_AUTOMATIC_COBR_COMPLETED', v_resubscribed, now() - interval '70 days'),
    ('woovi', 'installment:a_resub_old_2', 'a_resub_old_2', 'PIX_AUTOMATIC_COBR_COMPLETED', v_resubscribed, now() - interval '40 days'),
    ('woovi', 'installment:a_old_row_1', 'a_old_row_1', 'PIX_AUTOMATIC_COBR_COMPLETED', v_old_row, v_first_paid + interval '1 minute'),
    ('woovi', 'installment:a_old_row_2', 'a_old_row_2', 'PIX_AUTOMATIC_COBR_COMPLETED', v_old_row, v_granted),
    ('woovi', 'installment:a_new_row_1', 'a_new_row_1', 'PIX_AUTOMATIC_COBR_COMPLETED', v_new_row, v_first_paid + interval '1 minute'),
    ('woovi', 'installment:a_new_row_2', 'a_new_row_2', 'PIX_AUTOMATIC_COBR_COMPLETED', v_new_row, v_granted);
  -- Installment 1 paid five days ago and granted now, through the real grant: its period runs from
  -- the payment (0115).
  perform pg_temp.installment(v_late_first, 'a_late_first_1', false, v_paid_end);
  perform pg_temp.installment(v_resubscribed, 'a_resub_new_1', false, v_paid_end);
  perform pg_temp.assert_true(
    (select paid is true and paid_until = v_paid_end from public.profiles where id = v_late_first)
      and (select paid_until = v_paid_end from public.profiles where id = v_resubscribed),
    'a first installment granted late runs its month from the payment'
  );

  v_repaired := public.repair_woovi_renewal_gaps();
  perform pg_temp.assert_true(
    not exists (
      select 1 from jsonb_array_elements(v_repaired) item
      where item->>'userId' in (v_late_first::text, v_resubscribed::text)
    )
      and (select paid_until = v_paid_end from public.profiles where id = v_late_first)
      and (select paid_until = v_paid_end from public.profiles where id = v_resubscribed),
    'a first installment granted after its payment is no gap (no repair, no extra day)'
  );
  perform pg_temp.assert_true(
    (select paid_until = v_paid_end from public.profiles where id = v_short_first)
      and (select (item->>'monthFrom')::timestamptz = v_paid
        from jsonb_array_elements(v_repaired) item where item->>'userId' = v_short_first::text),
    'a first installment short of a month gets the month from its payment'
  );
  perform pg_temp.assert_true(
    (select paid_until = v_grant_end from public.profiles where id = v_old_row)
      and (select (item->>'monthFrom')::timestamptz = v_granted
        from jsonb_array_elements(v_repaired) item where item->>'userId' = v_old_row::text),
    'a renewal whose audit row holds the createdAt (before 0182) is repaired from its grant'
  );
  perform pg_temp.assert_true(
    (select paid_until = v_grant_end from public.profiles where id = v_new_row)
      and (select (item->>'monthFrom')::timestamptz = v_granted
        from jsonb_array_elements(v_repaired) item where item->>'userId' = v_new_row::text),
    'a renewal counts its month from the grant, not from its charge date'
  );
  perform pg_temp.assert_true(
    (select array_agg(item->>'userId' order by item->>'userId') from jsonb_array_elements(v_repaired) item)
      = array[v_short_first::text, v_old_row::text, v_new_row::text],
    'the guard repairs those three gaps and nothing else'
  );
  perform pg_temp.assert_true(
    jsonb_array_length(public.repair_woovi_renewal_gaps()) = 0,
    'the next run finds no gap'
  );
end;
$$;

-- A Pix Automático turned on over time the account already paid for (a one-off Pix), 0222.
-- The checkout stores how the mandate starts and the payment code sends the renewal flag for its
-- first installment too, so the month goes after the paid period. `bind_woovi_mandate` records a
-- mandate that was authorized and not yet charged, and moves no clock.
do $$
declare
  v_restart uuid := '00000000-0000-4000-8000-000000019701';
  v_append uuid := '00000000-0000-4000-8000-000000019702';
  v_deferred uuid := '00000000-0000-4000-8000-000000019703';
  v_other uuid := '00000000-0000-4000-8000-000000019704';
  v_missing uuid := '00000000-0000-4000-8000-000000019705';
  -- The one-off Pix just paid: 30 days sold, 33 of access.
  v_paid_until timestamptz := now() + interval '33 days';
  v_first_charge timestamptz := now() + interval '30 days';
  v_profile public.profiles%rowtype;
  v_before public.profiles%rowtype;
  v_refused boolean;
begin
  insert into auth.users (id, email)
  select id, 'mandate-sql-' || right(id::text, 4) || '@example.invalid'
  from unnest(array[v_restart, v_append, v_deferred, v_other]) as id;
  insert into public.profiles (id, paid, paid_until, renews_at, woovi_charge_id)
  select id, true, v_paid_until, v_first_charge, 'charge_once_' || right(id::text, 4)
  from unnest(array[v_restart, v_append, v_deferred, v_other]) as id
  on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
    renews_at = excluded.renews_at, woovi_charge_id = excluded.woovi_charge_id,
    woovi_subscription_id = null, woovi_canceled = false, patron_until = null;

  -- What happened before: the first installment, charged on approval, asked for one month and the
  -- grace from the payment, and the 33 days the one-off Pix had paid vanished inside it: the clock
  -- keeps the larger of the two, so it moves by a day at most (not at all after a short month).
  perform pg_temp.assert_true(
    pg_temp.installment(v_restart, 'sql_restart_1', false, pg_temp.floor_now()),
    'a first installment without the renewal flag is granted'
  );
  perform pg_temp.assert_true(
    (select paid_until = greatest(v_paid_until, pg_temp.floor_now()) and paid_until - v_paid_until < interval '3 days'
      from public.profiles where id = v_restart),
    'without the flag the first installment buys its month from the payment: the paid days are charged twice'
  );

  -- Now: the same payment with the flag the stored start sends. One calendar month after the
  -- period the one-off Pix paid for (its 30 days; the grace moves after the new month), once.
  perform pg_temp.assert_true(
    pg_temp.installment(v_append, 'sql_append_1', true, pg_temp.floor_now()),
    'the first installment of a mandate opened over paid time is granted'
  );
  perform pg_temp.assert_true(
    (select paid_until = pg_temp.month_after(v_paid_until)
      from public.profiles where id = v_append),
    'its month goes after the paid period: no day charged twice, none lost'
  );
  perform pg_temp.assert_true(
    not pg_temp.installment(v_append, 'sql_append_1', true, pg_temp.floor_now())
      and (select paid_until = pg_temp.month_after(v_paid_until)
        from public.profiles where id = v_append),
    'the same installment again adds nothing'
  );

  -- A mandate that starts after the paid period: authorized today, nothing charged.
  select * into v_before from public.profiles where id = v_deferred;
  perform pg_temp.assert_true(
    public.bind_woovi_mandate(v_deferred, 'sub_deferred', 'customer_deferred', v_first_charge),
    'an authorized mandate is recorded'
  );
  select * into v_profile from public.profiles where id = v_deferred;
  perform pg_temp.assert_true(
    v_profile.woovi_subscription_id = 'sub_deferred' and v_profile.woovi_canceled is false
      and v_profile.woovi_customer_id = 'customer_deferred' and v_profile.renews_at = v_first_charge,
    'the profile holds the mandate, running, and the day of its first charge'
  );
  perform pg_temp.assert_true(
    v_profile.paid is not distinct from v_before.paid
      and v_profile.paid_until is not distinct from v_before.paid_until
      and v_profile.patron_until is not distinct from v_before.patron_until
      and v_profile.member_since is not distinct from v_before.member_since,
    'recording a mandate moves no clock and grants nothing'
  );
  perform pg_temp.assert_true(
    public.membership_subscription_rail(v_profile) = 'woovi-pix-recurring',
    'the account now renews by Pix Automático'
  );
  perform pg_temp.assert_true(
    not exists (select 1 from public.billing_webhook_events where user_id = v_deferred),
    'recording a mandate writes no grant'
  );
  -- Webhook, status poll and reconcile all report the approval.
  perform pg_temp.assert_true(
    public.bind_woovi_mandate(v_deferred, 'sub_deferred', null, v_first_charge)
      and (select woovi_customer_id = 'customer_deferred' and woovi_canceled is false
        from public.profiles where id = v_deferred),
    'the same approval again changes nothing'
  );

  -- The day of the first charge: the paid period ends today (the grace is what is left). The month
  -- goes after the charge date (the clock minus the grace), and the grace after the new month.
  update public.profiles set paid_until = now() + interval '3 days' where id = v_deferred;
  perform pg_temp.assert_true(
    pg_temp.installment(v_deferred, 'sql_deferred_1', true, pg_temp.floor_now()),
    'the first charge of a deferred mandate is granted'
  );
  perform pg_temp.assert_true(
    (select paid_until = pg_temp.month_after(now() + interval '3 days')
        and woovi_subscription_id = 'sub_deferred' and woovi_canceled is false
      from public.profiles where id = v_deferred),
    'charged when the paid period ends, it adds one month after the charge date and keeps the grace'
  );

  -- A mandate the account canceled is never put back by a late event of its own approval.
  perform public.mark_woovi_subscription_canceled(v_deferred, 'sub_deferred');
  perform pg_temp.assert_true(
    not public.bind_woovi_mandate(v_deferred, 'sub_deferred', null, v_first_charge)
      and (select woovi_canceled is true from public.profiles where id = v_deferred),
    'a canceled mandate stays canceled'
  );
  -- A new mandate takes the place of a canceled one.
  perform pg_temp.assert_true(
    public.bind_woovi_mandate(v_deferred, 'sub_deferred_2', null, null),
    'a new mandate is recorded over one the account canceled'
  );
  perform pg_temp.assert_true(
    (select woovi_subscription_id = 'sub_deferred_2' and woovi_canceled is false
      from public.profiles where id = v_deferred),
    'a new mandate replaces one the account canceled'
  );

  -- Another mandate that still runs keeps its place.
  update public.profiles set woovi_subscription_id = 'sub_running', woovi_canceled = false where id = v_other;
  select * into v_before from public.profiles where id = v_other;
  perform pg_temp.assert_true(
    not public.bind_woovi_mandate(v_other, 'sub_second', 'customer_second', v_first_charge),
    'a second mandate is refused while one runs'
  );
  select * into v_profile from public.profiles where id = v_other;
  perform pg_temp.assert_true(
    v_profile.woovi_subscription_id = 'sub_running' and v_profile.woovi_canceled is false
      and v_profile.renews_at is not distinct from v_before.renews_at
      and v_profile.woovi_customer_id is not distinct from v_before.woovi_customer_id,
    'the running mandate and its dates are untouched'
  );

  perform pg_temp.assert_true(
    not public.bind_woovi_mandate(v_missing, 'sub_nobody', null, null),
    'an account that does not exist records nothing'
  );

  v_refused := false;
  begin
    perform public.bind_woovi_mandate(v_deferred, '  ', null, null);
  exception when sqlstate '22000' then v_refused := true;
  end;
  perform pg_temp.assert_true(v_refused, 'a blank mandate id is refused');
  v_refused := false;
  begin
    perform public.bind_woovi_mandate(null, 'sub_x', null, null);
  exception when sqlstate '22000' then v_refused := true;
  end;
  perform pg_temp.assert_true(v_refused, 'a missing account is refused');

  -- Only the service role records a mandate.
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.bind_woovi_mandate(uuid, text, text, timestamptz)', 'execute')
      and not has_function_privilege('authenticated', 'public.bind_woovi_mandate(uuid, text, text, timestamptz)', 'execute')
      and has_function_privilege('service_role', 'public.bind_woovi_mandate(uuid, text, text, timestamptz)', 'execute'),
    'the browser roles cannot call bind_woovi_mandate'
  );
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000019703"}', true);
  v_refused := false;
  begin
    perform public.bind_woovi_mandate(v_deferred, 'sub_from_browser', null, null);
  exception when sqlstate '42501' then v_refused := true;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(
    v_refused and (select woovi_subscription_id = 'sub_deferred_2' from public.profiles where id = v_deferred),
    'a signed-in account cannot record a mandate on itself'
  );
end;
$$;


-- Month ends on a frozen clock. The grant reads now() for the floor of a month from the payment,
-- so the blocks above only see the day the test runs, and their expectations must hold on any day.
-- Here a copy of the live grant_billing_entitlement, with every now() read from a setting instead,
-- takes each payment at a fixed instant: the ends of months of 28, 29, 30 and 31 days, a leap day and
-- a day in the middle of a month. The expected clocks are written out (one calendar month after the
-- charge date, the grace after it; a payment after the grace starts from the payment). The cases
-- dated in 2025 also prove the copy is frozen: on the real clock the floor would win in all of them.
do $$
declare
  v_def text := pg_get_functiondef(
    'public.grant_billing_entitlement(text, text, text, text, uuid, integer, timestamptz, jsonb, text, boolean)'::regprocedure
  );
  v_copy text;
begin
  v_copy := regexp_replace(v_def, '^CREATE OR REPLACE FUNCTION public\.grant_billing_entitlement\(',
    'CREATE FUNCTION pg_temp.grant_billing_entitlement_at(');
  perform pg_temp.assert_true(v_copy <> v_def, 'the frozen copy of the grant is a function of its own');
  perform pg_temp.assert_true(
    v_def !~* '(current_timestamp|clock_timestamp|statement_timestamp|transaction_timestamp|localtimestamp|current_date|timeofday)',
    'the grant reads the clock only through now()'
  );
  v_copy := regexp_replace(v_copy, '\mnow\(\)', 'pg_catalog.current_setting(''db_verify.now'')::timestamptz', 'g');
  perform pg_temp.assert_true(v_copy !~ '\mnow\(\)', 'the frozen copy of the grant reads no real clock');
  execute v_copy;
end;
$$;

-- An installment paid at p_at, as the webhook asks for it (renewal flag, a month and the grace
-- from the payment as the floor, the next charge a month from the payment).
create function pg_temp.installment_at(p_at timestamptz, p_user uuid, p_key text, p_tier text)
returns boolean
language plpgsql
as $$
begin
  perform set_config('db_verify.now', p_at::text, true);
  return pg_temp.grant_billing_entitlement_at(
    'woovi', 'installment:' || p_key, p_key, 'PIX_AUTOMATIC_COBR_COMPLETED', p_user,
    33 * 86400, pg_temp.floor_at(p_at) - interval '3 days',
    jsonb_build_object(
      'woovi_subscription_id', 'sub_' || p_user::text,
      'woovi_canceled', 'false',
      '_membership_paid_until', pg_temp.floor_at(p_at),
      '_membership_renewal', 'true'
    ),
    p_tier, false
  );
end;
$$;

do $$
declare
  v_case record;
  v_user uuid;
  v_profile public.profiles%rowtype;
  v_checked integer := 0;
begin
  for v_case in
    -- deferred: the first charge of a mandate on the day the paid period ends (clock = charge + 3 days);
    -- append: a mandate charged at once over a one-off Pix just paid (30 days sold, clock = 33 days);
    -- patron: a deferred Patrono charge, both clocks; lapsed: paid two days after the access ended.
    select c.n, c.kind, c.paid_at::timestamptz as paid_at, c.clock::timestamptz as clock, c.tier,
      c.expected::timestamptz as expected
    from (values
      (1, 'deferred', '2025-11-28 03:56+00', '2025-12-01 03:56+00', 'member', '2025-12-31 03:56+00'),
      (2, 'deferred', '2025-11-29 03:56+00', '2025-12-02 03:56+00', 'member', '2026-01-01 03:56+00'),
      (3, 'deferred', '2025-11-30 03:56+00', '2025-12-03 03:56+00', 'member', '2026-01-02 03:56+00'),
      (4, 'deferred', '2025-12-31 03:56+00', '2026-01-03 03:56+00', 'member', '2026-02-03 03:56+00'),
      (5, 'deferred', '2026-01-29 03:56+00', '2026-02-01 03:56+00', 'member', '2026-03-03 03:56+00'),
      (6, 'deferred', '2026-01-30 03:56+00', '2026-02-02 03:56+00', 'member', '2026-03-03 03:56+00'),
      (7, 'deferred', '2026-01-31 03:56+00', '2026-02-03 03:56+00', 'member', '2026-03-03 03:56+00'),
      (8, 'deferred', '2026-06-15 03:56+00', '2026-06-18 03:56+00', 'member', '2026-07-18 03:56+00'),
      (9, 'deferred', '2027-02-28 03:56+00', '2027-03-03 03:56+00', 'member', '2027-03-31 03:56+00'),
      (10, 'deferred', '2028-01-31 03:56+00', '2028-02-03 03:56+00', 'member', '2028-03-03 03:56+00'),
      (11, 'deferred', '2028-02-28 03:56+00', '2028-03-02 03:56+00', 'member', '2028-03-31 03:56+00'),
      (12, 'deferred', '2028-02-29 03:56+00', '2028-03-03 03:56+00', 'member', '2028-04-01 03:56+00'),
      (13, 'append', '2025-11-28 03:56+00', '2025-12-31 03:56+00', 'member', '2026-01-31 03:56+00'),
      (14, 'append', '2025-11-29 03:56+00', '2026-01-01 03:56+00', 'member', '2026-02-01 03:56+00'),
      (15, 'append', '2025-11-30 03:56+00', '2026-01-02 03:56+00', 'member', '2026-02-02 03:56+00'),
      (16, 'append', '2025-12-31 03:56+00', '2026-02-02 03:56+00', 'member', '2026-03-03 03:56+00'),
      (17, 'append', '2026-01-29 03:56+00', '2026-03-03 03:56+00', 'member', '2026-03-31 03:56+00'),
      (18, 'append', '2026-01-30 03:56+00', '2026-03-04 03:56+00', 'member', '2026-04-04 03:56+00'),
      (19, 'append', '2026-01-31 03:56+00', '2026-03-05 03:56+00', 'member', '2026-04-05 03:56+00'),
      (20, 'append', '2026-06-15 03:56+00', '2026-07-18 03:56+00', 'member', '2026-08-18 03:56+00'),
      (21, 'append', '2027-02-28 03:56+00', '2027-04-02 03:56+00', 'member', '2027-05-03 03:56+00'),
      (22, 'append', '2028-01-31 03:56+00', '2028-03-04 03:56+00', 'member', '2028-04-04 03:56+00'),
      (23, 'append', '2028-02-28 03:56+00', '2028-04-01 03:56+00', 'member', '2028-05-02 03:56+00'),
      (24, 'append', '2028-02-29 03:56+00', '2028-04-02 03:56+00', 'member', '2028-05-03 03:56+00'),
      (25, 'patron', '2026-01-31 03:56+00', '2026-02-03 03:56+00', 'patron', '2026-03-03 03:56+00'),
      (26, 'patron', '2028-02-29 03:56+00', '2028-03-03 03:56+00', 'patron', '2028-04-01 03:56+00'),
      (27, 'lapsed', '2025-11-30 03:56+00', '2025-11-28 03:56+00', 'member', '2026-01-02 03:56+00'),
      (28, 'lapsed', '2026-01-30 03:56+00', '2026-01-28 03:56+00', 'member', '2026-03-03 03:56+00')
    ) as c(n, kind, paid_at, clock, tier, expected)
    order by c.n
  loop
    v_user := ('00000000-0000-4000-8000-0000000198' || lpad(v_case.n::text, 2, '0'))::uuid;
    insert into auth.users (id, email)
    values (v_user, 'renewal-month-end-' || v_case.n || '@example.invalid');
    insert into public.profiles (id, paid, paid_until, patron_until, renews_at)
    values (v_user, true, v_case.clock, case when v_case.tier = 'patron' then v_case.clock end, null)
    on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
      patron_until = excluded.patron_until, renews_at = excluded.renews_at;

    perform pg_temp.assert_true(
      pg_temp.installment_at(v_case.paid_at, v_user, 'sql_month_end_' || v_case.n, v_case.tier),
      format('month end case %s: the installment is granted', v_case.n)
    );
    select * into v_profile from public.profiles where id = v_user;
    perform pg_temp.assert_true(
      v_profile.paid_until = v_case.expected
        and v_profile.patron_until is not distinct from (case when v_case.tier = 'patron' then v_case.expected end),
      format('month end case %s (%s, paid %s, clock %s): the access ends %s, got %s / patron %s',
        v_case.n, v_case.kind, v_case.paid_at, v_case.clock, v_case.expected, v_profile.paid_until,
        v_profile.patron_until)
    );
    -- Fail-open on every case: a paid installment is access for at least a month from the payment,
    -- never lowers the clock, and the access outlives the next charge by the grace.
    perform pg_temp.assert_true(
      v_profile.paid is true
        and v_profile.paid_until >= ((v_case.paid_at at time zone 'UTC') + interval '1 month') at time zone 'UTC'
        and v_profile.paid_until >= v_case.clock
        and v_profile.paid_until - v_profile.renews_at >= interval '3 days',
      'a paid installment at the end of a month leaves no day without access'
    );
    v_checked := v_checked + 1;
  end loop;
  perform pg_temp.assert_true(v_checked = 28, 'every month end case ran');
end;
$$;

rollback;
