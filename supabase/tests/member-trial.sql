\set ON_ERROR_STOP on
-- The 7-day free trial (0259, docs/member-trial.md): the window, the A/B arm, the rule of who gets
-- it, the start, the cancel, the conversion, the warning list and the report. Runs as postgres inside
-- one rolled-back transaction; the role of a call comes from request.jwt.claims.
begin;

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'Member trial check failed: %', p_name;
  end if;
end;
$$;

create function pg_temp.as_service() returns void language sql as $$
  select set_config('request.jwt.claims', '{"role":"service_role"}', true);
$$;

create function pg_temp.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', p_user)::text, true);
$$;

-- The message a call raises, or null.
create function pg_temp.raised(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlerrm;
end;
$$;

insert into auth.users (id, email, created_at) values
  ('00000000-0000-4000-8000-000000216001', 'trial-new@example.invalid', now()),
  ('00000000-0000-4000-8000-000000216002', 'trial-control@example.invalid', now()),
  ('00000000-0000-4000-8000-000000216003', 'trial-old@example.invalid', now() - interval '30 days'),
  ('00000000-0000-4000-8000-000000216004', 'trial-ex-member@example.invalid', now()),
  ('00000000-0000-4000-8000-000000216005', 'trial-same-payer@example.invalid', now()),
  ('00000000-0000-4000-8000-000000216006', 'trial-same-card@example.invalid', now()),
  ('00000000-0000-4000-8000-000000216007', 'trial-gifted@example.invalid', now()),
  ('00000000-0000-4000-8000-000000216008', 'trial-converts@example.invalid', now());
insert into public.profiles (id)
select id from auth.users where id::text like '00000000-0000-4000-8000-000000216%'
on conflict (id) do nothing;

-- 1. Born closed: nothing is offered, nothing is stored.
do $$
declare
  v_new uuid := '00000000-0000-4000-8000-000000216001';
begin
  perform pg_temp.assert_true(
    (select starts_at is null and ends_at is null and tier = 'member' from public.membership_promos where key = 'trial-7d'),
    'the trial window is born closed');
  perform pg_temp.as_user(v_new);
  perform pg_temp.assert_true(public.claim_membership_trial_arm('trial', 'new') is null,
    'a closed window draws no arm');
  perform pg_temp.assert_true(not exists (select 1 from public.membership_trial_arms where user_id = v_new),
    'a closed window stores no arm');
  perform pg_temp.assert_true(
    (select eligible = false and not active from public.membership_promo_status() where key = 'trial-7d'),
    'a closed trial is not offered');
  perform pg_temp.as_service();
  perform pg_temp.assert_true(
    pg_temp.raised(format('select public.membership_trial_checkout(%L, %L)', v_new, 'card')) = 'billing-trial-closed',
    'a closed window opens no trial checkout');
end;
$$;

-- 2. The first charge: noon in Brasília, 7 calendar days after the day there.
do $$
begin
  perform pg_temp.assert_true(
    public.membership_trial_first_charge('2026-11-30 02:30:00+00') = '2026-12-06 15:00:00+00'
      and public.membership_trial_first_charge('2026-11-30 03:30:00+00') = '2026-12-07 15:00:00+00',
    'the first charge counts 7 days from the Brasília day');
end;
$$;

update public.membership_promos set starts_at = now() - interval '1 hour', ends_at = null where key = 'trial-7d';

-- 3. The arm: stored once, the first claim wins; an account older than the window is always offered.
do $$
declare
  v_new uuid := '00000000-0000-4000-8000-000000216001';
  v_control uuid := '00000000-0000-4000-8000-000000216002';
  v_old uuid := '00000000-0000-4000-8000-000000216003';
  v_arm jsonb;
begin
  perform pg_temp.as_user(v_new);
  perform pg_temp.assert_true(
    (select eligible = false from public.membership_promo_status() where key = 'trial-7d'),
    'an account without an arm is not offered');
  v_arm := public.claim_membership_trial_arm('trial', 'new');
  perform pg_temp.assert_true(v_arm = '{"variant": "trial", "cohort": "new"}'::jsonb, 'a new account keeps the trial arm it drew');
  v_arm := public.claim_membership_trial_arm('control', 'new');
  perform pg_temp.assert_true(v_arm = '{"variant": "trial", "cohort": "new"}'::jsonb, 'the first claim of an arm wins');
  perform pg_temp.assert_true(
    (select eligible and active from public.membership_promo_status() where key = 'trial-7d'),
    'a new account in the trial arm is offered the trial');

  perform pg_temp.as_user(v_control);
  v_arm := public.claim_membership_trial_arm('control', 'new');
  perform pg_temp.assert_true(v_arm = '{"variant": "control", "cohort": "new"}'::jsonb, 'a new account keeps the control arm it drew');
  perform pg_temp.assert_true(
    (select eligible = false from public.membership_promo_status() where key = 'trial-7d'),
    'the control arm is not offered the trial');

  perform pg_temp.as_user(v_old);
  v_arm := public.claim_membership_trial_arm('control', 'new');
  perform pg_temp.assert_true(v_arm = '{"variant": "trial", "cohort": "existing"}'::jsonb,
    'an account older than the window is in the announcement audience');

  perform pg_temp.assert_true(
    pg_temp.raised($q$select public.claim_membership_trial_arm('both', 'new')$q$) = 'invalid trial arm'
      and pg_temp.raised($q$select public.claim_membership_trial_arm('trial', null)$q$) = 'invalid trial arm',
    'an unknown arm is refused');
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform pg_temp.assert_true(
    pg_temp.raised($q$select public.claim_membership_trial_arm('trial', 'new')$q$) = 'not-authenticated',
    'a visitor without an account stores no arm');
  perform pg_temp.assert_true(
    (select eligible is null from public.membership_promo_status() where key = 'trial-7d'),
    'a visitor gets no per-account answer about the trial');

  perform pg_temp.as_service();
  perform pg_temp.assert_true(
    pg_temp.raised(format('select public.membership_trial_checkout(%L, %L)', v_control, 'card')) = 'billing-trial-not-offered',
    'the control arm opens no trial checkout');
  perform pg_temp.assert_true(
    pg_temp.raised(format('select public.membership_trial_checkout(%L, %L)', v_new, 'pix')) = 'billing-trial-plan'
      and pg_temp.raised(format('select public.membership_trial_checkout(%L, %L)', v_new, 'card-annual')) = 'billing-trial-plan',
    'only the monthly card plan has a trial');
end;
$$;

-- 4. Never a member: any clock, grant or store subscription keeps the trial away.
do $$
declare
  v_ex uuid := '00000000-0000-4000-8000-000000216004';
  v_gifted uuid := '00000000-0000-4000-8000-000000216007';
  v_first timestamptz := public.membership_trial_first_charge(now());
begin
  insert into public.membership_trial_arms (user_id, variant, cohort) values
    (v_ex, 'trial', 'new'), (v_gifted, 'trial', 'new');
  perform pg_temp.as_service();
  update public.profiles set paid = false, paid_until = now() - interval '40 days' where id = v_ex;
  perform pg_temp.assert_true(
    pg_temp.raised(format('select public.membership_trial_checkout(%L, %L)', v_ex, 'card')) = 'billing-trial-not-new',
    'a former member opens no trial checkout');
  perform pg_temp.assert_true(
    public.start_membership_trial(v_ex, 'asaas', 'card', 'sub_trial_ex', v_first)->>'reason' = 'billing-trial-not-new',
    'a former member gets no trial at the provider either');

  insert into public.billing_webhook_events (provider, grant_key, event_id, event_type, user_id)
  values ('woovi', 'trial-test-gift', 'trial-test-gift', 'GIFT', v_gifted);
  perform pg_temp.assert_true(
    pg_temp.raised(format('select public.membership_trial_checkout(%L, %L)', v_gifted, 'card')) = 'billing-trial-not-new',
    'an account that ever got a grant is not new');
  delete from public.billing_webhook_events where grant_key = 'trial-test-gift';
  update public.profiles set native_store_platform = 'apple', native_subscription_expires_at = now() + interval '20 days'
  where id = v_gifted;
  perform pg_temp.assert_true(
    pg_temp.raised(format('select public.membership_trial_checkout(%L, %L)', v_gifted, 'card')) = 'billing-trial-not-new',
    'a store subscriber is not new');
  update public.profiles set native_store_platform = null, native_subscription_expires_at = null where id = v_gifted;
  perform pg_temp.assert_true(
    (public.membership_trial_checkout(v_gifted, 'card')->>'days')::integer = 7,
    'the same account with no clock and no grant gets the trial');
end;
$$;

-- 5. Start, idempotence, one trial per account and per payer.
do $$
declare
  v_new uuid := '00000000-0000-4000-8000-000000216001';
  v_payer uuid := '00000000-0000-4000-8000-000000216005';
  v_card uuid := '00000000-0000-4000-8000-000000216006';
  v_first timestamptz := public.membership_trial_first_charge(now());
  v_offer jsonb;
  v_answer jsonb;
  v_profile public.profiles%rowtype;
  v_doc text := repeat('a', 64);
  v_card_hash text := repeat('b', 64);
begin
  insert into public.membership_trial_arms (user_id, variant, cohort) values
    (v_payer, 'trial', 'new'), (v_card, 'trial', 'new');
  perform pg_temp.as_service();
  v_offer := public.membership_trial_checkout(v_new, 'card');
  perform pg_temp.assert_true(
    (v_offer->>'firstChargeAt')::timestamptz = v_first
      and (v_offer->>'accessUntil')::timestamptz = v_first + interval '3 days',
    'the checkout names the first charge and the end of access');

  perform pg_temp.assert_true(
    pg_temp.raised(format('select public.start_membership_trial(%L, %L, %L, %L, %L)',
      v_new, 'asaas', 'card', 'sub_trial_new', now() + interval '10 days')) = 'invalid trial'
      and pg_temp.raised(format('select public.start_membership_trial(%L, %L, %L, %L, %L)',
      v_new, 'asaas', 'card', 'sub_trial_new', now() - interval '1 minute')) = 'invalid trial',
    'a first charge far from 7 days is not this trial');

  v_answer := public.start_membership_trial(v_new, 'asaas', 'card', 'sub_trial_new', v_first, v_doc, v_card_hash,
    '{"asaas_customer_id": "cus_trial_new"}'::jsonb);
  select * into v_profile from public.profiles where id = v_new;
  perform pg_temp.assert_true(v_answer->>'status' = 'started'
      and (v_answer->>'accessUntil')::timestamptz = v_first + interval '3 days',
    'the trial starts');
  perform pg_temp.assert_true(
    v_profile.paid and v_profile.paid_until = v_first + interval '3 days' and v_profile.renews_at = v_first
      and v_profile.asaas_subscription_id = 'sub_trial_new' and v_profile.asaas_customer_id = 'cus_trial_new'
      and v_profile.asaas_canceled is not true and public.is_member(v_profile),
    'the account is a member until the first charge plus the grace');
  perform pg_temp.assert_true(
    not exists (select 1 from public.billing_webhook_events where user_id = v_new),
    'a trial writes no grant: it is not a payment');

  perform pg_temp.assert_true(
    public.start_membership_trial(v_new, 'asaas', 'card', 'sub_trial_new', v_first, v_doc, v_card_hash)->>'status' = 'already',
    'the same subscription again is the same trial');
  perform pg_temp.assert_true(
    public.start_membership_trial(v_new, 'asaas', 'card', 'sub_trial_new_2', v_first)->>'reason' = 'billing-trial-used',
    'one trial per account');
  perform pg_temp.assert_true(
    public.start_membership_trial(v_payer, 'asaas', 'card', 'sub_trial_new', v_first)->>'reason' = 'billing-trial-used',
    'another account cannot take over a trial subscription');
  perform pg_temp.assert_true(
    public.start_membership_trial(v_payer, 'asaas', 'card', 'sub_trial_payer', v_first, v_doc, null)->>'reason' = 'billing-trial-payer-used',
    'one trial per payer document');
  perform pg_temp.assert_true(
    public.start_membership_trial(v_card, 'asaas', 'card', 'sub_trial_card', v_first, repeat('c', 64), v_card_hash)->>'reason' = 'billing-trial-payer-used',
    'one trial per card');
  perform pg_temp.assert_true(
    not coalesce((select paid from public.profiles where id = v_payer), false) and not coalesce((select paid from public.profiles where id = v_card), false),
    'a refused trial grants nothing');

  -- 0266: the checkout records the refusal of a used payer, and the account is offered no trial since.
  perform pg_temp.as_user(v_payer);
  perform pg_temp.assert_true(
    (select eligible from public.membership_promo_status() where key = 'trial-7d'),
    'an account whose payer was not refused yet is still offered the trial');
  perform pg_temp.as_service();
  insert into public.billing_attempts (provider, attempt_key, user_id, status, provider_status, event_type, error) values
    ('asaas', 'trial:sub_trial_payer', v_payer, 'ignored', 'TRIAL', 'TRIAL_REFUSED', 'billing-trial-payer-used | asaas-subscription-delete-failed'),
    ('asaas', 'trial:sub_trial_card', v_card, 'ignored', 'TRIAL', 'TRIAL_REFUSED', 'billing-trial-check-failed');
  perform pg_temp.assert_true(
    pg_temp.raised(format('select public.membership_trial_checkout(%L, %L)', v_payer, 'card')) = 'billing-trial-payer-used',
    'an account refused for its payer opens no trial checkout');
  perform pg_temp.as_user(v_payer);
  perform pg_temp.assert_true(
    (select eligible = false from public.membership_promo_status() where key = 'trial-7d'),
    'an account refused for its payer is no longer offered the trial');
  perform pg_temp.as_user(v_card);
  perform pg_temp.assert_true(
    (select eligible from public.membership_promo_status() where key = 'trial-7d'),
    'a refusal that says nothing of the payer keeps the offer');
  perform pg_temp.as_service();

  perform pg_temp.assert_true(
    pg_temp.raised(format('select public.membership_trial_checkout(%L, %L)', v_new, 'card')) = 'billing-trial-used',
    'an account in its trial opens no second trial checkout');

  perform pg_temp.as_user(v_new);
  v_answer := public.membership_trial_status();
  perform pg_temp.assert_true(
    v_answer->>'provider' = 'asaas' and v_answer->>'plan' = 'card'
      and (v_answer->>'firstChargeAt')::timestamptz = v_first and (v_answer->>'amountBrl')::numeric = 10
      and v_answer->'canceledAt' = 'null'::jsonb and v_answer->'convertedAt' = 'null'::jsonb,
    'the account reads its own trial');
  perform pg_temp.assert_true(
    (select eligible = false from public.membership_promo_status() where key = 'trial-7d'),
    'an account in its trial is no longer offered one');
  perform pg_temp.as_user(v_payer);
  perform pg_temp.assert_true(public.membership_trial_status() is null, 'another account reads no trial');
end;
$$;

-- 6. The warning list, the cancel and the conversion.
do $$
declare
  v_new uuid := '00000000-0000-4000-8000-000000216001';
  v_converts uuid := '00000000-0000-4000-8000-000000216008';
  v_first timestamptz := public.membership_trial_first_charge(now());
  v_answer jsonb;
  v_profile public.profiles%rowtype;
begin
  insert into public.membership_trial_arms (user_id, variant, cohort) values (v_converts, 'trial', 'new');
  perform pg_temp.as_service();
  perform pg_temp.assert_true(
    public.start_membership_trial(v_converts, 'asaas', 'card', 'sub_trial_converts', v_first)->>'status' = 'started',
    'a second account starts its own trial');

  perform pg_temp.assert_true(
    (select count(*) from public.membership_trial_reminders_due(v_first - interval '1 day')
      where user_id in (v_new, v_converts)) = 2
    and not exists (select 1 from public.membership_trial_reminders_due(v_first - interval '3 days')
      where user_id in (v_new, v_converts))
    and not exists (select 1 from public.membership_trial_reminders_due(v_first + interval '1 minute')
      where user_id in (v_new, v_converts)),
    'a trial is warned in the 2 days before its first charge');

  insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, subscription_id, plan, status, amount, currency, tier)
  values ('asaas', 'payment:pay_trial_pending', v_converts, 'pay_trial_pending', 'sub_trial_converts', 'card', 'started', 10, 'BRL', 'member');
  perform pg_temp.assert_true(
    (select converted_at is null from public.membership_trials where subscription_id = 'sub_trial_converts'),
    'a pending charge is no conversion');
  insert into public.billing_attempts (provider, attempt_key, user_id, checkout_id, payment_id, subscription_id, plan, status, amount, currency, tier)
  values ('asaas', 'checkout:chk_trial_converts', v_converts, 'chk_trial_converts', 'pay_trial_pending', 'sub_trial_converts', 'card', 'approved', 10, 'BRL', 'member');
  perform pg_temp.assert_true(
    (select converted_at is null from public.membership_trials where subscription_id = 'sub_trial_converts'),
    'a checkout row approved by a checkout event is no conversion');
  update public.billing_attempts set status = 'approved' where attempt_key = 'payment:pay_trial_pending';
  perform pg_temp.assert_true(
    (select converted_at is not null from public.membership_trials where subscription_id = 'sub_trial_converts'),
    'the first paid charge converts the trial');
  perform pg_temp.assert_true(
    not exists (select 1 from public.membership_trial_reminders_due(v_first - interval '1 day') where user_id = v_converts),
    'a converted trial is not warned');
  perform pg_temp.assert_true(public.cancel_membership_trial(v_converts)->>'status' = 'converted',
    'a converted trial is no longer a trial to cancel');

  update public.profiles set paid_until = now() + interval '200 days' where id = v_converts;
  v_answer := public.cancel_membership_trial(v_new);
  select * into v_profile from public.profiles where id = v_new;
  perform pg_temp.assert_true(
    v_answer->>'status' = 'canceled' and (v_answer->>'accessUntil')::timestamptz = v_first,
    'a cancelled trial keeps the 7 days');
  perform pg_temp.assert_true(
    v_profile.paid_until = v_first and v_profile.renews_at is null and v_profile.asaas_subscription_id is null
      and public.is_member(v_profile),
    'the cancel ends access at the first charge date and forgets the removed subscription');
  perform pg_temp.assert_true(
    (select (canceled_at is not null) and access_until = v_first from public.membership_trials where user_id = v_new),
    'the trial row says cancelled');
  perform pg_temp.assert_true(
    public.cancel_membership_trial(v_new) = jsonb_build_object('status', 'canceled', 'accessUntil', v_first),
    'cancelling twice changes nothing');
  perform pg_temp.assert_true(
    not exists (select 1 from public.membership_trial_reminders_due(v_first - interval '1 day') where user_id = v_new),
    'a cancelled trial is not warned');
  perform pg_temp.assert_true(
    public.cancel_membership_trial('00000000-0000-4000-8000-000000216002')->>'status' = 'none',
    'an account without a trial has nothing to cancel');

  perform pg_temp.as_user(v_new);
  perform pg_temp.assert_true(
    (public.membership_trial_status()->>'canceledAt') is not null,
    'the account reads its cancelled trial');
