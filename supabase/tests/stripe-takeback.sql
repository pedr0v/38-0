\set ON_ERROR_STOP on
-- stripe-webhook takes back a checkout it granted before it could read the subscription, and a Pix
-- is paid at that moment (0272). The webhook has already read the profile, so the grant decides on
-- the row it holds locked. Runs as postgres inside one rolled-back transaction; now() is one instant
-- for the whole file.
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

-- A Patrono checkout paid by card while Stripe cannot be read: access without a renewal date, then
-- the provisional Patrono date the webhook writes itself.
create function pg_temp.unread_checkout(p_user uuid, p_provisional timestamptz)
returns void
language plpgsql
as $$
begin
  perform pg_temp.assert_true(public.grant_billing_entitlement(
    'stripe', 'evt_' || p_user, 'evt_' || p_user, 'checkout.session.completed', p_user, 0, null,
    jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint, '_membership_paid', true,
      'stripe_customer_id', 'cus_' || right(p_user::text, 4)),
    'patron', false
  ), 'the unread checkout is granted');
  update public.profiles set patron_until = p_provisional
  where id = p_user and (patron_until is null or patron_until < p_provisional);
end;
$$;

-- The grant that ends it: as the webhook sends it now, or without the key as it did before 0272.
create function pg_temp.take_back(p_user uuid, p_keyed boolean default true)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'stripe', 'evt_' || p_user || ':ended', 'evt_' || p_user, 'checkout.session.completed', p_user, 0, null,
    jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint, '_membership_paid', false)
      || case when p_keyed then '{"_stripe_unless_renewing": true}'::jsonb else '{}'::jsonb end,
    'patron', false
  );
$$;

create function pg_temp.pix(p_user uuid, p_patch jsonb default '{}'::jsonb)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'woovi', 'pix_' || p_user, 'pix_' || p_user, 'OPENPIX:CHARGE_COMPLETED', p_user, 33 * 86400,
    now() + interval '30 days', p_patch, 'patron', false
  );
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000027201', 'takeback-upgrade@example.invalid'),
  ('00000000-0000-4000-8000-000000027202', 'takeback-gift@example.invalid'),
  ('00000000-0000-4000-8000-000000027203', 'takeback-free@example.invalid'),
  ('00000000-0000-4000-8000-000000027204', 'takeback-timed-member@example.invalid'),
  ('00000000-0000-4000-8000-000000027205', 'takeback-old-webhook@example.invalid'),
  ('00000000-0000-4000-8000-000000027206', 'takeback-later-event@example.invalid');

update public.profiles set paid = true, paid_until = now() + interval '20 days'
where id in ('00000000-0000-4000-8000-000000027201', '00000000-0000-4000-8000-000000027204',
  '00000000-0000-4000-8000-000000027205');

-- 1. A Pix payment after the webhook read the profile: the upgrade of a timed member (it adds no
--    day, so the clock keeps the provisional value), for a monthly and a yearly purchase. A month paid
--    on the open clock, a gift included, is in stripe-saved-pix-period.sql.
do $$
declare
  c record;
  v_before public.profiles;
begin
  for c in
    select * from (values
      ('00000000-0000-4000-8000-000000027201'::uuid, 'an upgrade', '{"_membership_patron_until_sync":"true"}'::jsonb)
    ) as payment(user_id, name, patch)
    cross join (values ('monthly', interval '34 days'), ('yearly', interval '368 days')) as purchase(cycle, provisional)
  loop
    begin
      perform pg_temp.unread_checkout(c.user_id, now() + c.provisional);
      perform pg_temp.assert_true(pg_temp.pix(c.user_id, c.patch), c.name || ' by Pix is granted');
      v_before := pg_temp.profile(c.user_id);
      perform pg_temp.assert_true(
        v_before.renews_at = now() + interval '30 days' and v_before.patron_until >= now() + c.provisional,
        c.name || ' by Pix saves its renewal date and shortens no Patrono date');
      perform pg_temp.assert_true(pg_temp.take_back(c.user_id) is false, 'the takeback says it changed nothing: ' || c.name);
      perform pg_temp.assert_true(pg_temp.profile(c.user_id) is not distinct from v_before,
        'the takeback of a ' || c.cycle || ' purchase leaves ' || c.name || ' by Pix as it was paid');
      perform pg_temp.assert_true(public.membership_tier(pg_temp.profile(c.user_id)) = 'patron',
        c.name || ' by Pix is still Patrono');
      raise exception 'next purchase' using errcode = 'P0999';
    exception when sqlstate 'P0999' then null;
    end;
  end loop;
