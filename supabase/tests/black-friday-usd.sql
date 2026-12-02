\set ON_ERROR_STOP on
-- Black Friday 2026 in US dollars (0188). The Stripe checkout (create-checkout) sells what SQL says:
-- `membership_usd_offer` gates the account and the window and answers the two prices, and
-- `record_usd_offer_checkout` records the session under the per-account lock of the offer. The window,
-- the kill switch and the one purchase per account are the ones of 0178, shared with the BRL plans.
-- Runs as postgres inside one rolled-back transaction.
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

-- The error the USD offer raises, or null when the account may buy it.
create function pg_temp.usd_error(p_user uuid, p_plan text)
returns text
language plpgsql
as $$
begin
  perform public.membership_usd_offer(p_user, p_plan);
  return null;
exception when others then
  return sqlerrm;
end;
$$;

-- The error recording a Stripe Checkout session raises, or null when it is recorded.
create function pg_temp.usd_record_error(p_user uuid, p_plan text, p_session text, p_replaces jsonb default null)
returns text
language plpgsql
as $$
begin
  perform public.record_usd_offer_checkout(p_user, p_plan, p_session, 'usd@example.invalid',
    'https://checkout.stripe.com/c/pay/' || p_session, p_replaces);
  return null;
exception when others then
  return sqlerrm;
end;
$$;

-- The error a BRL card offer raises, or null (0178).
create function pg_temp.brl_card_error(p_user uuid, p_plan text)
returns text
language plpgsql
as $$
begin
  perform public.membership_card_offer(p_user, p_plan);
  return null;
exception when others then
  return sqlerrm;
end;
$$;

-- The error a Pix claim raises, or null when it claims (0178).
create function pg_temp.pix_error(p_user uuid, p_attempt text, p_plan text, p_amount numeric)
returns text
language plpgsql
as $$
begin
  perform public.claim_woovi_checkout_attempt(
    'attempt:' || p_user::text || ':' || p_attempt, p_user, 'usd@example.invalid',
    p_user::text || ':' || p_attempt, p_plan, p_amount
  );
  return null;
exception when others then
  return sqlerrm;
end;
$$;

create function pg_temp.bf_window(p_starts timestamptz, p_ends timestamptz)
returns void
language sql
as $$
  update public.membership_promos set starts_at = p_starts, ends_at = p_ends, sold = 0, quota = 1000000
  where key like 'black-2026-%';
$$;

-- membership_plan_ineligibility() as 0184 left it, to prove no answer moved for the plans it knew.
create function pg_temp.answer_0184(p_user uuid, p_plan text)
returns text
language plpgsql
as $$
declare
  p public.profiles%rowtype;
  v_key text := public.membership_promo_once_key(p_plan);
  v_error text;
begin
  select * into p from public.profiles where id = p_user;
  if v_key is not null and public.membership_promo_purchased(p_user, v_key) then
    return 'billing-promo-already-used';
  end if;
  if public.membership_store_subscription_renews(p) and exists (
    select 1 from public.membership_plan_catalog() catalog
    where catalog.plan = p_plan and not catalog.gift
  ) then
    return 'billing-store-subscription-active';
  end if;
  v_error := public.membership_offer_ineligibility(p, public.membership_plan_offer(p_plan));
  if v_error is not null or v_key is null then
    return v_error;
  end if;
  if v_key = 'black-2026-patron-annual' and coalesce(p.patron_until > now() + interval '45 days', false) then
    return 'billing-plan-not-eligible';
  end if;
  return null;
end;
$$;

-- A Stripe event as stripe-webhook applies it to the profile.
create function pg_temp.stripe_event(p_user uuid, p_event text, p_created_offset integer, p_paid boolean, p_renews timestamptz, p_tier text default 'member')
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'stripe', p_event, p_event, 'checkout.session.completed', p_user, 0, p_renews,
    jsonb_build_object('_stripe_event_created_at', extract(epoch from now())::bigint + p_created_offset,
      '_membership_paid', p_paid, 'stripe_customer_id', 'cus_' || p_event),
    p_tier, false
  );
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000018801', 'usd-free@example.invalid'),
  ('00000000-0000-4000-8000-000000018802', 'usd-stripe-monthly@example.invalid'),
  ('00000000-0000-4000-8000-000000018803', 'usd-stripe-canceled@example.invalid'),
  ('00000000-0000-4000-8000-000000018804', 'usd-stripe-patron@example.invalid'),
  ('00000000-0000-4000-8000-000000018805', 'usd-stripe-yearly@example.invalid'),
  ('00000000-0000-4000-8000-000000018806', 'usd-lifetime-member@example.invalid'),
  ('00000000-0000-4000-8000-000000018807', 'usd-lifetime-patron@example.invalid'),
  ('00000000-0000-4000-8000-000000018808', 'usd-asaas@example.invalid'),
  ('00000000-0000-4000-8000-000000018809', 'usd-pix-once@example.invalid'),
  ('00000000-0000-4000-8000-000000018810', 'usd-lapsed@example.invalid'),
  ('00000000-0000-4000-8000-000000018811', 'usd-store@example.invalid'),
  ('00000000-0000-4000-8000-000000018812', 'usd-by-hand@example.invalid'),
  ('00000000-0000-4000-8000-000000018813', 'usd-woovi@example.invalid'),
  ('00000000-0000-4000-8000-000000018814', 'usd-patron-year@example.invalid'),
  ('00000000-0000-4000-8000-000000018815', 'usd-buyer-brl@example.invalid'),
  ('00000000-0000-4000-8000-000000018816', 'usd-buyer-usd@example.invalid'),
  ('00000000-0000-4000-8000-000000018817', 'usd-open-charge@example.invalid'),
  ('00000000-0000-4000-8000-000000018818', 'usd-abacatepay@example.invalid'),
  ('00000000-0000-4000-8000-000000018819', 'usd-lifetime-patron-year@example.invalid'),
  ('00000000-0000-4000-8000-000000018820', 'usd-lifetime-patron-month@example.invalid');

