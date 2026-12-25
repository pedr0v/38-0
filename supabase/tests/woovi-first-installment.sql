\set ON_ERROR_STOP on
-- The first installment of a Pix Automático mandate on an account with member days still to run
-- (0275): its month goes after them, whether the clock shows them or Stripe holds it open and they
-- are saved (0273). The same holds for the days paid on an Asaas card this payment ends, for a store
-- subscription that already ended and for a running Patrono clock (0278). While a card, a store or
-- AbacatePay still renews the account, the clock keeps the later of the two dates.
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

create function pg_temp.id(p_n integer)
returns uuid
language sql
as $$
  select ('00000000-0000-4000-8000-0000000275' || lpad(p_n::text, 2, '0'))::uuid;
$$;

-- What the webhook asks for a first installment paid now: one calendar month and the grace.
create function pg_temp.month_from_now()
returns timestamptz
language sql
as $$
  select ((now() at time zone 'UTC') + interval '1 month' + interval '3 days') at time zone 'UTC';
$$;

-- The Patrono clock a first installment starts: the 33 days of the plan.
create function pg_temp.first_patron()
returns timestamptz
language sql
as $$
  select now() + interval '33 days';
$$;

-- One calendar month after a running clock, the grace counted once (0182).
create function pg_temp.month_after(p_clock timestamptz)
returns timestamptz
language sql
as $$
  select ((p_clock at time zone 'UTC') - interval '3 days' + interval '1 month' + interval '3 days') at time zone 'UTC';
$$;

create function pg_temp.installment(p_user uuid, p_number integer, p_tier text, p_ended_card text default null)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'woovi', 'installment:' || p_user || ':' || p_number, 'inst_' || p_user || '_' || p_number,
    'PIX_AUTOMATIC_COBR_COMPLETED', p_user, 33 * 86400, pg_temp.month_from_now() - interval '3 days',
    jsonb_strip_nulls(jsonb_build_object(
      'woovi_charge_id', 'inst_' || p_user || '_' || p_number,
      'woovi_subscription_id', 'sub_' || p_user,
      'woovi_canceled', 'false',
      '_membership_paid_until', pg_temp.month_from_now(),
      '_membership_renewal', case when p_number > 1 then 'true' end,
      '_asaas_replaces', p_ended_card
    )),
    p_tier, false
  );
$$;

create function pg_temp.pix(p_user uuid, p_key text)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'woovi', p_key || p_user, p_key || p_user, 'OPENPIX:CHARGE_COMPLETED', p_user, 33 * 86400,
    now() + interval '30 days', jsonb_build_object('woovi_charge_id', p_key || p_user), 'member', false
  );
$$;

create function pg_temp.stripe(p_user uuid, p_at integer, p_paid boolean)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'stripe', 'evt_' || p_user || '_' || p_at, 'evt_' || p_user || '_' || p_at, 'customer.subscription.updated',
    p_user, 0, null,
    jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint + p_at, '_membership_paid', p_paid,
      'stripe_customer_id', 'cus_' || right(p_user::text, 4)),
    'member', false
  );
$$;

create function pg_temp.assert_clocks(p_user uuid, p_paid_until timestamptz, p_patron_until timestamptz, p_name text)
returns void
language plpgsql
as $$
declare
  p public.profiles%rowtype;
begin
  select * into p from public.profiles where id = p_user;
  perform pg_temp.assert_true(
    p.paid is true and p.paid_until is not distinct from p_paid_until and p.patron_until is not distinct from p_patron_until,
    format('%s (paid %s, paid_until %s, patron_until %s, now %s)', p_name, p.paid, p.paid_until, p.patron_until, now()));
end;
$$;

insert into auth.users (id, email)
select pg_temp.id(n), 'first-installment-' || n || '@example.invalid' from generate_series(1, 30) as n;
insert into public.profiles (id, paid) select pg_temp.id(n), false from generate_series(1, 30) as n
on conflict (id) do nothing;

-- 1. What does not change (these hold before 0275 and 0278 too).
do $$
declare
  c record;
  u uuid;
  v_lifetime timestamptz := public.membership_lifetime_until();