end $$;

-- A Patrono month given to an account that had nothing else: the takeback applies and closes the open
-- clock where the Patrono clock ends (0276), so the access is neither cut nor left without an end.
do $$
declare
  u uuid := '00000000-0000-4000-8000-000000027202';
  v_before public.profiles;
  p public.profiles;
begin
  perform pg_temp.unread_checkout(u, now() + interval '34 days');
  perform pg_temp.assert_true(pg_temp.pix(u), 'a gift by Pix is granted');
  v_before := pg_temp.profile(u);
  perform pg_temp.assert_true(pg_temp.take_back(u), 'the takeback applies after a gift');
  p := pg_temp.profile(u);
  perform pg_temp.assert_true(p.paid is true and p.paid_until = v_before.patron_until and p.renews_at = v_before.renews_at,
    'and the access ends with the Patrono clock');
  perform pg_temp.assert_true(p.patron_until = v_before.patron_until and public.membership_tier(p) = 'patron',
    'which stays as the gift left it');
  v_before := p;
  perform pg_temp.assert_true(pg_temp.take_back(u) is false and pg_temp.profile(u) is not distinct from v_before,
    'a repeated takeback after a gift changes nothing');
end $$;

-- 2. No payment in between: the access ends as before, and a repeat changes nothing.
do $$
declare
  u uuid := '00000000-0000-4000-8000-000000027203';
  p public.profiles;
begin
  perform pg_temp.unread_checkout(u, now() + interval '34 days');
  perform pg_temp.assert_true(pg_temp.take_back(u), 'the takeback applies when nothing else was paid');
  p := pg_temp.profile(u);
  perform pg_temp.assert_true(p.paid is false and p.renews_at is null, 'the takeback ends the access');
  perform pg_temp.assert_true(public.membership_tier(p) = 'free', 'the account is free again');
  perform pg_temp.assert_true(pg_temp.take_back(u) is false, 'a repeated takeback changes nothing');

  -- A member whose own days still run keeps them.
  u := '00000000-0000-4000-8000-000000027204';
  perform pg_temp.unread_checkout(u, now() + interval '34 days');
  perform pg_temp.assert_true(pg_temp.take_back(u), 'the takeback applies to a timed member');
  p := pg_temp.profile(u);
  perform pg_temp.assert_true(p.paid is true and p.paid_until = now() + interval '20 days', 'the days paid before stay');
end $$;

-- 3. A webhook deployed before 0272 does not send the key: its removal does what it did.
do $$
declare
  u uuid := '00000000-0000-4000-8000-000000027205';
  p public.profiles;
begin
  perform pg_temp.unread_checkout(u, now() + interval '34 days');
  perform pg_temp.pix(u, '{"_membership_patron_until_sync":"true"}'::jsonb);
  perform pg_temp.assert_true(pg_temp.take_back(u, false), 'a removal without the key applies over a renewal date');
  p := pg_temp.profile(u);
  perform pg_temp.assert_true(p.renews_at is null and p.paid is true, 'a removal without the key clears the renewal date');
end $$;

-- 4. The end of a subscription that has a renewal date, as customer.subscription.deleted sends it.
do $$
declare
  u uuid := '00000000-0000-4000-8000-000000027206';
  v_now bigint := extract(epoch from now())::bigint;
begin
  perform public.grant_billing_entitlement('stripe', 'evt_paid_7206', 'evt_paid_7206', 'customer.subscription.updated', u, 0,
    now() + interval '30 days', jsonb_build_object('_stripe_event_created_at', v_now, '_membership_paid', true), 'member', false);
  perform pg_temp.assert_true(public.grant_billing_entitlement('stripe', 'evt_deleted_7206', 'evt_deleted_7206',
    'customer.subscription.deleted', u, 0, null,
    jsonb_build_object('_stripe_event_created_at', v_now + 60, '_membership_paid', false), 'member', false),
    'a cancellation applies over a renewal date');
  perform pg_temp.assert_true((pg_temp.profile(u)).paid is false, 'a cancellation still ends the access');
end $$;

-- 5. Only the server calls the grant.
do $$
declare
  f text := 'public.grant_billing_entitlement(text,text,text,text,uuid,integer,timestamptz,jsonb,text,boolean)';
begin
  perform pg_temp.assert_true(has_function_privilege('service_role', f, 'execute'), 'service_role runs the grant');
  perform pg_temp.assert_true(not has_function_privilege('anon', f, 'execute')
    and not has_function_privilege('authenticated', f, 'execute'), 'no client role runs the grant');
end $$;

rollback;
