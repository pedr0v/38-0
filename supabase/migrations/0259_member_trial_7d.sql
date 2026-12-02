-- 7-day free trial of the membership (owner decision, 19/11/2026). Contract: docs/member-trial.md.
--
-- An account that was never a member takes a recurring member plan and is a member at once, for
-- free; the first charge is 7 days later. One trial per account and one per payer (a keyed hash of
-- the CPF/CNPJ and of the card the provider stored; the document itself never reaches this
-- database). Half of the new visitors are offered it and half are not (`membership_trial_arms`),
-- and `membership_trial_report()` compares the two arms on the payments of `billing_payments`.
--
-- 1. The promo row `trial-7d` holds the window. It is born closed: nothing is offered until someone
--    opens it (admin dashboard, or `open_membership_promo('trial-7d', <start>, <end or null>)`).
-- 2. membership_trial_arms, membership_trials: RLS on, no grant to the browser roles.
-- 3. The rule: membership_trial_ineligibility(profile, user).
-- 4. Client RPCs: claim_membership_trial_arm, membership_trial_status. membership_promo_status()
--    (copied from 0188; only the `eligible` of the trial row is new) answers whether the offer
--    stands for the caller.
-- 5. Service-role RPCs of the checkouts: membership_trial_checkout, start_membership_trial,
--    cancel_membership_trial, membership_trial_reminders_due, membership_trial_report.
-- 6. converted_at follows the first approved payment of the trial's subscription (trigger on
--    billing_attempts).

-- ---------------------------------------------------------------------------
-- 1. The window.

insert into public.membership_promos (key, tier, amount_brl, quota, starts_at, ends_at)
values ('trial-7d', 'member', 10, 1000000, null, null)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Tables.

create table if not exists public.membership_trial_arms (
  user_id uuid primary key references auth.users(id) on delete cascade,
  variant text not null check (variant in ('trial', 'control')),
  cohort text not null check (cohort in ('new', 'existing')),
  assigned_at timestamptz not null default now()
);

alter table public.membership_trial_arms enable row level security;
revoke all on table public.membership_trial_arms from public, anon, authenticated;
grant all on table public.membership_trial_arms to service_role;

create table if not exists public.membership_trials (
  id bigint generated always as identity primary key,
  -- Kept without the account when it is deleted: the payer cannot start a second trial on a new one.
  user_id uuid references auth.users(id) on delete set null,
  provider text not null check (provider in ('asaas', 'woovi')),
  plan text not null,
  subscription_id text not null,
  payer_hash text,
  card_hash text,
  started_at timestamptz not null default now(),
  first_charge_at timestamptz not null,
  access_until timestamptz not null,
  canceled_at timestamptz,
  converted_at timestamptz,
  constraint membership_trials_subscription_unique unique (provider, subscription_id),
  constraint membership_trials_payer_hash_format check (payer_hash is null or payer_hash ~ '^[0-9a-f]{64}$'),
  constraint membership_trials_card_hash_format check (card_hash is null or card_hash ~ '^[0-9a-f]{64}$')
);

create unique index if not exists membership_trials_user_unique
  on public.membership_trials (user_id) where user_id is not null;
create unique index if not exists membership_trials_payer_unique
  on public.membership_trials (payer_hash) where payer_hash is not null;
create unique index if not exists membership_trials_card_unique
  on public.membership_trials (card_hash) where card_hash is not null;
create index if not exists membership_trials_first_charge_idx
  on public.membership_trials (first_charge_at) where canceled_at is null and converted_at is null;

-- membership_was_member reads it per account while the trial window is open.
create index if not exists billing_webhook_events_user_idx
  on public.billing_webhook_events (user_id) where user_id is not null;

alter table public.membership_trials enable row level security;
revoke all on table public.membership_trials from public, anon, authenticated;
grant all on table public.membership_trials to service_role;

-- ---------------------------------------------------------------------------
-- 3. The rule.

