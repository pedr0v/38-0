\set ON_ERROR_STOP on
-- The member clock after a Patrono paid in Brazil took the place of a Stripe subscription (0214).
-- `settle_replaced_stripe_clock` is called by `_shared/stripeMemberRail.ts` once the subscription
-- is cancelled at Stripe. The premise is pinned here too: the Patrono payment of a Stripe member
-- leaves the member clock open, so nothing but this function gives it an end.
-- Runs as postgres inside one rolled-back transaction; now() is one instant for the whole file.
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

-- A Stripe event as stripe-webhook applies it: the subscription paid until p_renews, or ended.
create function pg_temp.stripe_event(p_user uuid, p_event text, p_paid boolean, p_renews timestamptz, p_created_offset integer default 0)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'stripe', p_event, p_event, 'customer.subscription.updated', p_user, 0, p_renews,
    jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint + p_created_offset,
      '_membership_paid', p_paid, 'stripe_customer_id', 'cus_' || right(p_user::text, 4)),
    'member', false
  );
$$;

-- The first payment of a Patrono month by card (Asaas): 30 days and 3 of grace.
create function pg_temp.patron_month(p_user uuid, p_payment text)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'asaas', p_payment, p_payment, 'PAYMENT_CONFIRMED', p_user, 33 * 86400, now() + interval '30 days',
    jsonb_build_object('asaas_customer_id', 'cus_asaas', 'asaas_subscription_id', 'sub_patron'),
    'patron', false
  );
$$;

create function pg_temp.profile(p_user uuid)
returns public.profiles
language sql
as $$
  select p from public.profiles p where p.id = p_user;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000021401', 'stripe-member@example.invalid'),
  ('00000000-0000-4000-8000-000000021402', 'stripe-other-customer@example.invalid'),
  ('00000000-0000-4000-8000-000000021403', 'timed-member@example.invalid'),
  ('00000000-0000-4000-8000-000000021404', 'free@example.invalid'),
  ('00000000-0000-4000-8000-000000021405', 'stripe-member-period-over@example.invalid'),
  ('00000000-0000-4000-8000-000000021406', 'stripe-member-lifetime-patron@example.invalid'),
  ('00000000-0000-4000-8000-000000021407', 'stripe-member-patron-over@example.invalid');

-- 1. A Stripe member subscribes to Patrono by card in Brazil, 20 days before Stripe's period ends.
do $$
declare
  u uuid := '00000000-0000-4000-8000-000000021401';
  p public.profiles;
  v_until timestamptz;
begin
  perform pg_temp.stripe_event(u, 'evt_member_1', true, now() + interval '20 days');
  perform pg_temp.patron_month(u, 'pay_patron_1');
  p := pg_temp.profile(u);
  -- The premise: the payment moved the Patrono clock and left the member clock open.
  perform pg_temp.assert_true(p.paid is true and p.paid_until is null, 'a Patrono payment leaves the open clock of a Stripe member open');
  perform pg_temp.assert_true(p.patron_until = now() + interval '33 days', 'the Patrono payment set the Patrono clock');
  perform pg_temp.assert_true(p.stripe_canceled is not true, 'the Stripe renewal reads as on before the subscription is ended');

  v_until := public.settle_replaced_stripe_clock(u, 'cus_1401', now() + interval '20 days');
  p := pg_temp.profile(u);
  perform pg_temp.assert_true(v_until = now() + interval '53 days', 'the settled clock is the Patrono clock plus the days Stripe was paid for');
  perform pg_temp.assert_true(p.paid is true and p.paid_until = v_until, 'the profile holds the settled member clock');
  perform pg_temp.assert_true(p.patron_until = now() + interval '33 days', 'settling the member clock leaves the Patrono clock alone');
  perform pg_temp.assert_true(p.stripe_canceled is true, 'the Stripe renewal reads as off once its subscription is ended');
  perform pg_temp.assert_true(public.membership_tier(p) = 'patron', 'the account is a Patron after the clock is settled');
  perform pg_temp.assert_true(public.membership_saved_member_days(p) = 20, 'the days Stripe was paid for run after the Patrono');

  -- Once only: a second call, whatever it says Stripe was paid for, changes nothing.
  perform pg_temp.assert_true(
    public.settle_replaced_stripe_clock(u, 'cus_1401', now() + interval '300 days') = now() + interval '53 days',
    'a second settlement answers the clock already set');
  perform pg_temp.assert_true((pg_temp.profile(u)).paid_until = now() + interval '53 days', 'a second settlement moves no clock');

  -- The end of the Stripe subscription no longer ends the membership, even if its event were applied.
  perform pg_temp.stripe_event(u, 'evt_member_deleted', false, null, 10);
  p := pg_temp.profile(u);
  perform pg_temp.assert_true(p.paid is true and public.membership_tier(p) = 'patron', 'a late end of the Stripe subscription leaves the Patron a Patron');

  -- And the account renews like any timed member of the Brazilian rails: the period goes on both clocks.
  perform pg_temp.patron_month(u, 'pay_patron_2');
  p := pg_temp.profile(u);
  perform pg_temp.assert_true(p.patron_until = now() + interval '66 days' and p.paid_until = now() + interval '86 days',
    'a renewal of the Patrono adds its period to both clocks');
end;
$$;

-- 2. Only the profile that names the customer whose subscription ended.
do $$
declare
  u uuid := '00000000-0000-4000-8000-000000021402';
  p public.profiles;