-- 02 pays US$5 a month on Stripe; 03 the same with the renewal turned off; 04 pays the monthly
-- Patrono on Stripe; 05 already pays a Stripe year (no offer may end it); 06 and 07 are lifetime; 08, 13 and 18 pay a
-- Brazilian recurring rail; 09 has Pix days left; 10 had a Pix month that ended; 11 pays in the App
-- Store; 12 is a member by hand (open clock, no Stripe); 14 holds a Patrono year on Stripe; 19 and 20
-- are lifetime members with a Patrono clock, one with a year left and one with 20 days.
insert into public.profiles (id, paid, paid_until, patron_until, renews_at, stripe_customer_id, stripe_canceled,
  asaas_subscription_id, asaas_canceled, woovi_subscription_id, woovi_canceled,
  abacatepay_subscription_id, abacatepay_canceled,
  native_store_platform, native_subscription_expires_at, native_subscription_status) values
  ('00000000-0000-4000-8000-000000018801', false, null, null, null, null, false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018802', true, null, null, now() + interval '20 days', 'cus_usd_monthly', false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018803', true, null, null, now() + interval '20 days', 'cus_usd_canceled', true, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018804', true, null, now() + interval '23 days', now() + interval '20 days', 'cus_usd_patron', false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018805', true, null, null, now() + interval '300 days', 'cus_usd_yearly', false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018806', true, timestamptz '2999-12-31T00:00:00Z', null, null, null, false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018807', true, timestamptz '2999-12-31T00:00:00Z', timestamptz '2999-12-31T00:00:00Z', null, null, false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018808', true, now() + interval '20 days', null, null, null, false, 'sub_usd_asaas', false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018809', true, now() + interval '20 days', null, null, null, false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018810', true, now() - interval '5 days', null, null, null, false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018811', true, now() + interval '20 days', null, null, null, false, null, false, null, false, null, false, 'apple', now() + interval '20 days', 'active'),
  ('00000000-0000-4000-8000-000000018812', true, null, null, null, null, false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018813', false, null, null, null, null, false, null, false, 'woovi_usd_mandate', false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018814', true, null, now() + interval '300 days', now() + interval '300 days', 'cus_usd_patron_year', false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018815', false, null, null, null, null, false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018816', false, null, null, null, null, false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018817', false, null, null, null, null, false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018818', false, null, null, null, null, false, null, false, null, false, 'sub_usd_abacate', false, null, null, null),
  ('00000000-0000-4000-8000-000000018819', true, timestamptz '2999-12-31T00:00:00Z', now() + interval '300 days', null, null, false, null, false, null, false, null, false, null, null, null),
  ('00000000-0000-4000-8000-000000018820', true, timestamptz '2999-12-31T00:00:00Z', now() + interval '20 days', null, null, false, null, false, null, false, null, false, null, null, null)
on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
  patron_until = excluded.patron_until, renews_at = excluded.renews_at,
  stripe_customer_id = excluded.stripe_customer_id, stripe_canceled = excluded.stripe_canceled,
  asaas_subscription_id = excluded.asaas_subscription_id, asaas_canceled = excluded.asaas_canceled,
  woovi_subscription_id = excluded.woovi_subscription_id, woovi_canceled = excluded.woovi_canceled,
  abacatepay_subscription_id = excluded.abacatepay_subscription_id, abacatepay_canceled = excluded.abacatepay_canceled,
  native_store_platform = excluded.native_store_platform,
  native_subscription_expires_at = excluded.native_subscription_expires_at,
  native_subscription_status = excluded.native_subscription_status;