begin
  -- No member day to run: never a member, or a clock that ended.
  u := pg_temp.id(6);
  perform pg_temp.installment(u, 1, 'patron');
  perform pg_temp.assert_clocks(u, pg_temp.month_from_now(), pg_temp.first_patron(), 'a new Patrono gets one month');
  u := pg_temp.id(7);
  update public.profiles set paid = true, paid_until = now() - interval '1 day' where id = u;
  perform pg_temp.installment(u, 1, 'patron');
  perform pg_temp.assert_clocks(u, pg_temp.month_from_now(), pg_temp.first_patron(), 'a clock that ended adds nothing');

  -- Lifetime.
  u := pg_temp.id(9);
  update public.profiles set paid = true, paid_until = v_lifetime where id = u;
  perform pg_temp.installment(u, 1, 'patron');
  perform pg_temp.assert_clocks(u, v_lifetime, pg_temp.first_patron(), 'a lifetime member clock never moves');

  -- Another subscription still renews the account, on a member and on a Patrono mandate. The card is
  -- one this payment does not end: none was named, or the one named is another.
  for c in select * from (values
    (10, 'store', 'patron', null), (15, 'store', 'member', null),
    (11, 'card', 'patron', null), (16, 'card', 'member', null), (17, 'card', 'member', 'sub_card_other'),
    (18, 'abacatepay', 'patron', null), (19, 'abacatepay', 'member', null)
  ) as t(n, rail, tier, ended_card) loop
    u := pg_temp.id(c.n);
    update public.profiles set paid = true, paid_until = now() + interval '25 days',
      native_store_platform = case when c.rail = 'store' then 'apple' end,
      native_subscription_status = case when c.rail = 'store' then 'active' end,
      native_subscription_expires_at = case when c.rail = 'store' then now() + interval '25 days' end,
      asaas_subscription_id = case when c.rail = 'card' then 'sub_card_275' end,
      asaas_canceled = false,
      abacatepay_subscription_id = case when c.rail = 'abacatepay' then 'bill_275' end,
      abacatepay_canceled = false
    where id = u;
    perform pg_temp.installment(u, 1, c.tier, c.ended_card);
    perform pg_temp.assert_clocks(u, pg_temp.month_from_now(), case when c.tier = 'patron' then pg_temp.first_patron() end,
      format('a %s mandate over a %s that renews (card ended: %s)', c.tier, c.rail, c.ended_card));
  end loop;

  -- A gift and a one-off Pix keep adding their 33 days.
  u := pg_temp.id(13);
  update public.profiles set paid = true, paid_until = now() + interval '10 days' where id = u;
  perform public.grant_billing_entitlement('woovi', 'gift_' || u, 'gift_' || u, 'OPENPIX:CHARGE_COMPLETED', u, 33 * 86400,
    now() + interval '30 days', '{}'::jsonb, 'patron', false);
  perform pg_temp.assert_clocks(u, now() + interval '43 days', now() + interval '33 days', 'a Patrono gift');
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.assert_clocks(u, now() + interval '76 days', now() + interval '33 days', 'a one-off member Pix');

  -- Stripe with no Pix, and a member mandate over it: Stripe's own days are not days paid by Pix.
  u := pg_temp.id(14);
  perform pg_temp.stripe(u, 0, true);
  perform pg_temp.assert_clocks(u, null, null, 'Stripe opens the clock');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_true((select paid is false and paid_until is null from public.profiles where id = u),
    'and its end is the end of the access');
  u := pg_temp.id(5);
  perform pg_temp.stripe(u, 0, true);
  perform pg_temp.installment(u, 1, 'member');
  perform pg_temp.stripe(u, 60, false);
  perform pg_temp.assert_clocks(u, pg_temp.month_from_now(), null, 'with nothing saved the month counts from the payment');
end $$;

-- 2. A Patrono mandate on member days paid by Pix.
do $$
declare
  u uuid := pg_temp.id(1);
  v_days timestamptz := now() + interval '33 days';
begin
  perform pg_temp.pix(u, 'pix_');
  perform pg_temp.assert_clocks(u, v_days, null, 'a Pix month gives 33 days');
  perform pg_temp.installment(u, 1, 'patron');
  perform pg_temp.assert_clocks(u, pg_temp.month_after(v_days), pg_temp.first_patron(),
    'the member month goes after the days already paid');
  perform pg_temp.assert_true(pg_temp.installment(u, 1, 'patron') is false, 'a replay is refused');
  perform pg_temp.assert_clocks(u, pg_temp.month_after(v_days), pg_temp.first_patron(), 'a replay adds no day');
  perform pg_temp.installment(u, 2, 'patron');
  perform pg_temp.assert_clocks(u, pg_temp.month_after(pg_temp.month_after(v_days)), pg_temp.month_after(pg_temp.first_patron()),
    'the next installment adds one month to each clock');

  -- Less than the grace left: the access never ends before a month from the payment.
  u := pg_temp.id(2);
  update public.profiles set paid = true, paid_until = now() + interval '1 hour' where id = u;
  perform pg_temp.installment(u, 1, 'patron');
  perform pg_temp.assert_clocks(u, pg_temp.month_from_now(), pg_temp.first_patron(), 'an hour left is inside the grace');

  -- A card subscription that was cancelled renews nothing.
  u := pg_temp.id(12);
  update public.profiles set paid = true, paid_until = now() + interval '25 days',
    asaas_subscription_id = 'sub_card_275_old', asaas_canceled = true where id = u;
  perform pg_temp.installment(u, 1, 'patron');
  perform pg_temp.assert_clocks(u, pg_temp.month_after(now() + interval '25 days'), pg_temp.first_patron(),
    'the days left of a cancelled card stay');
end $$;

-- 3. A clock Stripe holds open, with a Pix month saved: a member mandate and a Patrono one.
do $$
declare
  c record;
  u uuid;
  v_days timestamptz := now() + interval '33 days';
  v_patron timestamptz;
