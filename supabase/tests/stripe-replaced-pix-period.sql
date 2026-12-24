\set ON_ERROR_STOP on
-- The end a Pix saved while Stripe held the member clock open (0273), in the three cases of 0274: a
-- Patrono that ends the Stripe subscription keeps those days, an active event in the same second as
-- the event that closed the clock opens it again, and a Patrono paid by Pix on top of a Stripe one
-- runs to its end.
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
  select ('00000000-0000-4000-8000-0000000274' || lpad(p_n::text, 2, '0'))::uuid;
$$;

-- One Stripe event, p_at seconds after the checkout. p_key tells two events of one second apart.
create function pg_temp.stripe(p_user uuid, p_at integer, p_paid boolean, p_renews_at timestamptz default null, p_key text default '')
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'stripe', 'evt_' || p_user || '_' || p_at || p_key, 'evt_' || p_user || '_' || p_at || p_key,
    case when p_paid then 'customer.subscription.updated' else 'customer.subscription.deleted' end,
    p_user, 0, p_renews_at,
    jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint + p_at, '_membership_paid', p_paid,
      'stripe_customer_id', 'cus_' || right(p_user::text, 4)),
    'member', false
  );
$$;

-- An active event of a Stripe Patrono, which carries the end of its own clock.
create function pg_temp.stripe_patron(p_user uuid, p_at integer, p_left interval, p_key text default '')
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'stripe', 'evt_' || p_user || '_' || p_at || p_key, 'evt_' || p_user || '_' || p_at || p_key, 'customer.subscription.updated',
    p_user, 0, now() + p_left - interval '3 days',
    jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint + p_at, '_membership_paid', true,
      '_membership_patron_until', now() + p_left, 'stripe_customer_id', 'cus_' || right(p_user::text, 4)),
    'patron', false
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

create function pg_temp.gift(p_user uuid, p_tier text default 'patron')
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'woovi', 'gift_' || p_user, 'gift_' || p_user, 'OPENPIX:CHARGE_COMPLETED', p_user, 33 * 86400,
    now() + interval '30 days', '{}'::jsonb, p_tier, false
  );
$$;

-- The first payment of a Patrono month by card, on Asaas.
create function pg_temp.patron_card(p_user uuid)
returns boolean
language sql
as $$
  select public.grant_asaas_payment(p_user, 'pay_' || p_user, null, null, 'evt_pay_' || p_user, 'PAYMENT_CONFIRMED', now(),
    33 * 86400, now() + interval '30 days', '{}'::jsonb, false, 'patron', false);
$$;

create function pg_temp.settle(p_user uuid, p_stripe_left interval)
returns timestamptz
language sql
as $$
  select public.settle_replaced_stripe_clock(p_user, 'cus_' || right(p_user::text, 4), now() + p_stripe_left);
$$;

-- The clock of a paid profile; null is the open one.
create function pg_temp.assert_clock(p_user uuid, p_left interval, p_name text)
returns void
language plpgsql
as $$
declare
  p public.profiles := pg_temp.profile(p_user);
begin
  perform pg_temp.assert_true(p.paid is true and p.paid_until is not distinct from now() + p_left,
    format('%s (paid %s, %s left)', p_name, p.paid, p.paid_until - now()));
end;
$$;

insert into auth.users (id, email)
select pg_temp.id(n), 'replaced-period-' || n || '@example.invalid' from generate_series(1, 29) as n;

-- 1. A Pix month, then a Patrono that ends the Stripe subscription with 10 days of it left: 33 days
--    of Pix, 33 of Patrono and 10 of Stripe, whichever rail the Patrono is on and whichever came first.
do $$
declare
  c record;
  u uuid;
  p public.profiles;
