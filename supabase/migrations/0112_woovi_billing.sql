begin;

alter table public.profiles
  add column if not exists woovi_customer_id text,
  add column if not exists woovi_subscription_id text,
  add column if not exists woovi_charge_id text,
  add column if not exists woovi_canceled boolean not null default false;

revoke update (woovi_customer_id, woovi_subscription_id, woovi_charge_id, woovi_canceled)
  on public.profiles from anon, authenticated;

create unique index if not exists profiles_woovi_subscription_idx
  on public.profiles (woovi_subscription_id) where woovi_subscription_id is not null;
create index if not exists profiles_woovi_customer_idx
  on public.profiles (woovi_customer_id) where woovi_customer_id is not null;
create index if not exists profiles_woovi_charge_idx
  on public.profiles (woovi_charge_id) where woovi_charge_id is not null;

create unique index if not exists billing_attempts_woovi_open_recurring_idx
  on public.billing_attempts (user_id)
  where provider = 'woovi' and plan = 'pix-recurring' and status = 'started'
    and attempt_key like 'attempt:%';

create or replace function public.claim_woovi_checkout_attempt(
  p_attempt_key text,
  p_user_id uuid,
  p_email text,
  p_correlation_id text,
  p_plan text,
  p_amount numeric,
  p_expected_updated_at timestamptz default null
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
  if p_user_id is null or p_plan not in ('pix', 'pix-recurring')
    or (p_plan = 'pix' and p_amount <> 12)
    or (p_plan = 'pix-recurring' and p_amount <> 10)
    or nullif(btrim(p_attempt_key), '') is null
    or nullif(btrim(p_correlation_id), '') is null then
    raise exception 'invalid woovi checkout attempt' using errcode = '22000';
  end if;
  if p_expected_updated_at is null then
    insert into public.billing_attempts (
      provider, attempt_key, user_id, email, checkout_id, plan, status,
      provider_status, amount, currency, updated_at
    ) values (
      'woovi', p_attempt_key, p_user_id, p_email, p_correlation_id, p_plan, 'started',
      'CREATING', p_amount, 'BRL', now()
    ) on conflict do nothing;
  else
    update public.billing_attempts set
      provider_status = 'CREATING',
      updated_at = now()
    where provider = 'woovi'
      and attempt_key = p_attempt_key
      and user_id = p_user_id
      and checkout_id = p_correlation_id
      and plan = p_plan
      and updated_at = p_expected_updated_at;
  end if;
  return found;
end;
$$;

revoke execute on function public.claim_woovi_checkout_attempt(text, uuid, text, text, text, numeric, timestamptz)
  from public, anon, authenticated;
grant execute on function public.claim_woovi_checkout_attempt(text, uuid, text, text, text, numeric, timestamptz)
  to service_role;

create table if not exists public.woovi_reconcile_targets (
  correlation_id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  plan text not null check (plan in ('pix', 'pix-recurring')),
  provider_id text,
  state text not null default 'pending' check (state in ('pending', 'active', 'complete', 'canceled', 'error')),
  next_reconcile_at timestamptz,
  last_reconciled_at timestamptz,
  failures integer not null default 0 check (failures >= 0),
  last_error text,
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists woovi_reconcile_targets_due_idx
  on public.woovi_reconcile_targets (next_reconcile_at, last_reconciled_at, correlation_id)
  where state in ('pending', 'active', 'error');
alter table public.woovi_reconcile_targets enable row level security;
revoke all on table public.woovi_reconcile_targets from public, anon, authenticated;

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
    or p_plan not in ('pix', 'pix-recurring')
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
  select latest.checkout_id, profile.id, 'pix-recurring', profile.woovi_subscription_id,
    'active', now(), now()
  from public.profiles profile
  join lateral (
    select attempt.checkout_id
    from public.billing_attempts attempt
    where attempt.provider = 'woovi'
      and attempt.user_id = profile.id
      and attempt.plan = 'pix-recurring'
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
    case when attempt.plan = 'pix-recurring' then attempt.subscription_id else attempt.payment_id end,
    case
      when attempt.plan = 'pix-recurring' and lower(attempt.status) = 'approved' then 'active'
      when attempt.plan = 'pix' and lower(attempt.status) = 'approved' then 'complete'
      when lower(attempt.status) = 'error' then 'error'
      else 'pending'
    end,
    case when attempt.plan = 'pix' and lower(attempt.status) = 'approved' then null else now() end,
    now()
  from public.billing_attempts attempt
  where attempt.provider = 'woovi'
    and attempt.user_id is not null
    and attempt.checkout_id is not null
    and attempt.plan in ('pix', 'pix-recurring')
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

create or replace function public.finish_woovi_reconcile_target(
  p_correlation_id text,
  p_lease_token uuid,
  p_state text,
  p_provider_id text default null,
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
  if p_state not in ('pending', 'active', 'complete', 'canceled', 'error') then
    raise exception 'invalid woovi reconcile result' using errcode = '22000';
  end if;
  update public.woovi_reconcile_targets set
    provider_id = coalesce(nullif(p_provider_id, ''), provider_id),
    state = p_state,
    next_reconcile_at = case
      when p_state in ('complete', 'canceled') then null
      when p_state = 'error' then now() + least(interval '24 hours', interval '5 minutes' * power(2, least(failures, 8)))
      else coalesce(p_next_reconcile_at, now() + interval '15 minutes')
    end,
    last_reconciled_at = now(),
    failures = case when p_state = 'error' then failures + 1 else 0 end,
    last_error = case when p_state = 'error' then left(coalesce(p_error, 'unknown-error'), 240) else null end,
    lease_token = null,
    lease_until = null,
    updated_at = now()
  where correlation_id = p_correlation_id and lease_token = p_lease_token;
  return found;
end;
$$;

revoke execute on function public.finish_woovi_reconcile_target(text, uuid, text, text, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.finish_woovi_reconcile_target(text, uuid, text, text, timestamptz, text)
  to service_role;

-- Extend the existing transactional claim-and-grant RPC. A recurring Woovi installment supplies a
-- calendar-based paid-until timestamp so the three grace days do not compound every month. Legacy
-- PIX and every existing provider retain the additive behavior introduced in 0102.
create or replace function public.grant_billing_entitlement(
  p_provider text,
  p_grant_key text,
  p_event_id text,
  p_event_type text,
  p_user_id uuid,
  p_access_seconds integer,
  p_renews_at timestamptz default null,
  p_profile_patch jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_paid_until timestamptz;
  v_requested_paid_until timestamptz;
  v_event_created bigint;
  v_paid boolean;
  v_preserve_membership boolean;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_provider not in ('stripe', 'asaas', 'abacatepay', 'woovi')
     or nullif(btrim(p_grant_key), '') is null
     or p_user_id is null then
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

    update public.profiles set
      paid = case when v_preserve_membership then paid else v_paid end,
      renews_at = p_renews_at,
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
  if v_requested_paid_until is not null and v_requested_paid_until > now() then
    v_paid_until := greatest(now(), coalesce(v_profile.paid_until, now()), v_requested_paid_until);
  else
    v_paid_until := greatest(now(), coalesce(v_profile.paid_until, now()))
      + make_interval(secs => p_access_seconds);
  end if;

  update public.profiles set
    paid = true,
    paid_until = v_paid_until,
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
  return true;
end;
$$;

revoke execute on function public.grant_billing_entitlement(
  text, text, text, text, uuid, integer, timestamptz, jsonb
) from public, anon, authenticated;
grant execute on function public.grant_billing_entitlement(
  text, text, text, text, uuid, integer, timestamptz, jsonb
) to service_role;

-- A cancellation may race with a newly paid subscription. Only the exact subscription that was
-- sent to Woovi can be marked canceled; local paid_until remains untouched.
create or replace function public.mark_woovi_subscription_canceled(
  p_user_id uuid,
  p_subscription_id text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_updated integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or nullif(btrim(p_subscription_id), '') is null then
    raise exception 'invalid woovi cancellation' using errcode = '22000';
  end if;
  update public.profiles set woovi_canceled = true
  where id = p_user_id and woovi_subscription_id = p_subscription_id;
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

revoke execute on function public.mark_woovi_subscription_canceled(uuid, text)
  from public, anon, authenticated;
grant execute on function public.mark_woovi_subscription_canceled(uuid, text)
  to service_role;

-- Woovi checkout attempts use the same bounded abandoned-checkout funnel as the other web
-- providers. Mandate approval remains "started"; only a paid charge removes the candidate.
alter table public.email_automation_candidate_state
  drop constraint if exists email_automation_candidate_state_provider_check;
alter table public.email_automation_candidate_state
  add constraint email_automation_candidate_state_provider_check
  check (provider in ('asaas', 'abacatepay', 'stripe', 'woovi', 'activity'));

create or replace function public.upsert_email_automation_candidate(
  p_user_id uuid,
  p_campaign text,
  p_provider text,
  p_language text,
  p_attempted_at timestamptz,
  p_attempt_key text,
  p_source text,
  p_variant text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
begin
  if p_user_id is null
     or p_campaign is null or p_campaign not in ('checkout-abandoned-v1', 'active-nonmember-v1')
     or p_provider is null or p_provider not in ('asaas', 'abacatepay', 'stripe', 'woovi', 'activity')
     or p_language is null or p_language not in ('pt', 'en')
     or p_attempted_at is null
     or nullif(btrim(p_attempt_key), '') is null
     or nullif(btrim(p_source), '') is null
     or (p_variant is not null and p_variant not in ('a', 'b')) then
    raise exception 'invalid email automation candidate' using errcode = '22000';
  end if;

  select * into v_profile from public.profiles where id = p_user_id;
  if not found then return; end if;
  if v_profile.paid is true and (
    case
      when v_profile.paid_until is not null then v_profile.paid_until > now()
      when v_profile.renews_at is not null then v_profile.renews_at > now()
      else true
    end
  ) then return; end if;
  if exists (select 1 from public.email_suppressions where user_id = p_user_id) then return; end if;
  if exists (
    select 1 from public.email_sends
    where user_id = p_user_id and campaign = p_campaign and status = 'sent'
  ) then return; end if;

  insert into public.email_automation_candidate_state (
    user_id, campaign, provider, language, attempted_at, attempt_key, source, variant, updated_at
  ) values (
    p_user_id, p_campaign, p_provider, p_language, p_attempted_at,
    left(btrim(p_attempt_key), 256), left(btrim(p_source), 80), p_variant, now()
  )
  on conflict (user_id, campaign) do update set
    provider = excluded.provider,
    language = excluded.language,
    attempted_at = excluded.attempted_at,
    attempt_key = excluded.attempt_key,
    source = excluded.source,
    variant = excluded.variant,
    updated_at = now()
  where excluded.attempted_at >= public.email_automation_candidate_state.attempted_at;
end;
$$;

revoke execute on function public.upsert_email_automation_candidate(
  uuid, text, text, text, timestamptz, text, text, text
) from public, anon, authenticated;

create or replace function public.queue_email_candidate_from_billing_attempt()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_status text := lower(coalesce(new.status, ''));
begin
  if new.user_id is null or new.provider not in ('asaas', 'abacatepay', 'stripe', 'woovi') then return new; end if;
  if v_status = 'approved' then
    delete from public.email_automation_candidate_state
    where user_id = new.user_id and campaign = 'checkout-abandoned-v1';
  elsif v_status = 'ignored' then
    delete from public.email_automation_candidate_state
    where user_id = new.user_id and campaign = 'checkout-abandoned-v1'
      and attempt_key = new.attempt_key;
  else
    perform public.upsert_email_automation_candidate(
      new.user_id,
      'checkout-abandoned-v1',
      new.provider,
      case when new.provider = 'stripe' then 'en' else 'pt' end,
      new.created_at,
      new.attempt_key,
      'billing_attempts',
      null
    );
  end if;
  return new;
end;
$$;

revoke execute on function public.queue_email_candidate_from_billing_attempt()
  from public, anon, authenticated;

with latest_woovi as (
  select distinct on (attempt.user_id)
    attempt.user_id,
    attempt.created_at as attempted_at,
    attempt.attempt_key
  from public.billing_attempts attempt
  where attempt.user_id is not null
    and attempt.provider = 'woovi'
    and lower(coalesce(attempt.status, '')) not in ('approved', 'ignored')
  order by attempt.user_id, attempt.created_at desc, attempt.attempt_key desc
)
insert into public.email_automation_candidate_state (
  user_id, campaign, provider, language, attempted_at, attempt_key, source, variant
)
select latest.user_id, 'checkout-abandoned-v1', 'woovi', 'pt', latest.attempted_at,
  left(latest.attempt_key, 256), 'billing_attempts', null
from latest_woovi latest
join public.profiles profile on profile.id = latest.user_id
where not public.is_member(profile)
  and not exists (
    select 1 from public.billing_attempts approved
    where approved.user_id = latest.user_id
      and lower(coalesce(approved.status, '')) = 'approved'
      and approved.created_at >= latest.attempted_at
  )
  and not exists (select 1 from public.email_suppressions where user_id = latest.user_id)
  and not exists (
    select 1 from public.email_sends
    where user_id = latest.user_id and campaign = 'checkout-abandoned-v1' and status = 'sent'
  )
on conflict (user_id, campaign) do update set
  provider = excluded.provider,
  language = excluded.language,
  attempted_at = excluded.attempted_at,
  attempt_key = excluded.attempt_key,
  source = excluded.source,
  variant = excluded.variant,
  updated_at = now()
where excluded.attempted_at >= public.email_automation_candidate_state.attempted_at;

commit;
