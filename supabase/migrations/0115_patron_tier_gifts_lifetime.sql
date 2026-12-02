-- Patrono tier, gift purchases and the time-boxed lifetime promo.
-- The server owns every price, every eligibility rule and every clock. The front end only asks.
-- This file is idempotent. You can run it again on the dashboard without side effects.

begin;

-- ---------------------------------------------------------------------------
-- 1. The second membership clock.

alter table public.profiles
  add column if not exists patron_until timestamptz,
  -- The card plan the Asaas subscription now bills. An upgrade rewrites it.
  add column if not exists asaas_plan text,
  -- A PIX mandate the player authorized to replace the current one. It swaps in on activation.
  add column if not exists pending_upgrade_subscription_id text;

revoke update (patron_until, asaas_plan, pending_upgrade_subscription_id)
  on public.profiles from anon, authenticated;

create index if not exists profiles_patron_until_idx
  on public.profiles (patron_until) where patron_until is not null;

-- A lifetime purchase writes this timestamp on both clocks. TypeScript mirrors it in
-- `_shared/brPlans.ts` (LIFETIME_UNTIL) and `src/membershipTiers.ts`.
create or replace function public.membership_lifetime_until()
returns timestamptz
language sql
immutable
as $$
  select timestamptz '2999-12-31T00:00:00Z';
$$;

grant execute on function public.membership_lifetime_until() to service_role;

-- Patrono never grants access on its own. The member clock always runs at least as long.
create or replace function public.is_patron(p profiles)
returns boolean
language sql
stable
set search_path = public
as $$
  select public.is_member(p) and p.patron_until is not null and p.patron_until > now();
$$;

revoke execute on function public.is_patron(profiles) from public, anon, authenticated;
grant execute on function public.is_patron(profiles) to service_role;

create or replace function public.membership_tier(p profiles)
returns text
language sql
stable
set search_path = public
as $$
  select case
    when public.is_patron(p) then 'patron'
    when public.is_member(p) then 'member'
    else 'free'
  end;
$$;

revoke execute on function public.membership_tier(profiles) from public, anon, authenticated;
grant execute on function public.membership_tier(profiles) to service_role;

-- ---------------------------------------------------------------------------
-- 2. One SQL catalog of prices. No other SQL statement holds a price literal.
-- `tests/membership-tiers.test.ts` asserts these rows equal `_shared/brPlans.ts`.

create or replace function public.membership_plan_catalog()
returns table (
  plan text,
  method text,
  tier text,
  amount numeric,
  access_days integer,
  gift boolean,
  lifetime boolean,
  recurring boolean,
  eligibility text
)
language sql
immutable
as $$
  select *
  from (values
    ('card',                                 'card', 'member',  10::numeric,    33, false, false, true,  'any'),
    ('pix',                                  'pix',  'member',  12::numeric,    33, false, false, false, 'any'),
    ('pix-recurring',                        'pix',  'member',  10::numeric,    33, false, false, true,  'any'),
    ('card-annual',                          'card', 'member',  90::numeric,   370, false, false, true,  'any'),
    ('pix-annual',                           'pix',  'member',  90::numeric,   370, false, false, false, 'any'),
    ('patron-card',                          'card', 'patron',  30::numeric,    33, false, false, true,  'any'),
    ('patron-card-lifetime-member',          'card', 'patron',  20::numeric,    33, false, false, true,  'lifetime-member'),
    ('patron-pix',                           'pix',  'patron',  36::numeric,    33, false, false, false, 'any'),
    ('patron-pix-recurring',                 'pix',  'patron',  30::numeric,    33, false, false, true,  'any'),
    ('patron-pix-lifetime-member',           'pix',  'patron',  24::numeric,    33, false, false, false, 'lifetime-member'),
    ('patron-pix-recurring-lifetime-member', 'pix',  'patron',  20::numeric,    33, false, false, true,  'lifetime-member'),
    ('patron-upgrade-pix',                   'pix',  'patron',  30::numeric,    33, false, false, false, 'recurring-member'),
    ('gift-pix',                             'pix',  'member',  12::numeric,    33, true,  false, false, 'any'),
    ('gift-patron-pix',                      'pix',  'patron',  36::numeric,    33, true,  false, false, 'any'),
    ('lifetime-member',                      'pix',  'member',  90::numeric, 20000, false, true,  false, 'promo'),
    ('lifetime-patron',                      'pix',  'patron', 270::numeric, 20000, false, true,  false, 'promo')
  ) as catalog(plan, method, tier, amount, access_days, gift, lifetime, recurring, eligibility);
$$;

grant execute on function public.membership_plan_catalog() to service_role;

create or replace function public.woovi_plan_keys()
returns text[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(plan order by plan), array[]::text[])
  from public.membership_plan_catalog()
  where method = 'pix';
$$;

grant execute on function public.woovi_plan_keys() to service_role;

create or replace function public.woovi_recurring_plan_keys()
returns text[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(plan order by plan), array[]::text[])
  from public.membership_plan_catalog()
  where method = 'pix' and recurring;
$$;

grant execute on function public.woovi_recurring_plan_keys() to service_role;

-- ---------------------------------------------------------------------------
-- 2b. Pro-rata upgrade from Membro to Patrono. One function owns the arithmetic; the quote RPC and
-- the checkout claim both call it, so the price a player sees is the price the server charges.
-- Lifetime plans never take a credit.

create or replace function public.membership_upgrade_plans()
returns text[]
language sql
immutable
as $$
  select array['patron-pix', 'patron-pix-lifetime-member', 'patron-upgrade-pix'];
