\set ON_ERROR_STOP on
-- An account whose member clock Stripe holds open pays a period on a Brazilian rail (0273). When
-- Stripe ends its access, the membership lasts until the end of that period: not cut, not endless.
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
  select ('00000000-0000-4000-8000-0000000273' || lpad(p_n::text, 2, '0'))::uuid;
$$;

-- One Stripe event, p_at seconds after the checkout.
create function pg_temp.stripe(p_user uuid, p_at integer, p_paid boolean, p_renews_at timestamptz default null, p_tier text default 'member')
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'stripe', 'evt_' || p_user || '_' || p_at, 'evt_' || p_user || '_' || p_at,
    case when p_paid then 'customer.subscription.updated' else 'customer.subscription.deleted' end,
    p_user, 0, p_renews_at,
    jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint + p_at, '_membership_paid', p_paid,
      'stripe_customer_id', 'cus_' || right(p_user::text, 4)),
    p_tier, false
  );
$$;

-- stripe-webhook finds the subscription of the checkout already over (event 0): with the key of
-- 0272, or without it as an older webhook sends it.
create function pg_temp.take_back(p_user uuid, p_keyed boolean default true)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'stripe', 'evt_' || p_user || '_0:ended', 'evt_' || p_user || '_0', 'checkout.session.completed', p_user, 0, null,
    jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint, '_membership_paid', false)
      || case when p_keyed then '{"_stripe_unless_renewing": true}'::jsonb else '{}'::jsonb end,
    'member', false
  );
$$;

-- A one-off Pix of 30 days, as wooviBilling sends it: 33 days of access, and its charge on the patch.
create function pg_temp.pix(p_user uuid, p_key text, p_tier text default 'member', p_patch jsonb default '{}'::jsonb, p_lifetime boolean default false)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'woovi', p_key || p_user, p_key || p_user, 'OPENPIX:CHARGE_COMPLETED', p_user, 33 * 86400,
    now() + interval '30 days', jsonb_build_object('woovi_charge_id', p_key) || p_patch, p_tier, p_lifetime
  );
$$;

-- A gift, as wooviBilling sends it: no identifier of its charge, since the recipient keeps their own (0276).
create function pg_temp.gift(p_user uuid, p_key text default 'gift_', p_tier text default 'patron', p_lifetime boolean default false)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'woovi', p_key || p_user, p_key || p_user, 'OPENPIX:CHARGE_COMPLETED', p_user, 33 * 86400,
    now() + interval '30 days', '{}'::jsonb, p_tier, p_lifetime
  );
$$;

-- The three dates of the profile and whether it is paid.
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
select pg_temp.id(n), 'saved-period-' || n || '@example.invalid' from generate_series(1, 33) as n;

-- 1. The subscription was already over when the Pix was paid: the takeback closes the open clock at
--    the end of the Pix, from a webhook of either version, and a repeat changes nothing.
do $$
declare
  c record;
  u uuid;
  v_before public.profiles;
begin
  for c in select * from (values (1, 'member', true), (2, 'patron', true), (3, 'member', false)) as t(n, tier, keyed) loop
    u := pg_temp.id(c.n);
    perform pg_temp.stripe(u, 0, true, null, c.tier);
    perform pg_temp.pix(u, 'pix_', c.tier);
    perform pg_temp.assert_member(u, null, now() + interval '30 days', 'a Pix leaves the open clock open');
    v_before := pg_temp.profile(u);
    perform pg_temp.take_back(u, c.keyed);
    perform pg_temp.assert_member(u, now() + interval '33 days', now() + interval '30 days',
      format('a %s Pix after a subscription that was over ends the access with its period (key %s)', c.tier, c.keyed));
    perform pg_temp.assert_true((pg_temp.profile(u)).patron_until is not distinct from v_before.patron_until,
      'the takeback leaves the paid Patrono clock');
    perform pg_temp.assert_true(public.membership_tier(pg_temp.profile(u)) = c.tier, 'the tier paid by Pix stays');
    v_before := pg_temp.profile(u);
    perform pg_temp.assert_true(pg_temp.take_back(u, c.keyed) is false, 'a repeated takeback says it changed nothing');
    perform pg_temp.assert_true(pg_temp.profile(u) is not distinct from v_before, 'a repeated takeback changes nothing');
  end loop;
