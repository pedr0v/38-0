\set ON_ERROR_STOP on
-- The annual plan offered to monthly members (0216). One rule (membership_annual_switch_state) says
-- who gets it: after the Black Friday, a member on a timed clock who pays every month on a PIX
-- Automático mandate or an Asaas card subscription, whose newest payment there is a monthly member
-- payment, with two monthly payments made, and no dismissal in the last 90 days. The website card,
-- the email candidates and the email claim all ask it. Runs as postgres inside one rolled-back
-- transaction.
begin;

select set_config('request.jwt.claims', '{"role":"service_role"}', true);

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'Annual offer check failed: %', p_name;
  end if;
end;
$$;

-- The SQLSTATE of a statement, '' when it ran.
create function pg_temp.state_of(p_sql text)
returns text
language plpgsql
as $$
begin
  execute p_sql;
  return '';
exception when others then
  return sqlstate;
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

-- Whether the rule gives the account the offer now.
create function pg_temp.offered(p_user uuid)
returns boolean
language sql
stable
as $$
  select exists (
    select 1 from public.profiles p
    cross join lateral public.membership_annual_switch_state(p, now()) state
    where p.id = p_user
  );
$$;

-- An approved payment as each rail records it (one row per payment in public.billing_payments).
create function pg_temp.pay(p_user uuid, p_provider text, p_payment text, p_subscription text, p_plan text,
  p_amount numeric, p_at timestamptz)
returns void
language sql
as $$
  insert into public.billing_attempts (
    provider, attempt_key, user_id, payment_id, subscription_id, plan, status, amount, currency, created_at, updated_at
  ) values (
    p_provider, 'payment:' || p_payment, p_user, p_payment, p_subscription, p_plan, 'approved', p_amount, 'BRL', p_at, p_at
  );
$$;

-- ---------------------------------------------------------------------------
-- 1. When the offer starts: 28/11/2026 00:00 in Brasília, or the end of a longer Black Friday window.

do $$
begin
  perform pg_temp.assert_true(
    public.membership_annual_switch_starts_at() = greatest(
      timestamptz '2026-11-28 03:00:00+00',
      coalesce((select max(ends_at) from public.membership_promos where key like 'black-2026-%'), '-infinity')),
    'the offer starts after the Black Friday');
  perform pg_temp.assert_true(
    public.membership_annual_switch_starts_at() >= timestamptz '2026-11-28 03:00:00+00',
    'the offer never starts before 28/11 in Brasília');
  update public.membership_promos set ends_at = timestamptz '2026-12-05 02:59:59+00' where key = 'black-2026-member-annual';
  perform pg_temp.assert_true(
    public.membership_annual_switch_starts_at() = timestamptz '2026-12-05 02:59:59+00',
    'an extended Black Friday moves the start of the offer');
  -- A fixed day inside the Black window. A day counted back from now() is past the floor from
  -- 29/11/2026 on, and the function then rightly answers that day, not the floor.
  update public.membership_promos set ends_at = timestamptz '2026-11-20 03:00:00+00' where key like 'black-2026-%';
  perform pg_temp.assert_true(
    public.membership_annual_switch_starts_at() = timestamptz '2026-11-28 03:00:00+00',
    'a Black Friday closed early does not bring the offer forward');
end;
$$;

