\set ON_ERROR_STOP on
-- Email control group report (0200, t_70973b0e, t_65a409df). public.email_holdout_report() compares,
-- for each sales automation, the people the email was meant for (every row the claim took for sending:
-- sent, failed, dead-lettered, pending) with the people the claim held out (0192): how many of each
-- paid within 7 and within 30 days, and the difference with its 95% interval
-- (public.proportion_difference_interval()). The sent_* columns are the people whose email went out.
-- A payment is a row of public.billing_payments (0191).
-- Runs as postgres inside one rolled-back transaction.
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

-- One account of the fixture, by its number.
create function pg_temp.person(p_number integer)
returns uuid
language sql
immutable
as $$
  select ('00000000-0000-4000-8000-0000000e' || lpad(p_number::text, 4, '0'))::uuid;
$$;

-- One row of email_sends as the engines leave it. p_ago is how long ago it was sent or held out.
create function pg_temp.send(p_number integer, p_campaign text, p_status text, p_ago interval)
returns void
language sql
as $$
  insert into public.email_sends (user_id, campaign, status, sent_at, claimed_at, funnel_version)
  values (pg_temp.person(p_number), p_campaign, p_status, now() - p_ago,
    case when p_status = 'pending' then now() - p_ago end,
    case when p_status = 'holdout' then null else 'v2' end);
$$;

-- One payment as an Asaas webhook records it. p_ago is how long ago it was paid.
create function pg_temp.pay(p_number integer, p_key text, p_ago interval)
returns void
language sql
as $$
  insert into public.billing_attempts (
    provider, attempt_key, user_id, payment_id, checkout_id, plan, status, event_type, amount, currency,
    created_at, updated_at
  ) values (
    'asaas', 'payment:holdout_' || p_key, pg_temp.person(p_number), 'holdout_' || p_key, 'holdout_sess_' || p_key,
    'pix', 'approved', 'PAYMENT_RECEIVED', 12, 'BRL', now() - p_ago, now() - p_ago
  );
$$;

insert into auth.users (id, email, created_at, email_confirmed_at)
select pg_temp.person(n), 'holdout-report-' || n || '@example.invalid', now() - interval '300 days', now() - interval '300 days'
from generate_series(1, 24) n;

-- ---------------------------------------------------------------------------
-- 1. The interval, against the values Newcombe (1998, table II, method 10) prints.
do $$
declare
  v_case record;
  v_low numeric;
  v_high numeric;
begin
  for v_case in
    select * from (values
      (56, 70, 48, 80, 0.0524, 0.3339),
      (9, 10, 3, 10, 0.1705, 0.8090),
      (6, 7, 2, 7, 0.0582, 0.8062),
      (5, 56, 0, 29, -0.0381, 0.1926),
      (0, 10, 0, 20, -0.1611, 0.2775),
      (0, 10, 0, 10, -0.2775, 0.2775),
      (10, 10, 0, 20, 0.6791, 1.0000),
      (10, 10, 0, 10, 0.6075, 1.0000)
    ) as printed(hits_a, total_a, hits_b, total_b, low, high)
  loop
    select bounds.low, bounds.high into v_low, v_high
    from public.proportion_difference_interval(v_case.hits_a, v_case.total_a, v_case.hits_b, v_case.total_b) bounds;
    -- The paper prints 4 decimals and the function answers 6: equal within the rounding of both.
    perform pg_temp.assert_true(
      abs(v_low - v_case.low) <= 0.000051 and abs(v_high - v_case.high) <= 0.000051 and v_high <= 1,
      format('the interval of %s/%s - %s/%s is the printed one', v_case.hits_a, v_case.total_a, v_case.hits_b, v_case.total_b));
  end loop;

  -- The two groups swapped give the mirrored interval.
  perform pg_temp.assert_true(
    (select direct.low = -mirrored.high and direct.high = -mirrored.low
     from public.proportion_difference_interval(3, 400, 1, 45) direct,
       public.proportion_difference_interval(1, 45, 3, 400) mirrored),
    'the interval of (b - a) mirrors the interval of (a - b)');
  -- No payment in either group: the usual interval would have no width.
  perform pg_temp.assert_true(
    (select bounds.low < 0 and bounds.high > 0 from public.proportion_difference_interval(0, 900, 0, 100) bounds),
    'two groups with no payment still have an interval around zero');
  perform pg_temp.assert_true(
    (select count(*) = 6 and bool_and(bounds.low is null and bounds.high is null)
     from (values (1, 0, 0, 10), (0, 10, 0, 0), (0, 0, 0, 0), (11, 10, 0, 10), (0, 10, -1, 10), (null, 10, 0, 10)) as bad(a, b, c, d)
     cross join lateral public.proportion_difference_interval(bad.a, bad.b, bad.c, bad.d) bounds),
    'an empty group or an impossible count has no interval, and still answers one row');
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. The report on a fixture. Every time is counted back from now().
do $$
declare
  v_now timestamptz := now();
  v_row record;
  v_rows integer;
  v_denied boolean;
