\set ON_ERROR_STOP on
-- A recovered Asaas payment (p_recovery) on a member clock Stripe holds open saves the end of its
-- period (0277): when Stripe ends, the membership lasts until then. The period counts from the
-- payment, and the later end wins. Runs as postgres inside one rolled-back transaction; now() is one
-- instant for the whole file.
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

create function pg_temp.profile(p_user uuid)
returns public.profiles
language sql
as $$
  select p from public.profiles p where p.id = p_user;
$$;

create function pg_temp.id(p_n integer)
returns uuid
language sql
as $$
  select ('00000000-0000-4000-8000-0000000277' || lpad(p_n::text, 2, '0'))::uuid;
$$;

create function pg_temp.day(p_n integer)
returns timestamptz
language sql
as $$
  select now() + make_interval(days => p_n);
$$;

-- One Stripe event, p_at seconds after the checkout.
create function pg_temp.stripe(p_user uuid, p_at integer, p_paid boolean, p_patch jsonb default '{}'::jsonb)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'stripe', 'evt_' || p_user || '_' || p_at || p_patch::text, 'evt_' || p_user || '_' || p_at,
    case when p_paid then 'customer.subscription.updated' else 'customer.subscription.deleted' end,
    p_user, 0, case when p_paid and p_at > 0 then pg_temp.day(20) end,
    jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint + p_at, '_membership_paid', p_paid,
      'stripe_customer_id', 'cus_' || right(p_user::text, 4)) || p_patch,
    'member', false
  );
$$;

-- A one-off Pix of 30 days, as wooviBilling sends it: 33 days of access.
create function pg_temp.pix(p_user uuid)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'woovi', 'pix_' || p_user, 'pix_' || p_user, 'OPENPIX:CHARGE_COMPLETED', p_user, 33 * 86400,
    pg_temp.day(30), jsonb_build_object('woovi_charge_id', 'pix_' || p_user), 'member', false
  );
$$;

-- A monthly payment made p_days_ago days ago, as applyAsaasPayment sends it.
create function pg_temp.asaas(p_user uuid, p_key text, p_days_ago integer, p_recovery boolean default true, p_tier text default 'member', p_lifetime boolean default false)
returns boolean
language sql
as $$
  select public.grant_asaas_payment(
    p_user, p_key || p_user, null, null, null, case when p_recovery then 'ADMIN_RECONCILE' else 'PAYMENT_CONFIRMED' end,
    pg_temp.day(-p_days_ago), 33 * 86400, pg_temp.day(30 - p_days_ago),
    jsonb_build_object('asaas_customer_id', 'cus_asaas', 'asaas_subscription_id', 'sub_asaas'),
    p_recovery, p_tier, p_lifetime
  );
$$;

create function pg_temp.assert_member(p_user uuid, p_until timestamptz, p_renews_at timestamptz, p_name text)
returns void
language plpgsql
as $$
declare
  p public.profiles := pg_temp.profile(p_user);
begin
  perform pg_temp.assert_true(
    p.paid is true and p.paid_until is not distinct from p_until and p.renews_at is not distinct from p_renews_at,
    format('%s (paid %s, paid_until %s, renews_at %s, now %s)', p_name, p.paid, p.paid_until, p.renews_at, now()));
end;
$$;

insert into auth.users (id, email)
select pg_temp.id(n), 'recovered-period-' || n || '@example.invalid' from generate_series(1, 15) as n;

-- 1. What does not change, on a base with or without 0277.
do $$
declare
  u uuid;
  v_lifetime timestamptz := public.membership_lifetime_until();