end $$;

-- 2. Stripe ends the subscription after the Pix: at once, or first with a payment that failed (its
--    event carries the end of the Stripe period, which never replaces the renewal date of the Pix).
do $$
declare
  c record;
  u uuid;
begin
  for c in select * from (values (4, null::interval), (5, interval '5 days')) as t(n, failing_until) loop
    u := pg_temp.id(c.n);
    perform pg_temp.stripe(u, 0, true, now() + interval '20 days', 'patron');
    perform pg_temp.pix(u, 'pix_', 'patron');
    if c.failing_until is not null then
      perform pg_temp.assert_true(pg_temp.stripe(u, 60, false, now() + c.failing_until), 'the inactive status applies');
      perform pg_temp.assert_member(u, now() + interval '33 days', now() + interval '30 days', 'an inactive status keeps the Pix period');
    end if;
    perform pg_temp.assert_true(pg_temp.stripe(u, 120, false), 'the cancellation applies');
    perform pg_temp.assert_member(u, now() + interval '33 days', now() + interval '30 days', 'a cancellation keeps the Pix period');
    perform pg_temp.assert_true((pg_temp.profile(u)).patron_until = now() + interval '33 days', 'and its Patrono clock');
    perform pg_temp.assert_true((pg_temp.profile(u)).stripe_event_created_at = extract(epoch from now())::bigint + 120,
      'the cancellation is the newest Stripe event of the account');
  end loop;
end $$;

-- 3. Stripe charges again after a payment that failed: the clock opens again, and still ends with
--    the Pix once the subscription is over.
do $$
declare
  u uuid := pg_temp.id(6);
begin
  perform pg_temp.stripe(u, 0, true, now() + interval '1 day');
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.stripe(u, 60, false, now() + interval '1 day');
  perform pg_temp.stripe(u, 120, true, now() + interval '31 days');
  perform pg_temp.assert_member(u, null, now() + interval '31 days', 'a subscription that charges again holds the clock open');
  perform pg_temp.stripe(u, 180, false);
  perform pg_temp.assert_member(u, now() + interval '33 days', now() + interval '30 days', 'and the Pix period is still there after it');
end $$;

-- 4. Several payments add up as they do on a timed clock, before or after Stripe is over.
do $$
declare
  u uuid := pg_temp.id(7);
  v_month_later timestamptz := ((now() + interval '30 days') at time zone 'UTC' + interval '1 month' + interval '3 days') at time zone 'UTC';
begin
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'pix1_');
  perform pg_temp.pix(u, 'pix2_');
  perform pg_temp.stripe(u, 60, false, now() + interval '20 days');
  perform pg_temp.assert_member(u, now() + interval '66 days', now() + interval '30 days', 'two Pix months add up');
  perform pg_temp.pix(u, 'pix3_');
  perform pg_temp.assert_member(u, now() + interval '99 days', now() + interval '30 days', 'a Pix after the end of Stripe extends the clock');
  perform pg_temp.stripe(u, 120, false);
  perform pg_temp.assert_member(u, now() + interval '99 days', now() + interval '30 days', 'and a later cancellation takes nothing from it');

  -- An upgrade for the rest of the days paid adds none.
  u := pg_temp.id(8);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'pix1_');
  perform pg_temp.pix(u, 'pix2_', 'patron', '{"_membership_patron_until_sync":"true"}');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, now() + interval '33 days', now() + interval '30 days', 'an upgrade adds no day to the saved period');

  -- An installment of Pix Automático adds its calendar month.
  u := pg_temp.id(9);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'pix1_');
  perform pg_temp.pix(u, 'pix2_', 'member', '{"_membership_renewal":"true"}');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, v_month_later, now() + interval '30 days', 'an installment adds one month to the saved period');
