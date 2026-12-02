\set ON_ERROR_STOP on
-- The Black 26 frame (0179). An account that subscribes or renews a paid plan while the Black Friday
-- window (the black-2026-* promo rows of 0178) is open gets the black_2026 medal, once. Every rail:
-- the Asaas, AbacatePay and Woovi grants, a gift (for the payer and the recipient), Stripe's paid
-- invoices and checkouts, the App Store and Google Play profile writes, and a Black Friday offer paid
-- after the window. Only a confirmed payment, timed against starts_at and ends_at: nothing outside the
-- window, nothing a client can mint, never a declined renewal. Runs as postgres inside one
-- rolled-back transaction.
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

create function pg_temp.frames(p_user uuid)
returns integer
language sql
as $$
  select count(*)::integer from public.multiplayer_medal_awards
  where user_id = p_user and medal_key = 'black_2026' and season_key = 'black-2026';
$$;

create function pg_temp.bf_window(p_starts timestamptz, p_ends timestamptz)
returns void
language sql
as $$
  update public.membership_promos set starts_at = p_starts, ends_at = p_ends where key like 'black-2026-%';
$$;

-- A moment in Brasília, p_days from the day d.
create function pg_temp.brt(p_day date, p_days integer, p_time time)
returns timestamptz
language sql
as $$
  select ((p_day + p_days) + p_time) at time zone 'America/Sao_Paulo';
$$;

-- A Woovi Pix grant, as processWooviPayment makes it.
create function pg_temp.woovi(p_user uuid, p_key text)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'woovi', p_key, p_key, 'OPENPIX:CHARGE_COMPLETED', p_user, 33 * 86400, now() + interval '33 days',
    '{}'::jsonb, 'member', false
  );
$$;

-- A paid gift, as processWooviPayment makes it: woovi-checkout's claim names the payer and the
-- recipient (beneficiary) and the charge; the audit row of the payment repeats them, unless its
-- write failed (recordBillingAttempt only warns); the grant goes to the recipient.
create function pg_temp.gift(p_payer uuid, p_recipient uuid, p_charge text, p_audit boolean default true)
returns boolean
language plpgsql
as $$
begin
  insert into public.billing_attempts (provider, attempt_key, user_id, checkout_id, payment_id, plan, status,
    provider_status, amount, currency, tier, beneficiary_user_id)
  values ('woovi', 'attempt:corr-' || p_charge, p_payer, 'corr-' || p_charge, p_charge, 'gift-pix', 'started',
    'ACTIVE', 12, 'BRL', 'member', p_recipient);
  if p_audit then
    insert into public.billing_attempts (provider, attempt_key, user_id, checkout_id, payment_id, event_id, event_type,
      plan, status, provider_status, amount, currency, tier, beneficiary_user_id)
    values ('woovi', 'payment:' || p_charge, p_payer, 'corr-' || p_charge, p_charge, p_charge, 'OPENPIX:CHARGE_COMPLETED',
      'gift-pix', 'approved', 'COMPLETED', 12, 'BRL', 'member', p_recipient);
  end if;
  return public.grant_billing_entitlement(
    'woovi', 'charge:' || p_charge, p_charge, 'OPENPIX:CHARGE_COMPLETED', p_recipient, 33 * 86400,
    now() + interval '33 days', '{}'::jsonb, 'member', false
  );
end;
$$;

-- A Stripe event as stripe-webhook applies it to the profile (checkout and subscription events),
-- created p_created_offset seconds from now (Stripe's event.created). A Patrono subscription carries
-- its own clock: the period end plus three days of grace.
create function pg_temp.stripe(p_user uuid, p_event text, p_type text, p_created_offset integer, p_paid boolean, p_renews timestamptz, p_tier text default 'member')
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'stripe', p_event, p_event, p_type, p_user, 0, p_renews,
    jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint + p_created_offset,
      '_membership_paid', p_paid, 'stripe_customer_id', 'cus_' || p_event)
      || case when p_tier = 'patron' and p_paid then jsonb_build_object('_membership_patron_until', p_renews + interval '3 days') else '{}'::jsonb end,
    p_tier, false
  );
$$;

-- stripe-webhook's audit row of a Stripe event (recordBillingAttempt upserts it by provider and key):
-- checkout:<session> and subscription:<id> carry the account, invoice:<id> only the subscription and
-- the customer. Status and provider status as stripeAttemptStatus and the event's object give them;
-- created_at is the event's creation time.
create function pg_temp.stripe_row(p_key text, p_user uuid, p_type text, p_status text, p_provider_status text,
  p_amount numeric, p_created_offset integer, p_subscription text, p_customer text)
returns void
language sql
as $$
  insert into public.billing_attempts (provider, attempt_key, user_id, customer_id, subscription_id, status,
    provider_status, event_id, event_type, amount, currency, plan, created_at, updated_at)
  values ('stripe', p_key, p_user, p_customer, p_subscription, p_status, p_provider_status,
    'evt_' || p_key || ':' || p_type, p_type, p_amount, 'USD', 'card',
    now() + make_interval(secs => p_created_offset), now() + make_interval(secs => p_created_offset))
  on conflict (provider, attempt_key) do update set
    user_id = coalesce(excluded.user_id, billing_attempts.user_id),
    status = excluded.status,
    provider_status = excluded.provider_status,
    event_id = excluded.event_id,
    event_type = excluded.event_type,
    amount = excluded.amount,
    created_at = excluded.created_at,
    updated_at = excluded.updated_at;
$$;

-- An Asaas payment the reconcile job (asaas-admin-reconcile) recovers: dated by its provider.
create function pg_temp.asaas_recovered(p_user uuid, p_payment text, p_paid_at timestamptz)
returns boolean
language sql
as $$
  select public.grant_asaas_payment(
    p_user, p_payment, null, null, 'evt_' || p_payment, 'ADMIN_RECONCILE',
    p_paid_at, 33 * 86400, p_paid_at + interval '33 days', '{}'::jsonb, true
  );
$$;

insert into auth.users (id, email)
select ('00000000-0000-4000-8000-0000001790' || lpad(n::text, 2, '0'))::uuid, 'black26-' || n || '@example.invalid'
from generate_series(1, 70) n;

-- auth.users creates each profile; start every account free.
update public.profiles set paid = false, paid_until = null, patron_until = null, renews_at = null
where id::text like '00000000-0000-4000-8000-0000001790%';

-- The window is open: it started an hour ago and ends tomorrow.
select pg_temp.bf_window(now() - interval '1 hour', now() + interval '1 day');

-- 1. Woovi (Pix): the paid grant earns the frame once. A resent event and a renewal keep one row,
-- and the payment itself is unchanged.
do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000179001';
  v_until timestamptz;
