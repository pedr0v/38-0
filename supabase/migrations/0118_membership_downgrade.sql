-- First-party subscription management: one read for the whole page, and a scheduled downgrade
-- from Patrono back to Membro that takes effect at the end of the paid cycle.
-- This file is idempotent. You can run it again on the dashboard without side effects.

begin;

-- ---------------------------------------------------------------------------
-- 1. One pending-change record serves both directions.

-- 0115 shipped `pending_upgrade_subscription_id`. The column now also carries a pending DOWNGRADE
-- mandate, so the name loses the direction. The rename is guarded to stay re-runnable.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'pending_upgrade_subscription_id'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'pending_subscription_id'
  ) then
    alter table public.profiles rename column pending_upgrade_subscription_id to pending_subscription_id;
  end if;
end;
$$;

alter table public.profiles
  add column if not exists pending_subscription_id text,
  -- The plan the pending mandate bills once the player authorizes it.
  add column if not exists pending_subscription_plan text,
  -- The tier the account moves to at the end of the current cycle.
  add column if not exists pending_plan_change text,
  add column if not exists pending_plan_change_at timestamptz;

alter table public.profiles
  drop constraint if exists profiles_pending_plan_change_check;
alter table public.profiles
  add constraint profiles_pending_plan_change_check
  check (pending_plan_change is null or pending_plan_change in ('member', 'patron'));

revoke update (
  pending_subscription_id, pending_subscription_plan, pending_plan_change, pending_plan_change_at
) on public.profiles from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Rail derivation. The page needs to know which provider owns the next charge.

create or replace function public.membership_subscription_rail(p profiles)
returns text
language sql
stable
set search_path = public
as $$
  select case
    when public.is_member(p) is not true then 'none'
    when p.native_store_platform is not null then 'native'
    -- An active recurring rail outranks a lifetime clock: it still has a charge to manage.
    when p.woovi_subscription_id is not null and p.woovi_canceled is not true then 'woovi-pix-recurring'
    when p.asaas_subscription_id is not null and p.asaas_canceled is not true then 'asaas-card'
    when p.abacatepay_subscription_id is not null and p.abacatepay_canceled is not true then 'asaas-card'
    when p.paid_until = public.membership_lifetime_until() then 'lifetime'
    when p.stripe_customer_id is not null then 'stripe-card'
    when p.paid_until is not null then 'pix-once'
    else 'none'
  end;
$$;

revoke execute on function public.membership_subscription_rail(profiles) from public, anon, authenticated;
grant execute on function public.membership_subscription_rail(profiles) to service_role;

-- Member days already paid that run past the patron clock. The page shows this as days saved.
create or replace function public.membership_saved_member_days(p profiles)
returns integer
language sql
stable
set search_path = public
as $$
  select case
    when public.is_patron(p) is not true then 0
    when p.paid_until is null or p.patron_until is null then 0
    when p.paid_until = public.membership_lifetime_until() then 0
    when p.paid_until <= p.patron_until then 0
    else ceil(extract(epoch from (p.paid_until - p.patron_until)) / 86400)::integer
  end;
$$;

revoke execute on function public.membership_saved_member_days(profiles) from public, anon, authenticated;
grant execute on function public.membership_saved_member_days(profiles) to service_role;

-- The plan the recurring rail bills today. A one-off rail has no plan to change.
create or replace function public.membership_current_plan_key(p profiles)
returns text
language plpgsql
stable
set search_path = public
as $$
declare
  v_rail text := public.membership_subscription_rail(p);
  v_plan text;
begin
  if v_rail = 'asaas-card' then
    return coalesce(
      p.asaas_plan,
      case when public.is_patron(p) then 'patron-card' else 'card' end
    );
  end if;
  if v_rail = 'stripe-card' then
    return case when public.is_patron(p) then 'patron-card' else 'card' end;
  end if;
  if v_rail = 'woovi-pix-recurring' then
    select attempt.plan into v_plan
    from public.billing_attempts attempt
    where attempt.provider = 'woovi'
      and attempt.user_id = p.id
      and attempt.subscription_id = p.woovi_subscription_id
      and attempt.plan = any (public.woovi_recurring_plan_keys())
    order by attempt.updated_at desc
    limit 1;
    return coalesce(
      v_plan,
      case when public.is_patron(p) then 'patron-pix-recurring' else 'pix-recurring' end
    );
  end if;
  return null;
end;
$$;

revoke execute on function public.membership_current_plan_key(profiles) from public, anon, authenticated;
grant execute on function public.membership_current_plan_key(profiles) to service_role;

-- ---------------------------------------------------------------------------
-- 3. One read for the whole page. No account id, no provider id, no email ever leaves this RPC.

create or replace function public.membership_subscription_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_rail text;
  v_active boolean;
  v_canceled boolean;
  v_pending text;
  v_payments jsonb;
  v_gifts jsonb;