-- 1. The owner's USD prices ride on the promo rows of 0178, and the BRL side is untouched.
do $$
begin
  perform pg_temp.assert_true(
    (select array_agg(key || '=' || amount_usd || '/' || renewal_usd || '/' || amount_brl || '/' || tier order by key)
     from public.membership_promos where key like 'black-2026-%')
    = array[
      'black-2026-member-annual=29/45/59/member',
      'black-2026-patron-annual=89/180/179/patron',
      'black-2026-patron-upgrade=7/15/15/patron'
    ],
    'the three promo rows carry US$29 then 45, US$89 then 180 and US$7 then 15, next to the BRL prices'
  );
  perform pg_temp.assert_true(
    (select count(*) = 3 and bool_and(ends_at = timestamptz '2026-11-28 02:59:59+00')
     from public.membership_promos where key like 'black-2026-%'),
    'no new promo row: the USD offers end with the window of 0178, Friday 27/11 23:59:59 in Brasília'
  );
  perform pg_temp.assert_true(
    (select bool_and(amount_usd is null and renewal_usd is null) from public.membership_promos where key like 'lifetime-%'),
    'the lifetime rows carry no USD price'
  );
  perform pg_temp.assert_true(
    (select count(*) from public.membership_plan_catalog() where plan like '%-usd') = 0
      and (select count(*) from public.membership_plan_catalog()) = 24,
    'the BRL catalog has no USD row'
  );
  perform pg_temp.assert_true(
    public.membership_plan_promo_key('black-2026-member-annual-usd') = 'black-2026-member-annual'
      and public.membership_plan_promo_key('black-2026-patron-annual-usd') = 'black-2026-patron-annual'
      and public.membership_plan_promo_key('black-2026-patron-upgrade-usd') = 'black-2026-patron-upgrade'
      and public.membership_promo_once_key('black-2026-patron-upgrade-usd') = 'black-2026-patron-upgrade'
      and public.membership_plan_promo_key('black-2026-member-annual-card') = 'black-2026-member-annual'
      and public.membership_plan_promo_key('lifetime-patron') = 'lifetime-patron'
      and public.membership_plan_promo_key('card') is null,
    'a USD plan is dated by the promo row of its offer, and the 0178 mapping is unchanged'
  );
  perform pg_temp.assert_true(
    public.membership_usd_plan_offer('black-2026-member-annual-usd') = 'member-annual'
      and public.membership_usd_plan_offer('black-2026-patron-annual-usd') = 'patron-annual'
      and public.membership_usd_plan_offer('black-2026-patron-upgrade-usd') = 'patron-upgrade'
      and public.membership_usd_plan_offer('black-2026-member-annual-card') is null
      and public.membership_usd_plan_offer('card') is null
      and public.membership_usd_plan_offer(null) is null,
    'only the three USD plans are USD offers'
  );
  -- Every promo row that sells in USD has its plan, named <row>-usd (the public status relies on it).
  perform pg_temp.assert_true(
    (select bool_and(public.membership_usd_plan_offer(key || '-usd') is not null
        and public.membership_plan_promo_key(key || '-usd') = key)
     from public.membership_promos where amount_usd is not null),
    'every row with a USD price has its <row>-usd plan'
  );
end;
$$;

-- A first period is always cheaper than the renewal, and a row carries both prices or none.
do $$
declare
  v_bad text;
begin
  foreach v_bad in array array[
    'amount_usd = 45, renewal_usd = 45',
    'amount_usd = 60, renewal_usd = 45',
    'amount_usd = 0, renewal_usd = 45',
    'amount_usd = null, renewal_usd = 45',
    'amount_usd = 29, renewal_usd = null'
  ] loop
    begin
      execute 'update public.membership_promos set ' || v_bad || ' where key = ''black-2026-member-annual''';
      raise exception 'db:verify assertion failed: %', 'the promo row accepted ' || v_bad using errcode = 'P0001';
    exception when check_violation then
      null;
    end;
  end loop;
end;
$$;

-- 2. Inside the window: who may buy each USD offer.
do $$ begin perform pg_temp.bf_window(now() - interval '1 hour', now() + interval '1 day'); end $$;

do $$
declare
  v_expected jsonb := jsonb_build_object(
    -- account suffix: [member-annual, patron-annual, patron-upgrade]; null = may buy
    '01', jsonb_build_array(null, null, 'billing-plan-not-eligible'),
    '02', jsonb_build_array(null, null, null),
    '03', jsonb_build_array(null, null, 'billing-plan-not-eligible'),
    '04', jsonb_build_array('billing-plan-not-eligible', null, 'billing-plan-not-eligible'),
    '05', jsonb_build_array('billing-plan-not-eligible', 'billing-plan-not-eligible', 'billing-plan-not-eligible'),
    '06', jsonb_build_array('billing-plan-not-eligible', null, 'billing-plan-not-eligible'),
    '07', jsonb_build_array('billing-plan-not-eligible', 'billing-plan-not-eligible', 'billing-plan-not-eligible'),
    '08', jsonb_build_array('billing-plan-not-eligible', 'billing-plan-not-eligible', 'billing-plan-not-eligible'),
    '09', jsonb_build_array('billing-plan-not-eligible', 'billing-plan-not-eligible', 'billing-plan-not-eligible'),
    '10', jsonb_build_array(null, null, 'billing-plan-not-eligible'),
    '11', jsonb_build_array('billing-store-subscription-active', 'billing-store-subscription-active', 'billing-store-subscription-active'),
    '12', jsonb_build_array('billing-plan-not-eligible', 'billing-plan-not-eligible', 'billing-plan-not-eligible'),
    '13', jsonb_build_array('billing-plan-not-eligible', 'billing-plan-not-eligible', 'billing-plan-not-eligible'),
    '14', jsonb_build_array('billing-plan-not-eligible', 'billing-plan-not-eligible', 'billing-plan-not-eligible'),
    '18', jsonb_build_array('billing-plan-not-eligible', 'billing-plan-not-eligible', 'billing-plan-not-eligible'),
    '19', jsonb_build_array('billing-plan-not-eligible', 'billing-plan-not-eligible', 'billing-plan-not-eligible'),
    '20', jsonb_build_array('billing-plan-not-eligible', null, 'billing-plan-not-eligible')
  );
  v_plans text[] := array['black-2026-member-annual-usd', 'black-2026-patron-annual-usd', 'black-2026-patron-upgrade-usd'];
  v_suffix text;
  v_user uuid;
  v_index integer;
  v_got text;
  v_count integer := 0;
  v_allowed integer := 0;