begin
  for c in select * from (values (1, 'card'), (2, 'pix'), (3, 'patron first')) as t(n, route) loop
    u := pg_temp.id(c.n);
    perform pg_temp.stripe(u, 0, true, now() + interval '10 days');
    if c.route <> 'patron first' then perform pg_temp.pix(u, 'pix_'); end if;
    if c.route = 'pix' then perform pg_temp.pix(u, 'patron_', 'patron'); else perform pg_temp.patron_card(u); end if;
    if c.route = 'patron first' then perform pg_temp.pix(u, 'pix_'); end if;
    perform pg_temp.assert_clock(u, null, 'the payments leave the open clock open');

    perform pg_temp.assert_true(pg_temp.settle(u, interval '10 days') = now() + interval '76 days',
      format('the settled clock keeps the Pix month (%s)', c.route));
    perform pg_temp.assert_clock(u, interval '76 days', 'the profile holds the settled clock');
    p := pg_temp.profile(u);
    perform pg_temp.assert_true(p.patron_until = now() + interval '33 days' and public.membership_tier(p) = 'patron',
      'the Patrono clock stays as it was paid');
    perform pg_temp.assert_true(p.stripe_canceled is true, 'the Stripe renewal reads as off');

    -- Counted once: a second settlement and the last events of the subscription move nothing.
    perform pg_temp.assert_true(pg_temp.settle(u, interval '10 days') = now() + interval '76 days', 'a second settlement moves nothing');
    perform pg_temp.stripe(u, 60, false);
    perform pg_temp.assert_clock(u, interval '76 days', 'the end of the subscription takes no day');
    perform pg_temp.pix(u, 'next_', 'patron');
    perform pg_temp.assert_clock(u, interval '109 days', 'the next payment adds its period and no other');
  end loop;
end $$;

-- Two Pix months add up, no Stripe day left adds none, and a saved end that is over is worth nothing.
do $$
declare
  u uuid := pg_temp.id(4);
begin
  perform pg_temp.stripe(u, 0, true, now() + interval '10 days');
  perform pg_temp.pix(u, 'pix1_');
  perform pg_temp.pix(u, 'pix2_');
  perform pg_temp.patron_card(u);
  perform pg_temp.settle(u, interval '10 days');
  perform pg_temp.assert_clock(u, interval '109 days', 'two Pix months, the Patrono and the Stripe days');

  u := pg_temp.id(5);
  perform pg_temp.stripe(u, 0, true, now() + interval '10 days');
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.patron_card(u);
  perform pg_temp.settle(u, interval '-1 day');
  perform pg_temp.assert_clock(u, interval '66 days', 'a Stripe period that is over adds nothing');

  u := pg_temp.id(6);
  perform pg_temp.stripe(u, 0, true, now() + interval '10 days');
  perform pg_temp.pix(u, 'pix_');
  update public.billing_webhook_events set access_until = now() - interval '1 day' where user_id = u and access_until is not null;
  perform pg_temp.settle(u, interval '10 days');
  perform pg_temp.assert_clock(u, interval '10 days', 'a Pix month that is over adds nothing');

  -- The upgrade for the rest of the days paid is the same days on the Patrono clock.
  u := pg_temp.id(7);
  perform pg_temp.stripe(u, 0, true, now() + interval '10 days');
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.pix(u, 'upgrade_', 'patron', '{"_membership_patron_until_sync":"true"}');
  perform pg_temp.settle(u, interval '10 days');
  perform pg_temp.assert_clock(u, interval '43 days', 'an upgrade over the Pix days counts them once');
end $$;

-- 2. Stripe closes the clock at the Pix end and an active event of the same second comes after it.
do $$
declare
  c record;
  u uuid;
  v_before public.profiles;