begin
  if auth.uid() is null then
    raise exception 'not-authenticated' using errcode = '42501';
  end if;
  select * into v_profile from public.profiles where id = auth.uid();
  if not found then
    return jsonb_build_object(
      'tier', 'free', 'rail', 'none', 'lifetimeMember', false, 'lifetimePatron', false,
      'subscriptionActive', false, 'subscriptionCanceled', false,
      'savedMemberDays', 0, 'payments', '[]'::jsonb, 'gifts', '[]'::jsonb
    );
  end if;

  v_rail := public.membership_subscription_rail(v_profile);
  v_canceled := case
    when v_rail = 'woovi-pix-recurring' then v_profile.woovi_canceled is true
    when v_rail = 'asaas-card' then coalesce(v_profile.asaas_canceled, v_profile.abacatepay_canceled) is true
    else false
  end;
  v_active := v_rail in ('stripe-card', 'asaas-card', 'woovi-pix-recurring', 'native')
    and v_canceled is not true;

  -- A scheduled change wins; a mandate the player has not authorized yet still counts as pending.
  v_pending := case
    when v_profile.pending_plan_change = 'member' then 'downgrade-member'
    when v_profile.pending_plan_change = 'patron' then 'upgrade-patron'
    when v_profile.pending_subscription_id is not null then 'upgrade-patron'
    else null
  end;

  select coalesce(jsonb_agg(row order by row->>'createdAt' desc), '[]'::jsonb) into v_payments
  from (
    select jsonb_build_object(
      'plan', attempt.plan,
      'amount', attempt.amount,
      'status', attempt.status,
      'createdAt', attempt.created_at
    ) as row
    from public.billing_attempts attempt
    where attempt.user_id = auth.uid()
      and lower(coalesce(attempt.status, '')) = 'approved'
      and attempt.amount is not null
    order by attempt.created_at desc
    limit 5
  ) recent;

  -- Camel case here so the page maps the payload straight onto its own types.
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', gift.id,
    'payerName', gift.payer_name,
    'tier', gift.tier,
    'days', gift.days,
    'message', gift.message,
    'createdAt', gift.created_at,
    'seenAt', gift.seen_at
  )), '[]'::jsonb) into v_gifts
  from public.membership_my_gifts() gift;

  return jsonb_build_object(
    'tier', public.membership_tier(v_profile),
    'rail', v_rail,
    'lifetimeMember', v_profile.paid_until = public.membership_lifetime_until(),
    'lifetimePatron', v_profile.patron_until = public.membership_lifetime_until(),
    'renewsAt', v_profile.renews_at,
    'paidUntil', v_profile.paid_until,
    'patronUntil', v_profile.patron_until,
    'memberSince', v_profile.member_since,
    'subscriptionActive', v_active,
    'subscriptionCanceled', v_canceled,
    'currentPlanKey', public.membership_current_plan_key(v_profile),
    'savedMemberDays', public.membership_saved_member_days(v_profile),
    'pendingChange', case when v_pending is null then null else jsonb_build_object(
      'kind', v_pending,
      'effectiveAt', coalesce(v_profile.pending_plan_change_at, v_profile.patron_until, v_profile.paid_until)
    ) end,
    'payments', v_payments,
    'gifts', v_gifts
  );
end;
$$;

revoke execute on function public.membership_subscription_status() from public, anon;
grant execute on function public.membership_subscription_status() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. The edge function records the scheduled change after the provider accepts it.

create or replace function public.membership_set_pending_plan_change(
  p_user_id uuid,
  p_change text,
  p_at timestamptz default null,
  p_subscription_id text default null,
  p_subscription_plan text default null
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
  if p_user_id is null or (p_change is not null and p_change not in ('member', 'patron')) then
    raise exception 'invalid membership plan change' using errcode = '22000';
  end if;
  update public.profiles set
    pending_plan_change = p_change,
    pending_plan_change_at = case when p_change is null then null else p_at end,
    pending_subscription_id = case when p_change is null then null else coalesce(p_subscription_id, pending_subscription_id) end,
    pending_subscription_plan = case when p_change is null then null else coalesce(p_subscription_plan, pending_subscription_plan) end
  where id = p_user_id;
  return found;
end;
$$;

revoke execute on function public.membership_set_pending_plan_change(uuid, text, timestamptz, text, text)
  from public, anon, authenticated;
grant execute on function public.membership_set_pending_plan_change(uuid, text, timestamptz, text, text)
  to service_role;

-- A downgrade that has come due drops the patron clock to the end of the paid cycle.
create or replace function public.membership_apply_due_plan_changes(p_limit integer default 200)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare v_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  with due as (
    select id from public.profiles
    where pending_plan_change = 'member'
      and pending_plan_change_at is not null
      and pending_plan_change_at <= now()
      -- A Woovi downgrade only lands once the replacement R$10 mandate is active. While
      -- `pending_subscription_id` is still set the player never authorized it, so the R$30 mandate
      -- keeps renewing and charging the patron price: dropping the tier here would bill Patrono
      -- and deliver Membro. The mandate swap clears the pointer, and the next run applies it.
      and (
        pending_subscription_id is null
        or woovi_subscription_id is null
        or woovi_canceled is true
      )
    order by pending_plan_change_at
    limit greatest(1, least(coalesce(p_limit, 200), 1000))
  )
  update public.profiles profile set
    patron_until = least(coalesce(profile.patron_until, profile.pending_plan_change_at), profile.pending_plan_change_at),
    pending_plan_change = null,
    pending_plan_change_at = null,
    pending_subscription_id = null,
    pending_subscription_plan = null
  from due
  where profile.id = due.id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function public.membership_apply_due_plan_changes(integer) from public, anon, authenticated;
grant execute on function public.membership_apply_due_plan_changes(integer) to service_role;

-- Nothing else calls the function, so it needs its own schedule. Re-running this file replaces the
-- job instead of duplicating it.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'membership-apply-plan-changes') then
      perform cron.unschedule('membership-apply-plan-changes');
    end if;
    perform cron.schedule(
      'membership-apply-plan-changes',
      '*/15 * * * *',
      $cron$select public.membership_apply_due_plan_changes(200);$cron$
    );
  end if;
end;
$$;

commit;