begin
  -- member-expired-v1. Its control group starts 50 days ago, with account 1.
  perform pg_temp.send(20, 'member-expired-v1:old', 'sent', interval '60 days');   -- before the control group
  perform pg_temp.pay(20, 'old', interval '58 days');
  perform pg_temp.send(1, 'member-expired-v1:k1', 'holdout', interval '50 days');  -- held out, paid on day 6
  perform pg_temp.pay(1, 'h1', interval '44 days');
  perform pg_temp.send(2, 'member-expired-v1:k1', 'sent', interval '45 days');     -- paid on day 3 and on day 12
  perform pg_temp.pay(2, 's1a', interval '42 days');
  perform pg_temp.pay(2, 's1b', interval '33 days');
  perform pg_temp.send(2, 'member-expired-v1:k2', 'holdout', interval '20 days');  -- a later key of the same person
  perform pg_temp.send(3, 'member-expired-v1:k1', 'sent', interval '45 days');     -- paid on day 10
  perform pg_temp.pay(3, 's2', interval '35 days');
  perform pg_temp.send(4, 'member-expired-v1:k1', 'sent', interval '45 days');     -- paid on day 31
  perform pg_temp.pay(4, 's3', interval '14 days');
  perform pg_temp.send(5, 'member-expired-v1:k1', 'sent', interval '45 days');     -- no payment: a claim and a refund
  insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, checkout_id, plan, status,
    event_type, amount, currency, created_at, updated_at) values
    ('woovi', 'attempt:holdout_s4', pg_temp.person(5), 'holdout_s4', 'holdout_s4', 'pix', 'approved', null,
      12, 'BRL', v_now - interval '43 days', v_now - interval '43 days'),
    ('asaas', 'refund:holdout_s4', pg_temp.person(5), 'holdout_s4r', 'holdout_s4r', 'pix', 'approved',
      'PAYMENT_REFUNDED', 12, 'BRL', v_now - interval '43 days', v_now - interval '43 days'),
    ('asaas', 'payment:holdout_s4_open', pg_temp.person(5), 'holdout_s4_open', 'holdout_s4_open', 'pix', 'started',
      'PAYMENT_CREATED', 12, 'BRL', v_now - interval '43 days', v_now - interval '43 days');
  perform pg_temp.send(6, 'member-expired-v1:k1', 'sent', interval '45 days');     -- paid the day before the email
  perform pg_temp.pay(6, 's5', interval '46 days');
  perform pg_temp.send(7, 'member-expired-v1:k1', 'sent', interval '45 days');     -- paid at the last instant of day 7
  perform pg_temp.pay(7, 's8', interval '38 days');
  perform pg_temp.send(8, 'member-expired-v1:k1', 'sent', interval '45 days');     -- paid one second after day 7
  perform pg_temp.pay(8, 's9', interval '38 days' - interval '1 second');
  perform pg_temp.send(9, 'member-expired-v1:k1', 'holdout', interval '45 days');  -- held out, then sent another key
  perform pg_temp.send(9, 'member-expired-v1:k2', 'sent', interval '30 days');
  perform pg_temp.pay(9, 'h2', interval '28 days');
  perform pg_temp.send(10, 'member-expired-v1:k1', 'holdout', interval '45 days'); -- held out, paid on day 20
  perform pg_temp.pay(10, 'h3', interval '25 days');
  perform pg_temp.send(11, 'member-expired-v1:k1', 'holdout', interval '45 days'); -- held out, no payment
  perform pg_temp.send(12, 'member-expired-v1:k1', 'failed', interval '45 days');  -- the send failed: email group
  perform pg_temp.pay(12, 'f1', interval '44 days');
  perform pg_temp.send(13, 'member-expired-v1:k1', 'pending', interval '45 days'); -- never completed: email group
  perform pg_temp.pay(13, 'p1', interval '44 days');
  insert into public.email_sends (user_id, campaign, status, sent_at, attempts, last_error, dead_lettered_at,
    funnel_version)                                                                  -- gave up: email group, paid on day 20
  values (pg_temp.person(23), 'member-expired-v1:k1', 'failed', v_now - interval '45 days', 5, 'bounced',
    v_now - interval '44 days', 'v2');
  perform pg_temp.pay(23, 'f2', interval '25 days');
  perform pg_temp.send(24, 'member-expired-v1:k1', 'pending', interval '2 days');  -- in flight: both windows running
  perform pg_temp.send(14, 'member-expired-v1:k1', 'sent', interval '10 days');    -- 7 days over, 30 running
  perform pg_temp.pay(14, 's6', interval '8 days');
  perform pg_temp.send(15, 'member-expired-v1:k1', 'sent', interval '3 days');     -- both windows running
  perform pg_temp.pay(15, 's7', interval '2 days');
  perform pg_temp.send(16, 'member-expired-v1:k1', 'holdout', interval '3 days');  -- both windows running

  -- Automations with no control group: no row.
  perform pg_temp.send(17, 'welcome-d0-v1', 'sent', interval '45 days');
  perform pg_temp.pay(17, 'w1', interval '44 days');
  perform pg_temp.send(18, 'pix-renewal-v1:k1', 'sent', interval '45 days');
  perform pg_temp.pay(18, 'r1', interval '44 days');
  -- checkout-abandoned-v1: the only email is older than its control group.
  perform pg_temp.send(21, 'checkout-abandoned-v1', 'sent', interval '40 days');
  perform pg_temp.pay(21, 'c1', interval '39 days');
  perform pg_temp.send(22, 'checkout-abandoned-v1', 'holdout', interval '35 days');
  -- daily-lost-v1: account 3 again. Its payment (day 10 of the email above) came before this email.
  perform pg_temp.send(19, 'daily-lost-v1:d1', 'holdout', interval '36 days');     -- held out, paid on day 6
  perform pg_temp.pay(19, 'd1', interval '30 days');
  perform pg_temp.send(3, 'daily-lost-v1:d1', 'sent', interval '34 days');

  -- 2a. Everything since before the control group.
  select count(*) into v_rows from public.email_holdout_report(v_now - interval '90 days', v_now + interval '1 day');
  perform pg_temp.assert_true(v_rows = 6,
    'one row per window for each automation that has a control group, and none for the others');
  perform pg_temp.assert_true(
    (select array_agg(report.campaign || ':' || report.window_days order by report.campaign, report.window_days)
        = array['checkout-abandoned-v1:7', 'checkout-abandoned-v1:30', 'daily-lost-v1:7', 'daily-lost-v1:30',
          'member-expired-v1:7', 'member-expired-v1:30']
     from public.email_holdout_report(v_now - interval '90 days', v_now + interval '1 day') report),
    'the rows are the automation without its send key, by window');

  select * into v_row from public.email_holdout_report(v_now - interval '90 days', v_now + interval '1 day') report
  where report.campaign = 'member-expired-v1' and report.window_days = 7;
  perform pg_temp.assert_true(v_row.cohort_from = v_now - interval '50 days',
    'the cohort starts at the first holdout row of the automation');
  perform pg_temp.assert_true(v_row.email_people = 11 and v_row.holdout_people = 4,
    '7 days: people are counted once, in the group of their first row, from the control group on');
  perform pg_temp.assert_true(v_row.email_people - v_row.sent_people = 3,
    '7 days: a failed, a dead-lettered and a pending send are in the email group');
  perform pg_temp.assert_true(v_row.email_paid = 5 and v_row.holdout_paid = 1,
    '7 days: a payer has a payment after the row and up to the end of day 7');
  perform pg_temp.assert_true(v_row.email_in_window = 2 and v_row.holdout_in_window = 1,
    '7 days: a person whose window is running is counted apart');
  perform pg_temp.assert_true(
    v_row.email_rate = 0.454545 and v_row.holdout_rate = 0.25 and v_row.difference = 0.204545,
    '7 days: the difference is the rate of the email group minus the rate of the control group');
  perform pg_temp.assert_true(
    (select v_row.difference_low = bounds.low and v_row.difference_high = bounds.high
        and bounds.low = -0.305754 and bounds.high = 0.539511
     from public.proportion_difference_interval(5, 11, 1, 4) bounds),
    '7 days: the interval is the one of the four counts');
  perform pg_temp.assert_true(v_row.sent_people = 8 and v_row.sent_paid = 3 and v_row.sent_rate = 0.375,
    '7 days: the sent columns count only the people of the email group whose email went out');

  select * into v_row from public.email_holdout_report(v_now - interval '90 days', v_now + interval '1 day') report
  where report.campaign = 'member-expired-v1' and report.window_days = 30;
  perform pg_temp.assert_true(v_row.email_people = 10 and v_row.holdout_people = 4,
    '30 days: only the people whose 30 days have passed');
  perform pg_temp.assert_true(v_row.email_paid = 7 and v_row.holdout_paid = 3,
    '30 days: a payer has a payment after the row and up to day 30; a held-out person stays in the control group');
  perform pg_temp.assert_true(v_row.email_in_window = 3 and v_row.holdout_in_window = 1,
    '30 days: the people of the last 30 days are counted apart');
  perform pg_temp.assert_true(
    v_row.email_rate = 0.7 and v_row.holdout_rate = 0.75 and v_row.difference = -0.05,
    '30 days: a control group that paid more often gives a difference below zero');
  perform pg_temp.assert_true(
    (select v_row.difference_low = bounds.low and v_row.difference_high = bounds.high
        and bounds.low = -0.415688 and bounds.high = 0.43874
     from public.proportion_difference_interval(7, 10, 3, 4) bounds),
    '30 days: the interval is the one of the four counts');
  perform pg_temp.assert_true(v_row.sent_people = 7 and v_row.sent_paid = 4 and v_row.sent_rate = 0.571429,
    '30 days: the sent columns count only the people of the email group whose email went out');

  -- The sent cut is a part of the email group, in every row.
  perform pg_temp.assert_true(
    (select bool_and(report.sent_people <= report.email_people and report.sent_paid <= report.email_paid
        and report.sent_paid <= report.sent_people)
     from public.email_holdout_report(v_now - interval '90 days', v_now + interval '1 day') report),
    'the people whose email went out are a part of the email group');

  -- An automation whose emails are all older than its control group: nobody to compare.
  select * into v_row from public.email_holdout_report(v_now - interval '90 days', v_now + interval '1 day') report
  where report.campaign = 'checkout-abandoned-v1' and report.window_days = 30;
  perform pg_temp.assert_true(
    v_row.cohort_from = v_now - interval '35 days' and v_row.email_people = 0 and v_row.email_paid = 0
      and v_row.holdout_people = 1 and v_row.holdout_paid = 0
      and v_row.email_rate is null and v_row.holdout_rate = 0 and v_row.difference is null
      and v_row.sent_people = 0 and v_row.sent_rate is null
      and v_row.difference_low is null and v_row.difference_high is null,
    'an email sent before the control group existed is not compared with it');

  -- A person in two automations is one person in each, with the clock of each.
  perform pg_temp.assert_true(
    (select count(*) = 2 and bool_and(report.email_people = 1 and report.email_paid = 0
        and report.sent_people = 1 and report.sent_paid = 0 and report.holdout_people = 1 and report.holdout_paid = 1 and report.difference = -1)
     from public.email_holdout_report(v_now - interval '90 days', v_now + interval '1 day') report
     where report.campaign = 'daily-lost-v1'),
    'a payment counted for one automation is not a payment of another the person got later');

  -- 2b. A range that starts after the control group did: the range decides the cohort.
  select * into v_row from public.email_holdout_report(v_now - interval '46 days', v_now - interval '40 days') report
  where report.campaign = 'member-expired-v1' and report.window_days = 7;
  perform pg_temp.assert_true(
    v_row.cohort_from = v_now - interval '46 days' and v_row.email_people = 10 and v_row.email_paid = 4
      and v_row.holdout_people = 3 and v_row.holdout_paid = 0
      and v_row.email_in_window = 0 and v_row.holdout_in_window = 0
      and v_row.sent_people = 7 and v_row.sent_paid = 2,
    'a narrower range keeps only the rows sent or held out inside it (7 days)');
  select * into v_row from public.email_holdout_report(v_now - interval '46 days', v_now - interval '40 days') report
  where report.campaign = 'member-expired-v1' and report.window_days = 30;
  perform pg_temp.assert_true(
    v_row.email_people = 10 and v_row.email_paid = 7 and v_row.holdout_people = 3 and v_row.holdout_paid = 2
      and v_row.sent_people = 7 and v_row.sent_paid = 4,
    'a narrower range keeps only the rows sent or held out inside it (30 days)');
  perform pg_temp.assert_true(
    not exists (select 1 from public.email_holdout_report(v_now - interval '46 days', v_now - interval '40 days') report
      where report.campaign = 'checkout-abandoned-v1'),
    'an automation with no row inside the range is not listed');

  -- 2c. A range where a person's first row is the later key: that row says the group and the clock.
  select * into v_row from public.email_holdout_report(v_now - interval '25 days', v_now) report
  where report.campaign = 'member-expired-v1' and report.window_days = 7;
  perform pg_temp.assert_true(
    v_row.email_people = 1 and v_row.email_paid = 1 and v_row.holdout_people = 1 and v_row.holdout_paid = 0
      and v_row.email_in_window = 2 and v_row.holdout_in_window = 1
      and v_row.sent_people = 1 and v_row.sent_paid = 1,
    'a payment made before the row of the range is not a payment of that row');
  select * into v_row from public.email_holdout_report(v_now - interval '25 days', v_now) report
  where report.campaign = 'member-expired-v1' and report.window_days = 30;
  perform pg_temp.assert_true(
    v_row.email_people = 0 and v_row.holdout_people = 0 and v_row.email_paid = 0 and v_row.holdout_paid = 0
      and v_row.email_in_window = 3 and v_row.holdout_in_window = 2
      and v_row.email_rate is null and v_row.holdout_rate is null and v_row.difference is null
      and v_row.difference_low is null and v_row.difference_high is null
      and v_row.sent_people = 0 and v_row.sent_paid = 0 and v_row.sent_rate is null,
    'a window nobody has finished has no rate and no interval');

  perform pg_temp.assert_true(
    not exists (select 1 from public.email_holdout_report(v_now - interval '200 days', v_now - interval '100 days')),
    'a range with no row answers nothing');

  -- 3. The range must be a range, and only the service role reads the report.
  begin
    perform count(*) from public.email_holdout_report(v_now, v_now);
    perform pg_temp.assert_true(false, 'the report accepted an empty range');
  exception when sqlstate '22000' then
    perform pg_temp.assert_true(sqlerrm = 'invalid cohort range', 'an empty range is refused');
  end;
  begin
    perform count(*) from public.email_holdout_report(null, v_now);
    perform pg_temp.assert_true(false, 'the report accepted a range with no start');
  exception when sqlstate '22000' then
    perform pg_temp.assert_true(sqlerrm = 'invalid cohort range', 'a range with no start is refused');
  end;
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.email_holdout_report(timestamptz, timestamptz)', 'execute')
      and not has_function_privilege('authenticated', 'public.email_holdout_report(timestamptz, timestamptz)', 'execute')
      and has_function_privilege('service_role', 'public.email_holdout_report(timestamptz, timestamptz)', 'execute')
      and not has_function_privilege('anon', 'public.proportion_difference_interval(bigint, bigint, bigint, bigint)', 'execute')
      and not has_function_privilege('authenticated', 'public.proportion_difference_interval(bigint, bigint, bigint, bigint)', 'execute')
      and has_function_privilege('service_role', 'public.proportion_difference_interval(bigint, bigint, bigint, bigint)', 'execute'),
    'the report and its interval are executable by the service role only');
  v_denied := false;
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', pg_temp.person(2))::text, true);
  begin
    perform count(*) from public.email_holdout_report(v_now - interval '90 days', v_now);
  exception when sqlstate '42501' then
    v_denied := sqlerrm = 'service-role-only';
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(v_denied, 'a signed-in player cannot read the report');
end;
$$;

rollback;
\echo 'All email holdout report assertions passed.'