begin
  for v_suffix in select jsonb_object_keys(v_expected) loop
    v_user := ('00000000-0000-4000-8000-0000000188' || v_suffix)::uuid;
    for v_index in 1..3 loop
      v_got := pg_temp.usd_error(v_user, v_plans[v_index]);
      perform pg_temp.assert_true(
        v_got is not distinct from (v_expected->v_suffix->>(v_index - 1)),
        format('account %s and %s: expected %s, got %s', v_suffix, v_plans[v_index],
          coalesce(v_expected->v_suffix->>(v_index - 1), 'a sale'), coalesce(v_got, 'a sale'))
      );
      v_count := v_count + 1;
      if v_got is null then v_allowed := v_allowed + 1; end if;
    end loop;
  end loop;
  perform pg_temp.assert_true(v_count = 51 and v_allowed = 12,
    format('every account was asked about every USD offer (%s answers, %s sales)', v_count, v_allowed));
end;
$$;

-- What the offer answers: the two prices of the row, the cycle, and the Stripe customer to replace.
do $$
declare
  v_free uuid := '00000000-0000-4000-8000-000000018801';
  v_monthly uuid := '00000000-0000-4000-8000-000000018802';
  v_offer jsonb;
begin
  v_offer := public.membership_usd_offer(v_free, 'black-2026-member-annual-usd');
  perform pg_temp.assert_true(
    v_offer - 'open' = jsonb_build_object('plan', 'black-2026-member-annual-usd', 'offer', 'member-annual',
      'tier', 'member', 'amountUsd', 29, 'renewalUsd', 45, 'interval', 'year',
      'promoKey', 'black-2026-member-annual', 'replaces', '{}'::jsonb)
      and v_offer->'open' = 'null'::jsonb,
    'a free account is quoted US$29 now and US$45 a year, with nothing to replace: ' || v_offer::text
  );
  v_offer := public.membership_usd_offer(v_free, 'black-2026-patron-annual-usd');
  perform pg_temp.assert_true(
    (v_offer->>'amountUsd')::int = 89 and (v_offer->>'renewalUsd')::int = 180
      and v_offer->>'interval' = 'year' and v_offer->>'tier' = 'patron',
    'the Patrono year is US$89 now and US$180 a year'
  );
  v_offer := public.membership_usd_offer(v_monthly, 'black-2026-patron-upgrade-usd');
  perform pg_temp.assert_true(
    (v_offer->>'amountUsd')::int = 7 and (v_offer->>'renewalUsd')::int = 15
      and v_offer->>'interval' = 'month' and v_offer->>'tier' = 'patron'
      and v_offer->'replaces' = jsonb_build_object('stripe', 'cus_usd_monthly'),
    'the upgrade is US$7 now and US$15 a month, and replaces the member subscription on Stripe'
  );
  -- A price change is one row update, read by the next checkout.
  update public.membership_promos set amount_usd = 25 where key = 'black-2026-member-annual';
  perform pg_temp.assert_true(
    (public.membership_usd_offer(v_free, 'black-2026-member-annual-usd')->>'amountUsd')::int = 25,
    'the next checkout reads a price changed on the row'
  );
  update public.membership_promos set amount_usd = 29 where key = 'black-2026-member-annual';
end;
$$;

-- A USD plan never reaches a Brazilian rail, and a BRL plan never becomes a USD offer.
do $$
declare
  v_free uuid := '00000000-0000-4000-8000-000000018801';
begin
  perform pg_temp.assert_true(
    pg_temp.brl_card_error(v_free, 'black-2026-member-annual-usd') = 'billing-plan-unknown'
      and pg_temp.pix_error(v_free, 'usd-on-pix', 'black-2026-member-annual-usd', 29) = 'billing-plan-unknown',
    'the Asaas card offer and the Pix claim do not know a USD plan'
  );
  perform pg_temp.assert_true(
    pg_temp.usd_error(v_free, 'black-2026-member-annual-card') = 'billing-plan-unknown'
      and pg_temp.usd_error(v_free, 'black-2026-member-annual-pix') = 'billing-plan-unknown'
      and pg_temp.usd_error(v_free, 'card') = 'billing-plan-unknown'
      and pg_temp.usd_error(v_free, 'patron-card-annual') = 'billing-plan-unknown'
      and pg_temp.usd_record_error(v_free, 'black-2026-member-annual-card', 'cs_usd_brl_plan') = 'billing-plan-unknown',
    'the USD offer sells the three USD plans and nothing else'
  );
  perform pg_temp.assert_true(
    not exists (select 1 from public.billing_attempts where user_id = v_free),
    'a refused plan leaves no charge behind'
  );
end;
$$;

-- 3. The window and the kill switch are the ones of 0178: one row dates both currencies.
do $$
declare
  v_free uuid := '00000000-0000-4000-8000-000000018801';
  v_plan text;