begin
  perform pg_temp.assert_true(public.black_2026_frame_window_open(), 'the window is open');
  perform pg_temp.assert_true(pg_temp.woovi(v_user, 'charge:black26-1'), 'the Pix payment grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_user) = 1, 'a Pix payment in the window earns the Black 26 frame');
  v_until := (select paid_until from public.profiles where id = v_user);
  perform pg_temp.assert_true(abs(extract(epoch from v_until - now()) - 33 * 86400) < 5, 'the Pix payment still buys its 33 days');
  perform pg_temp.assert_true(not pg_temp.woovi(v_user, 'charge:black26-1'), 'the resent event grants nothing');
  perform pg_temp.assert_true(pg_temp.woovi(v_user, 'charge:black26-1b'), 'the renewal grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_user) = 1, 'a renewal keeps one frame');
  perform pg_temp.assert_true(
    (select final_rank is null and awarded_at = now() from public.multiplayer_medal_awards
     where user_id = v_user and medal_key = 'black_2026'),
    'the frame is a medal without a rank, dated by the payment');
end;
$$;

-- 2. Asaas (card): the first payment, a renewal and a recovered payment earn it; the checkout alias
-- of a payment is not a payment.
do $$
declare
  v_card uuid := '00000000-0000-4000-8000-000000179002';
  v_recovered uuid := '00000000-0000-4000-8000-000000179003';
  v_alias uuid := '00000000-0000-4000-8000-000000179004';
begin
  perform pg_temp.assert_true(public.grant_asaas_payment(
    v_card, 'pay_black26_1', 'chk_black26_1', 'pay_black26_1', 'evt_black26_1', 'PAYMENT_CONFIRMED',
    now(), 33 * 86400, now() + interval '33 days', '{}'::jsonb
  ), 'the card payment grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_card) = 1, 'a card payment in the window earns the frame');
  perform pg_temp.assert_true(
    (select count(*) = 2 from public.billing_webhook_events where user_id = v_card),
    'the payment and its checkout alias are both recorded');
  perform pg_temp.assert_true(public.grant_asaas_payment(
    v_card, 'pay_black26_2', 'chk_black26_1', 'pay_black26_1', 'evt_black26_2', 'PAYMENT_CONFIRMED',
    now(), 33 * 86400, now() + interval '66 days', '{}'::jsonb
  ), 'the card renewal grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_card) = 1, 'the card renewal keeps one frame');

  -- Paid half an hour ago, inside the window that opened an hour ago (section 6b covers the dates).
  perform pg_temp.assert_true(pg_temp.asaas_recovered(v_recovered, 'pay_black26_recovered', now() - interval '30 minutes'),
    'the reconcile job recovers a missed payment');
  perform pg_temp.assert_true(pg_temp.frames(v_recovered) = 1, 'a payment recovered in the window earns the frame');

  insert into public.billing_webhook_events (provider, grant_key, event_id, event_type, user_id)
  values ('asaas', 'checkout:chk_black26_alias', 'pay_elsewhere', 'CHECKOUT_PAYMENT_ALIAS', v_alias);
  perform pg_temp.assert_true(pg_temp.frames(v_alias) = 0, 'a checkout alias alone earns nothing');
end;
$$;

-- 3. AbacatePay, and a gift: a gift is a purchase for both accounts. The recipient's membership
-- starts, and the payer bought it in the window: both get the frame (lead's decision with Pedro's
-- authorization of 04/11).
do $$
declare
  v_abacate uuid := '00000000-0000-4000-8000-000000179005';
  v_recipient uuid := '00000000-0000-4000-8000-000000179006';
  v_payer uuid := '00000000-0000-4000-8000-000000179053';
  v_recipient_2 uuid := '00000000-0000-4000-8000-000000179054';
  v_payer_2 uuid := '00000000-0000-4000-8000-000000179055';
begin
  perform pg_temp.assert_true(public.grant_billing_entitlement(
    'abacatepay', 'abacate:black26', 'evt_abacate_black26', 'subscription.completed', v_abacate,
    33 * 86400, now() + interval '33 days', '{}'::jsonb, 'member', false
  ), 'the AbacatePay payment grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_abacate) = 1, 'an AbacatePay payment in the window earns the frame');

  perform pg_temp.assert_true(pg_temp.gift(v_payer, v_recipient, 'charge_gift_black26'), 'a gift grants the recipient');
  perform pg_temp.assert_true((select paid is true from public.profiles where id = v_recipient)
    and (select paid is not true from public.profiles where id = v_payer), 'the gift is the recipient''s membership');
  perform pg_temp.assert_true(pg_temp.frames(v_recipient) = 1, 'the gift recipient gets the frame');
  perform pg_temp.assert_true(pg_temp.frames(v_payer) = 1, 'the account that paid for the gift gets the frame');
  perform pg_temp.assert_true(not public.grant_billing_entitlement(
    'woovi', 'charge:charge_gift_black26', 'charge_gift_black26', 'OPENPIX:CHARGE_COMPLETED', v_recipient,
    33 * 86400, now() + interval '33 days', '{}'::jsonb, 'member', false
  ) and pg_temp.frames(v_recipient) + pg_temp.frames(v_payer) = 2, 'a resent gift keeps one frame each');

  -- The audit row of the payment failed to write: the claim still names the payer.
  perform pg_temp.assert_true(pg_temp.gift(v_payer_2, v_recipient_2, 'charge_gift_black26_claim', false), 'a second gift grants its recipient');
  perform pg_temp.assert_true(pg_temp.frames(v_recipient_2) = 1 and pg_temp.frames(v_payer_2) = 1,
    'the payer of a gift is found through its claim alone');
end;
$$;

-- 4. Stripe: only a confirmed payment earns the frame. stripe-webhook records every event on
-- billing_attempts (pg_temp.stripe_row) and applies the checkout and subscription events to the
-- profile (pg_temp.stripe). A checkout Stripe reports paid and a paid invoice (the first payment, a
-- renewal, an upgrade) count, at the event's creation time (seconds from now here). A moved period, a
-- declined renewal, a checkout whose payment is pending, an upgrade alone, an invoice of zero and a
-- cancellation do not.
do $$
declare
  v_new uuid := '00000000-0000-4000-8000-000000179007';
  v_renew uuid := '00000000-0000-4000-8000-000000179008';
  v_cancel uuid := '00000000-0000-4000-8000-000000179009';
  v_upgrade uuid := '00000000-0000-4000-8000-000000179041';
  v_zero uuid := '00000000-0000-4000-8000-000000179042';
  v_async uuid := '00000000-0000-4000-8000-000000179056';
  v_portal uuid := '00000000-0000-4000-8000-000000179057';
  v_member uuid;
  v_key text;
begin
  -- Four card members subscribed two hours ago, before the window opened.
  foreach v_member in array array[v_renew, v_cancel, v_upgrade, v_zero] loop
    v_key := 'black26_' || right(v_member::text, 2);
    perform pg_temp.stripe_row('checkout:cs_' || v_key, v_member, 'checkout.session.completed', 'approved', 'paid', 10, -7200,
      'sub_' || v_key, 'cus_' || v_key);
    perform pg_temp.assert_true(pg_temp.stripe(v_member, 'evt_' || v_key || '_checkout', 'checkout.session.completed', -7200, true,
      now() + interval '20 days'), 'an earlier subscription applies');
  end loop;
  perform pg_temp.assert_true(pg_temp.frames(v_renew) + pg_temp.frames(v_cancel) + pg_temp.frames(v_upgrade)
    + pg_temp.frames(v_zero) = 0, 'a subscription paid before the window has no frame');

  -- The renewal with a declined card. Stripe moves the period about an hour before it charges: the
  -- rollover still says active and moves the paid period...
  perform pg_temp.stripe_row('subscription:sub_black26_08', v_renew, 'customer.subscription.updated', 'approved', 'active', null, -3000,
    'sub_black26_08', 'cus_black26_08');
  perform pg_temp.assert_true(pg_temp.stripe(v_renew, 'evt_black26_rollover', 'customer.subscription.updated', -3000, true,
    now() + interval '50 days'), 'the rollover applies');
  perform pg_temp.assert_true((select paid is true and renews_at = now() + interval '50 days' from public.profiles where id = v_renew),
    'the rollover moves the paid period');
  perform pg_temp.assert_true(pg_temp.frames(v_renew) = 0, 'a period Stripe moves before it charges is no payment');
  -- ... the card is declined: the invoice fails and the subscription goes past due.
  perform pg_temp.stripe_row('invoice:in_black26_08', null, 'invoice.payment_failed', 'rejected', 'open', 10, -2400,
    'sub_black26_08', 'cus_black26_08');
  perform pg_temp.stripe_row('subscription:sub_black26_08', v_renew, 'customer.subscription.updated', 'rejected', 'past_due', null, -2390,
    'sub_black26_08', 'cus_black26_08');
  perform pg_temp.assert_true(pg_temp.stripe(v_renew, 'evt_black26_past_due', 'customer.subscription.updated', -2390, false,
    now() + interval '50 days'), 'the past-due event applies');
  perform pg_temp.assert_true(pg_temp.frames(v_renew) = 0, 'a declined Stripe renewal earns nothing');
  -- A retry charges the card: the invoice is paid, in the window. Its row names no account: the
  -- subscription's rows do.
  perform pg_temp.stripe_row('invoice:in_black26_08', null, 'invoice.paid', 'approved', 'paid', 10, -1800,
    'sub_black26_08', 'cus_black26_08');
  perform pg_temp.assert_true(pg_temp.frames(v_renew) = 1, 'the renewal Stripe charges in the window earns the frame');

  -- A new subscriber, paid now.
  perform pg_temp.stripe_row('checkout:cs_black26_new', v_new, 'checkout.session.completed', 'approved', 'paid', 10, 0,
    'sub_black26_new', 'cus_black26_new');
  perform pg_temp.assert_true(pg_temp.stripe(v_new, 'evt_black26_new', 'checkout.session.completed', 0, true, now() + interval '30 days'),
    'the Stripe checkout grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_new) = 1, 'a checkout Stripe reports paid in the window earns the frame');

  -- An async payment method completes the checkout unpaid (stripe-webhook still grants access) and pays later.
  perform pg_temp.stripe_row('checkout:cs_black26_async', v_async, 'checkout.session.completed', 'approved', 'unpaid', 10, -1200,
    'sub_black26_async', 'cus_black26_async');
  perform pg_temp.assert_true(pg_temp.stripe(v_async, 'evt_black26_async_completed', 'checkout.session.completed', -1200, true,
    now() + interval '30 days'), 'a checkout completed with its payment pending grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_async) = 0, 'a checkout whose payment is pending earns nothing');
  perform pg_temp.stripe_row('checkout:cs_black26_async', v_async, 'checkout.session.async_payment_succeeded', 'approved', 'paid', 10, -600,
    'sub_black26_async', 'cus_black26_async');
  perform pg_temp.assert_true(pg_temp.stripe(v_async, 'evt_black26_async_paid', 'checkout.session.async_payment_succeeded', -600, true,
    now() + interval '30 days'), 'the async payment applies');
  perform pg_temp.assert_true(pg_temp.frames(v_async) = 1, 'the payment Stripe confirms later, in the window, earns the frame');

  -- A Patrono upgrade moves the tier at once; Stripe charges the difference on its own invoice.
  perform pg_temp.stripe_row('subscription:sub_black26_41', v_upgrade, 'customer.subscription.updated', 'approved', 'active', null, -1500,
    'sub_black26_41', 'cus_black26_41');
  perform pg_temp.assert_true(pg_temp.stripe(v_upgrade, 'evt_black26_upgrade', 'customer.subscription.updated', -1500, true,
    now() + interval '20 days', 'patron'), 'the Patrono upgrade applies');
  perform pg_temp.assert_true((select patron_until > now() from public.profiles where id = v_upgrade), 'the upgrade starts the Patrono clock');
  perform pg_temp.assert_true(pg_temp.frames(v_upgrade) = 0, 'an upgrade alone is no payment');
  perform pg_temp.stripe_row('invoice:in_black26_41', null, 'invoice.paid', 'approved', 'paid', 20, -1400,
    'sub_black26_41', 'cus_black26_41');
  perform pg_temp.assert_true(pg_temp.frames(v_upgrade) = 1, 'the upgrade invoice Stripe charges in the window earns the frame');

  -- An invoice of zero (paid by the customer's credit) is no payment.
  perform pg_temp.stripe_row('invoice:in_black26_42', null, 'invoice.paid', 'approved', 'paid', 0, -1300,
    'sub_black26_42', 'cus_black26_42');
  perform pg_temp.assert_true(pg_temp.frames(v_zero) = 0, 'an invoice of zero earns nothing');

  -- A paid invoice of a subscription with no other row: the one profile with its customer.
  update public.profiles set paid = true, stripe_customer_id = 'cus_black26_portal' where id = v_portal;
  perform pg_temp.stripe_row('invoice:in_black26_portal', null, 'invoice.paid', 'approved', 'paid', 10, -900,
    'sub_black26_portal', 'cus_black26_portal');
  perform pg_temp.assert_true(pg_temp.frames(v_portal) = 1, 'a paid invoice finds its account by the Stripe customer');
  -- An invoice no account can be found for earns nothing and fails nothing.
  perform pg_temp.stripe_row('invoice:in_black26_nobody', null, 'invoice.paid', 'approved', 'paid', 10, -800,
    'sub_black26_nobody', 'cus_black26_nobody');
  perform pg_temp.assert_true((select status = 'approved' from public.billing_attempts where provider = 'stripe'
    and attempt_key = 'invoice:in_black26_nobody'), 'the invoice of an unknown account is still recorded');

  perform pg_temp.stripe_row('subscription:sub_black26_09', v_cancel, 'customer.subscription.deleted', 'canceled', 'canceled', null, -1200,
    'sub_black26_09', 'cus_black26_09');
  perform pg_temp.assert_true(pg_temp.stripe(v_cancel, 'evt_black26_cancel', 'customer.subscription.deleted', -1200, false, null),
    'the cancellation applies');
  perform pg_temp.assert_true(pg_temp.frames(v_cancel) = 0, 'a cancellation earns nothing');
end;
$$;

-- Stripe retries a webhook for days: the event's creation time counts, not the delivery.
do $$
declare
  v_retried uuid := '00000000-0000-4000-8000-000000179044';
  v_early uuid := '00000000-0000-4000-8000-000000179045';
begin
  -- The window closed an hour ago; the checkout was paid three hours ago, inside it.
  perform pg_temp.bf_window(now() - interval '2 days', now() - interval '1 hour');
  perform pg_temp.stripe_row('checkout:cs_black26_retried', v_retried, 'checkout.session.completed', 'approved', 'paid', 10, -3 * 3600,
    'sub_black26_retried', 'cus_black26_retried');
  perform pg_temp.assert_true(pg_temp.stripe(v_retried, 'evt_black26_retried', 'checkout.session.completed', -3 * 3600, true, now() + interval '30 days'),
    'a retried checkout event applies');
  perform pg_temp.assert_true(pg_temp.frames(v_retried) = 1, 'a Stripe checkout paid in the window and delivered after it earns the frame');
  -- The window opened an hour ago; the checkout was paid two hours ago, before it.
  perform pg_temp.bf_window(now() - interval '1 hour', now() + interval '1 day');
  perform pg_temp.stripe_row('checkout:cs_black26_early', v_early, 'checkout.session.completed', 'approved', 'paid', 10, -2 * 3600,
    'sub_black26_early', 'cus_black26_early');
  perform pg_temp.assert_true(pg_temp.stripe(v_early, 'evt_black26_early', 'checkout.session.completed', -2 * 3600, true, now() + interval '30 days'),
    'an early checkout event applies');
  perform pg_temp.assert_true(pg_temp.frames(v_early) = 0, 'a Stripe checkout paid before the window and delivered in it earns nothing');
end;
$$;

-- 5. App Store and Google Play: native-store-webhook and native-store-validate write the profile with
-- the service role (applyNativeEvent). A new active transaction earns the frame; the same transaction
-- validated again, an expired, a revoked or a pending one do not.
-- Before the window opens, an iPhone subscriber and an Android subscriber already hold an active
-- transaction.
select pg_temp.bf_window(now() + interval '1 hour', now() + interval '1 day');
update public.profiles set paid = true, paid_until = now() + interval '20 days', native_store_platform = 'apple',
  native_subscription_status = 'active', native_subscription_expires_at = now() + interval '20 days',
  apple_original_transaction_id = 'apple_orig_black26_old', apple_transaction_id = 'apple_tx_black26_old'
where id = '00000000-0000-4000-8000-000000179010';
update public.profiles set paid = true, paid_until = now() + interval '20 days', native_store_platform = 'google',
  native_subscription_status = 'SUBSCRIPTION_STATE_ACTIVE', native_subscription_expires_at = now() + interval '20 days',
  google_purchase_token = 'gp_token_black26_43', google_order_id = 'GPA.black26-43..0'
where id = '00000000-0000-4000-8000-000000179043';
select pg_temp.bf_window(now() - interval '1 hour', now() + interval '1 day');

set local role service_role;
-- The upsert applyNativeEvent sends.
insert into public.profiles (id, paid, paid_until, renews_at, native_store_platform, native_store_account_id,
  native_subscription_product_id, native_subscription_status, native_subscription_expires_at,
  apple_original_transaction_id, apple_transaction_id)
values
  ('00000000-0000-4000-8000-000000179011', true, now() + interval '30 days', now() + interval '30 days', 'apple', 'acct_black26_11',
    'ios_member_monthly', 'active', now() + interval '30 days', 'apple_orig_black26_11', 'apple_tx_black26_11'),
  ('00000000-0000-4000-8000-000000179010', true, now() + interval '20 days', now() + interval '20 days', 'apple', 'acct_black26_10',
    'ios_member_monthly', null, now() + interval '20 days', 'apple_orig_black26_old', 'apple_tx_black26_old')
on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until, renews_at = excluded.renews_at,
  native_store_platform = excluded.native_store_platform, native_store_account_id = excluded.native_store_account_id,
  native_subscription_product_id = excluded.native_subscription_product_id,
  native_subscription_status = coalesce(excluded.native_subscription_status, profiles.native_subscription_status),
  native_subscription_expires_at = excluded.native_subscription_expires_at,
  apple_original_transaction_id = excluded.apple_original_transaction_id, apple_transaction_id = excluded.apple_transaction_id;
reset role;

do $$
begin
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000179011') = 1,
    'an App Store subscription in the window earns the frame');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000179010') = 0,
    'the transaction the subscriber already held, validated again, earns nothing');
end;
$$;

set local role service_role;
-- The iPhone subscriber renews: a new transaction.
update public.profiles set apple_transaction_id = 'apple_tx_black26_renewal', native_subscription_status = 'active',
  native_subscription_expires_at = now() + interval '50 days', paid_until = now() + interval '50 days'
where id = '00000000-0000-4000-8000-000000179010';
-- A web member whose old iPhone subscription expired: the expiry is past, the web keeps paid.
update public.profiles set paid = true, paid_until = now() + interval '10 days', native_store_platform = 'apple',
  native_subscription_status = 'expired', native_subscription_expires_at = now() - interval '1 day',
  apple_transaction_id = 'apple_tx_black26_expired', woovi_charge_id = 'charge_web_member'
where id = '00000000-0000-4000-8000-000000179012';
-- A refunded transaction.
update public.profiles set paid = true, paid_until = now() + interval '10 days', native_store_platform = 'apple',
  native_subscription_status = 'revoked', native_subscription_expires_at = now() + interval '20 days',
  apple_transaction_id = 'apple_tx_black26_revoked', woovi_charge_id = 'charge_web_member_2'
where id = '00000000-0000-4000-8000-000000179013';
-- Google Play: an active subscription, a pending purchase, and one that comes back from hold.
update public.profiles set paid = true, paid_until = now() + interval '30 days', native_store_platform = 'google',
  native_subscription_status = 'SUBSCRIPTION_STATE_ACTIVE', native_subscription_expires_at = now() + interval '30 days',
  google_purchase_token = 'gp_token_black26_14', google_order_id = 'GPA.black26-14..0'
where id = '00000000-0000-4000-8000-000000179014';
update public.profiles set paid = true, paid_until = now() + interval '10 days', native_store_platform = 'google',
  native_subscription_status = 'SUBSCRIPTION_STATE_PENDING', native_subscription_expires_at = now() + interval '30 days',
  google_purchase_token = 'gp_token_black26_15', google_order_id = 'GPA.black26-15..0', woovi_charge_id = 'charge_web_member_3'
where id = '00000000-0000-4000-8000-000000179015';
update public.profiles set paid = true, paid_until = now() + interval '10 days', native_store_platform = 'google',
  native_subscription_status = 'SUBSCRIPTION_STATE_ON_HOLD', native_subscription_expires_at = now() + interval '30 days',
  google_purchase_token = 'gp_token_black26_16', google_order_id = 'GPA.black26-16..0', woovi_charge_id = 'charge_web_member_4'
where id = '00000000-0000-4000-8000-000000179016';
-- The Android renewal is declined: in its grace period the latest order is the unpaid renewal.
update public.profiles set native_subscription_status = 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD',
  native_subscription_expires_at = now() + interval '3 days', google_order_id = 'GPA.black26-43..1'
where id = '00000000-0000-4000-8000-000000179043';
reset role;

do $$
begin
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000179010') = 1,
    'an App Store renewal in the window earns the frame');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000179012') = 0,
    'an expired store transaction earns nothing');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000179013') = 0,
    'a revoked store transaction earns nothing');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000179014') = 1,
    'a Google Play subscription in the window earns the frame');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000179015') = 0,
    'a pending Google Play purchase earns nothing');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000179016') = 0,
    'a Google Play subscription on hold earns nothing');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000179043') = 0,
    'a declined Google Play renewal in its grace period earns nothing');
