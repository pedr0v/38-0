-- Black Friday 2026, part 2 (Pedro, 11/11): the exclusive "Black 26" frame. Every account that
-- subscribes to or renews a paid plan (Membro or Patrono, monthly, annual or upgrade, on the web or
-- in a store) while the Black Friday window is open earns it, once, for good. A gift is a purchase
-- too: the account that pays for it and the account that receives it both earn it. Only a confirmed
-- payment counts, and the frame cannot be earned after the window.
--
-- The window is the one of the black-2026-* promo rows (0178): extending the campaign (admin
-- dashboard or `update ... set ends_at`) extends the frame, and the kill switch stops both. A
-- payment's time is compared with starts_at and ends_at, never its day.
--
-- The frame is a medal row (multiplayer_medal_awards: black_2026 / black-2026), so the player equips
-- it like any earned frame. The server grants it in the transaction that records a confirmed
-- payment made inside the window:
--   * Asaas, AbacatePay and Woovi: the webhooks grant only the provider's paid events, and each
--     paid grant writes one billing_webhook_events row (grant_billing_entitlement,
--     grant_asaas_payment). A row the webhook records now counts at now(). A row recorded late
--     with the payment's own time (the Asaas reconcile job, which can recover payments months old,
--     or the conversion of a checkout alias) counts at that time. Asaas reports a payment by its
--     day, which asaasPaymentAt turns into noon in Brasília. The row of a gift (gift-pix,
--     gift-patron-pix) also earns the frame for the account that paid for it;
--   * Stripe: a paid invoice (invoice.paid / invoice.payment_succeeded: the first payment, a
--     renewal, an upgrade) or a checkout session Stripe reports paid, at the event's creation time
--     (Stripe retries a webhook for days). stripe-webhook records both as billing_attempts rows.
--     A moved period is no payment: Stripe moves it about an hour before it charges the card, so a
--     declined renewal earns nothing. A renewal needs the endpoint subscribed to invoice.paid;
--   * App Store and Google Play (native-store-webhook, native-store-validate): a store transaction
--     the profile did not hold yet, on an active subscription, when the server receives it. A
--     store creates a transaction only for a purchase or a renewal it has charged;
--   * a Black Friday offer (plan black-2026-*), whenever it is paid: 0178 sells it only inside the
--     window, and keeps a charge opened there payable after it closes.
-- One row per account (on conflict do nothing), so every resend is a no-op. Fail-open: an award
-- that fails leaves a warning in the database log and never blocks the payment.

begin;

-- ---------------------------------------------------------------------------
-- 1. The window: open while any Black Friday promo row is.

create or replace function public.black_2026_frame_window_open(p_at timestamptz default now())
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.membership_promos promo
    where promo.key like 'black-2026-%'
      and promo.starts_at is not null
      and promo.starts_at <= p_at
      and (promo.ends_at is null or p_at <= promo.ends_at)
  );
$$;