insert into auth.users (id, email, created_at, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000a5001', 'annual-pix@example.invalid', now() - interval '90 days', now() - interval '90 days', '{}'),
  ('00000000-0000-4000-8000-0000000a5002', 'annual-card@example.invalid', now() - interval '90 days', now() - interval '90 days', '{"language":"en"}'),
  ('00000000-0000-4000-8000-0000000a5003', 'annual-one@example.invalid', now() - interval '90 days', now() - interval '90 days', '{}'),
  ('00000000-0000-4000-8000-0000000a5004', 'annual-yearly@example.invalid', now() - interval '90 days', now() - interval '90 days', '{}'),
  ('00000000-0000-4000-8000-0000000a5005', 'annual-patron@example.invalid', now() - interval '90 days', now() - interval '90 days', '{}'),
  ('00000000-0000-4000-8000-0000000a5006', 'annual-school@escola.pr.gov.br', now() - interval '90 days', now() - interval '90 days', '{}'),
  ('00000000-0000-4000-8000-0000000a5007', 'annual-typo@example.invalid', now() - interval '90 days', null, '{}');

-- Every account starts as a monthly PIX Automático member with two payments, one fact changed below.
insert into public.profiles (id, paid, paid_until, patron_until, woovi_customer_id, woovi_subscription_id, woovi_canceled)
select id, true, now() + interval '20 days', null, 'cus_' || right(id::text, 4), 'mandate_' || right(id::text, 4), false
from auth.users where id::text like '00000000-0000-4000-8000-0000000a50%'
on conflict (id) do update set paid = true, paid_until = excluded.paid_until, patron_until = null,
  woovi_customer_id = excluded.woovi_customer_id, woovi_subscription_id = excluded.woovi_subscription_id,
  woovi_canceled = false, asaas_subscription_id = null, asaas_canceled = false, native_store_platform = null,
  abacatepay_subscription_id = null;

do $$
declare
  v_pix uuid := '00000000-0000-4000-8000-0000000a5001';
  v_card uuid := '00000000-0000-4000-8000-0000000a5002';
  v_one uuid := '00000000-0000-4000-8000-0000000a5003';
  v_yearly uuid := '00000000-0000-4000-8000-0000000a5004';
  v_patron uuid := '00000000-0000-4000-8000-0000000a5005';
  v_school uuid := '00000000-0000-4000-8000-0000000a5006';
  v_typo uuid := '00000000-0000-4000-8000-0000000a5007';
  v_user uuid;
  v_offer jsonb;
  v_row public.membership_annual_switch_offers%rowtype;
  v_report record;
  v_count integer;
begin
  -- The PIX Automático member: installments 1 and 2 of the mandate.
  perform pg_temp.pay(v_pix, 'woovi', 'pix_1', 'mandate_5001', 'pix-recurring', 10, now() - interval '40 days');
  perform pg_temp.pay(v_pix, 'woovi', 'pix_2', 'mandate_5001', 'pix-recurring', 10, now() - interval '10 days');
  -- The card member: two monthly card payments of one Asaas subscription.
  update public.profiles set woovi_subscription_id = null, woovi_customer_id = null,
    asaas_customer_id = 'cus_card', asaas_subscription_id = 'sub_card', asaas_canceled = false where id = v_card;
  perform pg_temp.pay(v_card, 'asaas', 'card_1', 'sub_card', 'card', 10, now() - interval '35 days');
  perform pg_temp.pay(v_card, 'asaas', 'card_2', 'sub_card', 'card', 10, now() - interval '5 days');
  -- One payment only.
  perform pg_temp.pay(v_one, 'woovi', 'one_1', 'mandate_5003', 'pix-recurring', 10, now() - interval '10 days');
  -- Two monthly card payments, then the annual card plan on a new subscription.
  update public.profiles set woovi_subscription_id = null, asaas_customer_id = 'cus_y',
    asaas_subscription_id = 'sub_yearly', asaas_canceled = false where id = v_yearly;
  perform pg_temp.pay(v_yearly, 'asaas', 'y_1', 'sub_old', 'card', 10, now() - interval '70 days');
  perform pg_temp.pay(v_yearly, 'asaas', 'y_2', 'sub_old', 'card', 10, now() - interval '40 days');
  perform pg_temp.pay(v_yearly, 'asaas', 'y_3', 'sub_yearly', 'card-annual', 90, now() - interval '10 days');
  -- The rest: two installments each.
  foreach v_user in array array[v_patron, v_school, v_typo] loop
    perform pg_temp.pay(v_user, 'woovi', 'i1_' || right(v_user::text, 4), 'mandate_' || right(v_user::text, 4), 'pix-recurring', 10, now() - interval '40 days');
    perform pg_temp.pay(v_user, 'woovi', 'i2_' || right(v_user::text, 4), 'mandate_' || right(v_user::text, 4), 'pix-recurring', 10, now() - interval '10 days');
  end loop;
  update public.profiles set patron_until = now() + interval '20 days' where id = v_patron;

  -- -------------------------------------------------------------------------
  -- 2. The rule.

  -- Before the start nobody gets it.
  create or replace function public.membership_annual_switch_starts_at()
  returns timestamptz language sql stable set search_path = '' as $f$ select now() + interval '1 second' $f$;
  perform pg_temp.assert_true(not pg_temp.offered(v_pix) and not pg_temp.offered(v_card),
    'nobody gets the offer before it starts');
  perform pg_temp.claims(v_pix);
  perform pg_temp.assert_true(public.membership_annual_switch_offer() is null, 'the website card answers null before the start');
  perform pg_temp.service();
  perform pg_temp.assert_true(not exists (select 1 from public.email_annual_switch_candidates(100)),
    'no email candidate before the start');
  create or replace function public.membership_annual_switch_starts_at()
  returns timestamptz language sql stable set search_path = '' as $f$ select now() - interval '1 day' $f$;

  perform pg_temp.assert_true(pg_temp.offered(v_pix), 'a PIX Automático member with two payments gets the offer');
  perform pg_temp.assert_true(
    (select rail from public.profiles p cross join lateral public.membership_annual_switch_state(p, now()) s where p.id = v_pix) = 'woovi-pix-recurring'
      and (select second_paid_at from public.profiles p cross join lateral public.membership_annual_switch_state(p, now()) s where p.id = v_pix)
        = (select created_at from public.billing_attempts where provider = 'woovi' and attempt_key = 'payment:pix_2'),
    'the rule answers the rail and the time of the second payment');
  perform pg_temp.assert_true(pg_temp.offered(v_card)
      and (select rail from public.profiles p cross join lateral public.membership_annual_switch_state(p, now()) s where p.id = v_card) = 'asaas-card',
    'a monthly card member with two payments gets the offer');
  perform pg_temp.assert_true(not pg_temp.offered(v_one), 'one monthly payment is not enough');
  perform pg_temp.pay(v_one, 'woovi', 'one_2', 'mandate_5003', 'pix-recurring', 10, now() - interval '1 hour');
  perform pg_temp.assert_true(pg_temp.offered(v_one), 'the second monthly payment brings the offer');
  perform pg_temp.assert_true(not pg_temp.offered(v_yearly), 'an annual subscriber is not offered the annual');
  perform pg_temp.assert_true(not pg_temp.offered(v_patron), 'a Patron is not offered the annual Membro plan');

  -- One fact at a time takes the PIX Automático member out, and putting it back brings the offer back.
  update public.profiles set woovi_canceled = true where id = v_pix;
  perform pg_temp.assert_true(not pg_temp.offered(v_pix), 'a cancelled mandate renews nothing: no offer');
  update public.profiles set woovi_canceled = false, paid_until = now() - interval '1 minute' where id = v_pix;
  perform pg_temp.assert_true(not pg_temp.offered(v_pix), 'an ended membership gets no offer');
  update public.profiles set paid_until = public.membership_lifetime_until() where id = v_pix;
  perform pg_temp.assert_true(not pg_temp.offered(v_pix), 'a lifetime member gets no offer');
  update public.profiles set paid_until = null where id = v_pix;
  perform pg_temp.assert_true(not pg_temp.offered(v_pix), 'an open member clock gets no offer');
  update public.profiles set paid_until = now() + interval '20 days', native_store_platform = 'apple' where id = v_pix;
  perform pg_temp.assert_true(not pg_temp.offered(v_pix), 'an account with a store subscription gets no offer');
  update public.profiles set native_store_platform = null, abacatepay_subscription_id = 'aba_1', abacatepay_canceled = false where id = v_pix;
  perform pg_temp.assert_true(not pg_temp.offered(v_pix), 'a running AbacatePay subscription the annual plan would not end: no offer');
  update public.profiles set abacatepay_subscription_id = null where id = v_pix;
  perform pg_temp.assert_true(pg_temp.offered(v_pix), 'with every fact back the offer is back');

  -- -------------------------------------------------------------------------
  -- 3. The website card.

  perform pg_temp.claims(v_pix);
  v_offer := public.membership_annual_switch_offer();
  perform pg_temp.assert_true(
    v_offer->>'plan' = 'card-annual' and v_offer->>'rail' = 'woovi-pix-recurring'
      and (v_offer->>'annualBrl')::numeric = (select amount from public.membership_plan_catalog() where plan = 'card-annual')
      and (v_offer->>'monthlyBrl')::numeric = (select amount from public.membership_plan_catalog() where plan = 'pix-recurring')
      and (v_offer->>'annualBrl')::numeric = 90 and (v_offer->>'monthlyBrl')::numeric = 10,
    'the card names the annual card plan and the catalog prices');
  perform pg_temp.claims(v_card);
  perform pg_temp.assert_true(public.membership_annual_switch_offer()->>'rail' = 'asaas-card'
      and (public.membership_annual_switch_offer()->>'monthlyBrl')::numeric = (select amount from public.membership_plan_catalog() where plan = 'card'),
    'the card member reads the card prices');
  perform pg_temp.claims(v_patron);
  perform pg_temp.assert_true(public.membership_annual_switch_offer() is null, 'a Patron reads no offer');
  perform pg_temp.claims(v_pix, true);
  perform pg_temp.assert_true(public.membership_annual_switch_offer() is null, 'an anonymous session reads no offer');
  perform pg_temp.claims(null);
  perform pg_temp.assert_true(public.membership_annual_switch_offer() is null, 'a request without an account reads no offer');

  -- What the caller did with it.
  perform pg_temp.claims(v_pix);
  perform pg_temp.assert_true(public.membership_annual_switch_event('seen', 'account_drawer'), 'a view is recorded');
  perform public.membership_annual_switch_event('seen', 'subscription');
  perform public.membership_annual_switch_event('clicked', 'subscription');
  select * into v_row from public.membership_annual_switch_offers where user_id = v_pix;
  perform pg_temp.assert_true(v_row.seen_count = 2 and v_row.first_surface = 'account_drawer' and v_row.click_count = 1
      and v_row.first_seen_at is not null and v_row.first_clicked_at is not null and v_row.dismissed_at is null,
    'views and clicks are counted on the caller''s own row');
  perform pg_temp.claims(v_patron);
  perform pg_temp.assert_true(not public.membership_annual_switch_event('seen', 'subscription')
      and not exists (select 1 from public.membership_annual_switch_offers where user_id = v_patron),
    'an account without the offer records nothing');
  perform pg_temp.claims(v_pix);
  perform pg_temp.assert_true(pg_temp.state_of($q$select public.membership_annual_switch_event('bought', 'subscription')$q$) = '22023'
      and pg_temp.state_of($q$select public.membership_annual_switch_event('seen', 'home')$q$) = '22023'
      and pg_temp.state_of($q$select public.membership_annual_switch_event(null, 'subscription')$q$) = '22023',
    'an unknown event or surface is refused');
  perform pg_temp.claims(null);
  perform pg_temp.assert_true(pg_temp.state_of($q$select public.membership_annual_switch_event('seen', 'subscription')$q$) = '42501',
    'an event without an account is refused');

  -- A dismissal hides it for 90 days.
  perform pg_temp.claims(v_pix);
  perform pg_temp.assert_true(public.membership_annual_switch_event('dismissed', 'subscription'), 'the dismissal is recorded');
  perform pg_temp.assert_true(public.membership_annual_switch_offer() is null and not pg_temp.offered(v_pix),
    'a dismissed offer is not shown again');
  update public.membership_annual_switch_offers set dismissed_at = now() - interval '89 days' where user_id = v_pix;
  perform pg_temp.assert_true(public.membership_annual_switch_offer() is null, 'still hidden 89 days after the dismissal');
  update public.membership_annual_switch_offers set dismissed_at = now() - interval '91 days' where user_id = v_pix;
  perform pg_temp.assert_true(public.membership_annual_switch_offer()->>'plan' = 'card-annual', 'back 90 days after the dismissal');

  -- -------------------------------------------------------------------------
  -- 4. The email: from the 3rd day after the second payment, once, under the rules of a sales email.

  perform pg_temp.service();
  perform pg_temp.assert_true(
    (select array_agg(c.user_id order by c.user_id) from public.email_annual_switch_candidates(100) c
      where c.user_id::text like '00000000-0000-4000-8000-0000000a50%') = array[v_pix, v_card],
    'the email goes to the accounts with the offer whose second payment is 3 days old: no school address, no unconfirmed address');
  perform pg_temp.assert_true(
    (select c.attempted_at from public.email_annual_switch_candidates(100) c where c.user_id = v_pix)
      = (select created_at + interval '3 days' from public.billing_attempts where provider = 'woovi' and attempt_key = 'payment:pix_2')
      and (select c.language from public.email_annual_switch_candidates(100) c where c.user_id = v_card) = 'en'
      and (select c.email from public.email_annual_switch_candidates(100) c where c.user_id = v_pix) = 'annual-pix@example.invalid',
    'a candidate carries the address, the language and the day the email became due');
  -- The second payment of v_one is an hour old.
  update public.billing_attempts set created_at = now() - interval '2 days 23 hours' where provider = 'woovi' and attempt_key = 'payment:one_2';
  perform pg_temp.assert_true(not exists (select 1 from public.email_annual_switch_candidates(100) c where c.user_id = v_one),
    'not before the 3rd day after the second payment');
  update public.billing_attempts set created_at = now() - interval '3 days 1 minute' where provider = 'woovi' and attempt_key = 'payment:one_2';
  perform pg_temp.assert_true(exists (select 1 from public.email_annual_switch_candidates(100) c where c.user_id = v_one),
    'from the 3rd day after the second payment');

  insert into public.email_suppressions (user_id, reason) values (v_one, 'unsubscribed');
  perform pg_temp.assert_true(not exists (select 1 from public.email_annual_switch_candidates(100) c where c.user_id = v_one),
    'an unsubscribed account gets no email');
  delete from public.email_suppressions where user_id = v_one;
  insert into public.email_sends (user_id, campaign, status, sent_at, attempts) values (v_one, 'cta-winback-v1', 'sent', now() - interval '2 days', 1);
  perform pg_temp.assert_true(not exists (select 1 from public.email_annual_switch_candidates(100) c where c.user_id = v_one)
      and not exists (select 1 from public.claim_email_send(v_one, 'annual-switch-v1')),
    'the cooldown after another email holds the candidate and the claim');
  delete from public.email_sends where user_id = v_one;

  -- The claim asks the rule again: the member gets it, and only once.
  perform pg_temp.assert_true(not public.email_automation_holdout(v_card, 'annual-switch-v1'),
    'fixture: the card member is outside the control group');
  perform pg_temp.assert_true((select count(*) from public.claim_email_send(v_card, 'annual-switch-v1')) = 1,
    'the claim takes a member the offer applies to');
  update public.email_sends set status = 'sent', sent_at = now() - interval '1 hour' where user_id = v_card and campaign = 'annual-switch-v1';
  perform pg_temp.assert_true(not exists (select 1 from public.claim_email_send(v_card, 'annual-switch-v1'))
      and not exists (select 1 from public.email_annual_switch_candidates(100) c where c.user_id = v_card),
    'the email goes once per account');
  perform pg_temp.assert_true(not exists (select 1 from public.claim_email_send(v_patron, 'annual-switch-v1')),
    'the claim refuses an account the offer does not apply to');
  -- The other sales emails still refuse a member.
  perform pg_temp.assert_true(not exists (select 1 from public.claim_email_send(v_one, 'cta-winback-v1')),
    'every other sales email still refuses a member');
  -- The control group.
  select count(*) into v_count
  from (select gen_random_uuid() as u from generate_series(1, 2000)) keys
  where public.email_automation_holdout(keys.u, 'annual-switch-v1');
  perform pg_temp.assert_true(v_count between 120 and 290, 'the annual offer email keeps the 10% control group');

  -- -------------------------------------------------------------------------
  -- 5. The report.
  perform pg_temp.pay(v_pix, 'asaas', 'annual_pix', 'sub_new_pix', 'card-annual', 90, now() + interval '1 minute');
  -- Paid the annual before it ever saw the card: not an acceptance of the offer.
  insert into public.membership_annual_switch_offers (user_id, first_seen_at, last_seen_at, seen_count, first_surface)
    values (v_yearly, now(), now(), 1, 'subscription');
  select * into v_report from public.membership_annual_switch_report();
  perform pg_temp.assert_true(
    v_report.seen >= 1 and v_report.clicked >= 1 and v_report.dismissed >= 1 and v_report.emailed >= 1
      and v_report.accepted_seen >= 1 and v_report.accepted_clicked >= 1
      and v_report.accepted_seen = (select count(*) from public.membership_annual_switch_offers o
        join public.billing_payments p on p.user_id = o.user_id and p.plan = 'card-annual' and p.paid_at >= o.first_seen_at),
    'the report counts the accounts that saw, clicked, dismissed, got the email and paid the annual after it');
  perform pg_temp.claims(v_pix);
  perform pg_temp.assert_true(pg_temp.state_of('select * from public.membership_annual_switch_report()') = '42501'
      and pg_temp.state_of('select * from public.email_annual_switch_candidates(10)') = '42501',
    'the report and the email candidates are for the server only');
  perform pg_temp.service();
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Grants: the browser reads no row of the table and runs only the two client functions.

do $$
begin
  perform pg_temp.assert_true(
    has_function_privilege('authenticated', 'public.membership_annual_switch_offer()', 'execute')
      and has_function_privilege('authenticated', 'public.membership_annual_switch_event(text, text)', 'execute')
      and not has_function_privilege('anon', 'public.membership_annual_switch_offer()', 'execute')
      and not has_function_privilege('anon', 'public.membership_annual_switch_event(text, text)', 'execute'),
    'only a signed-in account runs the two client functions');
  perform pg_temp.assert_true(
    not has_function_privilege('authenticated', 'public.membership_annual_switch_state(public.profiles, timestamptz)', 'execute')
      and not has_function_privilege('authenticated', 'public.email_annual_switch_candidates(integer)', 'execute')
      and not has_function_privilege('authenticated', 'public.membership_annual_switch_report()', 'execute')
      and not has_function_privilege('anon', 'public.membership_annual_switch_report()', 'execute'),
    'the rule, the candidates and the report are not for the browser');
  perform pg_temp.assert_true(
    (select relrowsecurity from pg_class where oid = 'public.membership_annual_switch_offers'::regclass)
      and not has_table_privilege('authenticated', 'public.membership_annual_switch_offers', 'select')
      and not has_table_privilege('authenticated', 'public.membership_annual_switch_offers', 'insert')
      and not has_table_privilege('authenticated', 'public.membership_annual_switch_offers', 'update')
      and not has_table_privilege('anon', 'public.membership_annual_switch_offers', 'select'),
    'the browser holds no privilege on the offer rows');
end;
$$;

rollback;
