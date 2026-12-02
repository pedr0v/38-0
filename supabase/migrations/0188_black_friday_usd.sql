-- Black Friday 2026 outside Brazil (Pedro, 15/11, values confirmed on 16/11): the same three offers,
-- in US dollars, on the Stripe card rail (create-checkout):
--   * Membro anual: US$29 the first year, then US$45 a year;
--   * Patrono anual: US$89 the first year, then US$180 a year;
--   * Membro -> Patrono: US$7 the first month, then US$15 a month.
-- Brazil keeps 0178 (BRL, Pix and card). The native apps keep nothing.
--
-- One window and one kill switch for both currencies: the USD offers are dated by the same three
-- membership_promos rows (black-2026-*), which now also carry the USD prices. To change a price:
--   update public.membership_promos set amount_usd = 25 where key = 'black-2026-member-annual';
-- (create-checkout reads the row on every checkout and finds or creates the matching Stripe price and
-- once-only coupon itself.) To stop selling in USD only, leave Brazil running:
--   update public.membership_promos set amount_usd = null, renewal_usd = null where key like 'black-2026-%';
-- The 0178 kill switch (ends_at = now()) still stops everything, USD included.
--
-- An offer sells once per account whatever the currency: the USD plans share the promo key of the
-- BRL plans, so membership_promo_purchased() sees a purchase on either side.
--
-- The client only names a plan (black-2026-*-usd). SQL decides who may buy it, whether the window is
-- open and what it costs; create-checkout then checks the Stripe price and coupon against these
-- numbers before it opens a Checkout session.

begin;

-- ---------------------------------------------------------------------------
-- 1. The USD prices live on the promo rows. amount_usd is the first period (the year, or the month of
-- the upgrade); renewal_usd is what the subscription renews at. Both null: the offer does not sell in
-- USD. A discount is always a discount: the first period costs less than the renewal.

alter table public.membership_promos
  add column if not exists amount_usd integer,
  add column if not exists renewal_usd integer;

alter table public.membership_promos
  drop constraint if exists membership_promos_usd_prices;
alter table public.membership_promos
  add constraint membership_promos_usd_prices check (
    (amount_usd is null and renewal_usd is null)
    -- Spelled out: a check that evaluates to null passes, and one null price would make it null.
    or (amount_usd is not null and renewal_usd is not null and amount_usd > 0 and renewal_usd > amount_usd)
  );

-- Only rows that carry no USD price yet: a price an operator already set is never moved.
update public.membership_promos promo
set amount_usd = price.amount_usd, renewal_usd = price.renewal_usd
from (values
  ('black-2026-member-annual',  29,  45),
  ('black-2026-patron-annual',  89, 180),
  ('black-2026-patron-upgrade',  7,  15)
) as price(key, amount_usd, renewal_usd)
where promo.key = price.key and promo.amount_usd is null and promo.renewal_usd is null;

-- ---------------------------------------------------------------------------
-- 2. The USD plans. They are not rows of membership_plan_catalog(): that catalog is the BRL price
-- list every Brazilian charge reads (the Pix claim, the Asaas card offer), and a USD amount must
-- never reach those. TypeScript mirrors these in `_shared/stripeOffers.ts`.