begin
  -- The kill switch of 0178.
  update public.membership_promos set ends_at = now() - interval '1 second' where key like 'black-2026-%';
  foreach v_plan in array array['black-2026-member-annual-usd', 'black-2026-patron-annual-usd'] loop
    perform pg_temp.assert_true(pg_temp.usd_error(v_free, v_plan) = 'billing-promo-closed',
      format('%s does not sell after the window closed', v_plan));
  end loop;
  perform pg_temp.assert_true(
    pg_temp.usd_error('00000000-0000-4000-8000-000000018802', 'black-2026-patron-upgrade-usd') = 'billing-promo-closed'
      and pg_temp.brl_card_error(v_free, 'black-2026-member-annual-card') = 'billing-promo-closed',
    'the kill switch stops the upgrade and the BRL offers with the same row'
  );
  -- Not started yet.
  perform pg_temp.bf_window(now() + interval '1 hour', now() + interval '1 day');
  perform pg_temp.assert_true(pg_temp.usd_error(v_free, 'black-2026-member-annual-usd') = 'billing-promo-closed',
    'the USD offer does not sell before the window opens');
  update public.membership_promos set starts_at = null where key = 'black-2026-member-annual';
  perform pg_temp.assert_true(pg_temp.usd_error(v_free, 'black-2026-member-annual-usd') = 'billing-promo-closed',
    'a row with no start does not sell');
  -- Sold out.
  perform pg_temp.bf_window(now() - interval '1 hour', now() + interval '1 day');
  update public.membership_promos set sold = quota where key = 'black-2026-patron-annual';
  perform pg_temp.assert_true(pg_temp.usd_error(v_free, 'black-2026-patron-annual-usd') = 'billing-promo-sold-out',
    'a sold-out row does not sell in USD either');
  update public.membership_promos set sold = 0 where key = 'black-2026-patron-annual';
  -- The USD-only switch: Brazil keeps selling.
  update public.membership_promos set amount_usd = null, renewal_usd = null where key = 'black-2026-member-annual';
  perform pg_temp.assert_true(
    pg_temp.usd_error(v_free, 'black-2026-member-annual-usd') = 'billing-promo-closed'
      and pg_temp.usd_record_error(v_free, 'black-2026-member-annual-usd', 'cs_usd_no_price') = 'billing-promo-closed'
      and pg_temp.brl_card_error(v_free, 'black-2026-member-annual-card') is null
      and pg_temp.usd_error(v_free, 'black-2026-patron-annual-usd') is null,
    'a row without USD prices stops only its USD offer'
  );
  update public.membership_promos set amount_usd = 29, renewal_usd = 45 where key = 'black-2026-member-annual';
  perform pg_temp.assert_true(pg_temp.usd_error(v_free, 'black-2026-member-annual-usd') is null,
    'the offer sells again once the row carries its prices');
end;
$$;

-- 4. One purchase per account and offer, whatever the currency.
do $$
declare
  v_brl uuid := '00000000-0000-4000-8000-000000018815';
  v_usd uuid := '00000000-0000-4000-8000-000000018816';
begin
  -- Paid by Pix in Brazil: the USD offer is used too.
  insert into public.billing_attempts (provider, attempt_key, user_id, plan, status, amount, currency)
  values ('woovi', 'payment:usd-brl-paid', v_brl, 'black-2026-member-annual-pix', 'approved', 59, 'BRL');
  perform pg_temp.assert_true(
    pg_temp.usd_error(v_brl, 'black-2026-member-annual-usd') = 'billing-promo-already-used'
      and pg_temp.usd_record_error(v_brl, 'black-2026-member-annual-usd', 'cs_usd_after_brl') = 'billing-promo-already-used',
    'an offer bought in reais is not sold again in dollars'
  );
  -- Paid by card on Stripe: stripe-webhook approves the session row under the USD plan.
  perform pg_temp.assert_true(pg_temp.usd_record_error(v_usd, 'black-2026-patron-annual-usd', 'cs_usd_paid') is null,
    'the session of the Patrono year is recorded');
  update public.billing_attempts set status = 'approved', provider_status = 'paid', event_type = 'checkout.session.completed'
  where provider = 'stripe' and attempt_key = 'checkout:cs_usd_paid';
  perform pg_temp.assert_true(
    pg_temp.usd_error(v_usd, 'black-2026-patron-annual-usd') = 'billing-promo-already-used'
      and pg_temp.brl_card_error(v_usd, 'black-2026-patron-annual-card') = 'billing-promo-already-used'
      and pg_temp.pix_error(v_usd, 'again', 'black-2026-patron-annual-pix', 179) = 'billing-promo-already-used',
    'an offer bought in dollars is not sold again, in dollars or in reais'
  );
  perform pg_temp.assert_true(
    pg_temp.usd_error(v_usd, 'black-2026-member-annual-usd') is null,
    'another offer of the campaign still sells to that account'
  );
  -- The paid USD offer earns the Black 26 frame (0179), like every Black Friday plan.
  perform pg_temp.assert_true(
    exists (select 1 from public.multiplayer_medal_awards where user_id = v_usd and medal_key = 'black_2026'),
    'a paid USD offer earns the Black 26 frame'
  );
  -- The public status says so for that account, per currency.
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000018816"}', true);
  perform pg_temp.assert_true(
    (select eligible_usd = false and eligible = false from public.membership_promo_status() where key = 'black-2026-patron-annual')
      and (select eligible_usd from public.membership_promo_status() where key = 'black-2026-member-annual'),
    'the site hides the offer the account bought and keeps the other one'
  );
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;

-- 5. One open charge per account and offer, across Stripe and the Brazilian rails.
do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000018817';
  v_monthly uuid := '00000000-0000-4000-8000-000000018802';
  v_attempt public.billing_attempts%rowtype;
  v_open jsonb;