begin
  for c in select * from (values (8, 0, ':ended'), (9, 60, '')) as t(n, closed_at, closing_key) loop
    u := pg_temp.id(c.n);
    perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
    perform pg_temp.pix(u, 'pix_');
    perform pg_temp.assert_true(pg_temp.stripe(u, c.closed_at, false, null, c.closing_key), 'the inactive event applies');
    perform pg_temp.assert_clock(u, interval '33 days', 'and closes the clock at the Pix end');

    -- What is older than the close, or was applied before it, stays refused.
    v_before := pg_temp.profile(u);
    perform pg_temp.assert_true(pg_temp.stripe(u, c.closed_at - 1, true, null, ':older') is false, 'an older active event is refused');
    perform pg_temp.assert_true(pg_temp.stripe(u, 0, true) is false, 'a repeat of the first active event is refused');
    perform pg_temp.assert_true(pg_temp.stripe(u, c.closed_at, false, null, c.closing_key) is false, 'a repeat of the close is refused');
    perform pg_temp.assert_true(pg_temp.profile(u) is not distinct from v_before, 'and none of them changes the profile');

    perform pg_temp.assert_true(pg_temp.stripe(u, c.closed_at, true, now() + interval '31 days', ':active'),
      format('an active event in the second of the close applies (second %s)', c.closed_at));
    perform pg_temp.assert_clock(u, null, 'and opens the clock again');
    perform pg_temp.assert_true((pg_temp.profile(u)).renews_at = now() + interval '31 days', 'with the renewal date of Stripe');

    -- The clock is open, so the same second has nothing more to say.
    v_before := pg_temp.profile(u);
    perform pg_temp.assert_true(pg_temp.stripe(u, c.closed_at, true, now() + interval '31 days', ':active') is false, 'a repeat is refused');
    perform pg_temp.assert_true(pg_temp.stripe(u, c.closed_at, true, null, ':another') is false, 'another active event of that second is refused');
    perform pg_temp.assert_true(pg_temp.stripe(u, c.closed_at - 1, true, null, ':older2') is false, 'an older one is refused');
    perform pg_temp.assert_true(pg_temp.profile(u) is not distinct from v_before, 'and none of them changes the profile');

    -- The Pix end keeps waiting for the real end of the subscription.
    perform pg_temp.stripe(u, 120, false);
    perform pg_temp.assert_clock(u, interval '33 days', 'the Pix period is still there after the subscription ends');
  end loop;

  -- Another Pix between the two events moves the saved end and not the answer.
  u := pg_temp.id(10);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'pix1_');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.pix(u, 'pix2_');
  perform pg_temp.assert_clock(u, interval '66 days', 'a Pix after the close extends the clock');
  perform pg_temp.assert_true(pg_temp.stripe(u, 60, true, null, ':active'), 'the active event of that second still applies');
  perform pg_temp.assert_clock(u, null, 'and opens the clock');
  perform pg_temp.stripe(u, 120, false);
  perform pg_temp.assert_clock(u, interval '66 days', 'which ends after both Pix months');
end $$;

-- A Patrono took the place of the subscription: a late active event of its last second opens nothing,
-- not even when no Stripe day was left and the clock stands exactly on the saved end.
do $$
declare
  u uuid := pg_temp.id(11);
begin
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.patron_card(u);
  perform pg_temp.settle(u, interval '0');
  perform pg_temp.assert_clock(u, interval '66 days', 'the clock is settled at the saved end');
  perform pg_temp.assert_true(pg_temp.stripe(u, 0, true, null, ':late') is false, 'a late active event of the last second is refused');
  perform pg_temp.assert_clock(u, interval '66 days', 'and the clock keeps its end');

  u := pg_temp.id(12);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.patron_card(u);
  perform pg_temp.assert_true(pg_temp.settle(u, interval '0') = now() + interval '66 days', 'a clock Stripe closed is answered as it is');
  perform pg_temp.assert_true(pg_temp.stripe(u, 60, true, null, ':late') is false, 'an active event of the close is refused once replaced');
  perform pg_temp.assert_clock(u, interval '66 days', 'and the clock keeps its end');
end $$;

-- 3. What does not change: lifetime, gifts, stores, a Patrono already paid and a clock Stripe never held.
do $$
declare
  u uuid := pg_temp.id(13);
  v_lifetime timestamptz := public.membership_lifetime_until();