end $$;

-- 5. The other Brazilian rails go through the same grant.
do $$
declare
  u uuid := pg_temp.id(10);
begin
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform public.grant_asaas_payment(u, 'pay_27310', null, null, 'evt_27310', 'PAYMENT_CONFIRMED', now(),
    33 * 86400, now() + interval '30 days', '{}'::jsonb, false, 'member', false);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, now() + interval '33 days', now() + interval '30 days', 'a payment on Asaas keeps its period too');
end $$;

-- 6. Nothing paid is left: the end of Stripe is the end of the access, as before.
do $$
declare
  u uuid := pg_temp.id(11);
begin
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.assert_member(u, null, now() + interval '20 days', 'an active subscription holds the clock open');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true((pg_temp.profile(u)).paid is false, 'a cancellation with no other payment ends the access');

  u := pg_temp.id(12);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'pix_');
  update public.billing_webhook_events set access_until = now() - interval '1 second' where user_id = u and access_until is not null;
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true((pg_temp.profile(u)).paid is false and (pg_temp.profile(u)).paid_until is null,
    'a Pix period that is over gives nothing back');

  -- Access someone removed by hand does not come back with the saved period.
  u := pg_temp.id(13);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'pix_');
  update public.profiles set paid = false where id = u;
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true((pg_temp.profile(u)).paid is false, 'a removed access stays removed');
end $$;

-- 7. A gift paid for the recipient (0276): its days count like those of a Pix, and it writes no
--    billing identifier.
do $$
declare
  c record;
  u uuid;
  v_before public.profiles;
  v_patron timestamptz;
begin
  for c in select * from (values (16, 'member'), (26, 'patron')) as t(n, tier) loop
    -- Stripe cancels after the gift.
    u := pg_temp.id(c.n);
    v_patron := case when c.tier = 'patron' then now() + interval '33 days' end;
    perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
    v_before := pg_temp.profile(u);
    perform pg_temp.gift(u, 'gift_', c.tier);
    perform pg_temp.assert_member(u, null, now() + interval '30 days', 'a gift leaves the open clock open');
    perform pg_temp.assert_true(pg_temp.gift(u, 'gift_', c.tier) is false, 'a replayed gift is refused');
    v_before.renews_at := now() + interval '30 days';
    v_before.patron_until := v_patron;
    perform pg_temp.assert_true(pg_temp.profile(u) is not distinct from v_before,
      'a gift moves the renewal date and the Patrono clock alone: the billing identifiers stay');
    perform pg_temp.stripe(u, 60, false);
    perform pg_temp.assert_member(u, now() + interval '33 days', now() + interval '30 days',
      format('a cancellation leaves the days of a %s gift', c.tier));
    perform pg_temp.assert_true((pg_temp.profile(u)).patron_until is not distinct from v_patron, 'and its Patrono clock');
  end loop;

  -- The subscription was already over: the takeback closes the clock at the end of the gift.
  for c in select * from (values (27, 'member', true), (28, 'patron', true), (29, 'member', false)) as t(n, tier, keyed) loop
    u := pg_temp.id(c.n);
    perform pg_temp.stripe(u, 0, true, null);
    perform pg_temp.gift(u, 'gift_', c.tier);
    perform pg_temp.take_back(u, c.keyed);
    perform pg_temp.assert_member(u, now() + interval '33 days', now() + interval '30 days',
      format('a %s gift after a subscription that was over ends the access with it (key %s)', c.tier, c.keyed));
  end loop;

  -- It adds to a Pix already saved, and a Pix adds to it, each once.
  u := pg_temp.id(30);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.gift(u, 'gift_', 'member');
  perform pg_temp.gift(u, 'gift_', 'member');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, now() + interval '66 days', now() + interval '30 days', 'a gift goes after a saved Pix');
  perform pg_temp.gift(u, 'more_', 'member');
  perform pg_temp.pix(u, 'last_');
  perform pg_temp.assert_member(u, now() + interval '132 days', now() + interval '30 days', 'and later payments go after both');