begin
  -- The recovery itself leaves the open clock open.
  u := pg_temp.id(1);
  perform pg_temp.stripe(u, 1, true);
  perform pg_temp.asaas(u, 'pay_', 5);
  perform pg_temp.assert_member(u, null, pg_temp.day(25), 'a recovered payment leaves the open clock open');

  -- A period already over gives nothing back.
  u := pg_temp.id(2);
  perform pg_temp.stripe(u, 1, true);
  perform pg_temp.asaas(u, 'pay_', 40);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true((pg_temp.profile(u)).paid is false and (pg_temp.profile(u)).paid_until is null,
    'a recovered period that is over leaves no access');

  -- A timed clock takes the later end.
  u := pg_temp.id(3);
  update public.profiles set paid = true, paid_until = pg_temp.day(10) where id = u;
  perform pg_temp.asaas(u, 'pay_', 5);
  perform pg_temp.assert_member(u, pg_temp.day(28), pg_temp.day(25), 'a recovery moves a timed clock to the end of its period');
  perform pg_temp.asaas(u, 'old_', 20);
  perform pg_temp.assert_member(u, pg_temp.day(28), pg_temp.day(25), 'and an older one never shortens it');
  perform pg_temp.stripe(u, 1, true);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, pg_temp.day(28), null, 'the end of Stripe leaves a timed clock');

  -- Lifetime, already there or recovered.
  u := pg_temp.id(4);
  update public.profiles set paid = true, paid_until = v_lifetime where id = u;
  perform pg_temp.asaas(u, 'pay_', 5);
  perform pg_temp.assert_member(u, v_lifetime, pg_temp.day(25), 'a lifetime clock never moves');
  u := pg_temp.id(5);
  perform pg_temp.stripe(u, 1, true);
  perform pg_temp.asaas(u, 'pay_', 5, true, 'patron', true);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true((pg_temp.profile(u)).paid is true and (pg_temp.profile(u)).paid_until = v_lifetime
    and (pg_temp.profile(u)).patron_until = v_lifetime, 'a recovered lifetime stays');

  perform pg_temp.assert_true(not exists (
    select 1 from public.billing_webhook_events
    where access_until is not null and user_id in (select pg_temp.id(n) from generate_series(2, 5) as n)
  ), 'none of these saves an end');

  -- A payment that is not a recovery adds its days from now, once.
  u := pg_temp.id(6);
  perform pg_temp.stripe(u, 1, true);
  perform pg_temp.asaas(u, 'pay_', 5, false);
  perform pg_temp.assert_true(pg_temp.asaas(u, 'pay_', 5) is false, 'a payment already recorded is not recovered again');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, pg_temp.day(33), pg_temp.day(25), 'a normal payment saves its period as before');

  -- A Patrono year already paid.
  u := pg_temp.id(7);
  perform pg_temp.stripe(u, 1, true);
  update public.profiles set patron_until = pg_temp.day(300) where id = u;
  perform pg_temp.asaas(u, 'pay_', 5);
  perform pg_temp.asaas(u, 'patron_', 5, true, 'patron');
  perform pg_temp.assert_true((pg_temp.profile(u)).patron_until = pg_temp.day(300), 'a paid Patrono clock never moves');
end $$;

-- 2. Stripe ends after the recovery: the access lasts to the end of the recovered period.
do $$
declare
  c record;
  u uuid;
  v_before public.profiles;
begin
  for c in select * from (values (8, 'member'), (9, 'patron')) as t(n, tier) loop
    u := pg_temp.id(c.n);
    perform pg_temp.stripe(u, 1, true);
    perform pg_temp.asaas(u, 'pay_', 5, true, c.tier);
    v_before := pg_temp.profile(u);
    perform pg_temp.assert_true(pg_temp.asaas(u, 'pay_', 5, true, c.tier) is false, 'a repeated recovery is refused');
    perform pg_temp.assert_true(pg_temp.profile(u) is not distinct from v_before, 'and changes nothing');
    perform pg_temp.stripe(u, 60, false);
    perform pg_temp.assert_member(u, pg_temp.day(28), pg_temp.day(25),
      format('a recovered %s payment keeps its days after Stripe', c.tier));
    perform pg_temp.assert_true(public.membership_tier(pg_temp.profile(u)) = c.tier, 'and its tier');
    v_before := pg_temp.profile(u);
    perform pg_temp.assert_true(pg_temp.asaas(u, 'pay_', 5, true, c.tier) is false, 'a recovery repeated after Stripe is refused');
    perform pg_temp.assert_true(pg_temp.profile(u) is not distinct from v_before, 'and changes nothing either');
  end loop;

  -- The subscription was already over: stripe-webhook takes its checkout back.
  u := pg_temp.id(10);
  perform pg_temp.stripe(u, 0, true);
  perform pg_temp.asaas(u, 'pay_', 5);
  perform pg_temp.stripe(u, 0, false, '{"_stripe_unless_renewing": true}');
  perform pg_temp.assert_member(u, pg_temp.day(28), pg_temp.day(25), 'a subscription that was over leaves the recovered days alone');