$$;

grant execute on function public.membership_upgrade_plans() to service_role;

-- Which member rail the player is upgrading away from. A recurring rail wins over a one-off clock.
create or replace function public.membership_upgrade_from(p profiles)
returns text
language sql
stable
set search_path = public
as $$
  select case
    when not public.is_member(p) then null
    when p.asaas_subscription_id is not null and p.asaas_canceled is not true then 'card'
    when p.woovi_subscription_id is not null and p.woovi_canceled is not true then 'pix-recurring'
    when p.paid_until is not null and p.paid_until <> public.membership_lifetime_until() then 'pix'
    else null
  end;
$$;

revoke execute on function public.membership_upgrade_from(profiles) from public, anon, authenticated;
grant execute on function public.membership_upgrade_from(profiles) to service_role;

create or replace function public.membership_upgrade_credit(p profiles, p_plan text)
returns table (credit_days integer, credit_brl numeric, charged_brl numeric)
language plpgsql
stable
set search_path = public
as $$
declare
  v_amount numeric;
  v_basis numeric;
  v_floor numeric;
  v_days integer;
  v_credit numeric;
begin
  select catalog.amount into v_amount
  from public.membership_plan_catalog() catalog
  where catalog.plan = p_plan;
  if not found then
    return;
  end if;

  -- No credit outside the upgrade plans, and never for a lifetime purchase.
  if not (p_plan = any (public.membership_upgrade_plans())) then
    return query select 0, 0::numeric, v_amount;
    return;
  end if;

  -- A recurring member paid R$10 for the running month; a one-off member paid R$12 for 30 days.
  if p_plan = 'patron-upgrade-pix' then
    v_basis := 10;
    v_floor := 5;
  else
    v_basis := 12;
    v_floor := 12;
  end if;

  if p.paid_until is null
     or p.paid_until = public.membership_lifetime_until()
     or p.paid_until <= now()
     or public.is_member(p) is not true then
    v_days := 0;
  else
    v_days := least(ceil(extract(epoch from (p.paid_until - now())) / 86400)::integer, 33);
  end if;

  -- Round the credit DOWN to cents. Divide by 30 LAST: a pre-divided daily rate truncates in
  -- numeric (10/30 = 0.333...) and would quietly credit R$4.99 instead of R$5.00 for 15 days.
  v_credit := floor(v_days * v_basis * 100 / 30) / 100;
  return query select v_days, v_credit, greatest(v_amount - v_credit, v_floor);
end;
$$;

revoke execute on function public.membership_upgrade_credit(profiles, text) from public, anon, authenticated;
grant execute on function public.membership_upgrade_credit(profiles, text) to service_role;

-- What the paywall shows. It never exposes a clock the caller does not already own.
create or replace function public.membership_upgrade_quote()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_from text;
  v_plans jsonb := '[]'::jsonb;
  v_plan text;
  v_credit record;
  v_days integer := 0;
  v_credit_brl numeric := 0;
begin
  if auth.uid() is null then
    raise exception 'not-authenticated' using errcode = '42501';
  end if;
  select * into v_profile from public.profiles where id = auth.uid();
  if not found then
    return jsonb_build_object('from', null, 'creditDays', 0, 'creditBrl', 0, 'plans', '[]'::jsonb);
  end if;
  v_from := public.membership_upgrade_from(v_profile);

  foreach v_plan in array public.membership_upgrade_plans() loop
    -- Only offer the rail the player can actually use.
    continue when v_plan = 'patron-upgrade-pix' and coalesce(v_from, '') not in ('card', 'pix-recurring');
    continue when v_plan <> 'patron-upgrade-pix' and coalesce(v_from, '') in ('card', 'pix-recurring');
    continue when v_plan = 'patron-pix-lifetime-member'
      and coalesce(v_profile.paid_until, timestamptz '-infinity') <> public.membership_lifetime_until();
    continue when v_plan = 'patron-pix'
      and v_profile.paid_until = public.membership_lifetime_until();

    select * into v_credit from public.membership_upgrade_credit(v_profile, v_plan);
    v_plans := v_plans || jsonb_build_object(
      'key', v_plan,
      'amountBrl', (select amount from public.membership_plan_catalog() where plan = v_plan),
      'chargedBrl', v_credit.charged_brl
    );
    v_days := greatest(v_days, v_credit.credit_days);
    v_credit_brl := greatest(v_credit_brl, v_credit.credit_brl);
  end loop;

  return jsonb_build_object(
    'from', v_from,
    'creditDays', v_days,
    'creditBrl', v_credit_brl,
    'plans', v_plans
  );
end;
$$;

revoke execute on function public.membership_upgrade_quote() from public, anon;
grant execute on function public.membership_upgrade_quote() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Checkout attempts carry the tier, the lifetime flag and the gift recipient.

alter table public.billing_attempts
  add column if not exists beneficiary_user_id uuid references auth.users(id) on delete set null,
  add column if not exists gift_message text,
  add column if not exists tier text not null default 'member',
  add column if not exists lifetime boolean not null default false,
  -- Pro-rata evidence for the admin dashboard. `amount` already holds what the player was charged.
  add column if not exists credit_brl numeric,
  add column if not exists credit_days integer,
  add column if not exists upgrade_from text;

alter table public.billing_attempts
  drop constraint if exists billing_attempts_upgrade_from_check;
