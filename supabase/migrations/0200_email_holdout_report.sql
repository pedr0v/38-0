-- Email: what an automation adds, measured against its control group (card t_70973b0e).
-- No email is sent by this migration, and no table changes: two functions, service role only.
--
-- Since 0192 each sales automation holds 1 candidate in 10 out: the claim writes the row with
-- status 'holdout' and sends nothing. Nothing read those rows yet: the conversion trigger (0110)
-- marks only a `sent` row whose link was followed, and email_funnel_report() leaves holdout rows
-- out. So the question the control group exists for had no answer: do the people who got the
-- email pay more often than the people who would have got it?
--
--   1. public.proportion_difference_interval(): the 95% confidence interval of the difference
--      between two proportions.
--   2. public.email_holdout_report(p_from, p_to): for each automation and each window (7 and 30
--      days), the people the email was meant for and the people held out, how many of each paid
--      inside the window, and the difference with its interval. A payment is a row of
--      public.billing_payments (0191), the only definition of a payment for metrics.
-- This file is idempotent. You can run it again on the dashboard without side effects.

begin;

-- ---------------------------------------------------------------------------
-- 1. The 95% interval of (a - b), for a = p_hits_a / p_total_a and b = p_hits_b / p_total_b.
--
--    Newcombe's hybrid score interval (Statistics in Medicine 17, 1998, method 10): the Wilson
--    interval of each proportion, combined. The usual interval (difference +- 1.96 standard
--    errors) is wrong exactly where these automations live: with no payment in a group it has
--    zero width, and with a handful it can leave the range a difference can take. This one does
--    neither, and supabase/tests/email-holdout-report.sql checks it against the values the paper
--    prints.
--
--    It always answers one row. A group with nobody in it, or more hits than people, gives
--    (null, null).

create or replace function public.proportion_difference_interval(
  p_hits_a bigint,
  p_total_a bigint,
  p_hits_b bigint,
  p_total_b bigint
)
returns table (low numeric, high numeric)
language sql
immutable
set search_path = ''
as $$
  with input as (
    select p_hits_a::numeric as hits_a, p_total_a::numeric as total_a,
      p_hits_b::numeric as hits_b, p_total_b::numeric as total_b,
      1.959963984540054::numeric as z
    where p_total_a > 0 and p_total_b > 0
      and p_hits_a between 0 and p_total_a
      and p_hits_b between 0 and p_total_b
  ),
  wilson as (
    select hits_a / total_a as a, hits_b / total_b as b,
      (2 * hits_a + z * z - z * sqrt(z * z + 4 * hits_a * (1 - hits_a / total_a))) / (2 * (total_a + z * z)) as a_low,
      (2 * hits_a + z * z + z * sqrt(z * z + 4 * hits_a * (1 - hits_a / total_a))) / (2 * (total_a + z * z)) as a_high,
      (2 * hits_b + z * z - z * sqrt(z * z + 4 * hits_b * (1 - hits_b / total_b))) / (2 * (total_b + z * z)) as b_low,
      (2 * hits_b + z * z + z * sqrt(z * z + 4 * hits_b * (1 - hits_b / total_b))) / (2 * (total_b + z * z)) as b_high
    from input
  )
  select
    (select round((a - b) - sqrt(power(a - a_low, 2) + power(b_high - b, 2)), 6) from wilson),
    (select round((a - b) + sqrt(power(a_high - a, 2) + power(b - b_low, 2)), 6) from wilson);
$$;

revoke all on function public.proportion_difference_interval(bigint, bigint, bigint, bigint)
  from public, anon, authenticated;
grant execute on function public.proportion_difference_interval(bigint, bigint, bigint, bigint)
  to service_role;

-- ---------------------------------------------------------------------------
-- 2. The report. One row per automation and window.
--
--    Who is counted
--    - A person, once per automation. Several send keys of one automation (a lost Daily Challenge
--      of another day, another paid period that ended) can give one person several rows; the first
--      settled one inside the cohort says the group and starts the clock. Counting rows would
--      count a payer once per row and make the interval narrower than the data allows.
--    - The email group is every row the claim (0192) took for sending: 'sent', 'failed' (dead
--      letters included) and 'pending', the email in flight or a claim that never finished. The
--      control group is a row with status 'holdout'. The claim decides between them after every
--      other refusal (unsubscribed, member, school, cooldown), by the account and the send key
--      alone, so the two groups differ only by the email: this is intention to send. Counting only
--      the emails that went out would drop from the email group the people whose send fails (a bad
--      address, an account nobody reads) while the control group keeps them, and that favours the
--      email. `sent_people`, `sent_paid` and `sent_rate` are that cut, the people of the email group
--      whose row is 'sent', to be read next to the comparison and never in place of it.
--    - The clock starts at the row's `sent_at`. The claim writes it, a failed or pending row keeps
--      the moment of its first claim, and a send that went out writes the moment it left: after a
--      retry that is later than the claim (accepted, review of t_70973b0e). A holdout row's
--      `sent_at` is the moment the email would have left.
--    - Only from the first holdout row of the automation on (`cohort_from`). Emails sent before the
--      control group existed have nobody of the same weeks to be compared with. An automation
--      with no holdout row (the Pix renewal reminder, a broadcast) has no row here.
--
--    What is counted
--    - `*_paid`: people with at least one payment (public.billing_payments) after the row's
--      `sent_at` and up to `window_days` later. Any plan, any rail. People, not payments.
--    - `*_people`: people whose whole window has passed. A person whose window is still running is
--      in `*_in_window` and in no other number, so a rate never mixes people who had 30 days to
--      pay with people who had 3.
--    - `difference` = `email_rate` - `holdout_rate`, as fractions (0.012 is 1.2 percentage
--      points). Above zero, the people the email was meant for paid more often. `difference_low` and
--      `difference_high` are its 95% interval; while it holds zero, the data does not tell the two
--      groups apart.
--
--    Limits
--    - It is the effect of one email on the people it was due to. Both groups stay open to the
--      other automations and to a later send of this one, under the same cooldowns, so inside 30
--      days part of the control group may have got another email.
--    - Intention to send measures the email as the engine delivers it, failures included. The
--      `sent_*` cut is not randomized (who gets an email that went out is not drawn) and has no
--      interval.

