-- Stripe renewals canceled at the end of the paid period.
--
-- The store apps never open the Stripe Customer Portal: the portal can offer a plan change, and its
-- way back leads to the site's plans and checkout, a purchase outside the store (App Store 3.1.1,
-- Google Play payments policy). The apps cancel through the stripe-cancel Edge Function instead,
-- which sets cancel_at_period_end on the subscriptions of the caller's own Stripe customer. Nothing
-- kept that state until now, so a Stripe subscription set to end still read "Renova em ..." on
-- Minha assinatura and in the account drawer, on the site too after a cancel in the portal.
--
-- 1. profiles.stripe_canceled: the Stripe renewal is off (cancel_at_period_end, or the subscription
--    ended). stripe-cancel sets it once Stripe accepts the cancel, and stripe-webhook writes it from
--    every subscription lifecycle event, so a renewal resumed in the portal turns it off again. Only
--    service_role writes it: the browser roles have no INSERT (0036) or UPDATE (0169) on profiles.
--    The owner reads it with the rest of the row (read-own policy), like asaas_canceled and
--    woovi_canceled.
-- 2. membership_subscription_status() (copied from 0118; only the stripe-card line of v_canceled and the
--    paidUntil of a canceled stripe-card are new) reports a canceled Stripe renewal as
--    subscriptionCanceled, so no longer as subscriptionActive. The rail stays stripe-card: the access
--    runs until renews_at, the end of the period Stripe already charged, and then
--    customer.subscription.deleted revokes it. That end also goes out as paidUntil (a Stripe member has
--    none): clients built before 0186 date a canceled renewal by patronUntil ?? paidUntil, and without it
--    they print "Vence em null". A canceled renewal whose end is not known yet (no renews_at) reads as
--    before 0186, so no answer is canceled without a date.
-- This file is idempotent. You can run it again on the dashboard without side effects.

begin;

alter table public.profiles
  add column if not exists stripe_canceled boolean not null default false;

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
    -- 0186: a Stripe subscription set to end with the period it already paid for. It reads canceled only
    -- with a known end (renews_at, or a paid_until of another rail), sent as paidUntil below: every
    -- Minha assinatura dates a canceled renewal, and one built before 0186 prints "Vence em null"
    -- without a date. Until stripe-webhook writes renews_at, the renewal reads as it did before 0186.
    when v_rail = 'stripe-card' then v_profile.stripe_canceled is true
      and coalesce(v_profile.paid_until, v_profile.renews_at) is not null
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
    -- 0186: a canceled Stripe renewal also sends its end here, never null (see v_canceled). A Stripe
    -- member has no paid_until, and every client built before 0186 dates a canceled renewal by
    -- patronUntil ?? paidUntil, so it would print "Vence em null". Stripe ends it at renews_at. A
    -- paid_until left by another rail goes first: it keeps the account paid past that date
    -- (grant_billing_entitlement).
    'paidUntil', case
      when v_rail = 'stripe-card' and v_canceled then coalesce(v_profile.paid_until, v_profile.renews_at)
      else v_profile.paid_until
    end,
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

commit;