begin
  for c in select * from (values (3, 'member'), (4, 'patron')) as t(n, tier) loop
    u := pg_temp.id(c.n);
    v_patron := case when c.tier = 'patron' then pg_temp.first_patron() end;
    perform pg_temp.stripe(u, 0, true);
    perform pg_temp.pix(u, 'pix_');
    perform pg_temp.installment(u, 1, c.tier);
    perform pg_temp.assert_clocks(u, null, v_patron, 'the clock stays open while Stripe charges');
    perform pg_temp.installment(u, 1, c.tier);
    perform pg_temp.stripe(u, 60, false);
    perform pg_temp.assert_clocks(u, pg_temp.month_after(v_days), v_patron,
      format('a %s installment goes after the saved Pix month', c.tier));
  end loop;
end $$;

-- 4. Days whose rail no longer renews (0278): the card this payment ends, a store subscription that
-- ended, and a member clock dated after the checkout.
do $$
declare
  c record;
  u uuid;
  v_days timestamptz := now() + interval '20 days';
  v_patron timestamptz;
begin
  -- Paid between the checkout and the first installment, so the checkout chose no start for it.
  u := pg_temp.id(8);
  update public.profiles set paid = true, paid_until = v_days where id = u;
  perform pg_temp.installment(u, 1, 'member');
  perform pg_temp.assert_clocks(u, pg_temp.month_after(v_days), null, 'a member month goes after days the checkout did not see');

  for c in select * from (values
    (20, 'card', 'member'), (21, 'card', 'patron'),
    (22, 'apple-expired', 'member'), (23, 'apple-expired', 'patron'),
    (24, 'apple-revoked', 'member'), (25, 'google-off', 'patron')
  ) as t(n, rail, tier) loop
    u := pg_temp.id(c.n);
    update public.profiles set paid = true, paid_until = v_days,
      asaas_subscription_id = case when c.rail = 'card' then 'sub_card_278' end,
      asaas_canceled = false,
      native_store_platform = case when c.rail like 'apple%' then 'apple' when c.rail = 'google-off' then 'google' end,
      native_subscription_status = case c.rail when 'apple-expired' then 'expired' when 'apple-revoked' then 'revoked'
        when 'google-off' then 'active' end,
      native_subscription_renews = case when c.rail = 'google-off' then false end,
      native_subscription_expires_at = case c.rail when 'apple-expired' then now() - interval '1 day'
        when 'apple-revoked' then v_days when 'google-off' then v_days end
    where id = u;
    v_patron := case when c.tier = 'patron' then pg_temp.first_patron() end;
    perform pg_temp.installment(u, 1, c.tier, case when c.rail = 'card' then 'sub_card_278' end);
    perform pg_temp.assert_clocks(u, pg_temp.month_after(v_days), v_patron,
      format('a %s mandate after %s keeps the days already paid', c.tier, c.rail));
    perform pg_temp.assert_true(
      pg_temp.installment(u, 1, c.tier, case when c.rail = 'card' then 'sub_card_278' end) is false, 'a replay is refused');
    perform pg_temp.assert_clocks(u, pg_temp.month_after(v_days), v_patron, 'a replay adds no day');
    perform pg_temp.assert_true((select asaas_subscription_id is not distinct from case when c.rail = 'card' then 'sub_card_278' end
      and asaas_canceled is false from public.profiles where id = u), 'the grant itself ends no card');
  end loop;

  -- A Patrono card changed to a Patrono mandate: both clocks run, and both get the same month.
  u := pg_temp.id(26);
  update public.profiles set paid = true, paid_until = v_days, patron_until = v_days,
    asaas_subscription_id = 'sub_card_278_patron', asaas_canceled = false where id = u;
  perform pg_temp.installment(u, 1, 'patron', 'sub_card_278_patron');
  perform pg_temp.assert_clocks(u, pg_temp.month_after(v_days), pg_temp.month_after(v_days),
    'a Patrono month goes after the Patrono days paid on the card');

  -- A lifetime member whose Patrono clock still runs: only that clock moves.
  u := pg_temp.id(27);
  update public.profiles set paid = true, paid_until = public.membership_lifetime_until(), patron_until = v_days where id = u;
  perform pg_temp.installment(u, 1, 'patron');
  perform pg_temp.assert_clocks(u, public.membership_lifetime_until(), pg_temp.month_after(v_days),
    'a lifetime member gets one month after the running Patrono clock');
  perform pg_temp.assert_true(pg_temp.installment(u, 1, 'patron') is false, 'a replay is refused');
  perform pg_temp.assert_clocks(u, public.membership_lifetime_until(), pg_temp.month_after(v_days), 'a replay adds no day');
end $$;

-- 5. Only the server calls the grant.
do $$
declare
  f text := 'public.grant_billing_entitlement(text,text,text,text,uuid,integer,timestamptz,jsonb,text,boolean)';
begin
  perform pg_temp.assert_true(has_function_privilege('service_role', f, 'execute')
    and not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'),
    'only service_role runs the grant');
end $$;

rollback;