begin
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.pix(u, 'life_', 'patron', '{}', true);
  perform pg_temp.assert_true(pg_temp.settle(u, interval '10 days') = v_lifetime, 'a lifetime clock is answered as it is');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true(pg_temp.stripe(u, 60, true, null, ':active') is false
    and (pg_temp.profile(u)).paid_until = v_lifetime and (pg_temp.profile(u)).patron_until = v_lifetime, 'and Stripe never moves it');

  -- The settled clock never passes the lifetime timestamp.
  u := pg_temp.id(14);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.pix(u, 'pix_');
  update public.profiles set patron_until = v_lifetime where id = u;
  perform pg_temp.assert_true(pg_temp.settle(u, interval '10 days') = v_lifetime, 'an open clock next to a lifetime Patrono settles at the lifetime');

  u := pg_temp.id(15);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.gift(u);
  perform pg_temp.settle(u, interval '10 days');
  perform pg_temp.assert_clock(u, interval '43 days', 'a gift of Patrono settles as before');

  -- 0276: a member gift under a Patrono that takes the place of Stripe counts, like a member Pix.
  u := pg_temp.id(29);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.gift(u, 'member');
  perform pg_temp.pix(u, 'patron_', 'patron');
  perform pg_temp.settle(u, interval '10 days');
  perform pg_temp.assert_clock(u, interval '76 days', 'the days of a member gift stay when a Patrono replaces Stripe');

  u := pg_temp.id(16);
  update public.profiles set paid = true, paid_until = now() + interval '25 days', stripe_customer_id = 'cus_' || right(u::text, 4),
    native_store_platform = 'apple', native_subscription_status = 'active', native_subscription_expires_at = now() + interval '25 days'
  where id = u;
  perform pg_temp.assert_true(pg_temp.settle(u, interval '10 days') = now() + interval '25 days', 'a store member keeps the clock of the store');

  u := pg_temp.id(17);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  update public.profiles set patron_until = now() + interval '300 days' where id = u;
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.settle(u, interval '10 days');
  perform pg_temp.assert_clock(u, interval '310 days', 'a Patrono year already paid covers the Pix month and keeps the Stripe days');
  perform pg_temp.assert_true((pg_temp.profile(u)).patron_until = now() + interval '300 days', 'and its own clock never moves');

  -- Days paid before Stripe: nothing was saved, so nothing marks the end of Stripe.
  u := pg_temp.id(18);
  update public.profiles set paid = true, paid_until = now() + interval '10 days' where id = u;
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true(pg_temp.stripe(u, 60, true, null, ':active') is false, 'a timed clock refuses the same second as before');
  perform pg_temp.assert_clock(u, interval '10 days', 'and keeps its end');

  -- No other payment: the end of Stripe ends the access, and the same second gives it back, as before.
  u := pg_temp.id(19);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true((pg_temp.profile(u)).paid is false, 'a cancellation with no other payment ends the access');
  perform pg_temp.assert_true(pg_temp.stripe(u, 60, true, null, ':active'), 'and the active event of that second applies');
  perform pg_temp.assert_clock(u, null, 'with the clock open');
end $$;

-- 4. A Stripe Patrono pays a Patrono Pix on day 10, with 23 days left on its clock: the Patrono is paid
--    to day 66. Stripe ends on its own, and the access lasts as long as that Patrono.
do $$
declare
  u uuid := pg_temp.id(20);
  p public.profiles;
begin
  perform pg_temp.stripe_patron(u, 0, interval '23 days');
  perform pg_temp.pix(u, 'patron_', 'patron');
  perform pg_temp.assert_clock(u, null, 'the Patrono Pix leaves the open clock open');
  perform pg_temp.assert_true((pg_temp.profile(u)).patron_until = now() + interval '56 days', 'and adds its period to the Patrono');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_clock(u, interval '56 days', 'Stripe closes the clock at the end of the Patrono paid by Pix');
  p := pg_temp.profile(u);
  p.paid_until := p.paid_until - interval '40 days';
  p.patron_until := p.patron_until - interval '40 days';
  perform pg_temp.assert_true(public.membership_tier(p) = 'patron', 'the account is still a Patrono 40 days later');

  -- The guards of the saved end hold on this one too, and closing twice counts it once.
  perform pg_temp.assert_true(pg_temp.stripe(u, 60, false) is false, 'a repeat of the close is refused');
  perform pg_temp.assert_true(pg_temp.stripe_patron(u, 60, interval '23 days', ':active'), 'an active event of the second of the close applies');
  perform pg_temp.assert_clock(u, null, 'and opens the clock');
  perform pg_temp.stripe(u, 120, false);
  perform pg_temp.assert_clock(u, interval '56 days', 'which ends on the same day');
  perform pg_temp.pix(u, 'next_', 'patron');
  perform pg_temp.assert_clock(u, interval '89 days', 'the next Patrono adds its period to both clocks');
  perform pg_temp.assert_true((pg_temp.profile(u)).patron_until = now() + interval '89 days', 'and they end together');

  -- Every payment counts once: two Patronos, then a member month.
  u := pg_temp.id(21);
  perform pg_temp.stripe_patron(u, 0, interval '23 days');
  perform pg_temp.pix(u, 'patron1_', 'patron');
  perform pg_temp.pix(u, 'patron2_', 'patron');
  perform pg_temp.pix(u, 'member_');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_clock(u, interval '122 days', 'two Patronos and a member month after the Stripe days');
  perform pg_temp.assert_true((pg_temp.profile(u)).patron_until = now() + interval '89 days', 'the member month adds no Patrono day');

  -- Replaced instead of ended: the same end, once.
  u := pg_temp.id(22);
  perform pg_temp.stripe_patron(u, 0, interval '23 days');
  perform pg_temp.pix(u, 'patron_', 'patron');
  perform pg_temp.settle(u, interval '-1 day');
  perform pg_temp.assert_clock(u, interval '56 days', 'the settlement counts the Patrono paid by Pix once');