-- The offer a USD plan sells, or null for any other plan.
create function public.membership_usd_plan_offer(p_plan text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_plan
    when 'black-2026-member-annual-usd' then 'member-annual'
    when 'black-2026-patron-annual-usd' then 'patron-annual'
    when 'black-2026-patron-upgrade-usd' then 'patron-upgrade'
  end;
$$;

revoke all on function public.membership_usd_plan_offer(text) from public, anon, authenticated;
grant execute on function public.membership_usd_plan_offer(text) to service_role;

-- 0178's mapping, with the USD plans on the promo row of their offer. membership_promo_once_key()
-- follows, so one purchase of an offer counts in both currencies.
create or replace function public.membership_plan_promo_key(p_plan text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_plan in ('lifetime-member', 'lifetime-patron') then p_plan
    when p_plan in ('black-2026-member-annual-card', 'black-2026-member-annual-pix',
                    'black-2026-member-annual-usd') then 'black-2026-member-annual'
    when p_plan in ('black-2026-patron-annual-card', 'black-2026-patron-annual-pix',
                    'black-2026-patron-annual-usd') then 'black-2026-patron-annual'
    when p_plan in ('black-2026-patron-upgrade-card', 'black-2026-patron-upgrade-pix',
                    'black-2026-patron-upgrade-usd') then 'black-2026-patron-upgrade'
  end;
$$;

revoke all on function public.membership_plan_promo_key(text) from public, anon, authenticated;
grant execute on function public.membership_plan_promo_key(text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Who may buy a USD offer. The rules of 0178 (membership_offer_ineligibility), for an account
-- that pays through Stripe: there the member clock is open (paid_until null) while Stripe says the
-- subscription is paid, and the subscription the account already pays is another Stripe
-- subscription, which stripe-webhook ends once the offer is paid.

create function public.membership_usd_offer_ineligibility(p profiles, p_offer text)
returns text
language plpgsql
stable
set search_path = public
as $$
declare
  v_member boolean := coalesce(public.is_member(p), false);
  v_patron boolean := coalesce(public.is_patron(p), false);
  v_lifetime_member boolean := coalesce(p.paid_until = public.membership_lifetime_until(), false);
  v_lifetime_patron boolean := coalesce(p.patron_until = public.membership_lifetime_until(), false);
begin
  if p_offer is null then
    return null;
  end if;
  if p_offer not in ('member-annual', 'patron-annual', 'patron-upgrade') then
    return 'billing-plan-not-eligible';
  end if;
  -- A Brazilian recurring rail (card on Asaas or AbacatePay, Pix Automático) would keep charging next
  -- to the Stripe subscription: this checkout cannot pause it. The store is refused before this
  -- function, with its own reason (membership_plan_ineligibility).
  if (p.asaas_subscription_id is not null and p.asaas_canceled is not true)
    or (p.woovi_subscription_id is not null and p.woovi_canceled is not true)
    or (p.abacatepay_subscription_id is not null and p.abacatepay_canceled is not true) then
    return 'billing-plan-not-eligible';
  end if;
  -- A timed member clock still running (a Pix period, a gift, a store period that will not renew).
  -- is_member() reads that clock, and Stripe never moves it: the account would pay a year and lose
  -- access the day the timed clock ends.
  if p.paid_until is not null and p.paid_until > now() and not v_lifetime_member then
    return 'billing-plan-not-eligible';
  end if;
  -- A member with an open clock that Stripe does not bill (granted by hand): the Stripe events of a
  -- new subscription would take that membership over, and end it with the subscription.
  if v_member and p.paid_until is null and p.stripe_customer_id is null then
    return 'billing-plan-not-eligible';
  end if;
  -- A Stripe member whose subscription renews in more than 45 days already paid a year (the member
  -- year of this campaign: Stripe sells no other). The offer would end that subscription, and the
  -- months already paid with it. The 45 days are the line of 0178.
  if v_member and p.paid_until is null and coalesce(p.renews_at > now() + interval '45 days', false) then
    return 'billing-plan-not-eligible';
  end if;

  if p_offer = 'member-annual' then
    -- Free accounts and monthly Stripe members. A Patrono or a lifetime member already has more.
    if v_patron or v_lifetime_member then
      return 'billing-plan-not-eligible';
    end if;
    return null;
  end if;

  if p_offer = 'patron-annual' then
    -- No second Patrono year for an account that already holds one (the 45 days of 0178).
    if v_lifetime_patron or coalesce(p.patron_until > now() + interval '45 days', false) then
      return 'billing-plan-not-eligible';
    end if;
    return null;
  end if;

  -- patron-upgrade: a member who pays every month through Stripe and has not turned the renewal off.
  if not v_member or v_patron or v_lifetime_member
    or p.stripe_customer_id is null or p.stripe_canceled is true then
    return 'billing-plan-not-eligible';
  end if;
  return null;
end;
$$;

revoke execute on function public.membership_usd_offer_ineligibility(profiles, text) from public, anon, authenticated;
grant execute on function public.membership_usd_offer_ineligibility(profiles, text) to service_role;

-- 0184's rules, with the USD plans. The order is the same for both currencies: an offer bought
-- before, then a store subscription that may still charge, then the offer rules. A USD plan is not in
-- the catalog, so the store check names it too. For every plan 0184 knew, each answer is the one of
-- 0184 (supabase/tests/black-friday-usd.sql compares the two bodies).
create or replace function public.membership_plan_ineligibility(p profiles, p_user_id uuid, p_plan text)
returns text
language plpgsql
stable
set search_path = public
as $$
declare
  v_key text := public.membership_promo_once_key(p_plan);
  v_usd_offer text := public.membership_usd_plan_offer(p_plan);
  v_error text;
begin
  if v_key is not null and public.membership_promo_purchased(p_user_id, v_key) then
    return 'billing-promo-already-used';
  end if;
  -- A plan for the account itself while its App Store or Google Play subscription may still charge:
  -- the store keeps charging next to it. A gift goes to another account and still sells.
  if public.membership_store_subscription_renews(p) and (v_usd_offer is not null or exists (
    select 1 from public.membership_plan_catalog() catalog
    where catalog.plan = p_plan and not catalog.gift
  )) then
    return 'billing-store-subscription-active';
  end if;
  if v_usd_offer is not null then
    return public.membership_usd_offer_ineligibility(p, v_usd_offer);
  end if;
  v_error := public.membership_offer_ineligibility(p, public.membership_plan_offer(p_plan));
  if v_error is not null or v_key is null then
    return v_error;
  end if;
  if v_key = 'black-2026-patron-annual' and coalesce(p.patron_until > now() + interval '45 days', false) then
    return 'billing-plan-not-eligible';
  end if;
  return null;
end;
$$;

revoke execute on function public.membership_plan_ineligibility(profiles, uuid, text) from public, anon, authenticated;
grant execute on function public.membership_plan_ineligibility(profiles, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. One open charge per account and offer (0178) also counts a Stripe Checkout session. It lives 60
-- minutes (create-checkout sets expires_at), like the hosted card checkout of Asaas. Stripe's
-- checkout.session.expired closes the row earlier; the 65 minutes are the backstop.

create or replace function public.membership_promo_open_charge(
  p_user_id uuid,
  p_promo_key text,
  p_except_attempt text default null
)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'provider', attempt.provider,
    'attemptKey', attempt.attempt_key,
    'plan', attempt.plan,
    'status', attempt.status,
    'checkoutId', attempt.checkout_id,
    'paymentId', attempt.payment_id,
    'providerStatus', attempt.provider_status,
    'createdAt', attempt.created_at,
    'updatedAt', attempt.updated_at,
    'checkoutUrl', attempt.context->>'checkoutUrl'
  )
  from public.billing_attempts attempt
  where attempt.user_id = p_user_id
    and attempt.plan like 'black-2026-%'
    and public.membership_plan_promo_key(attempt.plan) = p_promo_key
    and attempt.attempt_key is distinct from p_except_attempt
    and (
      (attempt.provider = 'woovi' and attempt.attempt_key like 'attempt:%' and attempt.status in ('started', 'error'))
      or (attempt.provider in ('asaas', 'stripe') and attempt.attempt_key like 'checkout:%' and attempt.status = 'started'
        and attempt.created_at > now() - interval '65 minutes')
    )
  order by attempt.created_at desc
  limit 1;
$$;

revoke all on function public.membership_promo_open_charge(uuid, text, text) from public, anon, authenticated;
grant execute on function public.membership_promo_open_charge(uuid, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. The USD offer. create-checkout asks this before it opens a Stripe Checkout session, and charges
-- exactly what it returns: `amountUsd` now (the renewal price minus a once-only coupon) and
-- `renewalUsd` on every renewal.

create function public.membership_usd_offer(p_user_id uuid, p_plan text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_offer text := public.membership_usd_plan_offer(p_plan);
  v_once_key text := public.membership_promo_once_key(p_plan);
  v_profile public.profiles%rowtype;
  v_promo public.membership_promos%rowtype;
  v_error text;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null then
    raise exception 'invalid usd offer' using errcode = '22000';
  end if;
  if v_offer is null or v_once_key is null then
    raise exception 'billing-plan-unknown' using errcode = '22023';
  end if;
  select * into v_profile from public.profiles where id = p_user_id;

  v_error := public.membership_plan_ineligibility(v_profile, p_user_id, p_plan);
  if v_error is not null then
    raise exception '%', v_error using errcode = '22023';
  end if;

  -- The window of 0178, read from the same row. A row without USD prices does not sell in USD.
  select * into v_promo from public.membership_promos where key = v_once_key;
  if not found or v_promo.starts_at is null or now() < v_promo.starts_at
    or (v_promo.ends_at is not null and now() > v_promo.ends_at)
    or v_promo.amount_usd is null or v_promo.renewal_usd is null then
    raise exception 'billing-promo-closed' using errcode = '22023';
  end if;
  if v_promo.sold >= v_promo.quota then
    raise exception 'billing-promo-sold-out' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'plan', p_plan,
    'offer', v_offer,
    'tier', v_promo.tier,
    'amountUsd', v_promo.amount_usd,
    'renewalUsd', v_promo.renewal_usd,
    'interval', case when v_offer = 'patron-upgrade' then 'month' else 'year' end,
    'promoKey', v_once_key,
    -- The Stripe customer the account pays through today. stripe-webhook ends that customer's
    -- subscriptions once this offer is paid, so the account never pays twice.
    'replaces', jsonb_strip_nulls(jsonb_build_object('stripe', v_profile.stripe_customer_id)),
    -- The open charge of this offer: create-checkout reuses its own session or refuses.
    'open', public.membership_promo_open_charge(p_user_id, v_once_key)
  );
end;
$$;

revoke execute on function public.membership_usd_offer(uuid, text) from public, anon, authenticated;
grant execute on function public.membership_usd_offer(uuid, text) to service_role;

-- The Stripe Checkout session of a USD offer, recorded under the per-account lock of the offer, the
-- same lock the Pix claim and record_card_offer_checkout take. create-checkout calls it right after
-- Stripe created the session. When another charge of the offer is open (two checkouts at once) or
-- the offer was paid meanwhile, it raises, and create-checkout expires the session it just created.
create function public.record_usd_offer_checkout(
  p_user_id uuid,
  p_plan text,
  p_checkout_id text,
  p_email text default null,
  p_checkout_url text default null,
  p_replaces jsonb default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_once_key text := public.membership_promo_once_key(p_plan);
  v_profile public.profiles%rowtype;
  v_promo public.membership_promos%rowtype;
  v_error text;
  v_context jsonb;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or nullif(btrim(coalesce(p_checkout_id, '')), '') is null then
    raise exception 'invalid usd offer checkout' using errcode = '22000';
  end if;
  if public.membership_usd_plan_offer(p_plan) is null or v_once_key is null then
    raise exception 'billing-plan-unknown' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('membership-promo:' || p_user_id::text || ':' || v_once_key, 0));

  select * into v_profile from public.profiles where id = p_user_id;
  v_error := public.membership_plan_ineligibility(v_profile, p_user_id, p_plan);
  if v_error is not null then
    raise exception '%', v_error using errcode = '22023';
  end if;
  if public.membership_promo_open_charge(p_user_id, v_once_key, 'checkout:' || p_checkout_id) is not null then
    raise exception 'billing-promo-pending' using errcode = '22023';
  end if;
  select * into v_promo from public.membership_promos where key = v_once_key;
  if not found or v_promo.amount_usd is null then
    raise exception 'billing-promo-closed' using errcode = '22023';
  end if;

  v_context := jsonb_strip_nulls(jsonb_build_object(
    'replaces', case when p_replaces is not null and jsonb_typeof(p_replaces) = 'object'
      and p_replaces <> '{}'::jsonb then p_replaces end,
    'checkoutUrl', nullif(btrim(coalesce(p_checkout_url, '')), '')
  ));
  -- An event the webhook already wrote for this session keeps its status; this adds the plan, the
  -- price and the context the webhook and the next checkout read.
  insert into public.billing_attempts (
    provider, attempt_key, user_id, email, checkout_id, plan, status, provider_status,
    amount, currency, tier, context, updated_at
  ) values (
    'stripe', 'checkout:' || p_checkout_id, p_user_id, p_email, p_checkout_id, p_plan, 'started',
    'open', v_promo.amount_usd, 'USD', v_promo.tier, nullif(v_context, '{}'::jsonb), now()
  )
  on conflict (provider, attempt_key) do update set
    user_id = excluded.user_id,
    email = coalesce(excluded.email, billing_attempts.email),
    checkout_id = excluded.checkout_id,
    plan = excluded.plan,
    amount = excluded.amount,
    currency = excluded.currency,
    tier = excluded.tier,
    context = nullif(coalesce(billing_attempts.context, '{}'::jsonb) || coalesce(excluded.context, '{}'::jsonb), '{}'::jsonb),
    updated_at = excluded.updated_at;
  return true;
end;
$$;

revoke execute on function public.record_usd_offer_checkout(uuid, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_usd_offer_checkout(uuid, text, text, text, text, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 6. The public status carries the USD prices and, for the signed-in account, whether it may buy the
-- USD offer (`eligible_usd`), next to the BRL answer of 0178. The site outside Brazil reads these;
-- old clients read the columns they know. New result columns need a drop.

drop function if exists public.membership_promo_status();

create function public.membership_promo_status()
returns table (
  key text,
  tier text,
  amount_brl integer,
  remaining integer,
  starts_at timestamptz,
  ends_at timestamptz,
  active boolean,
  eligible boolean,
  amount_usd integer,
  renewal_usd integer,
  eligible_usd boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select promo.key,
    promo.tier,
    promo.amount_brl,
    greatest(promo.quota - promo.sold, 0)::integer,
    promo.starts_at,
    promo.ends_at,
    (promo.starts_at is not null
      and now() >= promo.starts_at
      and (promo.ends_at is null or now() <= promo.ends_at)
      and promo.sold < promo.quota) as active,
    case when auth.uid() is null or promo.key not like 'black-2026-%' then null
      else public.membership_plan_ineligibility(
        (select account from public.profiles account where account.id = auth.uid()),
        auth.uid(),
        (select min(catalog.plan) from public.membership_plan_catalog() catalog
          where public.membership_plan_promo_key(catalog.plan) = promo.key)
      ) is null
    end as eligible,
    promo.amount_usd,
    promo.renewal_usd,
    case when auth.uid() is null or promo.amount_usd is null
        or public.membership_usd_plan_offer(promo.key || '-usd') is null then null
      else public.membership_plan_ineligibility(
        (select account from public.profiles account where account.id = auth.uid()),
        auth.uid(),
        promo.key || '-usd'
      ) is null
    end as eligible_usd
  from public.membership_promos promo
  order by promo.key;
$$;

revoke all on function public.membership_promo_status() from public;
grant execute on function public.membership_promo_status() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. A paid Stripe subscription owns the member clock, which stays open (paid_until null) while
-- Stripe says it is paid. Until now the Stripe branch of the grant never touched paid_until, so an
-- account whose timed clock had already run out (an old Pix month, a gift, a store subscription that
-- ended) paid a Stripe subscription and stayed out: is_member() reads paid_until first. A paid Stripe
-- event now clears a timed clock that already ended. A clock still running, and the lifetime clock,
-- stay as they are. The rest of the body is 0182's (the diff is in the pull request).

create or replace function public.grant_billing_entitlement(
  p_provider text,
  p_grant_key text,
  p_event_id text,
  p_event_type text,
  p_user_id uuid,
  p_access_seconds integer,
  p_renews_at timestamptz default null,
  p_profile_patch jsonb default '{}'::jsonb,
  p_tier text default 'member',
  p_lifetime boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_paid_until timestamptz;
  v_patron_until timestamptz;
  v_requested_paid_until timestamptz;
  v_requested_patron_until timestamptz;
  v_lifetime_until timestamptz := public.membership_lifetime_until();
  v_event_created bigint;
  v_paid boolean;
  v_preserve_membership boolean;
  v_promo_key text;
  v_promo public.membership_promos%rowtype;
  v_renewal boolean;
  v_renewal_floor timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_provider not in ('stripe', 'asaas', 'abacatepay', 'woovi')
     or nullif(btrim(p_grant_key), '') is null
     or p_user_id is null
     or coalesce(p_tier, 'member') not in ('member', 'patron') then
    raise exception 'invalid billing grant' using errcode = '22000';
  end if;

  if p_provider = 'stripe' then
    v_event_created := nullif(p_profile_patch->>'_stripe_event_created_at', '')::bigint;
    v_paid := nullif(p_profile_patch->>'_membership_paid', '')::boolean;
    if v_event_created is null or v_event_created <= 0 or v_paid is null then
      raise exception 'invalid stripe entitlement event' using errcode = '22000';
    end if;
  elsif p_access_seconds is null or p_access_seconds <= 0 then
    raise exception 'invalid billing grant' using errcode = '22000';
  end if;

  select * into v_profile
  from public.profiles
  where id = p_user_id
  for update;
  if not found then
    insert into public.profiles (id) values (p_user_id) on conflict (id) do nothing;
    select * into v_profile
    from public.profiles
    where id = p_user_id
    for update;
    if not found then
      raise exception 'profile-not-found' using errcode = 'P0002';
    end if;
  end if;

  insert into public.billing_webhook_events (
    provider, grant_key, event_id, event_type, user_id
  ) values (
    p_provider, p_grant_key, p_event_id, p_event_type, p_user_id
  ) on conflict (provider, grant_key) do nothing;
  if not found then return false; end if;

  if p_provider = 'stripe' then
    if v_profile.stripe_event_created_at is not null
       and v_event_created < v_profile.stripe_event_created_at then
      return false;
    end if;
    if v_profile.stripe_event_created_at is not null
       and v_event_created = v_profile.stripe_event_created_at then
      if v_paid is true then
        if v_profile.paid is true then return false; end if;
      else
        if v_profile.paid is not true then return false; end if;
      end if;
    end if;

    v_preserve_membership := v_paid is false
      and v_profile.paid_until is not null
      and public.is_member(v_profile);

    -- A Stripe patron subscription carries its own clock. Cancellation leaves it to run out.
    v_requested_patron_until := nullif(p_profile_patch->>'_membership_patron_until', '')::timestamptz;
    if v_paid is true and p_tier = 'patron' and v_requested_patron_until is not null then
      v_patron_until := greatest(coalesce(v_profile.patron_until, v_requested_patron_until), v_requested_patron_until);
    else
      v_patron_until := v_profile.patron_until;
    end if;

    update public.profiles set
      paid = case when v_preserve_membership then paid else v_paid end,
      -- 0188: a timed member clock that already ended no longer keeps a paying Stripe account out.
      paid_until = case
        when v_paid is true and paid_until is not null and paid_until <= now() then null
        else paid_until
      end,
      renews_at = p_renews_at,
      patron_until = v_patron_until,
      stripe_customer_id = coalesce(
        nullif(p_profile_patch->>'stripe_customer_id', ''),
        stripe_customer_id
      ),
      stripe_event_created_at = v_event_created
    where id = p_user_id;
    return true;
  end if;

  if p_provider = 'woovi' and p_profile_patch ? '_membership_paid_until' then
    v_requested_paid_until := nullif(p_profile_patch->>'_membership_paid_until', '')::timestamptz;
  end if;

  -- 0182: an installment of a Pix Automático subscription other than the first (the webhook sets
  -- `_membership_renewal`) buys the month after the running period. The grant key claimed above
  -- makes it count once. A lapsed period restarts from the payment, and never ends before one
  -- calendar month from now(), whatever the request says.
  v_renewal := p_provider = 'woovi' and coalesce(p_profile_patch->>'_membership_renewal', '') = 'true';
  if v_renewal then
    v_renewal_floor := greatest(
      v_requested_paid_until,
      (now() at time zone 'UTC' + interval '1 month') at time zone 'UTC'
    );
  end if;

  if coalesce(p_lifetime, false) then
    v_paid_until := v_lifetime_until;
  elsif v_profile.paid_until = v_lifetime_until then
    -- A lifetime clock never moves. Extending it would break lifetime detection.
    v_paid_until := v_lifetime_until;
  elsif v_profile.paid is true and v_profile.paid_until is null then
    -- A never-expiring member keeps an open member clock. Stripe members carry no paid_until, so a
    -- timed grant (a gift, or a patron month) must leave the clock open instead of closing it in 33
    -- days. The patron clock below still extends normally.
    v_paid_until := null;
  elsif coalesce(p_profile_patch->>'_membership_patron_until_sync', '') = 'true'
    and v_profile.paid_until is not null
    and v_profile.paid_until > now() then
    -- A pro-rata upgrade buys only the rest of the running cycle. The member subscription keeps
    -- renewing this clock, so the upgrade must not hand out another 33 free member days.
    v_paid_until := v_profile.paid_until;
  elsif v_renewal then
    -- One calendar month after the running period, with the three-day grace kept after it (the
    -- grace of wooviRecurringPeriod in _shared/woovi.ts). A null clock (no access yet) takes the floor.
    v_paid_until := greatest(
      v_renewal_floor,
      ((v_profile.paid_until at time zone 'UTC') - interval '3 days' + interval '1 month' + interval '3 days')
        at time zone 'UTC'
    );
  elsif v_requested_paid_until is not null and v_requested_paid_until > now() then
    v_paid_until := greatest(now(), coalesce(v_profile.paid_until, now()), v_requested_paid_until);
  else
    v_paid_until := greatest(now(), coalesce(v_profile.paid_until, now()))
      + make_interval(secs => p_access_seconds);
  end if;

  if p_tier <> 'patron' then
    v_patron_until := v_profile.patron_until;
  elsif coalesce(p_lifetime, false) then
    v_patron_until := v_lifetime_until;
  elsif v_profile.patron_until = v_lifetime_until then
    v_patron_until := v_lifetime_until;
  elsif coalesce(p_profile_patch->>'_membership_patron_until_sync', '') = 'true'
    and v_profile.paid_until is not null
    and v_profile.paid_until <> v_lifetime_until
    and v_profile.paid_until > now() then
    -- A pro-rata upgrade buys the REST of the running member cycle, not another full month. The
    -- credit already paid for those days, so the patron clock simply matches the member clock.
    v_patron_until := greatest(coalesce(v_profile.patron_until, v_profile.paid_until), v_profile.paid_until);
  elsif v_renewal then
    -- A patron installment renews the patron clock by the same rule.
    v_patron_until := greatest(
      v_renewal_floor,
      ((v_profile.patron_until at time zone 'UTC') - interval '3 days' + interval '1 month' + interval '3 days')
        at time zone 'UTC'
    );
  else
    v_requested_patron_until := nullif(p_profile_patch->>'_membership_patron_until', '')::timestamptz;
    if v_requested_patron_until is not null and v_requested_patron_until > now() then
      v_patron_until := greatest(now(), coalesce(v_profile.patron_until, now()), v_requested_patron_until);
    else
      v_patron_until := greatest(now(), coalesce(v_profile.patron_until, now()))
        + make_interval(secs => p_access_seconds);
    end if;
  end if;

  update public.profiles set
    paid = true,
    paid_until = v_paid_until,
    patron_until = v_patron_until,
    renews_at = coalesce(p_renews_at, renews_at),
    asaas_customer_id = coalesce(nullif(p_profile_patch->>'asaas_customer_id', ''), asaas_customer_id),
    asaas_subscription_id = coalesce(nullif(p_profile_patch->>'asaas_subscription_id', ''), asaas_subscription_id),
    asaas_checkout_id = coalesce(nullif(p_profile_patch->>'asaas_checkout_id', ''), asaas_checkout_id),
    abacatepay_customer_id = coalesce(nullif(p_profile_patch->>'abacatepay_customer_id', ''), abacatepay_customer_id),
    abacatepay_subscription_id = coalesce(nullif(p_profile_patch->>'abacatepay_subscription_id', ''), abacatepay_subscription_id),
    abacatepay_checkout_id = coalesce(nullif(p_profile_patch->>'abacatepay_checkout_id', ''), abacatepay_checkout_id),
    woovi_customer_id = coalesce(nullif(p_profile_patch->>'woovi_customer_id', ''), woovi_customer_id),
    woovi_subscription_id = case
      when nullif(p_profile_patch->>'woovi_subscription_id', '') is null then woovi_subscription_id
      when woovi_subscription_id is null
        or woovi_subscription_id = nullif(p_profile_patch->>'woovi_subscription_id', '')
        or woovi_canceled is true
        then nullif(p_profile_patch->>'woovi_subscription_id', '')
      else woovi_subscription_id
    end,
    woovi_charge_id = coalesce(nullif(p_profile_patch->>'woovi_charge_id', ''), woovi_charge_id),
    asaas_canceled = case
      when p_profile_patch ? 'asaas_canceled' then (p_profile_patch->>'asaas_canceled')::boolean
      else asaas_canceled
    end,
    abacatepay_canceled = case
      when p_profile_patch ? 'abacatepay_canceled' then (p_profile_patch->>'abacatepay_canceled')::boolean
      else abacatepay_canceled
    end,
    woovi_canceled = case
      when p_profile_patch ? 'woovi_canceled'
        and (
          nullif(p_profile_patch->>'woovi_subscription_id', '') is null
          or woovi_subscription_id is null
          or woovi_subscription_id = nullif(p_profile_patch->>'woovi_subscription_id', '')
          or woovi_canceled is true
        ) then (p_profile_patch->>'woovi_canceled')::boolean
      else woovi_canceled
    end
  where id = p_user_id;

  -- A promo sale counts in the same transaction. A race that oversells never blocks a paid grant.
  v_promo_key := nullif(p_profile_patch->>'_membership_promo_key', '');
  if coalesce(p_lifetime, false) and v_promo_key is not null then
    update public.membership_promos set sold = sold + 1
    where key = v_promo_key
    returning * into v_promo;
    if found and v_promo.sold > v_promo.quota then
      raise notice 'membership promo % oversold: % of %', v_promo_key, v_promo.sold, v_promo.quota;
    end if;
  end if;

  return true;
end;
$$;

revoke execute on function public.grant_billing_entitlement(
  text, text, text, text, uuid, integer, timestamptz, jsonb, text, boolean
) from public, anon, authenticated;
grant execute on function public.grant_billing_entitlement(
  text, text, text, text, uuid, integer, timestamptz, jsonb, text, boolean
) to service_role;

commit;