end $$;

-- 8. What does not change: lifetime, stores, a timed clock and a Patrono year already paid.
do $$
declare
  u uuid := pg_temp.id(14);
  v_lifetime timestamptz := public.membership_lifetime_until();
begin
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'life_', 'patron', '{}', true);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true((pg_temp.profile(u)).paid is true and (pg_temp.profile(u)).paid_until = v_lifetime
    and (pg_temp.profile(u)).patron_until = v_lifetime, 'a lifetime bought by a Stripe member stays');

  u := pg_temp.id(15);
  update public.profiles set paid = true, paid_until = v_lifetime where id = u;
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, v_lifetime, null, 'a lifetime clock never moves');

  -- A store member: the clock is the store's own.
  u := pg_temp.id(17);
  update public.profiles set paid = true, paid_until = now() + interval '25 days', renews_at = now() + interval '25 days',
    native_store_platform = 'apple', native_subscription_status = 'active', native_subscription_expires_at = now() + interval '25 days'
  where id = u;
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, now() + interval '25 days', null, 'a store member keeps the clock of the store');

  -- Days paid before Stripe: the clock was never open.
  u := pg_temp.id(18);
  update public.profiles set paid = true, paid_until = now() + interval '10 days' where id = u;
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.assert_member(u, now() + interval '43 days', now() + interval '30 days', 'a Pix extends a timed clock');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_member(u, now() + interval '43 days', null, 'and the end of Stripe leaves it');

  -- A Patrono year already paid: its clock is the same before and after.
  u := pg_temp.id(19);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  update public.profiles set patron_until = now() + interval '300 days' where id = u;
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true((pg_temp.profile(u)).patron_until = now() + interval '300 days', 'a paid Patrono clock never moves');

  -- A gift on a timed clock, a lifetime one and one a store keeps.
  u := pg_temp.id(31);
  update public.profiles set paid = true, paid_until = now() + interval '10 days' where id = u;
  perform pg_temp.gift(u);
  perform pg_temp.assert_member(u, now() + interval '43 days', now() + interval '30 days', 'a gift extends a timed clock');
  u := pg_temp.id(32);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.gift(u, 'life_', 'patron', true);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true((pg_temp.profile(u)).paid is true and (pg_temp.profile(u)).paid_until = v_lifetime
    and (pg_temp.profile(u)).patron_until = v_lifetime, 'a lifetime gift stays');
  u := pg_temp.id(33);
  update public.profiles set paid = true, paid_until = now() + interval '25 days', native_store_platform = 'apple',
    native_subscription_status = 'active', native_subscription_expires_at = now() + interval '25 days' where id = u;
  perform pg_temp.gift(u);
  perform pg_temp.assert_member(u, now() + interval '58 days', now() + interval '30 days', 'a gift extends the clock of a store member');

  perform pg_temp.assert_true(not exists (
    select 1 from public.billing_webhook_events
    where access_until is not null and user_id in (select pg_temp.id(n) from unnest(array[11, 14, 15, 17, 18, 31, 32, 33]) as n)
  ), 'only a period paid on an open clock is saved');
end $$;

-- 9. Only the server reads the saved period and calls the grant.
do $$
declare
  f text := 'public.grant_billing_entitlement(text,text,text,text,uuid,integer,timestamptz,jsonb,text,boolean)';
  r text;
begin
  perform pg_temp.assert_true(has_function_privilege('service_role', f, 'execute'), 'service_role runs the grant');
  foreach r in array array['anon', 'authenticated'] loop
    perform pg_temp.assert_true(not has_function_privilege(r, f, 'execute'), r || ' does not run the grant');
  end loop;
  perform pg_temp.assert_true(
    (select relrowsecurity from pg_class where oid = 'public.billing_webhook_events'::regclass)
      and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'billing_webhook_events'),
    'no client role reads the rows of the saved periods');
end $$;

rollback;