alter table public.billing_attempts
  add constraint billing_attempts_upgrade_from_check
  check (upgrade_from is null or upgrade_from in ('pix', 'card', 'pix-recurring'));

alter table public.billing_attempts
  drop constraint if exists billing_attempts_tier_check;
alter table public.billing_attempts
  add constraint billing_attempts_tier_check check (tier in ('member', 'patron'));

alter table public.billing_attempts
  drop constraint if exists billing_attempts_gift_message_check;
alter table public.billing_attempts
  add constraint billing_attempts_gift_message_check check (char_length(gift_message) <= 140);

create index if not exists billing_attempts_beneficiary_idx
  on public.billing_attempts (beneficiary_user_id) where beneficiary_user_id is not null;

-- ---------------------------------------------------------------------------
-- 4. The lifetime promo. A closed promo has a null start.

create table if not exists public.membership_promos (
  key text primary key,
  tier text not null check (tier in ('member', 'patron')),
  amount_brl integer not null check (amount_brl > 0),
  quota integer not null check (quota > 0),
  sold integer not null default 0 check (sold >= 0),
  starts_at timestamptz,
  ends_at timestamptz
);

alter table public.membership_promos enable row level security;
revoke all on table public.membership_promos from public, anon, authenticated;
grant all on table public.membership_promos to service_role;

insert into public.membership_promos (key, tier, amount_brl, quota, starts_at, ends_at)
select catalog.plan, catalog.tier, catalog.amount::integer,
  case when catalog.tier = 'patron' then 50 else 200 end, null, null
from public.membership_plan_catalog() catalog
where catalog.lifetime
on conflict (key) do nothing;