end $$;

-- 3. The later end wins, in any order, and nothing is counted twice.
do $$
declare
  u uuid;
begin
  -- Two months recovered, the newest first: the end is the one of the newest.
  u := pg_temp.id(11);
  perform pg_temp.stripe(u, 1, true);
  perform pg_temp.asaas(u, 'new_', 5);
  perform pg_temp.asaas(u, 'old_', 20);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, pg_temp.day(28), pg_temp.day(25), 'two recovered months end with the newest');

  -- A saved Pix that ends later is not shortened.
  u := pg_temp.id(12);
  perform pg_temp.stripe(u, 1, true);
  perform pg_temp.pix(u);
  perform pg_temp.asaas(u, 'pay_', 5);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, pg_temp.day(33), pg_temp.day(30), 'a recovery never shortens a saved end');

  -- A payment made after it goes after the saved end, like on a timed clock.
  u := pg_temp.id(13);
  perform pg_temp.stripe(u, 1, true);
  perform pg_temp.asaas(u, 'pay_', 5);
  perform pg_temp.pix(u);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, pg_temp.day(61), pg_temp.day(30), 'a later Pix goes after the recovered days');

  -- Recovered once Stripe had closed the clock at an older recovered end: the clock moves to the new
  -- end, opens again if Stripe charges, and comes back to it.
  u := pg_temp.id(14);
  perform pg_temp.stripe(u, 1, true);
  perform pg_temp.asaas(u, 'old_', 20);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, pg_temp.day(13), pg_temp.day(10), 'Stripe closes at the older end');
  perform pg_temp.asaas(u, 'new_', 5);
  perform pg_temp.assert_member(u, pg_temp.day(28), pg_temp.day(25), 'a recovery after it moves the clock');
  perform pg_temp.stripe(u, 120, true);
  perform pg_temp.assert_member(u, null, pg_temp.day(20), 'a subscription that charges again opens it');
  perform pg_temp.stripe(u, 180, false);
  perform pg_temp.assert_member(u, pg_temp.day(28), pg_temp.day(25), 'and its end goes back to the recovered one');

  -- An Asaas subscription the player canceled keeps its days and names no renewal.
  u := pg_temp.id(15);
  perform pg_temp.stripe(u, 1, true);
  update public.profiles set asaas_canceled = true where id = u;
  perform pg_temp.asaas(u, 'pay_', 5);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, pg_temp.day(28), null, 'a canceled Asaas subscription keeps the days and no renewal date');
end $$;

-- 4. Only the server calls the grant.
do $$
declare
  f text := 'public.grant_asaas_payment(uuid,text,text,text,text,text,timestamptz,integer,timestamptz,jsonb,boolean,text,boolean)';
  r text;
begin
  perform pg_temp.assert_true(
    (select prosecdef and proconfig @> array['search_path=public'] from pg_proc where oid = f::regprocedure),
    'the grant runs as its owner with a fixed search_path');
  perform pg_temp.assert_true(has_function_privilege('service_role', f, 'execute'), 'service_role runs the grant');
  foreach r in array array['anon', 'authenticated'] loop
    perform pg_temp.assert_true(not has_function_privilege(r, f, 'execute'), r || ' does not run the grant');
  end loop;
end $$;

rollback;