begin
  perform pg_temp.stripe_event(u, 'evt_member_2', true, now() + interval '20 days');
  perform pg_temp.patron_month(u, 'pay_patron_other');
  perform pg_temp.assert_true(public.settle_replaced_stripe_clock(u, 'cus_another', now() + interval '20 days') is null,
    'a customer the profile does not name settles nothing');
  p := pg_temp.profile(u);
  perform pg_temp.assert_true(p.paid is true and p.paid_until is null and p.stripe_canceled is not true,
    'the profile of another customer is left as it was');
  perform pg_temp.assert_true(
    public.settle_replaced_stripe_clock('00000000-0000-4000-8000-0000000214ff', 'cus_1402', now()) is null,
    'an account that does not exist settles nothing');
end;
$$;

-- 3. A clock that was never open is not written: a timed member, and an account with no access.
do $$
declare
  timed uuid := '00000000-0000-4000-8000-000000021403';
  free uuid := '00000000-0000-4000-8000-000000021404';
  p public.profiles;
begin
  update public.profiles set paid = true, paid_until = now() + interval '9 days', patron_until = now() + interval '33 days',
    stripe_customer_id = 'cus_1403' where id = timed;
  perform pg_temp.assert_true(public.settle_replaced_stripe_clock(timed, 'cus_1403', now() + interval '20 days') = now() + interval '9 days',
    'a timed clock is answered as it is');
  p := pg_temp.profile(timed);
  perform pg_temp.assert_true(p.paid_until = now() + interval '9 days' and p.stripe_canceled is true,
    'a timed clock keeps its end and the Stripe renewal reads as off');

  update public.profiles set stripe_customer_id = 'cus_1404', patron_until = now() + interval '33 days' where id = free;
  perform pg_temp.assert_true(public.settle_replaced_stripe_clock(free, 'cus_1404', now() + interval '20 days') is null,
    'an account with no access gets no clock');
  p := pg_temp.profile(free);
  perform pg_temp.assert_true(p.paid is not true and p.paid_until is null, 'an account with no access stays without one');
end;
$$;

-- 4. Nothing Stripe was paid for is left: the member clock is the Patrono clock.
do $$
declare
  u uuid := '00000000-0000-4000-8000-000000021405';
begin
  perform pg_temp.stripe_event(u, 'evt_member_5', true, now() + interval '20 days');
  perform pg_temp.patron_month(u, 'pay_patron_5');
  perform pg_temp.assert_true(public.settle_replaced_stripe_clock(u, 'cus_1405', null) = now() + interval '33 days',
    'with no paid period the member clock ends with the Patrono');
end;
$$;

do $$
declare
  u uuid := '00000000-0000-4000-8000-000000021407';
begin
  perform pg_temp.stripe_event(u, 'evt_member_7', true, now() + interval '20 days');
  update public.profiles set patron_until = now() - interval '2 days' where id = u;
  perform pg_temp.assert_true(public.settle_replaced_stripe_clock(u, 'cus_1407', now() - interval '1 day') = now(),
    'a period and a Patrono both over leave no member day');
  perform pg_temp.assert_true(public.membership_tier(pg_temp.profile(u)) = 'free', 'the account is free once nothing paid is left');
end;
$$;

-- 5. A lifetime Patrono already set both clocks for good: nothing to settle, nothing shortened.
do $$
declare
  u uuid := '00000000-0000-4000-8000-000000021406';
  p public.profiles;
begin
  perform pg_temp.stripe_event(u, 'evt_member_6', true, now() + interval '20 days');
  perform public.grant_billing_entitlement('woovi', 'charge:lifetime_6', 'lifetime_6', 'OPENPIX:CHARGE_COMPLETED', u, 86400, null,
    '{}'::jsonb, 'patron', true);
  perform pg_temp.assert_true(
    public.settle_replaced_stripe_clock(u, 'cus_1406', now() + interval '20 days') = public.membership_lifetime_until(),
    'a lifetime clock is answered as it is');
  p := pg_temp.profile(u);
  perform pg_temp.assert_true(p.paid_until = public.membership_lifetime_until() and p.patron_until = public.membership_lifetime_until(),
    'a lifetime Patron keeps both lifetime clocks');

  -- A settled clock never runs past the lifetime timestamp: the pages tell a lifetime plan by it.
  update public.profiles set paid_until = null where id = u;
  perform pg_temp.assert_true(
    public.settle_replaced_stripe_clock(u, 'cus_1406', now() + interval '20 days') = public.membership_lifetime_until(),
    'an open clock next to a lifetime Patrono settles at the lifetime timestamp');
end;
$$;

-- 6. Service role only, and closed to the browser roles.
do $$
declare
  v_state text;
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000021405"}', true);
  begin
    perform public.settle_replaced_stripe_clock('00000000-0000-4000-8000-000000021405', 'cus_1405', now() + interval '99 days');
  exception when others then
    v_state := sqlstate;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(v_state = '42501', 'only the service role settles a clock');
  perform pg_temp.assert_true(
    not has_function_privilege('authenticated', 'public.settle_replaced_stripe_clock(uuid, text, timestamptz)', 'execute')
    and not has_function_privilege('anon', 'public.settle_replaced_stripe_clock(uuid, text, timestamptz)', 'execute')
    and has_function_privilege('service_role', 'public.settle_replaced_stripe_clock(uuid, text, timestamptz)', 'execute'),
    'the function is executable by the service role alone');
  begin
    v_state := null;
    perform public.settle_replaced_stripe_clock('00000000-0000-4000-8000-000000021405', ' ', now());
  exception when others then
    v_state := sqlstate;
  end;
  perform pg_temp.assert_true(v_state = '22000', 'a settlement that names no customer is refused');
end;
$$;

rollback;
\echo 'All Stripe clock settlement assertions passed.'