create or replace function public.open_membership_promo(
  p_key text,
  p_starts_at timestamptz,
  p_ends_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_starts_at is not null and p_ends_at is not null and p_ends_at <= p_starts_at then
    raise exception 'billing-promo-window-invalid' using errcode = '22023';
  end if;
  update public.membership_promos set
    starts_at = p_starts_at,
    ends_at = p_ends_at
  where key = p_key;
  return found;
end;
$$;

revoke execute on function public.open_membership_promo(text, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.open_membership_promo(text, timestamptz, timestamptz) to service_role;

-- The public read never exposes the buyer list. It exposes only what the paywall must show.
create or replace function public.membership_promo_status()
returns table (
  key text,
  tier text,
  amount_brl integer,
  remaining integer,
  starts_at timestamptz,
  ends_at timestamptz,
  active boolean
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
      and promo.sold < promo.quota) as active
  from public.membership_promos promo
  order by promo.key;
$$;

grant execute on function public.membership_promo_status() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Gifts the recipient can read.

create table if not exists public.membership_gifts (
  id uuid primary key default gen_random_uuid(),
  payer_user_id uuid references auth.users(id) on delete set null,
  payer_key text,
  recipient_user_id uuid not null references auth.users(id) on delete cascade,
  plan text not null,
  tier text not null default 'member' check (tier in ('member', 'patron')),
  access_seconds integer not null check (access_seconds > 0),
  grant_key text not null,
  message text check (char_length(message) <= 140),
  created_at timestamptz not null default now(),
  seen_at timestamptz
);

create unique index if not exists membership_gifts_grant_key_idx
  on public.membership_gifts (grant_key);
create index if not exists membership_gifts_recipient_idx
  on public.membership_gifts (recipient_user_id, created_at desc);

alter table public.membership_gifts enable row level security;
revoke all on table public.membership_gifts from public, anon;
grant all on table public.membership_gifts to service_role;
grant select on table public.membership_gifts to authenticated;

drop policy if exists membership_gifts_recipient_read on public.membership_gifts;
create policy membership_gifts_recipient_read on public.membership_gifts
  for select to authenticated
  using (recipient_user_id = auth.uid());

-- Service role writes one row per gift grant. The unique grant key makes replays harmless.
create or replace function public.record_membership_gift(
  p_grant_key text,
  p_payer_user_id uuid,
  p_recipient_user_id uuid,
  p_plan text,
  p_tier text,
  p_access_seconds integer,
  p_message text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_payer_key text;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if nullif(btrim(p_grant_key), '') is null
     or p_recipient_user_id is null
     or p_tier not in ('member', 'patron')
     or p_access_seconds is null or p_access_seconds <= 0 then
    raise exception 'invalid membership gift' using errcode = '22000';
  end if;
  select user_key into v_payer_key from public.profiles where id = p_payer_user_id;
  insert into public.membership_gifts (
    payer_user_id, payer_key, recipient_user_id, plan, tier, access_seconds, grant_key, message
  ) values (
    p_payer_user_id, v_payer_key, p_recipient_user_id, p_plan, p_tier, p_access_seconds,
    btrim(p_grant_key), left(nullif(btrim(coalesce(p_message, '')), ''), 140)
  ) on conflict (grant_key) do nothing;
  return found;
end;
$$;

revoke execute on function public.record_membership_gift(text, uuid, uuid, text, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.record_membership_gift(text, uuid, uuid, text, text, integer, text)
  to service_role;

-- The recipient reads the payer's display name only. No UUID and no email ever leave this RPC.
create or replace function public.membership_my_gifts()
returns table (
  id uuid,
  payer_name text,
  tier text,
  days integer,
  message text,
  created_at timestamptz,
  seen_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select gift.id,
    coalesce(nullif(btrim(payer.display_name), ''), 'alguém') as payer_name,
    gift.tier,
    (gift.access_seconds / 86400)::integer as days,
    gift.message,
    gift.created_at,
    gift.seen_at
  from public.membership_gifts gift
  left join public.profiles payer on payer.id = gift.payer_user_id
  where gift.recipient_user_id = auth.uid()
  order by gift.created_at desc
  limit 50;
$$;

revoke execute on function public.membership_my_gifts() from public, anon;
grant execute on function public.membership_my_gifts() to authenticated, service_role;

create or replace function public.membership_gift_mark_seen(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not-authenticated' using errcode = '42501';
  end if;
  update public.membership_gifts set seen_at = coalesce(seen_at, now())
  where id = p_id and recipient_user_id = auth.uid();
  return found;
end;
$$;

revoke execute on function public.membership_gift_mark_seen(uuid) from public, anon;
grant execute on function public.membership_gift_mark_seen(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Woovi reconcile targets accept every PIX plan.

alter table public.woovi_reconcile_targets
  drop constraint if exists woovi_reconcile_targets_plan_check;
alter table public.woovi_reconcile_targets
  add constraint woovi_reconcile_targets_plan_check
  check (plan = any (public.woovi_plan_keys()));

create or replace function public.upsert_woovi_reconcile_target(
  p_correlation_id text,
  p_user_id uuid,
  p_plan text,
  p_provider_id text,
  p_state text,
  p_next_reconcile_at timestamptz default null,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or nullif(btrim(p_correlation_id), '') is null
    or not (p_plan = any (public.woovi_plan_keys()))
    or p_state not in ('pending', 'active', 'complete', 'canceled', 'error') then
    raise exception 'invalid woovi reconcile target' using errcode = '22000';
  end if;
  insert into public.woovi_reconcile_targets (
    correlation_id, user_id, plan, provider_id, state, next_reconcile_at,
    failures, last_error, updated_at
  ) values (
    p_correlation_id, p_user_id, p_plan, nullif(p_provider_id, ''), p_state,
    case when p_state in ('complete', 'canceled') then null else p_next_reconcile_at end,
    case when p_state = 'error' then 1 else 0 end,
    case when p_state = 'error' then left(coalesce(p_error, 'unknown-error'), 240) else null end,
    now()
  )
  on conflict on constraint woovi_reconcile_targets_pkey do update set
    provider_id = coalesce(excluded.provider_id, public.woovi_reconcile_targets.provider_id),
    state = case
      when excluded.state = 'canceled' then 'canceled'
      when public.woovi_reconcile_targets.state = 'canceled' then 'canceled'
      when excluded.state = 'complete' then 'complete'
      when public.woovi_reconcile_targets.state = 'complete' then 'complete'
      when excluded.state = 'pending' and public.woovi_reconcile_targets.state = 'active' then 'active'
      when excluded.state = 'error' and public.woovi_reconcile_targets.state = 'active' then 'active'
      else excluded.state
    end,
    next_reconcile_at = case
      when excluded.state in ('complete', 'canceled')
        or public.woovi_reconcile_targets.state in ('complete', 'canceled') then null
      when excluded.state in ('pending', 'error') and public.woovi_reconcile_targets.state = 'active'
        then public.woovi_reconcile_targets.next_reconcile_at
      else excluded.next_reconcile_at
    end,
    failures = case when excluded.state = 'error' then public.woovi_reconcile_targets.failures + 1 else 0 end,
    last_error = case when excluded.state = 'error' then excluded.last_error else null end,
    updated_at = now()
  where public.woovi_reconcile_targets.user_id = excluded.user_id
    and public.woovi_reconcile_targets.plan = excluded.plan;
  return found;
end;
$$;

revoke execute on function public.upsert_woovi_reconcile_target(text, uuid, text, text, text, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.upsert_woovi_reconcile_target(text, uuid, text, text, text, timestamptz, text)
  to service_role;

-- The reconcile queue repairs and claims every PIX plan, not only the two first ones.
create or replace function public.claim_woovi_reconcile_targets(
  p_limit integer,
  p_lease_token uuid,
  p_ttl_seconds integer default 90
)
returns table (
  correlation_id text,
  user_id uuid,
  plan text,
  provider_id text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_lease_token is null or p_limit < 1 or p_limit > 100 or p_ttl_seconds < 30 or p_ttl_seconds > 300 then
    raise exception 'invalid woovi reconcile claim' using errcode = '22000';
  end if;

  -- Repair targets from durable billing evidence on every run. This includes members whose local
  -- paid_until has expired; provider IDs, rather than current entitlement, drive reconciliation.
  insert into public.woovi_reconcile_targets (
    correlation_id, user_id, plan, provider_id, state, next_reconcile_at, updated_at
  )
  select latest.checkout_id, profile.id, latest.plan, profile.woovi_subscription_id,
    'active', now(), now()
  from public.profiles profile
  join lateral (
    select attempt.checkout_id, attempt.plan
    from public.billing_attempts attempt
    where attempt.provider = 'woovi'
      and attempt.user_id = profile.id
      and attempt.plan = any (public.woovi_recurring_plan_keys())
      and attempt.checkout_id is not null
      and attempt.subscription_id = profile.woovi_subscription_id
    order by attempt.updated_at desc, attempt.attempt_key desc
    limit 1
  ) latest on true
  where profile.woovi_subscription_id is not null
  on conflict on constraint woovi_reconcile_targets_pkey do update set
    provider_id = coalesce(excluded.provider_id, public.woovi_reconcile_targets.provider_id),
    state = case when public.woovi_reconcile_targets.state = 'canceled' then 'canceled' else 'active' end,
    next_reconcile_at = case
      when public.woovi_reconcile_targets.state = 'canceled' then null
      else coalesce(public.woovi_reconcile_targets.next_reconcile_at, now())
    end,
    updated_at = now();

  insert into public.woovi_reconcile_targets (
    correlation_id, user_id, plan, provider_id, state, next_reconcile_at, updated_at
  )
  select distinct on (attempt.checkout_id)
    attempt.checkout_id,
    attempt.user_id,
    attempt.plan,
    case
      when attempt.plan = any (public.woovi_recurring_plan_keys()) then attempt.subscription_id
      else attempt.payment_id
    end,
    case
      when attempt.plan = any (public.woovi_recurring_plan_keys()) and lower(attempt.status) = 'approved' then 'active'
      when lower(attempt.status) = 'approved' then 'complete'
      when lower(attempt.status) = 'error' then 'error'
      else 'pending'
    end,
    case
      when attempt.plan <> all (public.woovi_recurring_plan_keys()) and lower(attempt.status) = 'approved' then null
      else now()
    end,
    now()
  from public.billing_attempts attempt
  where attempt.provider = 'woovi'
    and attempt.user_id is not null
    and attempt.checkout_id is not null
    and attempt.plan = any (public.woovi_plan_keys())
    and lower(coalesce(attempt.status, '')) in ('started', 'approved', 'error')
  order by attempt.checkout_id, attempt.updated_at desc, attempt.attempt_key desc
  on conflict on constraint woovi_reconcile_targets_pkey do update set
    user_id = excluded.user_id,
    plan = excluded.plan,
    provider_id = coalesce(excluded.provider_id, public.woovi_reconcile_targets.provider_id),
    state = case
      when public.woovi_reconcile_targets.state in ('complete', 'canceled') then public.woovi_reconcile_targets.state
      when excluded.state = 'active' then 'active'
      else public.woovi_reconcile_targets.state
    end,
    next_reconcile_at = case
      when public.woovi_reconcile_targets.next_reconcile_at is null
        and public.woovi_reconcile_targets.state not in ('complete', 'canceled') then now()
      else public.woovi_reconcile_targets.next_reconcile_at
    end,
    updated_at = now();

  return query
  with due as (
    select target.correlation_id
    from public.woovi_reconcile_targets target
    where target.state in ('pending', 'active', 'error')
      and coalesce(target.next_reconcile_at, now()) <= now()
      and (target.lease_until is null or target.lease_until < now())
    order by target.next_reconcile_at nulls first, target.last_reconciled_at nulls first, target.correlation_id
    limit p_limit
    for update skip locked
  ), claimed as (
    update public.woovi_reconcile_targets target set
      lease_token = p_lease_token,
      lease_until = now() + make_interval(secs => p_ttl_seconds),
      updated_at = now()
    from due
    where target.correlation_id = due.correlation_id
    returning target.correlation_id, target.user_id, target.plan, target.provider_id
  )
  select claimed.correlation_id, claimed.user_id, claimed.plan, claimed.provider_id from claimed;
end;
$$;

revoke execute on function public.claim_woovi_reconcile_targets(integer, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.claim_woovi_reconcile_targets(integer, uuid, integer)
  to service_role;

-- One open PIX mandate per account, across every recurring PIX plan.
drop index if exists public.billing_attempts_woovi_open_recurring_idx;
create unique index if not exists billing_attempts_woovi_open_mandate_idx
  on public.billing_attempts (user_id)
  where provider = 'woovi' and status = 'started' and attempt_key like 'attempt:%'
    and plan in ('pix-recurring', 'patron-pix-recurring', 'patron-pix-recurring-lifetime-member');

-- ---------------------------------------------------------------------------
-- 7. The checkout claim validates price, eligibility and the gift recipient in one transaction.

drop function if exists public.claim_woovi_checkout_attempt(text, uuid, text, text, text, numeric, timestamptz);
drop function if exists public.claim_woovi_checkout_attempt(text, uuid, text, text, text, numeric, timestamptz, text, text);

create function public.claim_woovi_checkout_attempt(
  p_attempt_key text,
  p_user_id uuid,
  p_email text,
  p_correlation_id text,
  p_plan text,
  p_amount numeric,
  p_expected_updated_at timestamptz default null,
  p_recipient text default null,
  p_gift_message text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan record;
  v_promo public.membership_promos%rowtype;
  v_profile public.profiles%rowtype;
  v_reference text;
  v_recipient_key text;
  v_beneficiary uuid;
  v_recipient_name text;
  v_message text;
  v_claimed boolean;
  v_credit record;
  v_charged numeric;
  v_upgrade_from text;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null
    or nullif(btrim(p_attempt_key), '') is null
    or nullif(btrim(p_correlation_id), '') is null then
    raise exception 'invalid woovi checkout attempt' using errcode = '22000';
  end if;

  select * into v_plan from public.membership_plan_catalog() where plan = p_plan and method = 'pix';
  if not found then
    raise exception 'billing-plan-unknown' using errcode = '22023';
  end if;
  select * into v_profile from public.profiles where id = p_user_id;

  -- The server prices every upgrade itself. The client's amount is never trusted for these plans.
  v_upgrade_from := public.membership_upgrade_from(v_profile);
  select * into v_credit from public.membership_upgrade_credit(v_profile, v_plan.plan);
  v_charged := v_credit.charged_brl;
  if not (v_plan.plan = any (public.membership_upgrade_plans())) then
    if p_amount is distinct from v_plan.amount then
      raise exception 'billing-plan-amount-mismatch' using errcode = '22023';
    end if;
    v_charged := v_plan.amount;
  end if;

  -- The upgrade rail plan exists only for a member who is still paying every month.
  if v_plan.eligibility = 'recurring-member' and coalesce(v_upgrade_from, '') not in ('card', 'pix-recurring') then
    raise exception 'billing-plan-not-eligible' using errcode = '22023';
  end if;

  -- The discounted patron prices exist only for an account that already owns a lifetime member clock.
  if v_plan.eligibility = 'lifetime-member'
    and coalesce(v_profile.paid_until, timestamptz '-infinity') <> public.membership_lifetime_until() then
    raise exception 'billing-plan-not-eligible' using errcode = '22023';
  end if;

  if v_plan.eligibility = 'promo' then
    select * into v_promo from public.membership_promos where key = v_plan.plan for update;
    if not found or v_promo.starts_at is null or now() < v_promo.starts_at
      or (v_promo.ends_at is not null and now() > v_promo.ends_at) then
      raise exception 'billing-promo-closed' using errcode = '22023';
    end if;
    if v_promo.sold >= v_promo.quota then
      raise exception 'billing-promo-sold-out' using errcode = '22023';
    end if;
  end if;

  v_message := nullif(btrim(coalesce(p_gift_message, '')), '');
  v_reference := lower(nullif(btrim(coalesce(p_recipient, '')), ''));
  if v_plan.gift then
    if v_reference is null then
      raise exception 'billing-gift-recipient-required' using errcode = '22023';
    end if;
    if v_message is not null and char_length(v_message) > 140 then
      raise exception 'billing-gift-message-too-long' using errcode = '22023';
    end if;
    -- A recipient is addressed by a public identifier only. The UUID never leaves this function.
    if v_reference ~ '^[0-9a-f]{64}$' then
      select id, display_name, user_key into v_beneficiary, v_recipient_name, v_recipient_key
      from public.profiles where user_key = v_reference;
    else
      select id, display_name, user_key into v_beneficiary, v_recipient_name, v_recipient_key
      from public.profiles where multiplayer_slug = v_reference;
    end if;
    if v_beneficiary is null then
      raise exception 'billing-gift-recipient-not-found' using errcode = '22023';
    end if;
    if v_beneficiary = p_user_id then
      raise exception 'billing-gift-self' using errcode = '22023';
    end if;
    v_recipient_name := coalesce(nullif(btrim(v_recipient_name), ''), left(coalesce(v_recipient_key, ''), 8));
  else
    if v_reference is not null then
      raise exception 'billing-gift-not-supported' using errcode = '22023';
    end if;
    v_message := null;
  end if;

  if p_expected_updated_at is null then
    insert into public.billing_attempts (
      provider, attempt_key, user_id, email, checkout_id, plan, status,
      provider_status, amount, currency, tier, lifetime, beneficiary_user_id, gift_message,
      credit_brl, credit_days, upgrade_from, updated_at
    ) values (
      'woovi', p_attempt_key, p_user_id, p_email, p_correlation_id, v_plan.plan, 'started',
      'CREATING', v_charged, 'BRL', v_plan.tier, v_plan.lifetime, v_beneficiary, v_message,
      v_credit.credit_brl, v_credit.credit_days,
      case when v_credit.credit_days > 0 then v_upgrade_from else null end, now()
    ) on conflict do nothing;
  else
    update public.billing_attempts set
      provider_status = 'CREATING',
      amount = v_charged,
      tier = v_plan.tier,
      lifetime = v_plan.lifetime,
      beneficiary_user_id = v_beneficiary,
      gift_message = v_message,
      credit_brl = v_credit.credit_brl,
      credit_days = v_credit.credit_days,
      upgrade_from = case when v_credit.credit_days > 0 then v_upgrade_from else null end,
      updated_at = now()
    where provider = 'woovi'
      and attempt_key = p_attempt_key
      and user_id = p_user_id
      and checkout_id = p_correlation_id
      and plan = v_plan.plan
      and updated_at = p_expected_updated_at;
  end if;
  v_claimed := found;

  return jsonb_build_object(
    'claimed', v_claimed,
    'tier', v_plan.tier,
    'lifetime', v_plan.lifetime,
    'gift', v_plan.gift,
    'recipientName', v_recipient_name,
    'amount', v_charged,
    'creditBrl', v_credit.credit_brl,
    'creditDays', v_credit.credit_days,
    'upgradeFrom', case when v_credit.credit_days > 0 then v_upgrade_from else null end
  );
end;
$$;

revoke execute on function public.claim_woovi_checkout_attempt(
  text, uuid, text, text, text, numeric, timestamptz, text, text
) from public, anon, authenticated;
grant execute on function public.claim_woovi_checkout_attempt(
  text, uuid, text, text, text, numeric, timestamptz, text, text
) to service_role;

-- ---------------------------------------------------------------------------
-- 8. One grant RPC serves both clocks.

drop function if exists public.grant_billing_entitlement(
  text, text, text, text, uuid, integer, timestamptz, jsonb
);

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

-- ---------------------------------------------------------------------------
-- 9. Asaas is the Brazilian card rail, so its grant carries the tier too.

drop function if exists public.grant_asaas_payment(
  uuid, text, text, text, text, text, timestamptz, integer, timestamptz, jsonb, boolean
);

create or replace function public.grant_asaas_payment(
  p_user_id uuid,
  p_payment_id text,
  p_checkout_id text,
  p_initial_payment_id text,
  p_event_id text,
  p_event_type text,
  p_payment_at timestamptz,
  p_access_seconds integer,
  p_renews_at timestamptz,
  p_profile_patch jsonb,
  p_recovery boolean default false,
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
  v_payment_event public.billing_webhook_events%rowtype;
  v_checkout_event public.billing_webhook_events%rowtype;
  v_payment_key text;
  v_checkout_key text;
  v_initial_payment_id text;
  v_patch jsonb := coalesce(p_profile_patch, '{}'::jsonb);
  v_payment_exists boolean;
  v_checkout_exists boolean := false;
  v_checkout_is_alias boolean := false;
  v_granted boolean;
  v_owner uuid;
  v_recovered_until timestamptz;
  v_paid_until timestamptz;
  v_patron_until timestamptz;
  v_lifetime_until timestamptz := public.membership_lifetime_until();
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;

  v_payment_key := 'payment:' || coalesce(nullif(btrim(p_payment_id), ''), '');
  v_checkout_key := case
    when nullif(btrim(p_checkout_id), '') is not null
      then 'checkout:' || btrim(p_checkout_id)
    else null
  end;
  v_initial_payment_id := nullif(btrim(p_initial_payment_id), '');

  if p_user_id is null
     or v_payment_key = 'payment:'
     or p_payment_at is null
     or p_access_seconds is null
     or p_access_seconds <= 0
     or coalesce(p_tier, 'member') not in ('member', 'patron')
     or jsonb_typeof(v_patch) <> 'object' then
    raise exception 'invalid Asaas payment grant' using errcode = '22000';
  end if;

  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    insert into public.profiles (id) values (p_user_id) on conflict (id) do nothing;
    select * into v_profile from public.profiles where id = p_user_id for update;
    if not found then
      raise exception 'profile-not-found' using errcode = 'P0002';
    end if;
  end if;

  select attempt.user_id into v_owner
  from public.billing_attempts attempt
  where attempt.provider = 'asaas'
    and attempt.attempt_key = v_payment_key
  for update;
  if found and v_owner is distinct from p_user_id then
    raise exception 'Asaas payment belongs to another user' using errcode = '22000';
  end if;

  if v_checkout_key is not null then
    select session.user_id into v_owner
    from public.asaas_checkout_sessions session
    where session.checkout_id = btrim(p_checkout_id)
    for update;
    if found and v_owner is distinct from p_user_id then
      raise exception 'Asaas checkout belongs to another user' using errcode = '22000';
    end if;
  end if;

  select * into v_payment_event
  from public.billing_webhook_events event
  where event.provider = 'asaas' and event.grant_key = v_payment_key
  for update;
  v_payment_exists := found;
  if v_payment_exists and v_payment_event.user_id is distinct from p_user_id then
    raise exception 'Asaas payment grant belongs to another user' using errcode = '22000';
  end if;

  if v_checkout_key is not null then
    select * into v_checkout_event
    from public.billing_webhook_events event
    where event.provider = 'asaas' and event.grant_key = v_checkout_key
    for update;
    v_checkout_exists := found;
    if v_checkout_exists and v_checkout_event.user_id is distinct from p_user_id then
      raise exception 'Asaas checkout grant belongs to another user' using errcode = '22000';
    end if;
    v_checkout_is_alias := v_checkout_exists and v_checkout_event.event_type = 'CHECKOUT_PAYMENT_ALIAS';
  end if;

  -- Convert only a proven initial-payment alias. The conversion itself does not grant access.
  if v_initial_payment_id = btrim(p_payment_id) and v_checkout_exists and not v_checkout_is_alias then
    if v_payment_exists then
      update public.billing_webhook_events event set
        event_id = coalesce(event.event_id, v_checkout_event.event_id),
        event_type = coalesce(event.event_type, v_checkout_event.event_type)
      where event.provider = 'asaas' and event.grant_key = v_payment_key;
    else
      insert into public.billing_webhook_events (
        provider, grant_key, event_id, event_type, user_id, created_at
      ) values (
        'asaas', v_payment_key, v_checkout_event.event_id, v_checkout_event.event_type,
        p_user_id, v_checkout_event.created_at
      );
    end if;
    update public.billing_webhook_events event set
      event_id = btrim(p_payment_id),
      event_type = 'CHECKOUT_PAYMENT_ALIAS'
    where event.provider = 'asaas' and event.grant_key = v_checkout_key;
    return false;
  end if;

  if v_payment_exists then return false; end if;

  if coalesce(p_recovery, false) is not true then
    v_granted := public.grant_billing_entitlement(
      'asaas',
      v_payment_key,
      p_event_id,
      p_event_type,
      p_user_id,
      p_access_seconds,
      p_renews_at,
      v_patch,
      coalesce(p_tier, 'member'),
      coalesce(p_lifetime, false)
    );
    if v_granted then
      update public.billing_webhook_events event set
        created_at = p_payment_at
      where event.provider = 'asaas'
        and event.grant_key = v_payment_key
        and event.user_id = p_user_id;
      if v_checkout_key is not null then
        insert into public.billing_webhook_events (
          provider, grant_key, event_id, event_type, user_id, created_at
        ) values (
          'asaas', v_checkout_key, btrim(p_payment_id), 'CHECKOUT_PAYMENT_ALIAS',
          p_user_id, p_payment_at
        ) on conflict (provider, grant_key) do nothing;
        if not found then
          select event.user_id into v_owner
          from public.billing_webhook_events event
          where event.provider = 'asaas'
            and event.grant_key = v_checkout_key;
          if v_owner is distinct from p_user_id then
            raise exception 'Asaas checkout grant belongs to another user' using errcode = '22000';
          end if;
        end if;
      end if;
      return true;
    end if;

    select event.user_id into v_owner
    from public.billing_webhook_events event
    where event.provider = 'asaas'
      and event.grant_key = v_payment_key;
    if found and v_owner is distinct from p_user_id then
      raise exception 'Asaas payment grant belongs to another user' using errcode = '22000';
    end if;
    return false;
  end if;

  insert into public.billing_webhook_events (
    provider, grant_key, event_id, event_type, user_id, created_at
  ) values (
    'asaas', v_payment_key, p_event_id, p_event_type, p_user_id, p_payment_at
  ) on conflict (provider, grant_key) do nothing;
  if not found then
    select event.user_id into v_owner
    from public.billing_webhook_events event
    where event.provider = 'asaas'
      and event.grant_key = v_payment_key;
    if v_owner is distinct from p_user_id then
      raise exception 'Asaas payment grant belongs to another user' using errcode = '22000';
    end if;
    return false;
  end if;

  v_recovered_until := p_payment_at + make_interval(secs => p_access_seconds);
  if coalesce(p_lifetime, false) then
    v_paid_until := v_lifetime_until;
  elsif v_profile.paid_until = v_lifetime_until then
    v_paid_until := v_lifetime_until;
  elsif v_profile.paid is true and v_profile.paid_until is null then
    -- A never-expiring member keeps an open member clock. A recovered payment must not close it.
    v_paid_until := null;
  else
    v_paid_until := greatest(coalesce(v_profile.paid_until, v_recovered_until), v_recovered_until);
  end if;

  if coalesce(p_tier, 'member') <> 'patron' then
    v_patron_until := v_profile.patron_until;
  elsif coalesce(p_lifetime, false) or v_profile.patron_until = v_lifetime_until then
    v_patron_until := v_lifetime_until;
  else
    v_patron_until := greatest(coalesce(v_profile.patron_until, v_recovered_until), v_recovered_until);
  end if;

  update public.profiles set
    paid = true,
    paid_until = v_paid_until,
    patron_until = v_patron_until,
    renews_at = case
      when asaas_canceled is true or v_recovered_until <= now() then renews_at
      else greatest(renews_at, p_renews_at)
    end,
    asaas_customer_id = coalesce(asaas_customer_id, nullif(v_patch->>'asaas_customer_id', '')),
    asaas_subscription_id = coalesce(asaas_subscription_id, nullif(v_patch->>'asaas_subscription_id', '')),
    asaas_checkout_id = coalesce(asaas_checkout_id, nullif(v_patch->>'asaas_checkout_id', ''))
  where id = p_user_id;

  if v_checkout_key is not null then
    insert into public.billing_webhook_events (
      provider, grant_key, event_id, event_type, user_id, created_at
    ) values (
      'asaas', v_checkout_key, btrim(p_payment_id), 'CHECKOUT_PAYMENT_ALIAS',
      p_user_id, p_payment_at
    ) on conflict (provider, grant_key) do nothing;
    if not found then
      select event.user_id into v_owner
      from public.billing_webhook_events event
      where event.provider = 'asaas' and event.grant_key = v_checkout_key;
      if v_owner is distinct from p_user_id then
        raise exception 'Asaas checkout grant belongs to another user' using errcode = '22000';
      end if;
    end if;
  end if;

  return true;
end;
$$;

revoke execute on function public.grant_asaas_payment(
  uuid, text, text, text, text, text, timestamptz, integer, timestamptz, jsonb, boolean, text, boolean
) from public, anon, authenticated;
grant execute on function public.grant_asaas_payment(
  uuid, text, text, text, text, text, timestamptz, integer, timestamptz, jsonb, boolean, text, boolean
) to service_role;

-- ---------------------------------------------------------------------------
-- 10. Deleted accounts keep their anonymous financial evidence, now with tier and gift flags.

create or replace function public.archive_deleted_payment_history(p_user_id uuid)
returns void language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_attempts jsonb;
  v_grants jsonb;
begin
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'provider', provider,
    'attemptKey', public.anonymous_billing_key(attempt_key),
    'paymentId', encode(digest(payment_id, 'sha256'), 'hex'),
    'checkoutId', encode(digest(checkout_id, 'sha256'), 'hex'),
    'status', status, 'providerStatus', provider_status, 'eventType', event_type,
    'plan', plan, 'amount', amount, 'currency', currency,
    'tier', tier, 'lifetime', lifetime,
    'gift', beneficiary_user_id is not null,
    'createdAt', created_at, 'updatedAt', updated_at
  ))), '[]'::jsonb) into v_attempts
  from public.billing_attempts where user_id = p_user_id;

  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'provider', provider, 'grantKey', public.anonymous_billing_key(grant_key),
    'eventType', event_type, 'createdAt', created_at
  ))), '[]'::jsonb) into v_grants
  from public.billing_webhook_events where user_id = p_user_id;

  if v_attempts <> '[]'::jsonb or v_grants <> '[]'::jsonb then
    insert into public.billing_deleted_payment_history(attempts, grants) values (v_attempts, v_grants);
  end if;
end;
$$;

revoke all on function public.archive_deleted_payment_history(uuid) from public, anon, authenticated;

commit;