revoke all on function public.black_2026_frame_window_open(timestamptz) from public, anon, authenticated;
grant execute on function public.black_2026_frame_window_open(timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 2. The award. Never raises: the payment that earns it must become access regardless.

create or replace function public.award_black_2026_frame(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user_id is null then
    return false;
  end if;
  insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank)
  select account.id, 'black_2026', 'black-2026', null
  from auth.users account
  where account.id = p_user_id
  on conflict (user_id, medal_key, season_key) do nothing;
  return found;
exception when others then
  raise warning '[black-2026-frame] award failed for %: % (%)', p_user_id, sqlerrm, sqlstate;
  return false;
end;
$$;

revoke all on function public.award_black_2026_frame(uuid) from public, anon, authenticated;
grant execute on function public.award_black_2026_frame(uuid) to service_role;

-- The store transaction of an active, paid App Store or Google Play subscription, or null. The rules
-- of appleSubscriptionEntitlementPaid / googlePlaySubscriptionEntitlementPaid (_shared/billingAudit.ts):
-- a future expiry, Apple not revoked, Google in a paid state. One exception: a Google subscription in
-- its grace period keeps access, but its latest order is the declined renewal, so that order counts
-- only once Google reports it paid (ACTIVE again).
create or replace function public.black_2026_store_transaction(p public.profiles)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when p.native_subscription_expires_at is null or p.native_subscription_expires_at <= now() then null
    when p.native_store_platform = 'apple' and p.native_subscription_status is distinct from 'revoked'
      then p.apple_transaction_id
    when p.native_store_platform = 'google' and p.native_subscription_status in (
      'SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_CANCELED'
    ) then p.google_order_id
  end;
$$;

revoke all on function public.black_2026_store_transaction(public.profiles) from public, anon, authenticated;
grant execute on function public.black_2026_store_transaction(public.profiles) to service_role;

-- The account that paid for a gift, or null. processWooviPayment grants the gift to the recipient
-- (the grant row's account) and records the payer on the charge's claim and audit rows, with the
-- recipient as beneficiary and the charge as payment_id (the grant row's event_id).
create or replace function public.black_2026_gift_payer(p_provider text, p_payment_id text, p_recipient uuid)
returns uuid
language sql
stable
set search_path = ''
as $$
  select attempt.user_id
  from public.billing_attempts attempt
  where attempt.beneficiary_user_id = p_recipient
    and attempt.provider = p_provider
    and attempt.payment_id = p_payment_id
    and attempt.user_id <> p_recipient
  order by attempt.created_at
  limit 1;
$$;

revoke all on function public.black_2026_gift_payer(text, text, uuid) from public, anon, authenticated;
grant execute on function public.black_2026_gift_payer(text, text, uuid) to service_role;

-- A Stripe audit row (stripe-webhook) that proves a payment: a paid invoice, or a checkout session
-- Stripe reports paid (its payment_status; an async payment method completes the checkout unpaid
-- and pays later). As for a paid Stripe attempt in 0136, an amount of zero is no payment.
create or replace function public.black_2026_stripe_payment(p public.billing_attempts)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    p.provider = 'stripe'
      and p.status = 'approved'
      and p.provider_status = 'paid'
      and (p.amount is null or p.amount > 0)
      and p.event_type in (
        'invoice.paid', 'invoice.payment_succeeded',
        'checkout.session.completed', 'checkout.session.async_payment_succeeded'
      ),
    false
  );
$$;

revoke all on function public.black_2026_stripe_payment(public.billing_attempts) from public, anon, authenticated;
grant execute on function public.black_2026_stripe_payment(public.billing_attempts) to service_role;

-- The account of a Stripe payment row. stripe-webhook records an invoice with its subscription and
-- customer only: the subscription's checkout and lifecycle rows carry the account
-- (client_reference_id, the subscription metadata), else the one profile with that customer.
create or replace function public.black_2026_stripe_account(p public.billing_attempts)
returns uuid
language sql
stable
set search_path = ''
as $$
  select coalesce(
    p.user_id,
    (
      select attempt.user_id
      from public.billing_attempts attempt
      where attempt.provider = 'stripe'
        and attempt.subscription_id = p.subscription_id
        and attempt.user_id is not null
      order by attempt.created_at
      limit 1
    ),
    (
      select (array_agg(profile.id))[1]
      from public.profiles profile
      where profile.stripe_customer_id = p.customer_id
      having count(*) = 1
    )
  );
$$;

revoke all on function public.black_2026_stripe_account(public.billing_attempts) from public, anon, authenticated;
grant execute on function public.black_2026_stripe_account(public.billing_attempts) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Where a confirmed payment lands. Only the server writes these tables (no client policy, no
-- client UPDATE on profiles since 0169); the triggers still act only for the server roles, so a role
-- added later cannot mint the frame.

-- 3a. Asaas, AbacatePay and Woovi: one billing_webhook_events row per paid grant. The checkout alias
-- of an Asaas payment is the same payment and grants nothing.
-- recorded_at keeps the moment the server recorded a row: created_at is the payment's own time for a
-- late row, and grant_asaas_payment moves it to the payment's day right after the webhook records
-- it. The backfill (4) leaves the rows this trigger judged alone.
alter table public.billing_webhook_events add column if not exists recorded_at timestamptz;
alter table public.billing_webhook_events alter column recorded_at set default now();

create or replace function public.black_2026_frame_after_web_grant()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('postgres', 'service_role') then
    return null;
  end if;
  -- Recorded by this transaction (the column default, or a payment Asaas dates later today): now.
  -- Recorded late, with the payment's own time: that time.
  if public.black_2026_frame_window_open(least(new.created_at, now())) then
    perform public.award_black_2026_frame(new.user_id);
    perform public.award_black_2026_frame(public.black_2026_gift_payer(new.provider, new.event_id, new.user_id));
  end if;
  return null;
exception when others then
  raise warning '[black-2026-frame] web grant check failed for %: % (%)', new.user_id, sqlerrm, sqlstate;
  return null;
end;
$$;

revoke all on function public.black_2026_frame_after_web_grant() from public, anon, authenticated;

drop trigger if exists black_2026_frame_after_web_grant on public.billing_webhook_events;
create trigger black_2026_frame_after_web_grant
  after insert on public.billing_webhook_events
  for each row
  when (new.provider in ('asaas', 'abacatepay', 'woovi')
    and new.user_id is not null
    and new.event_type is distinct from 'CHECKOUT_PAYMENT_ALIAS')
  execute function public.black_2026_frame_after_web_grant();

-- 3b. The stores write the profile: an active subscription on a transaction the profile did not hold
-- as active (a purchase, a renewal, an upgrade, a recovered payment), received while the window is
-- open. The same transaction validated again does not count.
create or replace function public.black_2026_frame_after_profile_change()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_store text;
begin
  if current_user not in ('postgres', 'service_role') or new.paid is not true then
    return null;
  end if;
  v_store := public.black_2026_store_transaction(new);
  if v_store is not null
    and (tg_op = 'INSERT' or v_store is distinct from public.black_2026_store_transaction(old))
    and public.black_2026_frame_window_open(now()) then
    perform public.award_black_2026_frame(new.id);
  end if;
  return null;
exception when others then
  raise warning '[black-2026-frame] profile check failed for %: % (%)', new.id, sqlerrm, sqlstate;
  return null;
end;
$$;

revoke all on function public.black_2026_frame_after_profile_change() from public, anon, authenticated;

drop trigger if exists black_2026_frame_after_profile_change on public.profiles;
create trigger black_2026_frame_after_profile_change
  after insert or update of paid, native_store_platform, native_subscription_status,
    native_subscription_expires_at, apple_transaction_id, google_order_id
  on public.profiles
  for each row
  when (new.paid is true)
  execute function public.black_2026_frame_after_profile_change();

-- 3c. Payment rows of billing_attempts:
--   * a Black Friday offer, whenever it is paid: both webhooks approve its payment row with the plan
--     it was sold as (the same rows membership_promo_purchased reads);
--   * Stripe: a paid invoice or a paid checkout, at the event's creation time (the row's created_at).
create or replace function public.black_2026_frame_after_paid_attempt()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('postgres', 'service_role') then
    return null;
  end if;
  if new.plan like 'black-2026-%' then
    perform public.award_black_2026_frame(new.user_id);
  elsif public.black_2026_stripe_payment(new) and public.black_2026_frame_window_open(new.created_at) then
    perform public.award_black_2026_frame(public.black_2026_stripe_account(new));
  end if;
  return null;
exception when others then
  raise warning '[black-2026-frame] payment row check failed for %: % (%)', new.user_id, sqlerrm, sqlstate;
  return null;
end;
$$;

revoke all on function public.black_2026_frame_after_paid_attempt() from public, anon, authenticated;

drop trigger if exists black_2026_frame_after_paid_attempt on public.billing_attempts;
create trigger black_2026_frame_after_paid_attempt
  after insert or update of status, plan, user_id, provider_status, event_type, amount, created_at
  on public.billing_attempts
  for each row
  when (new.status = 'approved' and (new.plan like 'black-2026-%' or new.provider = 'stripe'))
  execute function public.black_2026_frame_after_paid_attempt();

-- ---------------------------------------------------------------------------
-- 4. Backfill: the payments of the window that arrived before this migration (0178 opens the window
-- when it runs, possibly earlier). Idempotent; returns how many frames it granted.
--   a. every paid Black Friday offer;
--   b. Asaas, AbacatePay and Woovi grants of the window, and the payers of the gifts among them,
--      by the rule of 3a. Only the rows recorded before 3a existed (recorded_at null): 3a judged
--      every later row when the server recorded it, and Asaas keeps only the payment's day there;
--   c. Stripe invoices and checkouts paid in the window;
--   d. store subscriptions whose current transaction the server first saw inside the window.

create or replace function public.backfill_black_2026_frames()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not exists (
    select 1 from public.membership_promos promo
    where promo.key like 'black-2026-%' and promo.starts_at is not null and promo.starts_at <= now()
  ) then
    return 0;
  end if;

  with store_first_seen as (
    select attempt.provider, attempt.payment_id, min(attempt.created_at) as first_seen
    from public.billing_attempts attempt
    where attempt.provider in ('apple', 'google') and attempt.payment_id is not null
    group by attempt.provider, attempt.payment_id
  ), web as (
    select event.provider, event.event_id, event.user_id
    from public.billing_webhook_events event
    where event.provider in ('asaas', 'abacatepay', 'woovi')
      and event.user_id is not null
      and event.event_type is distinct from 'CHECKOUT_PAYMENT_ALIAS'
      and event.recorded_at is null
      and public.black_2026_frame_window_open(least(event.created_at, now()))
  ), earned as (
    select attempt.user_id
    from public.billing_attempts attempt
    where attempt.status = 'approved' and attempt.plan like 'black-2026-%'
    union
    select web.user_id from web
    union
    select public.black_2026_gift_payer(web.provider, web.event_id, web.user_id) from web
    union
    select public.black_2026_stripe_account(attempt)
    from public.billing_attempts attempt
    where attempt.provider = 'stripe'
      and public.black_2026_stripe_payment(attempt)
      and public.black_2026_frame_window_open(attempt.created_at)
    union
    select profile.id
    from public.profiles profile
    join store_first_seen seen
      on seen.provider = profile.native_store_platform
      and seen.payment_id = public.black_2026_store_transaction(profile)
    where profile.paid is true
      and public.black_2026_frame_window_open(seen.first_seen)
  )
  insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank)
  select account.id, 'black_2026', 'black-2026', null
  from earned
  join auth.users account on account.id = earned.user_id
  on conflict (user_id, medal_key, season_key) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.backfill_black_2026_frames() from public, anon, authenticated;
grant execute on function public.backfill_black_2026_frames() to service_role;

select public.backfill_black_2026_frames();

commit;