end $$;

-- What only Stripe paid still ends with Stripe, whatever the Patrono clock says.
do $$
declare
  u uuid := pg_temp.id(23);
begin
  perform pg_temp.stripe_patron(u, 0, interval '368 days');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true((pg_temp.profile(u)).paid is false, 'a Patrono only Stripe paid ends with Stripe');

  u := pg_temp.id(24);
  perform pg_temp.stripe_patron(u, 0, interval '368 days');
  perform pg_temp.pix(u, 'member_');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_clock(u, interval '33 days', 'a member Pix does not carry the Stripe Patrono with it');
  perform pg_temp.pix(u, 'patron_', 'patron');
  perform pg_temp.assert_clock(u, interval '66 days', 'nor does a Patrono Pix paid after Stripe closed the clock');

  u := pg_temp.id(25);
  perform pg_temp.stripe_patron(u, 0, interval '23 days');
  perform pg_temp.pix(u, 'patron_', 'patron');
  perform pg_temp.stripe_patron(u, 60, interval '368 days');
  perform pg_temp.stripe(u, 120, false);
  perform pg_temp.assert_clock(u, interval '56 days', 'a later Stripe period does not move the end the Pix saved');

  u := pg_temp.id(26);
  perform pg_temp.stripe_patron(u, 0, interval '23 days');
  perform pg_temp.gift(u);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_clock(u, interval '56 days', 'a Patrono gift goes after the days of the Stripe Patrono (0276)');

  u := pg_temp.id(27);
  perform pg_temp.stripe_patron(u, 0, interval '23 days');
  update public.profiles set patron_until = public.membership_lifetime_until() where id = u;
  perform pg_temp.pix(u, 'patron_', 'patron');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_clock(u, interval '33 days', 'a lifetime Patrono clock is not the end of a Pix');

  -- A Patrono month already paid by card next to a Stripe member closes where it did.
  u := pg_temp.id(28);
  perform pg_temp.stripe(u, 0, true, now() + interval '20 days');
  perform pg_temp.patron_card(u);
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_clock(u, interval '33 days', 'a Patrono month on a Stripe member ends with that month');
end $$;

-- 5. Only the server calls the two functions and reads the mark.
do $$
declare
  f text;
  r text;
begin
  foreach f in array array[
    'public.grant_billing_entitlement(text,text,text,text,uuid,integer,timestamptz,jsonb,text,boolean)',
    'public.settle_replaced_stripe_clock(uuid,text,timestamptz)'
  ] loop
    perform pg_temp.assert_true(has_function_privilege('service_role', f, 'execute'), 'service_role runs ' || f);
    foreach r in array array['anon', 'authenticated'] loop
      perform pg_temp.assert_true(not has_function_privilege(r, f, 'execute'), r || ' does not run ' || f);
    end loop;
  end loop;
  perform pg_temp.assert_true(
    (select relrowsecurity from pg_class where oid = 'public.billing_webhook_events'::regclass)
      and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'billing_webhook_events'),
    'players read no row of the ledger that holds the mark');
end $$;

rollback;
\echo 'All replaced Pix period assertions passed.'