end;
$$;

set local role service_role;
-- The held subscription is paid again (same order): that is the recovered renewal. So is the renewal
-- paid at the end of the grace period.
update public.profiles set native_subscription_status = 'SUBSCRIPTION_STATE_ACTIVE'
where id = '00000000-0000-4000-8000-000000179016';
update public.profiles set native_subscription_status = 'SUBSCRIPTION_STATE_ACTIVE', native_subscription_expires_at = now() + interval '30 days'
where id = '00000000-0000-4000-8000-000000179043';
-- A profile the upsert creates (no row yet): the insert path.
delete from public.profiles where id = '00000000-0000-4000-8000-000000179017';
insert into public.profiles (id, paid, paid_until, renews_at, native_store_platform, native_subscription_status,
  native_subscription_expires_at, google_purchase_token, google_order_id)
values ('00000000-0000-4000-8000-000000179017', true, now() + interval '30 days', now() + interval '30 days', 'google',
  'SUBSCRIPTION_STATE_ACTIVE', now() + interval '30 days', 'gp_token_black26_17', 'GPA.black26-17..0')
on conflict (id) do update set paid = excluded.paid;
reset role;

do $$
begin
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000179016') = 1,
    'a Google Play payment recovered from hold in the window earns the frame');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000179043') = 1,
    'a Google Play renewal paid after its grace period earns the frame');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000179017') = 1,
    'a store subscription that creates the profile earns the frame');