create or replace function public.membership_trial_plans()
returns text[]
language sql
immutable
set search_path = ''
as $$
  -- `pix-recurring` joins when the deferred start of PIX Automático (#141) is on main.
  select array['card']::text[];
$$;

revoke execute on function public.membership_trial_plans() from public, anon, authenticated;
grant execute on function public.membership_trial_plans() to service_role;

create or replace function public.membership_trial_window_open(p_at timestamptz default now())
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((
    select promo.starts_at is not null
      and p_at >= promo.starts_at
      and (promo.ends_at is null or p_at <= promo.ends_at)
      and promo.sold < promo.quota
    from public.membership_promos promo
    where promo.key = 'trial-7d'
  ), false);
$$;

revoke execute on function public.membership_trial_window_open(timestamptz) from public, anon, authenticated;
grant execute on function public.membership_trial_window_open(timestamptz) to service_role;

-- Ever a member, by any clock, grant or provider. A gift received, a Weekend prize and a lifetime
-- promo all leave a clock or a grant row; a Stripe subscriber leaves stripe_event_created_at; a store
-- subscriber leaves native_subscription_expires_at.
create or replace function public.membership_was_member(p public.profiles)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(p.paid, false)
    or p.paid_until is not null
    or p.patron_until is not null
    or p.stripe_event_created_at is not null
    or p.native_subscription_expires_at is not null
    or exists (select 1 from public.billing_webhook_events grant_row where grant_row.user_id = p.id);
$$;

revoke execute on function public.membership_was_member(public.profiles) from public, anon, authenticated;
grant execute on function public.membership_was_member(public.profiles) to service_role;

-- Null when the trial is offered to this account now, else why not (docs/member-trial.md).
create or replace function public.membership_trial_ineligibility(p public.profiles, p_user_id uuid)
returns text
language plpgsql
stable
set search_path = ''
as $$
begin
  if not public.membership_trial_window_open() then
    return 'billing-trial-closed';
  end if;
  if p_user_id is null or not exists (
    select 1 from public.membership_trial_arms arm
    where arm.user_id = p_user_id and arm.variant = 'trial'
  ) then
    return 'billing-trial-not-offered';
  end if;
  if exists (select 1 from public.membership_trials trial where trial.user_id = p_user_id) then
    return 'billing-trial-used';
  end if;
  if p.id is not null and public.membership_was_member(p) then
    return 'billing-trial-not-new';
  end if;
  if p.id is not null and public.membership_store_subscription_renews(p) then
    return 'billing-store-subscription-active';
  end if;
  return null;
end;
$$;

revoke execute on function public.membership_trial_ineligibility(public.profiles, uuid) from public, anon, authenticated;
grant execute on function public.membership_trial_ineligibility(public.profiles, uuid) to service_role;

-- The first charge: noon in Brasília, 7 calendar days after the day of p_at there. The provider
-- charges on a calendar day of its account, so the date is what matters; noon keeps it on that day
-- in every time zone a page may print it in.
create or replace function public.membership_trial_first_charge(p_at timestamptz default now())
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select (((p_at at time zone 'America/Sao_Paulo')::date + 7) + time '12:00') at time zone 'America/Sao_Paulo';
$$;

revoke execute on function public.membership_trial_first_charge(timestamptz) from public, anon, authenticated;
grant execute on function public.membership_trial_first_charge(timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Client RPCs.

-- The arm of the caller, stored once: the first claim wins and every device follows it. An account
-- created before the window opened is in the announcement audience: always offered, outside the
-- comparison. A closed window stores nothing.
create or replace function public.claim_membership_trial_arm(p_variant text, p_cohort text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_starts timestamptz;
  v_created timestamptz;
  v_variant text := p_variant;
  v_cohort text := p_cohort;
  v_arm public.membership_trial_arms%rowtype;
begin
  if v_user is null then
    raise exception 'not-authenticated' using errcode = '42501';
  end if;
  if coalesce(v_variant, '') not in ('trial', 'control') or coalesce(v_cohort, '') not in ('new', 'existing') then
    raise exception 'invalid trial arm' using errcode = '22000';
  end if;
  if not public.membership_trial_window_open() then
    return null;
  end if;
  select promo.starts_at into v_starts from public.membership_promos promo where promo.key = 'trial-7d';
  select account.created_at into v_created from auth.users account where account.id = v_user;
  if v_cohort = 'existing' or (v_created is not null and v_created < v_starts) then
    v_variant := 'trial';
    v_cohort := 'existing';
  end if;
  insert into public.membership_trial_arms (user_id, variant, cohort)
  values (v_user, v_variant, v_cohort)
  on conflict (user_id) do nothing;
  select * into v_arm from public.membership_trial_arms arm where arm.user_id = v_user;
  return jsonb_build_object('variant', v_arm.variant, 'cohort', v_arm.cohort);
end;
$$;

revoke execute on function public.claim_membership_trial_arm(text, text) from public, anon;
grant execute on function public.claim_membership_trial_arm(text, text) to authenticated, service_role;

create or replace function public.membership_trial_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'provider', trial.provider,
    'plan', trial.plan,
    'startedAt', trial.started_at,
    'firstChargeAt', trial.first_charge_at,
    'accessUntil', trial.access_until,
    'canceledAt', trial.canceled_at,
    'convertedAt', trial.converted_at,
    'amountBrl', (select catalog.amount from public.membership_plan_catalog() catalog where catalog.plan = trial.plan)
  )
  from public.membership_trials trial
  where auth.uid() is not null and trial.user_id = auth.uid();
$$;

revoke execute on function public.membership_trial_status() from public, anon;
grant execute on function public.membership_trial_status() to authenticated, service_role;

-- Copied from 0188. Only the `eligible` of the `trial-7d` row is new: whether the trial is offered
-- to the caller now (null without a session).
create or replace function public.membership_promo_status()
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
    case when auth.uid() is null then null
      -- 0259: the 7-day trial.
      when promo.key = 'trial-7d' then public.membership_trial_ineligibility(
        (select account from public.profiles account where account.id = auth.uid()),
        auth.uid()
      ) is null
      when promo.key not like 'black-2026-%' then null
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
-- 5. Service-role RPCs.

-- Asked by asaas-checkout before a trial checkout opens. Raises the refusal code as its message.
create or replace function public.membership_trial_checkout(p_user_id uuid, p_plan text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles%rowtype;
  v_error text;
  v_first timestamptz := public.membership_trial_first_charge(now());
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or not (coalesce(p_plan, '') = any (public.membership_trial_plans())) then
    raise exception 'billing-trial-plan';
  end if;
  select * into v_profile from public.profiles account where account.id = p_user_id;
  v_error := public.membership_trial_ineligibility(v_profile, p_user_id);
  if v_error is not null then
    raise exception '%', v_error;
  end if;
  return jsonb_build_object(
    'days', 7,
    'firstChargeAt', v_first,
    'accessUntil', v_first + interval '3 days'
  );
end;
$$;

revoke execute on function public.membership_trial_checkout(uuid, text) from public, anon, authenticated;
grant execute on function public.membership_trial_checkout(uuid, text) to service_role;

-- The provider holds the subscription and its first charge is pending: the account becomes a
-- member until the first charge plus the 3 days of grace. Idempotent for the same account and
-- subscription. Not a payment: no grant row, no purchase event, no invoice.
create or replace function public.start_membership_trial(
  p_user_id uuid,
  p_provider text,
  p_plan text,
  p_subscription_id text,
  p_first_charge_at timestamptz,
  p_payer_hash text default null,
  p_card_hash text default null,
  p_profile_patch jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles%rowtype;
  v_trial public.membership_trials%rowtype;
  v_access timestamptz;
  v_patch jsonb := coalesce(p_profile_patch, '{}'::jsonb);
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null
     or coalesce(p_provider, '') not in ('asaas', 'woovi')
     or not (coalesce(p_plan, '') = any (public.membership_trial_plans()))
     or nullif(btrim(p_subscription_id), '') is null
     or p_first_charge_at is null
     -- The checkout asked for 7 days. A start that arrives late (a delayed webhook, the scheduled
     -- sweep) still starts while the first charge is ahead; a date past 9 days is not this trial.
     or p_first_charge_at <= now()
     or p_first_charge_at > now() + interval '9 days' then
    raise exception 'invalid trial' using errcode = '22000';
  end if;

  select * into v_profile from public.profiles account where account.id = p_user_id for update;
  if not found then
    raise exception 'profile-not-found' using errcode = 'P0002';
  end if;

  select * into v_trial from public.membership_trials trial
  where trial.provider = p_provider and trial.subscription_id = p_subscription_id;
  if found then
    if v_trial.user_id is distinct from p_user_id then
      return jsonb_build_object('status', 'refused', 'reason', 'billing-trial-used');
    end if;
    return jsonb_build_object('status', 'already',
      'firstChargeAt', v_trial.first_charge_at, 'accessUntil', v_trial.access_until);
  end if;

  if exists (select 1 from public.membership_trials trial where trial.user_id = p_user_id) then
    return jsonb_build_object('status', 'refused', 'reason', 'billing-trial-used');
  end if;
  if public.membership_was_member(v_profile) then
    return jsonb_build_object('status', 'refused', 'reason', 'billing-trial-not-new');
  end if;
  if public.membership_store_subscription_renews(v_profile) then
    return jsonb_build_object('status', 'refused', 'reason', 'billing-store-subscription-active');
  end if;
  if (p_payer_hash is not null and exists (select 1 from public.membership_trials trial where trial.payer_hash = p_payer_hash))
     or (p_card_hash is not null and exists (select 1 from public.membership_trials trial where trial.card_hash = p_card_hash)) then
    return jsonb_build_object('status', 'refused', 'reason', 'billing-trial-payer-used');
  end if;

  v_access := p_first_charge_at + interval '3 days';
  begin
    insert into public.membership_trials (
      user_id, provider, plan, subscription_id, payer_hash, card_hash, first_charge_at, access_until
    ) values (
      p_user_id, p_provider, p_plan, p_subscription_id, p_payer_hash, p_card_hash, p_first_charge_at, v_access
    );
  exception when unique_violation then
    -- Another account with the same payer started a trial at the same moment.
    return jsonb_build_object('status', 'refused', 'reason', 'billing-trial-payer-used');
  end;

  update public.profiles set
    paid = true,
    paid_until = v_access,
    renews_at = p_first_charge_at,
    asaas_customer_id = case when p_provider = 'asaas'
      then coalesce(nullif(v_patch->>'asaas_customer_id', ''), asaas_customer_id) else asaas_customer_id end,
    asaas_subscription_id = case when p_provider = 'asaas' then p_subscription_id else asaas_subscription_id end,
    asaas_canceled = case when p_provider = 'asaas' then false else asaas_canceled end,
    woovi_customer_id = case when p_provider = 'woovi'
      then coalesce(nullif(v_patch->>'woovi_customer_id', ''), woovi_customer_id) else woovi_customer_id end,
    woovi_subscription_id = case when p_provider = 'woovi' then p_subscription_id else woovi_subscription_id end,
    woovi_canceled = case when p_provider = 'woovi' then false else woovi_canceled end
  where id = p_user_id;

  return jsonb_build_object('status', 'started', 'firstChargeAt', p_first_charge_at, 'accessUntil', v_access);
end;
$$;

revoke execute on function public.start_membership_trial(uuid, text, text, text, timestamptz, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.start_membership_trial(uuid, text, text, text, timestamptz, text, text, jsonb)
  to service_role;

-- The player cancelled during the trial (the provider already removed the subscription). The 7
-- days promised stay: access ends at the first charge date, never before now.
create or replace function public.cancel_membership_trial(p_user_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_trial public.membership_trials%rowtype;
  v_access timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  perform 1 from public.profiles account where account.id = p_user_id for update;
  select * into v_trial from public.membership_trials trial where trial.user_id = p_user_id for update;
  if not found then
    return jsonb_build_object('status', 'none');
  end if;
  if v_trial.converted_at is not null then
    return jsonb_build_object('status', 'converted');
  end if;
  if v_trial.canceled_at is not null then
    return jsonb_build_object('status', 'canceled', 'accessUntil', v_trial.access_until);
  end if;

  v_access := greatest(now(), least(v_trial.access_until, v_trial.first_charge_at));
  update public.membership_trials set canceled_at = now(), access_until = v_access where id = v_trial.id;
  update public.profiles set
    -- Only the trial's own clock: a clock that grew past it (any later grant) stays.
    paid_until = case when paid_until = v_trial.access_until then v_access else paid_until end,
    renews_at = case when renews_at = v_trial.first_charge_at then null else renews_at end,
    asaas_subscription_id = case when v_trial.provider = 'asaas' and asaas_subscription_id = v_trial.subscription_id
      then null else asaas_subscription_id end,
    woovi_canceled = case when v_trial.provider = 'woovi' and woovi_subscription_id = v_trial.subscription_id
      then true else woovi_canceled end
  where id = p_user_id;
  return jsonb_build_object('status', 'canceled', 'accessUntil', v_access);
end;
$$;

revoke execute on function public.cancel_membership_trial(uuid) from public, anon, authenticated;
grant execute on function public.cancel_membership_trial(uuid) to service_role;

-- Trials whose first charge is at most 2 days ahead, still running (the day-5 warning).
create or replace function public.membership_trial_reminders_due(p_now timestamptz default now())
returns table (user_id uuid, provider text, plan text, first_charge_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select trial.user_id, trial.provider, trial.plan, trial.first_charge_at
  from public.membership_trials trial
  where coalesce(auth.role() = 'service_role', false)
    and trial.user_id is not null
    and trial.canceled_at is null
    and trial.converted_at is null
    and trial.first_charge_at > p_now
    and trial.first_charge_at <= p_now + interval '2 days'
  order by trial.first_charge_at, trial.user_id;
$$;

revoke execute on function public.membership_trial_reminders_due(timestamptz) from public, anon, authenticated;
grant execute on function public.membership_trial_reminders_due(timestamptz) to service_role;

-- The comparison. Cohort `new` is the experiment; `existing` is the announcement audience.
--   paid_d8 / paid_d30: accounts with a payment of their own (amount > 0, not a gift they bought)
--     within 8 / 30 days of the assignment, among the accounts assigned at least that long ago.
--   retained_m2: payers whose first payment is at least 45 days old and who held paid time in their
--     second month (a second payment 20 to 45 days after the first, or a first plan of a year or more).
create or replace function public.membership_trial_report()
returns table (
  cohort text,
  variant text,
  accounts bigint,
  trials_started bigint,
  trials_canceled bigint,
  trials_converted bigint,
  d8_due bigint,
  paid_d8 bigint,
  d30_due bigint,
  paid_d30 bigint,
  m2_due bigint,
  retained_m2 bigint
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
  return query
  with arms as (
    select arm.user_id, arm.cohort, arm.variant, arm.assigned_at from public.membership_trial_arms arm
  ),
  own_payments as (
    select payment.user_id, payment.paid_at, payment.plan
    from public.billing_payments payment
    join arms on arms.user_id = payment.user_id
    where coalesce(payment.amount, 0) > 0
      and coalesce(payment.plan, '') not like 'gift-%'
  ),
  firsts as (
    select distinct on (own.user_id) own.user_id, own.paid_at, own.plan
    from own_payments own
    order by own.user_id, own.paid_at
  ),
  per_account as (
    select arms.cohort, arms.variant, arms.user_id,
      arms.assigned_at <= now() - interval '8 days' as d8_due,
      exists (select 1 from own_payments own where own.user_id = arms.user_id
        and own.paid_at >= arms.assigned_at and own.paid_at <= arms.assigned_at + interval '8 days') as paid_d8,
      arms.assigned_at <= now() - interval '30 days' as d30_due,
      exists (select 1 from own_payments own where own.user_id = arms.user_id
        and own.paid_at >= arms.assigned_at and own.paid_at <= arms.assigned_at + interval '30 days') as paid_d30,
      coalesce(firsts.paid_at <= now() - interval '45 days', false) as m2_due,
      coalesce(firsts.paid_at <= now() - interval '45 days' and (
        firsts.plan ~ '(annual|lifetime)'
        or exists (select 1 from own_payments own where own.user_id = arms.user_id
          and own.paid_at >= firsts.paid_at + interval '20 days'
          and own.paid_at <= firsts.paid_at + interval '45 days')
      ), false) as retained_m2,
      trial.id is not null as trial_started,
      trial.canceled_at is not null as trial_canceled,
      trial.converted_at is not null as trial_converted
    from arms
    left join firsts on firsts.user_id = arms.user_id
    left join public.membership_trials trial on trial.user_id = arms.user_id
  )
  select per_account.cohort, per_account.variant,
    count(*),
    count(*) filter (where per_account.trial_started),
    count(*) filter (where per_account.trial_canceled),
    count(*) filter (where per_account.trial_converted),
    count(*) filter (where per_account.d8_due),
    count(*) filter (where per_account.d8_due and per_account.paid_d8),
    count(*) filter (where per_account.d30_due),
    count(*) filter (where per_account.d30_due and per_account.paid_d30),
    count(*) filter (where per_account.m2_due),
    count(*) filter (where per_account.retained_m2)
  from per_account
  group by per_account.cohort, per_account.variant
  order by per_account.cohort, per_account.variant;
end;
$$;

revoke execute on function public.membership_trial_report() from public, anon, authenticated;
grant execute on function public.membership_trial_report() to service_role;

-- ---------------------------------------------------------------------------
-- 6. Conversion: the first approved payment of the trial's subscription.

create or replace function public.membership_trial_mark_converted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Only the row of a payment itself (`payment:<id>`, written by the grant of a paid charge). The
  -- checkout row of a trial also carries the pending charge's id and may be approved by a checkout
  -- event while nothing was paid.
  if lower(coalesce(new.status, '')) = 'approved'
     and new.attempt_key like 'payment:%'
     and nullif(btrim(new.payment_id), '') is not null
     and nullif(btrim(new.subscription_id), '') is not null
     and coalesce(new.amount, 0) > 0 then
    update public.membership_trials trial
    set converted_at = now()
    where trial.provider = new.provider
      and trial.subscription_id = new.subscription_id
      and trial.converted_at is null;
  end if;
  return new;
end;
$$;

revoke execute on function public.membership_trial_mark_converted() from public, anon, authenticated;

drop trigger if exists membership_trial_mark_converted on public.billing_attempts;
create trigger membership_trial_mark_converted
  after insert or update of status on public.billing_attempts
  for each row execute function public.membership_trial_mark_converted();