begin
  perform pg_temp.assert_true(
    pg_temp.usd_record_error(v_monthly, 'black-2026-patron-upgrade-usd', 'cs_usd_upgrade', jsonb_build_object('stripe', 'cus_usd_monthly')) is null,
    'the upgrade session of a Stripe member is recorded');
  select * into v_attempt from public.billing_attempts where provider = 'stripe' and attempt_key = 'checkout:cs_usd_upgrade';
  perform pg_temp.assert_true(
    v_attempt.user_id = v_monthly and v_attempt.plan = 'black-2026-patron-upgrade-usd' and v_attempt.status = 'started'
      and v_attempt.amount = 7 and v_attempt.currency = 'USD' and v_attempt.tier = 'patron'
      and v_attempt.checkout_id = 'cs_usd_upgrade'
      and v_attempt.context = jsonb_build_object('replaces', jsonb_build_object('stripe', 'cus_usd_monthly'),
        'checkoutUrl', 'https://checkout.stripe.com/c/pay/cs_usd_upgrade'),
    'the row carries the first-period price in USD and the subscription the webhook ends'
  );

  perform pg_temp.assert_true(pg_temp.usd_record_error(v_user, 'black-2026-member-annual-usd', 'cs_usd_first') is null,
    'the first session of the member year is recorded');
  v_open := public.membership_usd_offer(v_user, 'black-2026-member-annual-usd')->'open';
  perform pg_temp.assert_true(
    v_open->>'provider' = 'stripe' and v_open->>'attemptKey' = 'checkout:cs_usd_first'
      and v_open->>'plan' = 'black-2026-member-annual-usd' and v_open->>'checkoutId' = 'cs_usd_first'
      and v_open->>'checkoutUrl' = 'https://checkout.stripe.com/c/pay/cs_usd_first',
    'the next checkout of the offer is told about the open session: ' || coalesce(v_open::text, 'null')
  );
  perform pg_temp.assert_true(
    pg_temp.usd_record_error(v_user, 'black-2026-member-annual-usd', 'cs_usd_second') = 'billing-promo-pending'
      and not exists (select 1 from public.billing_attempts where attempt_key = 'checkout:cs_usd_second'),
    'a second session of the offer is refused while the first is open'
  );
  perform pg_temp.assert_true(pg_temp.usd_record_error(v_user, 'black-2026-member-annual-usd', 'cs_usd_first') is null,
    'recording the same session again is not a second charge');
  -- The Brazilian rails see the open Stripe session too.
  perform pg_temp.assert_true(
    pg_temp.pix_error(v_user, 'while-stripe', 'black-2026-member-annual-pix', 59) = 'billing-promo-pending',
    'a Pix claim of the offer waits for the open Stripe session'
  );
  begin
    perform public.record_card_offer_checkout(v_user, 'black-2026-member-annual-card', 'chk_while_stripe');
    raise exception 'db:verify assertion failed: %', 'an Asaas checkout opened next to a Stripe session' using errcode = 'P0001';
  exception when others then
    if sqlerrm <> 'billing-promo-pending' then raise; end if;
  end;
  perform pg_temp.assert_true(pg_temp.usd_record_error(v_user, 'black-2026-patron-annual-usd', 'cs_usd_other_offer') is null,
    'another offer opens its own session meanwhile');

  -- Stripe expired the session (checkout.session.expired): the offer opens again.
  update public.billing_attempts set status = 'canceled' where attempt_key = 'checkout:cs_usd_first';
  perform pg_temp.assert_true(pg_temp.usd_record_error(v_user, 'black-2026-member-annual-usd', 'cs_usd_third') is null,
    'a new session opens once the earlier one expired');
  -- A session nobody closed stops counting after its 60 minutes (plus 5).
  update public.billing_attempts set created_at = now() - interval '66 minutes' where attempt_key = 'checkout:cs_usd_third';
  perform pg_temp.assert_true(
    public.membership_usd_offer(v_user, 'black-2026-member-annual-usd')->'open' = 'null'::jsonb
      and pg_temp.usd_record_error(v_user, 'black-2026-member-annual-usd', 'cs_usd_fourth') is null,
    'a session past its lifetime no longer blocks the offer'
  );
  -- An open Pix QR of the offer makes Stripe wait.
  update public.billing_attempts set status = 'canceled'
  where user_id = v_user and provider = 'stripe' and plan = 'black-2026-patron-annual-usd';
  perform pg_temp.assert_true(pg_temp.pix_error(v_user, 'pix-first', 'black-2026-patron-annual-pix', 179) is null,
    'the Pix claim of the Patrono year opens');
  perform pg_temp.assert_true(
    public.membership_usd_offer(v_user, 'black-2026-patron-annual-usd')->'open'->>'provider' = 'woovi'
      and pg_temp.usd_record_error(v_user, 'black-2026-patron-annual-usd', 'cs_usd_after_pix') = 'billing-promo-pending',
    'a Stripe session of the offer waits for the open Pix charge'
  );
end;
$$;

-- 6. The store answer comes after an offer already bought and before the offer rules (0184).
do $$
declare
  v_store uuid := '00000000-0000-4000-8000-000000018811';
begin
  perform pg_temp.assert_true(
    pg_temp.usd_record_error(v_store, 'black-2026-member-annual-usd', 'cs_usd_store') = 'billing-store-subscription-active',
    'a session is never recorded for an account whose store subscription renews'
  );
  insert into public.billing_attempts (provider, attempt_key, user_id, plan, status, amount, currency)
  values ('stripe', 'checkout:cs_usd_store_bought', v_store, 'black-2026-member-annual-usd', 'approved', 29, 'USD');
  perform pg_temp.assert_true(
    pg_temp.usd_error(v_store, 'black-2026-member-annual-usd') = 'billing-promo-already-used'
      and pg_temp.usd_error(v_store, 'black-2026-patron-annual-usd') = 'billing-store-subscription-active',
    'an offer bought before answers first, then the store'
  );