-- Dropped first: the columns changed while the PR was open (intention to send), and
-- `create or replace` cannot change the columns of a function a database already holds.
drop function if exists public.email_holdout_report(timestamptz, timestamptz);

create function public.email_holdout_report(p_from timestamptz, p_to timestamptz)
returns table (
  campaign text,
  window_days integer,
  cohort_from timestamptz,
  email_people bigint,
  email_paid bigint,
  holdout_people bigint,
  holdout_paid bigint,
  email_rate numeric,
  holdout_rate numeric,
  difference numeric,
  difference_low numeric,
  difference_high numeric,
  email_in_window bigint,
  holdout_in_window bigint,
  sent_people bigint,
  sent_paid bigint,
  sent_rate numeric
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to <= p_from then
    raise exception 'invalid cohort range' using errcode = '22000';
  end if;

  return query
  with control_start as (
    select split_part(send.campaign, ':', 1) as automation, min(send.sent_at) as since
    from public.email_sends send
    where send.status = 'holdout'
    group by 1
  ),
  people as materialized (
    select distinct on (send.user_id, control_start.automation)
      control_start.automation,
      send.user_id,
      case when send.status = 'holdout' then 'holdout' else 'email' end as arm,
      send.status = 'sent' as went_out,
      send.sent_at as anchored_at,
      greatest(p_from, control_start.since) as cohort_from
    from public.email_sends send
    join control_start on control_start.automation = split_part(send.campaign, ':', 1)
    where send.status in ('sent', 'failed', 'pending', 'holdout')
      and send.sent_at >= greatest(p_from, control_start.since)
      and send.sent_at < p_to
    order by send.user_id, control_start.automation, send.sent_at, send.id
  ),
  -- The first payment of each person after their row: one hash join, whatever the number of rows.
  first_payment as (
    select people.automation, people.user_id, min(payment.paid_at) as paid_at
    from people
    join public.billing_payments payment
      on payment.user_id = people.user_id and payment.paid_at > people.anchored_at
    group by people.automation, people.user_id
  ),
  measured as (
    select people.automation, windows.days, people.arm, people.went_out, people.cohort_from,
      people.anchored_at + make_interval(days => windows.days) <= now() as closed,
      coalesce(first_payment.paid_at <= people.anchored_at + make_interval(days => windows.days), false) as paid
    from people
    left join first_payment
      on first_payment.automation = people.automation and first_payment.user_id = people.user_id
    cross join (values (7), (30)) as windows(days)
  ),
  totals as (
    select measured.automation, measured.days,
      min(measured.cohort_from) as cohort_from,
      count(*) filter (where measured.arm = 'email' and measured.closed) as email_people,
      count(*) filter (where measured.arm = 'email' and measured.closed and measured.paid) as email_paid,
      count(*) filter (where measured.arm = 'holdout' and measured.closed) as holdout_people,
      count(*) filter (where measured.arm = 'holdout' and measured.closed and measured.paid) as holdout_paid,
      count(*) filter (where measured.arm = 'email' and not measured.closed) as email_in_window,
      count(*) filter (where measured.arm = 'holdout' and not measured.closed) as holdout_in_window,
      count(*) filter (where measured.arm = 'email' and measured.went_out and measured.closed) as sent_people,
      count(*) filter (where measured.arm = 'email' and measured.went_out and measured.closed and measured.paid)
        as sent_paid
    from measured
    group by measured.automation, measured.days
  )
  select
    totals.automation,
    totals.days,
    totals.cohort_from,
    totals.email_people,
    totals.email_paid,
    totals.holdout_people,
    totals.holdout_paid,
    round(totals.email_paid::numeric / nullif(totals.email_people, 0), 6),
    round(totals.holdout_paid::numeric / nullif(totals.holdout_people, 0), 6),
    round(totals.email_paid::numeric / nullif(totals.email_people, 0)
      - totals.holdout_paid::numeric / nullif(totals.holdout_people, 0), 6),
    bounds.low,
    bounds.high,
    totals.email_in_window,
    totals.holdout_in_window,
    totals.sent_people,
    totals.sent_paid,
    round(totals.sent_paid::numeric / nullif(totals.sent_people, 0), 6)
  from totals
  cross join lateral public.proportion_difference_interval(
    totals.email_paid, totals.email_people, totals.holdout_paid, totals.holdout_people
  ) bounds
  order by totals.automation, totals.days;
end;
$$;

revoke all on function public.email_holdout_report(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.email_holdout_report(timestamptz, timestamptz) to service_role;

commit;