end;
$$;

-- 7. The report, by cohort and arm.
do $$
declare
  v_row record;
begin
  perform pg_temp.as_service();
  delete from public.membership_trial_arms where user_id::text not like '00000000-0000-4000-8000-000000216%';
  update public.membership_trial_arms set assigned_at = now() - interval '60 days'
  where user_id = '00000000-0000-4000-8000-000000216008';
  insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, subscription_id, plan, status, amount, currency, tier, created_at)
  values
    ('asaas', 'payment:pay_trial_first', '00000000-0000-4000-8000-000000216008', 'pay_trial_first', 'sub_trial_converts',
      'card', 'approved', 10, 'BRL', 'member', now() - interval '53 days'),
    ('asaas', 'payment:pay_trial_second', '00000000-0000-4000-8000-000000216008', 'pay_trial_second', 'sub_trial_converts',
      'card', 'approved', 10, 'BRL', 'member', now() - interval '23 days');
  delete from public.billing_attempts where attempt_key in ('payment:pay_trial_pending', 'checkout:chk_trial_converts');

  select * into v_row from public.membership_trial_report() where cohort = 'new' and variant = 'trial';
  perform pg_temp.assert_true(
    v_row.accounts = 6 and v_row.trials_started = 2 and v_row.trials_canceled = 1 and v_row.trials_converted = 1
      and v_row.d8_due = 1 and v_row.paid_d8 = 1 and v_row.d30_due = 1 and v_row.paid_d30 = 1
      and v_row.m2_due = 1 and v_row.retained_m2 = 1,
    'the report counts the trial arm');
  select * into v_row from public.membership_trial_report() where cohort = 'new' and variant = 'control';
  perform pg_temp.assert_true(v_row.accounts = 1 and v_row.trials_started = 0 and v_row.d8_due = 0,
    'the report counts the control arm');
  perform pg_temp.assert_true(
    (select accounts = 1 from public.membership_trial_report() where cohort = 'existing' and variant = 'trial'),
    'the announcement audience is its own cohort');