end;
$$;

-- 7. No answer of 0184 moved: every account of this file and every plan of the BRL catalog.
do $$
declare
  v_pairs integer;
  v_refused integer;
  v_changed text;
begin
  select count(*), count(*) filter (where pg_temp.answer_0184(account.id, catalog.plan) is not null),
    min(account.id::text || ' ' || catalog.plan) filter (where
      public.membership_plan_ineligibility(account, account.id, catalog.plan)
        is distinct from pg_temp.answer_0184(account.id, catalog.plan))
  into v_pairs, v_refused, v_changed
  from public.profiles account
  cross join public.membership_plan_catalog() catalog
  where account.id::text like '00000000-0000-4000-8000-0000000188%';
  perform pg_temp.assert_true(v_changed is null, format('no BRL answer changed (%s)', v_changed));
  perform pg_temp.assert_true(v_pairs = 20 * 24 and v_refused > 0,
    format('every BRL plan of every account was compared, refusals included (%s pairs, %s refused)', v_pairs, v_refused));
end;
$$;

-- 8. The public status: prices for everyone, the per-account answer only for the account.
do $$
declare
  v_row record;
  v_answers jsonb;
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform pg_temp.assert_true(
    (select array_agg(key || '=' || amount_usd || '/' || renewal_usd || '/' || amount_brl order by key)
     from public.membership_promo_status() where key like 'black-2026-%')
    = array['black-2026-member-annual=29/45/59', 'black-2026-patron-annual=89/180/179', 'black-2026-patron-upgrade=7/15/15']
      and (select bool_and(eligible_usd is null and eligible is null) from public.membership_promo_status())
      and (select bool_and(amount_usd is null and renewal_usd is null) from public.membership_promo_status() where key like 'lifetime-%'),
    'a visitor reads the USD prices next to the BRL ones and no per-account answer'
  );
  -- A monthly Stripe member: the three USD offers, none of the BRL ones (0178 refuses the Stripe rail).
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000018802"}', true);
  select jsonb_object_agg(key, jsonb_build_array(eligible_usd, eligible)) into v_answers
  from public.membership_promo_status() where key like 'black-2026-%';
  perform pg_temp.assert_true(
    v_answers = jsonb_build_object(
      'black-2026-member-annual', jsonb_build_array(true, false),
      'black-2026-patron-annual', jsonb_build_array(true, false),
      'black-2026-patron-upgrade', jsonb_build_array(true, false)),
    'a monthly Stripe member reads the three USD offers and no BRL one: ' || v_answers::text
  );
  -- A Brazilian card member: the BRL answers of 0178, and no USD offer.
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000018808"}', true);
  select jsonb_object_agg(key, jsonb_build_array(eligible_usd, eligible)) into v_answers
  from public.membership_promo_status() where key like 'black-2026-%';
  perform pg_temp.assert_true(
    v_answers = jsonb_build_object(
      'black-2026-member-annual', jsonb_build_array(false, true),
      'black-2026-patron-annual', jsonb_build_array(false, true),
      'black-2026-patron-upgrade', jsonb_build_array(false, true)),
    'a Brazilian card member keeps the BRL offers and gets no USD one: ' || v_answers::text
  );
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  -- A row that does not sell in USD answers nothing for USD.
  update public.membership_promos set amount_usd = null, renewal_usd = null where key = 'black-2026-patron-upgrade';
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000018803"}', true);
  select * into v_row from public.membership_promo_status() where key = 'black-2026-patron-upgrade';
  perform pg_temp.assert_true(v_row.amount_usd is null and v_row.eligible_usd is null and v_row.active,
    'a row without USD prices reports no USD offer while its window stays open');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  update public.membership_promos set amount_usd = 7, renewal_usd = 15 where key = 'black-2026-patron-upgrade';
  perform pg_temp.assert_true(
    has_function_privilege('anon', 'public.membership_promo_status()', 'execute')
      and has_function_privilege('authenticated', 'public.membership_promo_status()', 'execute'),
    'the public status is still readable by visitors and accounts'
  );
end;
$$;

-- 9. Only the server prices and records a USD offer.
do $$
declare
  v_function text;
begin
  foreach v_function in array array[
    'public.membership_usd_offer(uuid,text)',
    'public.record_usd_offer_checkout(uuid,text,text,text,text,jsonb)',
    'public.membership_usd_offer_ineligibility(profiles,text)',
    'public.membership_usd_plan_offer(text)'
  ] loop
    perform pg_temp.assert_true(
      not has_function_privilege('anon', v_function, 'execute')
        and not has_function_privilege('authenticated', v_function, 'execute')
        and has_function_privilege('service_role', v_function, 'execute'),
      format('%s stays on the server', v_function)
    );
  end loop;
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000018801"}', true);
  begin
    perform public.membership_usd_offer('00000000-0000-4000-8000-000000018801', 'black-2026-member-annual-usd');
    raise exception 'db:verify assertion failed: %', 'an account priced its own offer' using errcode = 'P0001';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform public.record_usd_offer_checkout('00000000-0000-4000-8000-000000018801', 'black-2026-member-annual-usd', 'cs_usd_client');
    raise exception 'db:verify assertion failed: %', 'an account recorded its own checkout' using errcode = 'P0001';
  exception when insufficient_privilege then
    null;
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;