end;
$$;

-- 6. The window. Before it opens and after it closes nothing is earned; extending ends_at (the admin
-- dashboard, or the SQL in the PR) extends the frame with the campaign, and one open promo row is
-- enough. The kill switch closes it.
do $$
declare
  v_before uuid := '00000000-0000-4000-8000-000000179018';
  v_after uuid := '00000000-0000-4000-8000-000000179019';
  v_extended uuid := '00000000-0000-4000-8000-000000179020';
  v_one_row uuid := '00000000-0000-4000-8000-000000179021';
  v_killed uuid := '00000000-0000-4000-8000-000000179022';
  v_stripe uuid := '00000000-0000-4000-8000-000000179023';
  v_gift_recipient uuid := '00000000-0000-4000-8000-000000179058';
  v_gift_payer uuid := '00000000-0000-4000-8000-000000179059';
begin
  perform pg_temp.bf_window(now() + interval '1 minute', now() + interval '1 day');
  perform pg_temp.assert_true(not public.black_2026_frame_window_open(), 'the window has not opened');
  perform pg_temp.assert_true(pg_temp.woovi(v_before, 'charge:black26-before'), 'a payment before the window grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_before) = 0, 'a payment before the window earns nothing');

  perform pg_temp.bf_window(now() - interval '8 days', now() - interval '1 second');
  perform pg_temp.assert_true(not public.black_2026_frame_window_open(), 'the window has closed');
  perform pg_temp.assert_true(pg_temp.woovi(v_after, 'charge:black26-after'), 'a payment after the window grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_after) = 0, 'a payment after the window earns nothing');
  perform pg_temp.stripe_row('checkout:cs_black26_after', v_stripe, 'checkout.session.completed', 'approved', 'paid', 10, 0,
    'sub_black26_after', 'cus_black26_after');
  perform pg_temp.assert_true(pg_temp.stripe(v_stripe, 'evt_black26_after', 'checkout.session.completed', 0, true, now() + interval '30 days'),
    'a Stripe checkout after the window grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_stripe) = 0, 'a Stripe checkout after the window earns nothing');
  perform pg_temp.assert_true(pg_temp.gift(v_gift_payer, v_gift_recipient, 'charge_gift_black26_after'), 'a gift after the window grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_gift_recipient) + pg_temp.frames(v_gift_payer) = 0,
    'a gift after the window earns nothing, for either account');
  set local role service_role;
  update public.profiles set paid = true, native_store_platform = 'apple', native_subscription_status = 'active',
    native_subscription_expires_at = now() + interval '30 days', apple_transaction_id = 'apple_tx_black26_after'
  where id = v_after;
  reset role;
  perform pg_temp.assert_true(pg_temp.frames(v_after) = 0, 'a store purchase after the window earns nothing');

  -- Cyber Monday: the campaign is extended.
  update public.membership_promos set ends_at = now() + interval '3 days' where key like 'black-2026-%';
  perform pg_temp.assert_true(pg_temp.woovi(v_extended, 'charge:black26-extended'), 'a payment in the extension grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_extended) = 1, 'the extended window extends the frame');

  update public.membership_promos set ends_at = now() - interval '1 second' where key like 'black-2026-%';
  update public.membership_promos set ends_at = now() + interval '1 day' where key = 'black-2026-patron-upgrade';
  perform pg_temp.assert_true(pg_temp.woovi(v_one_row, 'charge:black26-one-row'), 'a payment with one open row grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_one_row) = 1, 'one open Black Friday row keeps the window open');

  -- The kill switch of the PR: ends_at = now() closes everything on the next request.
  update public.membership_promos set ends_at = now() - interval '1 second' where key like 'black-2026-%';
  perform pg_temp.assert_true(pg_temp.woovi(v_killed, 'charge:black26-killed'), 'a payment after the kill switch grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_killed) = 0, 'the kill switch stops the frame too');
end;
$$;

-- 6b. The Asaas reconcile job records a payment late, with the payment's own time (asaasPaymentAt:
-- Asaas reports the day, at noon in Brasília). That time counts against starts_at and ends_at, never
-- the day the job runs and never the day alone. The days sit far from now, so the test passes at
-- any hour.
do $$
declare
  v_rec_before uuid := '00000000-0000-4000-8000-000000179046';
  v_rec_in uuid := '00000000-0000-4000-8000-000000179047';
  v_rec_late uuid := '00000000-0000-4000-8000-000000179048';
  v_rec_after uuid := '00000000-0000-4000-8000-000000179049';
  v_mid_closed uuid := '00000000-0000-4000-8000-000000179050';
  v_mid_open uuid := '00000000-0000-4000-8000-000000179051';
  v_mid_start uuid := '00000000-0000-4000-8000-000000179052';
  v_day date := ((now() - interval '30 days') at time zone 'America/Sao_Paulo')::date;
  v_noon timestamptz := pg_temp.brt(v_day, 0, time '12:00');
begin
  -- The window opened ten days ago and is open.
  perform pg_temp.bf_window(now() - interval '10 days', now() + interval '1 day');
  perform pg_temp.assert_true(pg_temp.asaas_recovered(v_rec_before, 'pay_black26_rec_before', now() - interval '20 days'),
    'an old payment is recovered');
  perform pg_temp.assert_true(pg_temp.frames(v_rec_before) = 0, 'a payment from before the window, recovered inside it, earns nothing');
  perform pg_temp.assert_true(pg_temp.asaas_recovered(v_rec_in, 'pay_black26_rec_in', now() - interval '5 days'),
    'a payment of the window is recovered');
  perform pg_temp.assert_true(pg_temp.frames(v_rec_in) = 1, 'a payment of the window, recovered inside it, earns the frame');

  -- The window closed three days ago.
  perform pg_temp.bf_window(now() - interval '10 days', now() - interval '3 days');
  perform pg_temp.assert_true(pg_temp.asaas_recovered(v_rec_late, 'pay_black26_rec_late', now() - interval '5 days'),
    'a payment of the closed window is recovered');
  perform pg_temp.assert_true(pg_temp.frames(v_rec_late) = 1, 'a payment of the window, recovered after it closed, earns the frame');
  perform pg_temp.assert_true(pg_temp.asaas_recovered(v_rec_after, 'pay_black26_rec_after', now() - interval '1 day'),
    'a payment after the window is recovered');
  perform pg_temp.assert_true(pg_temp.frames(v_rec_after) = 0, 'a payment after the window, recovered later, earns nothing');

  -- A window that closes in the middle of a day (the kill switch at 11:00 in Brasília): the payment
  -- Asaas reports for that day, at noon, came after it. Closing at 14:00, the same payment came
  -- before. A window that opens at 15:00 that day starts after it.
  perform pg_temp.bf_window(pg_temp.brt(v_day, -5, time '00:00'), pg_temp.brt(v_day, 0, time '11:00'));
  perform pg_temp.assert_true(pg_temp.asaas_recovered(v_mid_closed, 'pay_black26_mid_closed', v_noon),
    'a payment of the closing day is recovered');
  perform pg_temp.assert_true(pg_temp.frames(v_mid_closed) = 0,
    'a payment timed after a window that closed in the middle of its day earns nothing');
  perform pg_temp.bf_window(pg_temp.brt(v_day, -5, time '00:00'), pg_temp.brt(v_day, 0, time '14:00'));
  perform pg_temp.assert_true(pg_temp.asaas_recovered(v_mid_open, 'pay_black26_mid_open', v_noon),
    'a payment of the closing day is recovered again');
  perform pg_temp.assert_true(pg_temp.frames(v_mid_open) = 1,
    'a payment timed before the window closed, that same day, earns the frame');
  perform pg_temp.bf_window(pg_temp.brt(v_day, 0, time '15:00'), pg_temp.brt(v_day, 3, time '00:00'));
  perform pg_temp.assert_true(pg_temp.asaas_recovered(v_mid_start, 'pay_black26_mid_start', v_noon),
    'a payment of the opening day is recovered');
  perform pg_temp.assert_true(pg_temp.frames(v_mid_start) = 0,
    'a payment timed before a window that opened later that day earns nothing');

  -- Every one of them still became access.
  perform pg_temp.assert_true((select count(*) = 7 from public.profiles
    where id in (v_rec_before, v_rec_in, v_rec_late, v_rec_after, v_mid_closed, v_mid_open, v_mid_start) and paid is true),
    'every recovered payment grants access');
end;
$$;

-- 7. A Black Friday offer is the campaign itself: paid after the window (a QR or a card checkout
-- opened inside it, 0178 keeps it payable), it still earns the frame. Another plan does not, and an
-- open charge does not.
select pg_temp.bf_window(now() - interval '8 days', now() - interval '1 second');
do $$
declare
  v_late uuid := '00000000-0000-4000-8000-000000179024';
  v_plain uuid := '00000000-0000-4000-8000-000000179025';
  v_open uuid := '00000000-0000-4000-8000-000000179026';
begin
  perform pg_temp.assert_true(not public.black_2026_frame_window_open(), 'the window is closed');
  insert into public.billing_attempts (provider, attempt_key, user_id, checkout_id, plan, status, amount, currency, tier)
  values
    ('woovi', 'attempt:black26-late', v_late, 'corr-black26-late', 'black-2026-member-annual-pix', 'started', 59, 'BRL', 'member'),
    ('woovi', 'attempt:black26-plain', v_plain, 'corr-black26-plain', 'pix-annual', 'started', 90, 'BRL', 'member'),
    ('asaas', 'checkout:black26-open', v_open, 'chk-black26-open', 'black-2026-patron-annual-card', 'started', 179, 'BRL', 'patron');
  perform pg_temp.assert_true(pg_temp.frames(v_late) + pg_temp.frames(v_open) = 0, 'an open promotional charge earns nothing');
  update public.billing_attempts set status = 'approved' where attempt_key in ('attempt:black26-late', 'attempt:black26-plain');
  perform pg_temp.assert_true(pg_temp.frames(v_late) = 1, 'a Black Friday offer paid after the window earns the frame');
  perform pg_temp.assert_true(pg_temp.frames(v_plain) = 0, 'another plan paid after the window earns nothing');
  insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, plan, status, amount, currency, tier)
  values ('woovi', 'payment:black26-late', v_late, 'charge-black26-late', 'black-2026-member-annual-pix', 'approved', 59, 'BRL', 'member');
  perform pg_temp.assert_true(pg_temp.frames(v_late) = 1, 'the payment row of the same offer keeps one frame');
end;
$$;

-- 8. Other writes of the paid clocks are not payments: a Weekend League prize month, or an admin
-- patch, earn nothing even inside the window.
select pg_temp.bf_window(now() - interval '1 hour', now() + interval '1 day');
do $$
declare
  v_prize uuid := '00000000-0000-4000-8000-000000179027';
begin
  update public.profiles set paid = true, paid_until = now() + interval '1 month', patron_until = now() + interval '1 month',
    renews_at = now() + interval '1 month'
  where id = v_prize;
  perform pg_temp.assert_true(pg_temp.frames(v_prize) = 0, 'a prize month earns nothing');
end;
$$;

-- 9. Fail-open: when the award fails, the payment still becomes access, with no error.
do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000179028';
begin
  alter table public.multiplayer_medal_awards add constraint black26_probe_refuses check (medal_key <> 'black_2026') not valid;
  perform pg_temp.assert_true(pg_temp.woovi(v_user, 'charge:black26-failing'), 'the payment grants access when the frame fails');
  perform pg_temp.assert_true((select paid is true and paid_until > now() + interval '32 days' from public.profiles where id = v_user),
    'the failed frame leaves the access intact');
  perform pg_temp.assert_true(pg_temp.frames(v_user) = 0, 'the failed frame is not recorded');
  perform pg_temp.assert_true(not public.award_black_2026_frame(v_user), 'the award reports the failure instead of raising');
  alter table public.multiplayer_medal_awards drop constraint black26_probe_refuses;
  perform pg_temp.assert_true(public.award_black_2026_frame(v_user) and pg_temp.frames(v_user) = 1, 'the award works again');
  perform pg_temp.assert_true(not public.award_black_2026_frame(v_user) and pg_temp.frames(v_user) = 1, 'a second award is a no-op');
  perform pg_temp.assert_true(not public.award_black_2026_frame('00000000-0000-4000-8000-0000001799ff'), 'an unknown account gets nothing');
  perform pg_temp.assert_true(not public.award_black_2026_frame(null), 'a missing account gets nothing');
end;
$$;

-- 10. A client cannot mint the frame: it cannot write the profile, the billing rows or the award
-- functions.
do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000179029';
  v_rows integer;
  v_refused boolean := false;
begin
  update public.profiles set paid = true, paid_until = now() + interval '10 days' where id = v_user;
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_user)::text, true);
  set local role authenticated;
  begin
    update public.profiles set native_store_platform = 'apple', native_subscription_status = 'active',
      native_subscription_expires_at = now() + interval '30 days', apple_transaction_id = 'apple_tx_black26_forged'
    where id = v_user;
    get diagnostics v_rows = row_count;
  exception when insufficient_privilege then
    v_rows := 0;
  end;
  begin
    insert into public.billing_attempts (provider, attempt_key, user_id, plan, status)
    values ('woovi', 'attempt:black26-forged', v_user, 'black-2026-member-annual-pix', 'approved');
  exception when others then
    v_refused := true;
  end;
  begin
    perform public.award_black_2026_frame(v_user);
    v_refused := false;
  exception when insufficient_privilege then
    null;
  end;
  reset role;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(v_rows = 0, 'a client updates no profile');
  perform pg_temp.assert_true(v_refused, 'a client writes no billing row and calls no award');
  perform pg_temp.assert_true(pg_temp.frames(v_user) = 0, 'a client mints no frame');
  perform pg_temp.assert_true(
    not has_function_privilege('authenticated', 'public.award_black_2026_frame(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.award_black_2026_frame(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.backfill_black_2026_frames()', 'execute')
    and not has_function_privilege('authenticated', 'public.black_2026_frame_window_open(timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public.black_2026_gift_payer(text, text, uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.black_2026_stripe_payment(public.billing_attempts)', 'execute')
    and not has_function_privilege('anon', 'public.black_2026_stripe_account(public.billing_attempts)', 'execute'),
    'the frame functions are server-only');
end;
$$;

-- 11a. A kill switch in the middle of a day, and a backfill run after it (QA t_ac9887fe). The webhook
-- records an Asaas card payment after the window closed: no frame. grant_asaas_payment then dates the
-- row by the payment's day, inside the window; the backfill still leaves that row alone, because its
-- trigger judged it when the server recorded it.
do $$
declare
  v_live uuid := '00000000-0000-4000-8000-000000179060';
begin
  perform pg_temp.bf_window(now() - interval '2 days', now() - interval '1 minute');
  perform pg_temp.assert_true(public.grant_asaas_payment(
    v_live, 'pay_black26_live_after', null, 'pay_black26_live_after', 'evt_black26_live_after', 'PAYMENT_CONFIRMED',
    now() - interval '3 hours', 33 * 86400, now() + interval '30 days', '{}'::jsonb
  ), 'a card payment after the kill switch grants access');
  perform pg_temp.assert_true(pg_temp.frames(v_live) = 0, 'a card payment the webhook records after the kill switch earns nothing');
  perform pg_temp.assert_true(
    (select created_at = now() - interval '3 hours' and recorded_at = now() from public.billing_webhook_events
     where provider = 'asaas' and grant_key = 'payment:pay_black26_live_after'),
    'the row carries the payment''s day, inside the window, and the moment the server recorded it');
  perform public.backfill_black_2026_frames();
  perform pg_temp.assert_true(pg_temp.frames(v_live) = 0, 'a backfill after the kill switch leaves the payment its trigger judged alone');
end;
$$;

-- 11. The backfill: the payments of the window that came before 0179 (0178 may have opened the window
-- days earlier). A window twelve days back, far from the dates of the sections above, so none of
-- their rows falls in it at any hour; the triggers are off while the history is written. It opens
-- at 18:00 in Brasília and the kill switch closes it at 14:00 two days later.
alter table public.billing_webhook_events disable trigger black_2026_frame_after_web_grant;
alter table public.billing_attempts disable trigger black_2026_frame_after_paid_attempt;
alter table public.profiles disable trigger black_2026_frame_after_profile_change;

do $$
declare
  v_day date := ((now() - interval '12 days') at time zone 'America/Sao_Paulo')::date;
  v_start timestamptz := pg_temp.brt(v_day, 0, time '18:00');
  v_end timestamptz := pg_temp.brt(v_day, 2, time '14:00');
  v_offer uuid := '00000000-0000-4000-8000-000000179030';
  v_woovi_in uuid := '00000000-0000-4000-8000-000000179031';
  v_woovi_before uuid := '00000000-0000-4000-8000-000000179032';
  v_woovi_after uuid := '00000000-0000-4000-8000-000000179033';
  v_asaas_day uuid := '00000000-0000-4000-8000-000000179034';
  v_asaas_before uuid := '00000000-0000-4000-8000-000000179035';
  v_stripe_paid uuid := '00000000-0000-4000-8000-000000179036';
  v_stripe_unpaid uuid := '00000000-0000-4000-8000-000000179037';
  v_store_in uuid := '00000000-0000-4000-8000-000000179038';
  v_store_before uuid := '00000000-0000-4000-8000-000000179039';
  v_alias uuid := '00000000-0000-4000-8000-000000179040';
  v_gift_recipient uuid := '00000000-0000-4000-8000-000000179061';
  v_gift_payer uuid := '00000000-0000-4000-8000-000000179062';
  v_asaas_in uuid := '00000000-0000-4000-8000-000000179063';
  v_asaas_last uuid := '00000000-0000-4000-8000-000000179064';
  v_asaas_after uuid := '00000000-0000-4000-8000-000000179065';
  v_judged uuid := '00000000-0000-4000-8000-000000179066';
  v_stripe_renewal uuid := '00000000-0000-4000-8000-000000179067';
  v_stripe_declined uuid := '00000000-0000-4000-8000-000000179068';
  v_awarded uuid[];
  v_expected uuid[];
begin
  delete from public.multiplayer_medal_awards where medal_key = 'black_2026';
  perform pg_temp.bf_window(v_start, v_end);

  insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, event_id, event_type, subscription_id,
    customer_id, plan, status, provider_status, amount, beneficiary_user_id, created_at, updated_at)
  values
    ('woovi', 'payment:backfill-offer', v_offer, 'charge-backfill-offer', null, null, null, null,
      'black-2026-patron-upgrade-pix', 'approved', 'COMPLETED', 15, null, now(), now()),
    -- The claim of a gift names its payer.
    ('woovi', 'attempt:corr-backfill-gift', v_gift_payer, 'charge-backfill-gift', null, null, null, null,
      'gift-pix', 'approved', 'COMPLETED', 12, v_gift_recipient, v_start, v_start),
    ('stripe', 'checkout:cs_backfill_paid', v_stripe_paid, null, 'evt_backfill_paid', 'checkout.session.completed',
      'sub_backfill_paid', 'cus_backfill_paid', 'card', 'approved', 'paid', 10, null, v_start + interval '2 hours', v_start + interval '2 hours'),
    ('stripe', 'checkout:cs_backfill_unpaid', v_stripe_unpaid, null, 'evt_backfill_unpaid', 'checkout.session.completed',
      'sub_backfill_unpaid', 'cus_backfill_unpaid', 'card', 'approved', 'unpaid', 10, null, v_start + interval '2 hours', v_start + interval '2 hours'),
    -- A renewal paid in the window: the subscription's row names the account, the invoice does not.
    ('stripe', 'subscription:sub_backfill_renew', v_stripe_renewal, null, 'evt_backfill_renew_sub', 'customer.subscription.updated',
      'sub_backfill_renew', 'cus_backfill_renew', 'card', 'approved', 'active', null, null, v_start - interval '10 days', v_start - interval '10 days'),
    ('stripe', 'invoice:in_backfill_renew', null, null, 'evt_backfill_renew_paid', 'invoice.paid',
      'sub_backfill_renew', 'cus_backfill_renew', 'card', 'approved', 'paid', 10, null, v_start + interval '4 hours', v_start + interval '4 hours'),
    -- A renewal declined in the window.
    ('stripe', 'subscription:sub_backfill_declined', v_stripe_declined, null, 'evt_backfill_declined_sub', 'customer.subscription.updated',
      'sub_backfill_declined', 'cus_backfill_declined', 'card', 'rejected', 'past_due', null, null, v_start + interval '3 hours', v_start + interval '3 hours'),
    ('stripe', 'invoice:in_backfill_declined', null, null, 'evt_backfill_declined_failed', 'invoice.payment_failed',
      'sub_backfill_declined', 'cus_backfill_declined', 'card', 'rejected', 'open', 10, null, v_start + interval '3 hours', v_start + interval '3 hours'),
    ('apple', 'apple:backfill-in-1', v_store_in, 'apple_tx_backfill_in', 'notif-in-1', null, null, null,
      'ios_member_monthly', 'approved', 'active', null, null, v_start + interval '3 hours', v_start + interval '3 hours'),
    ('apple', 'apple:backfill-in-2', v_store_in, 'apple_tx_backfill_in', 'notif-in-2', null, null, null,
      'ios_member_monthly', 'approved', 'active', null, null, now(), now()),
    ('google', 'google:backfill-before-1', v_store_before, 'GPA.backfill-before..0', 'msg-before-1', null, null, null,
      'play_member_monthly', 'approved', 'SUBSCRIPTION_STATE_ACTIVE', null, null, v_start - interval '1 day', v_start - interval '1 day'),
    ('google', 'google:backfill-before-2', v_store_before, 'GPA.backfill-before..0', 'msg-before-2', null, null, null,
      'play_member_monthly', 'approved', 'SUBSCRIPTION_STATE_ACTIVE', null, null, v_start + interval '1 hour', v_start + interval '1 hour');
  -- Rows written before 0179 have no recorded_at.
  insert into public.billing_webhook_events (provider, grant_key, event_id, event_type, user_id, created_at, recorded_at)
  values
    ('woovi', 'charge:backfill-in', 'charge-backfill-in', 'OPENPIX:CHARGE_COMPLETED', v_woovi_in, v_start + interval '1 minute', null),
    ('woovi', 'charge:backfill-before', 'charge-backfill-before', 'OPENPIX:CHARGE_COMPLETED', v_woovi_before, v_start - interval '1 hour', null),
    ('woovi', 'charge:backfill-after', 'charge-backfill-after', 'OPENPIX:CHARGE_COMPLETED', v_woovi_after, v_end + interval '1 minute', null),
    ('woovi', 'charge:charge-backfill-gift', 'charge-backfill-gift', 'OPENPIX:CHARGE_COMPLETED', v_gift_recipient, v_start + interval '5 minutes', null),
    -- Asaas dates by the day, at noon in Brasília: noon of the opening day is before 18:00; noon of
    -- the closing day is before 14:00; a payment timed at 20:00 that day is after it.
    ('asaas', 'payment:pay_backfill_day', 'evt_backfill_day', 'PAYMENT_CONFIRMED', v_asaas_day, pg_temp.brt(v_day, 0, time '12:00'), null),
    ('asaas', 'payment:pay_backfill_in', 'evt_backfill_in', 'PAYMENT_CONFIRMED', v_asaas_in, pg_temp.brt(v_day, 1, time '12:00'), null),
    ('asaas', 'payment:pay_backfill_last', 'evt_backfill_last', 'PAYMENT_CONFIRMED', v_asaas_last, pg_temp.brt(v_day, 2, time '12:00'), null),
    ('asaas', 'payment:pay_backfill_after', 'evt_backfill_after', 'PAYMENT_CONFIRMED', v_asaas_after, pg_temp.brt(v_day, 2, time '20:00'), null),
    ('asaas', 'payment:pay_backfill_before', 'evt_backfill_before', 'PAYMENT_CONFIRMED', v_asaas_before, pg_temp.brt(v_day, -1, time '12:00'), null),
    -- Recorded after 0179: its trigger judged it then.
    ('asaas', 'payment:pay_backfill_judged', 'evt_backfill_judged', 'PAYMENT_CONFIRMED', v_judged, pg_temp.brt(v_day, 1, time '12:00'), now()),
    ('asaas', 'checkout:chk_backfill_alias', 'pay_x', 'CHECKOUT_PAYMENT_ALIAS', v_alias, v_start + interval '1 hour', null);
  update public.profiles set paid = true, paid_until = now() + interval '20 days', native_store_platform = 'apple',
    native_subscription_status = 'active', native_subscription_expires_at = now() + interval '20 days',
    apple_transaction_id = 'apple_tx_backfill_in'
  where id = v_store_in;
  update public.profiles set paid = true, paid_until = now() + interval '20 days', native_store_platform = 'google',
    native_subscription_status = 'SUBSCRIPTION_STATE_ACTIVE', native_subscription_expires_at = now() + interval '20 days',
    google_order_id = 'GPA.backfill-before..0'
  where id = v_store_before;

  -- The offer paid after the window in section 7 counts again too: an offer counts whenever it is paid.
  v_expected := array(select unnest(array[
    '00000000-0000-4000-8000-000000179024'::uuid, v_offer, v_woovi_in, v_gift_recipient, v_gift_payer, v_asaas_in,
    v_asaas_last, v_stripe_paid, v_stripe_renewal, v_store_in
  ]) as id order by id);
  perform pg_temp.assert_true(public.backfill_black_2026_frames() = 10, 'the backfill grants the ten accounts that paid in the window');
  select array_agg(user_id order by user_id) into v_awarded from public.multiplayer_medal_awards where medal_key = 'black_2026';
  perform pg_temp.assert_true(v_awarded = v_expected,
    'the backfill grants the offers, the Pix and the gift (both accounts), the card payments timed in the window, '
    || 'the paid Stripe checkout and renewal, and the new store transaction');
  perform pg_temp.assert_true(public.backfill_black_2026_frames() = 0, 'a second backfill grants nothing');

  perform pg_temp.bf_window(now() + interval '1 hour', now() + interval '1 day');
  perform pg_temp.assert_true(public.backfill_black_2026_frames() = 0, 'before the window there is nothing to backfill');
end;
$$;

alter table public.billing_webhook_events enable trigger black_2026_frame_after_web_grant;
alter table public.billing_attempts enable trigger black_2026_frame_after_paid_attempt;
alter table public.profiles enable trigger black_2026_frame_after_profile_change;

rollback;