end;
$$;

-- 8. Who may call what.
do $$
begin
  perform pg_temp.as_user('00000000-0000-4000-8000-000000216001');
  perform pg_temp.assert_true(
    pg_temp.raised($q$select public.membership_trial_checkout('00000000-0000-4000-8000-000000216001', 'card')$q$) = 'service-role-only'
      and pg_temp.raised($q$select public.start_membership_trial('00000000-0000-4000-8000-000000216001', 'asaas', 'card', 'x', now() + interval '7 days')$q$) = 'service-role-only'
      and pg_temp.raised($q$select public.cancel_membership_trial('00000000-0000-4000-8000-000000216001')$q$) = 'service-role-only'
      and pg_temp.raised($q$select public.membership_trial_report()$q$) = 'service-role-only'
      and not exists (select 1 from public.membership_trial_reminders_due(now() + interval '6 days')),
    'the service-role functions refuse a player session');
  perform pg_temp.assert_true(
    has_function_privilege('authenticated', 'public.claim_membership_trial_arm(text, text)', 'execute')
      and has_function_privilege('authenticated', 'public.membership_trial_status()', 'execute')
      and not has_function_privilege('anon', 'public.claim_membership_trial_arm(text, text)', 'execute')
      and not has_function_privilege('anon', 'public.membership_trial_status()', 'execute')
      and not has_function_privilege('authenticated', 'public.start_membership_trial(uuid, text, text, text, timestamptz, text, text, jsonb)', 'execute')
      and not has_function_privilege('authenticated', 'public.cancel_membership_trial(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'public.membership_trial_checkout(uuid, text)', 'execute')
      and not has_function_privilege('authenticated', 'public.membership_trial_report()', 'execute')
      and not has_function_privilege('authenticated', 'public.membership_trial_reminders_due(timestamp with time zone)', 'execute'),
    'only the arm claim and the own status are open to a player');
  perform pg_temp.assert_true(
    not has_table_privilege('authenticated', 'public.membership_trials', 'select, insert, update, delete')
      and not has_table_privilege('anon', 'public.membership_trials', 'select, insert, update, delete')
      and not has_table_privilege('authenticated', 'public.membership_trial_arms', 'select, insert, update, delete')
      and not has_table_privilege('anon', 'public.membership_trial_arms', 'select, insert, update, delete')
      and (select relrowsecurity from pg_class where oid = 'public.membership_trials'::regclass)
      and (select relrowsecurity from pg_class where oid = 'public.membership_trial_arms'::regclass),
    'the trial tables are closed to the browser roles');
end;
$$;

-- 9. Trial days are not paid days: they give no credit on the upgrade to Patrono, while the trial
--    runs, after it is cancelled and after it converts. Only time paid for counts.
insert into auth.users (id, email, created_at) values
  ('00000000-0000-4000-8000-000000216009', 'trial-credit-running@example.invalid', now()),
  ('00000000-0000-4000-8000-000000216010', 'trial-credit-day5@example.invalid', now()),
  ('00000000-0000-4000-8000-000000216011', 'trial-credit-converted@example.invalid', now()),
  ('00000000-0000-4000-8000-000000216012', 'trial-credit-plain@example.invalid', now());
insert into public.profiles (id)
select id from auth.users where id::text like '00000000-0000-4000-8000-0000002160__'
on conflict (id) do nothing;

do $$
declare
  v_canceled uuid := '00000000-0000-4000-8000-000000216001';
  v_running uuid := '00000000-0000-4000-8000-000000216009';
  v_day5 uuid := '00000000-0000-4000-8000-000000216010';
  v_converted uuid := '00000000-0000-4000-8000-000000216011';
  v_plain uuid := '00000000-0000-4000-8000-000000216012';
  v_first timestamptz := public.membership_trial_first_charge(now());
  v_definition text := pg_get_functiondef('public.membership_upgrade_credit(public.profiles, text)'::regprocedure);
  -- Whether the one-off Patrono PIX still takes the pro-rata credit: it does until the migration
  -- that ends it is on this database. `patron-upgrade-pix` is credited either way.
  v_one_off_credited boolean;
  v_profile public.profiles%rowtype;
  v_twin public.profiles%rowtype;
  v_credit record;
  v_quote jsonb;
  v_claim jsonb;
  v_plan text;
begin
  perform pg_temp.assert_true(position('membership_trial_free_until' in v_definition) > 0,
    'membership_upgrade_credit carries the trial rule (a later migration redefined it without the rule)');
  v_one_off_credited := position($m$p_plan is distinct from 'patron-upgrade-pix'$m$ in v_definition) = 0;
  perform pg_temp.as_service();

  -- Running: the whole clock is the trial's (7 days and the 3 of grace).
  perform pg_temp.assert_true(
    public.start_membership_trial(v_running, 'asaas', 'card', 'sub_trial_credit_running', v_first)->>'status' = 'started',
    'the credit test starts a trial');
  select * into v_profile from public.profiles where id = v_running;
  perform pg_temp.assert_true(
    v_profile.paid_until = v_first + interval '3 days' and public.membership_upgrade_from(v_profile) = 'card'
      and public.membership_trial_free_until(v_running) = v_first + interval '3 days',
    'a running trial is a card member whose clock is all free');
  foreach v_plan in array array['patron-pix', 'patron-upgrade-pix'] loop
    select * into v_credit from public.membership_upgrade_credit(v_profile, v_plan);
    perform pg_temp.assert_true(
      v_credit.credit_days = 0 and v_credit.credit_brl = 0
        and v_credit.charged_brl = (select amount from public.membership_plan_catalog() where plan = v_plan),
      'a running trial gets no upgrade credit');
  end loop;
  v_claim := public.claim_woovi_checkout_attempt(
    'attempt:' || v_running::text || ':credit', v_running, 'trial-credit-running@example.invalid',
    v_running::text || ':credit', 'patron-pix', 1);
  perform pg_temp.assert_true(
    v_claim->>'claimed' = 'true' and (v_claim->>'amount')::numeric = 36
      and (v_claim->>'creditBrl')::numeric = 0 and (v_claim->>'creditDays')::integer = 0
      and v_claim->'upgradeFrom' = 'null'::jsonb,
    'a running trial is charged the whole Patrono PIX');
  perform pg_temp.as_user(v_running);
  v_quote := public.membership_upgrade_quote();
  perform pg_temp.assert_true(
    v_quote->>'from' = 'card' and (v_quote->>'creditDays')::integer = 0 and (v_quote->>'creditBrl')::numeric = 0
      and jsonb_array_length(v_quote->'plans') > 0
      and not exists (select 1 from jsonb_array_elements(v_quote->'plans') plan
        where plan->'chargedBrl' is distinct from plan->'amountBrl'),
    'a running trial is quoted no discount');

  -- Cancelled at once (section 6): the 7 days promised stay on the clock, and they are free.
  perform pg_temp.as_service();
  select * into v_profile from public.profiles where id = v_canceled;
  perform pg_temp.assert_true(
    v_profile.paid_until = v_first and v_profile.paid_until > now() + interval '6 days'
      and public.is_member(v_profile) and public.membership_upgrade_from(v_profile) = 'pix'
      and public.membership_trial_free_until(v_canceled) = v_first,
    'a cancelled trial keeps a member clock that is all free');
  foreach v_plan in array array['patron-pix', 'patron-upgrade-pix'] loop
    select * into v_credit from public.membership_upgrade_credit(v_profile, v_plan);
    perform pg_temp.assert_true(
      v_credit.credit_days = 0 and v_credit.credit_brl = 0
        and v_credit.charged_brl = (select amount from public.membership_plan_catalog() where plan = v_plan),
      'a cancelled trial gets no upgrade credit');
  end loop;
  v_claim := public.claim_woovi_checkout_attempt(
    'attempt:' || v_canceled::text || ':credit', v_canceled, 'trial-new@example.invalid',
    v_canceled::text || ':credit', 'patron-pix', 1);
  perform pg_temp.assert_true(
    v_claim->>'claimed' = 'true' and (v_claim->>'amount')::numeric = 36
      and (v_claim->>'creditBrl')::numeric = 0 and (v_claim->>'creditDays')::integer = 0
      and v_claim->'upgradeFrom' = 'null'::jsonb,
    'a cancelled trial is charged the whole Patrono PIX');
  perform pg_temp.as_user(v_canceled);
  v_quote := public.membership_upgrade_quote();
  perform pg_temp.assert_true(
    v_quote->>'from' = 'pix' and (v_quote->>'creditDays')::integer = 0 and (v_quote->>'creditBrl')::numeric = 0
      and (select (plan->>'chargedBrl')::numeric = 36 and (plan->>'amountBrl')::numeric = 36
        from jsonb_array_elements(v_quote->'plans') plan where plan->>'key' = 'patron-pix'),
    'a cancelled trial is quoted the whole Patrono PIX');

  -- Cancelled on the 5th day: 2 days are left, still free.
  perform pg_temp.as_service();
  perform pg_temp.assert_true(
    public.start_membership_trial(v_day5, 'asaas', 'card', 'sub_trial_credit_day5', v_first)->>'status' = 'started',
    'the credit test starts a second trial');
  update public.membership_trials set started_at = now() - interval '5 days',
    first_charge_at = now() + interval '2 days', access_until = now() + interval '5 days'
  where user_id = v_day5;
  update public.profiles set paid_until = now() + interval '5 days', renews_at = now() + interval '2 days'
  where id = v_day5;
  perform pg_temp.assert_true(
    public.cancel_membership_trial(v_day5)->>'status' = 'canceled',
    'the trial is cancelled on its 5th day');
  select * into v_profile from public.profiles where id = v_day5;
  perform pg_temp.assert_true(
    v_profile.paid_until = now() + interval '2 days' and public.membership_trial_free_until(v_day5) = v_profile.paid_until,
    'a trial cancelled on its 5th day keeps 2 days');
  foreach v_plan in array array['patron-pix', 'patron-upgrade-pix'] loop
    select * into v_credit from public.membership_upgrade_credit(v_profile, v_plan);
    perform pg_temp.assert_true(
      v_credit.credit_days = 0 and v_credit.credit_brl = 0
        and v_credit.charged_brl = (select amount from public.membership_plan_catalog() where plan = v_plan),
      'the days left of a cancelled trial give no upgrade credit');
  end loop;

  -- The same account then pays for 30 days: those count, the 2 free days before them do not.
  perform public.grant_billing_entitlement(
    'woovi', 'charge:trial-credit-pix', null, 'OPENPIX:CHARGE_COMPLETED', v_day5,
    30 * 24 * 3600, null, '{}'::jsonb, 'member', false);
  select * into v_profile from public.profiles where id = v_day5;
  perform pg_temp.assert_true(
    v_profile.paid_until = now() + interval '2 days' + interval '30 days',
    'a payment after a cancelled trial adds its days after the free ones');
  select * into v_credit from public.membership_upgrade_credit(v_profile, 'patron-upgrade-pix');
  perform pg_temp.assert_true(
    v_credit.credit_days = 30 and v_credit.credit_brl = 10.00 and v_credit.charged_brl = 20.00,
    'days paid after a cancelled trial are credited, the free days before them are not');
  select * into v_credit from public.membership_upgrade_credit(v_profile, 'patron-pix');
  perform pg_temp.assert_true(
    case when v_one_off_credited
      then v_credit.credit_days = 30 and v_credit.credit_brl = 12.00 and v_credit.charged_brl = 24.00
      else v_credit.credit_days = 0 and v_credit.credit_brl = 0 and v_credit.charged_brl = 36 end,
    'the one-off Patrono PIX follows its own credit rule on the paid days alone');

  -- Converted: the first charge is paid at the end of the free stretch and adds its 33 days there.
  perform pg_temp.assert_true(
    public.start_membership_trial(v_converted, 'asaas', 'card', 'sub_trial_credit_converted', v_first)->>'status' = 'started',
    'the credit test starts a third trial');
  insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, subscription_id, plan, status, amount, currency, tier)
  values ('asaas', 'payment:pay_trial_credit', v_converted, 'pay_trial_credit', 'sub_trial_credit_converted', 'card', 'approved', 10, 'BRL', 'member');
  perform public.grant_billing_entitlement(
    'asaas', 'payment:pay_trial_credit', 'pay_trial_credit', 'PAYMENT_CONFIRMED', v_converted,
    33 * 24 * 3600, null, '{}'::jsonb, 'member', false);
  select * into v_profile from public.profiles where id = v_converted;
  perform pg_temp.assert_true(
    (select converted_at is not null from public.membership_trials where user_id = v_converted)
      and v_profile.paid_until = v_first + interval '3 days' + interval '33 days'
      and public.membership_trial_free_until(v_converted) = v_first + interval '3 days',
    'the first charge converts the trial and adds its days after the free ones');
  select * into v_credit from public.membership_upgrade_credit(v_profile, 'patron-upgrade-pix');
  perform pg_temp.assert_true(
    v_credit.credit_days = 33 and v_credit.credit_brl = 11.00 and v_credit.charged_brl = 19.00,
    'a converted trial is credited the 33 days it paid for');

  -- 20 paid days behind 2 free ones: the credit is the 20, never the 22 of the clock.
  update public.membership_trials set access_until = now() + interval '2 days' where user_id = v_converted;
  update public.profiles set paid_until = now() + interval '22 days' where id = v_converted;
  select * into v_profile from public.profiles where id = v_converted;
  select * into v_credit from public.membership_upgrade_credit(v_profile, 'patron-upgrade-pix');
  perform pg_temp.assert_true(
    v_credit.credit_days = 20 and v_credit.credit_brl = 6.66 and v_credit.charged_brl = 23.34,
    'a converted trial is credited only the days it paid for');
  select * into v_credit from public.membership_upgrade_credit(v_profile, 'patron-pix');
  perform pg_temp.assert_true(
    case when v_one_off_credited
      then v_credit.credit_days = 20 and v_credit.credit_brl = 8.00 and v_credit.charged_brl = 28.00
      else v_credit.credit_days = 0 and v_credit.credit_brl = 0 and v_credit.charged_brl = 36 end,
    'a converted trial pays the one-off Patrono PIX by its paid days alone');

  -- With the free stretch behind, a converted account is credited like any member with its clock.
  update public.membership_trials set access_until = now() - interval '1 day' where user_id = v_converted;
  update public.profiles set paid_until = now() + interval '20 days' where id = v_converted;
  update public.profiles set paid = true, paid_until = now() + interval '20 days',
    asaas_subscription_id = 'sub_trial_credit_plain', asaas_canceled = false
  where id = v_plain;
  select * into v_profile from public.profiles where id = v_converted;
  select * into v_twin from public.profiles where id = v_plain;
  perform pg_temp.assert_true(
    public.membership_trial_free_until(v_plain) is null
      and not exists (
        select 1 from unnest(array['patron-pix', 'patron-upgrade-pix', 'patron-pix-lifetime-member', 'pix']) plan
        where (select row(credit.*) from public.membership_upgrade_credit(v_profile, plan) credit)
          is distinct from (select row(credit.*) from public.membership_upgrade_credit(v_twin, plan) credit)),
    'past its free days a converted trial is credited like a member without a trial');
  select * into v_credit from public.membership_upgrade_credit(v_twin, 'patron-upgrade-pix');
  perform pg_temp.assert_true(
    v_credit.credit_days = 20 and v_credit.credit_brl = 6.66 and v_credit.charged_brl = 23.34,
    'an account without a trial keeps its credit');

  perform pg_temp.assert_true(
    not has_function_privilege('authenticated', 'public.membership_trial_free_until(uuid)', 'execute')
      and not has_function_privilege('anon', 'public.membership_trial_free_until(uuid)', 'execute')
      and not has_function_privilege('authenticated', 'public.membership_upgrade_credit(public.profiles, text)', 'execute')
      and has_function_privilege('service_role', 'public.membership_upgrade_credit(public.profiles, text)', 'execute'),
    'the credit and the free stretch are closed to the browser roles');
end;
$$;

rollback;