-- 10. A paid Stripe subscription owns the member clock: a timed clock that already ended no longer
-- keeps the account out. A clock still running and the lifetime clock never move.
do $$
declare
  v_lapsed uuid := '00000000-0000-4000-8000-000000018810';
  v_running uuid := '00000000-0000-4000-8000-000000018809';
  v_lifetime uuid := '00000000-0000-4000-8000-000000018806';
  v_free uuid := '00000000-0000-4000-8000-000000018801';
  v_profile public.profiles%rowtype;
  v_running_until timestamptz;
begin
  select * into v_profile from public.profiles where id = v_lapsed;
  perform pg_temp.assert_true(not public.is_member(v_profile), 'an account whose Pix month ended is not a member');
  -- An unpaid Stripe event (an incomplete subscription) leaves the ended clock alone.
  perform pg_temp.assert_true(pg_temp.stripe_event(v_lapsed, 'evt_usd_lapsed_unpaid', -60, false, null), 'the unpaid event applies');
  select * into v_profile from public.profiles where id = v_lapsed;
  perform pg_temp.assert_true(v_profile.paid_until is not null and not public.is_member(v_profile),
    'an unpaid Stripe event clears no clock');
  perform pg_temp.assert_true(pg_temp.stripe_event(v_lapsed, 'evt_usd_lapsed_paid', -30, true, now() + interval '365 days'),
    'the paid checkout applies');
  select * into v_profile from public.profiles where id = v_lapsed;
  perform pg_temp.assert_true(
    v_profile.paid and v_profile.paid_until is null and public.is_member(v_profile)
      and v_profile.renews_at > now() + interval '364 days',
    'the account that paid the Stripe year is a member, on the open Stripe clock'
  );

  select paid_until into v_running_until from public.profiles where id = v_running;
  perform pg_temp.assert_true(pg_temp.stripe_event(v_running, 'evt_usd_running_paid', -30, true, now() + interval '30 days'),
    'a paid Stripe event applies to an account with Pix days left');
  perform pg_temp.assert_true(
    (select paid_until = v_running_until from public.profiles where id = v_running),
    'a timed clock still running is never cleared'
  );
  perform pg_temp.assert_true(pg_temp.stripe_event(v_lifetime, 'evt_usd_lifetime_paid', -30, true, now() + interval '365 days', 'patron'),
    'a paid Stripe event applies to a lifetime member');
  perform pg_temp.assert_true(
    (select paid_until = public.membership_lifetime_until() from public.profiles where id = v_lifetime),
    'the lifetime clock is never cleared'
  );
  perform pg_temp.assert_true(pg_temp.stripe_event(v_free, 'evt_usd_free_paid', -30, true, now() + interval '365 days'),
    'a paid Stripe event applies to a free account');
  select * into v_profile from public.profiles where id = v_free;
  perform pg_temp.assert_true(v_profile.paid and v_profile.paid_until is null and public.is_member(v_profile),
    'a free account that pays on Stripe is a member, as before');
end;
$$;

-- 11. While the subscription the account paid before is not ended, stripe-webhook answers non-2xx
-- and Stripe sends the paid checkout again, for up to three days. The event id is the grant key: the
-- same event grants nothing twice and takes nothing back, whatever reached the account since.
do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000018802';
  v_before jsonb;
  v_profile public.profiles%rowtype;
begin
  perform pg_temp.assert_true(pg_temp.stripe_event(v_user, 'evt_usd_resent', 10, true, now() + interval '30 days', 'patron'),
    'the paid checkout of the upgrade applies');
  select to_jsonb(p) into v_before from public.profiles p where p.id = v_user;
  perform pg_temp.assert_true(
    (v_before ->> 'paid')::boolean and v_before ->> 'stripe_customer_id' = 'cus_evt_usd_resent',
    'the paid checkout moves the account to the customer of the offer'
  );

  perform pg_temp.assert_true(not pg_temp.stripe_event(v_user, 'evt_usd_resent', 10, true, now() + interval '30 days', 'patron'),
    'the same checkout event sent again is not applied');
  perform pg_temp.assert_true(
    (select to_jsonb(p) = v_before from public.profiles p where p.id = v_user),
    'a resent checkout event leaves the profile as it was'
  );
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.billing_webhook_events where provider = 'stripe' and grant_key = 'evt_usd_resent'),
    'a resent checkout event is recorded once'
  );

  -- The offer's own subscription reports in before Stripe gives up resending the checkout.
  perform pg_temp.assert_true(pg_temp.stripe_event(v_user, 'evt_usd_resent_renewal', 20, true, now() + interval '60 days', 'patron'),
    'a newer event of the new subscription applies');
  select to_jsonb(p) into v_before from public.profiles p where p.id = v_user;
  perform pg_temp.assert_true(not pg_temp.stripe_event(v_user, 'evt_usd_resent', 10, true, now() + interval '30 days', 'patron'),
    'the checkout event resent after a newer event is not applied');
  -- A resend that reads the offer's subscription as over asks for paid = false under the same key.
  perform pg_temp.assert_true(not pg_temp.stripe_event(v_user, 'evt_usd_resent', 10, false, null),
    'the checkout event resent as unpaid is not applied');
  select * into v_profile from public.profiles where id = v_user;
  perform pg_temp.assert_true(
    to_jsonb(v_profile) = v_before and v_profile.paid and public.is_member(v_profile)
      and v_profile.renews_at > now() + interval '59 days',
    'a resent checkout event never rolls back or ends the membership'
  );
end;
$$;

rollback;
\echo 'All Black Friday USD assertions passed.'
