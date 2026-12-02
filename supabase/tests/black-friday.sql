\set ON_ERROR_STOP on
-- Black Friday 2026 (0178). Every Black Friday checkout is priced, dated and gated in SQL:
-- the Pix claim (`claim_woovi_checkout_attempt`) and the card offer (`membership_card_offer`) read
-- the same promo rows and the same offer rules. Closing the window (kill switch) stops both, the
-- notice and the public status at once. Runs as postgres inside one rolled-back transaction.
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

-- The error a Pix claim raises, or null when it claims.
create function pg_temp.claim_error(p_user uuid, p_attempt text, p_plan text, p_amount numeric)
returns text
language plpgsql
as $$
begin
  perform public.claim_woovi_checkout_attempt(
    'attempt:' || p_user::text || ':' || p_attempt, p_user, 'bf@example.invalid',
    p_user::text || ':' || p_attempt, p_plan, p_amount
  );
  return null;
exception when others then
  return sqlerrm;
end;
$$;

-- The error a card offer raises, or null when the account may buy it.
create function pg_temp.offer_error(p_user uuid, p_plan text)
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

create function pg_temp.bf_window(p_starts timestamptz, p_ends timestamptz)
returns void
language sql
as $$
  update public.membership_promos set starts_at = p_starts, ends_at = p_ends, sold = 0, quota = 1000000
  where key like 'black-2026-%';
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000017801', 'bf-free@example.invalid'),
  ('00000000-0000-4000-8000-000000017802', 'bf-monthly-card@example.invalid'),
  ('00000000-0000-4000-8000-000000017803', 'bf-annual@example.invalid'),
  ('00000000-0000-4000-8000-000000017804', 'bf-patron@example.invalid'),
  ('00000000-0000-4000-8000-000000017805', 'bf-lifetime-member@example.invalid'),
  ('00000000-0000-4000-8000-000000017806', 'bf-lifetime-patron@example.invalid'),
  ('00000000-0000-4000-8000-000000017807', 'bf-woovi@example.invalid'),
  ('00000000-0000-4000-8000-000000017808', 'bf-native@example.invalid'),
  ('00000000-0000-4000-8000-000000017809', 'bf-pix-once@example.invalid');

insert into public.profiles (id, paid, paid_until, patron_until, asaas_subscription_id, asaas_canceled,
  woovi_subscription_id, woovi_canceled, native_store_platform) values
  ('00000000-0000-4000-8000-000000017801', false, null, null, null, false, null, false, null),
  ('00000000-0000-4000-8000-000000017802', true, now() + interval '20 days', null, 'sub_bf_monthly', false, null, false, null),
  ('00000000-0000-4000-8000-000000017803', true, now() + interval '300 days', null, 'sub_bf_annual', false, null, false, null),
  ('00000000-0000-4000-8000-000000017804', true, now() + interval '20 days', now() + interval '20 days', 'sub_bf_patron', false, null, false, null),
  ('00000000-0000-4000-8000-000000017805', true, timestamptz '2999-12-31T00:00:00Z', null, null, false, null, false, null),
  ('00000000-0000-4000-8000-000000017806', true, timestamptz '2999-12-31T00:00:00Z', timestamptz '2999-12-31T00:00:00Z', null, false, null, false, null),
  ('00000000-0000-4000-8000-000000017807', true, now() + interval '10 days', null, null, false, 'woovi_bf_mandate', false, null),
  ('00000000-0000-4000-8000-000000017808', true, now() + interval '20 days', null, null, false, null, false, 'apple'),
  ('00000000-0000-4000-8000-000000017809', true, now() + interval '20 days', null, null, false, null, false, null)
on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
  patron_until = excluded.patron_until, asaas_subscription_id = excluded.asaas_subscription_id,
  asaas_canceled = excluded.asaas_canceled, woovi_subscription_id = excluded.woovi_subscription_id,
  woovi_canceled = excluded.woovi_canceled, native_store_platform = excluded.native_store_platform;

-- 1. The catalog prices the campaign; the promo rows only date it and must agree on the price.
do $$
begin
  perform pg_temp.assert_true(
    (select count(*) = 3 from public.membership_promos where key like 'black-2026-%'),
    'the migration creates the three Black Friday promo rows'
  );
  perform pg_temp.assert_true(
    (select ends_at = timestamptz '2026-11-28 02:59:59+00' and quota >= 1000000
     from public.membership_promos where key = 'black-2026-member-annual'),
    'the window ends Friday 27/11 23:59:59 in Brasília with no practical quota'
  );
  perform pg_temp.assert_true(
    (select bool_and(promo.amount_brl::numeric = catalog.amount)
     from public.membership_plan_catalog() catalog
     join public.membership_promos promo on promo.key = public.membership_plan_promo_key(catalog.plan)),
    'every promo row carries the price of its catalog plans'
  );
  perform pg_temp.assert_true(
    (select array_agg(plan || '=' || amount || '/' || access_days || '/' || tier || '/' || recurring order by plan)
     from public.membership_plan_catalog() where plan like 'black-2026-%' or plan like 'patron-%annual')
    = array[
      'black-2026-member-annual-card=59/370/member/true',
      'black-2026-member-annual-pix=59/370/member/false',
      'black-2026-patron-annual-card=179/370/patron/true',
      'black-2026-patron-annual-pix=179/370/patron/false',
      'black-2026-patron-upgrade-card=15/33/patron/true',
      'black-2026-patron-upgrade-pix=15/33/patron/false',
      'patron-card-annual=360/370/patron/true',
      'patron-pix-annual=360/370/patron/false'
    ],
    'Black Friday and the annual Patrono plan carry the owner''s prices'
  );
end;
$$;

-- 2. Inside the window: the Pix claim prices, gates and records the rails to pause.
do $$ begin perform pg_temp.bf_window(now() - interval '1 hour', now() + interval '1 day'); end $$;

do $$
declare
  v_free uuid := '00000000-0000-4000-8000-000000017801';
  v_monthly uuid := '00000000-0000-4000-8000-000000017802';
  v_annual uuid := '00000000-0000-4000-8000-000000017803';
  v_patron uuid := '00000000-0000-4000-8000-000000017804';
  v_lifetime_member uuid := '00000000-0000-4000-8000-000000017805';
  v_lifetime_patron uuid := '00000000-0000-4000-8000-000000017806';
  v_woovi uuid := '00000000-0000-4000-8000-000000017807';
  v_native uuid := '00000000-0000-4000-8000-000000017808';
  v_once uuid := '00000000-0000-4000-8000-000000017809';
  v_claim jsonb;
  v_attempt public.billing_attempts%rowtype;
begin
  v_claim := public.claim_woovi_checkout_attempt(
    'attempt:' || v_free::text || ':m1', v_free, 'bf@example.invalid', v_free::text || ':m1',
    'black-2026-member-annual-pix', 59
  );
  perform pg_temp.assert_true((v_claim->>'claimed')::boolean and (v_claim->>'amount')::numeric = 59
    and v_claim->>'tier' = 'member', 'a free account claims the R$59 member year');
  select * into v_attempt from public.billing_attempts where provider = 'woovi' and attempt_key = 'attempt:' || v_free::text || ':m1';
  perform pg_temp.assert_true(v_attempt.plan = 'black-2026-member-annual-pix' and v_attempt.amount = 59
    and v_attempt.context is null, 'the claim stores the promo plan and price, with no rail to pause');

  perform pg_temp.assert_true(pg_temp.claim_error(v_free, 'm2', 'black-2026-member-annual-pix', 1) = 'billing-plan-amount-mismatch',
    'the client never sets the promo price');
  perform pg_temp.assert_true(pg_temp.claim_error(v_free, 'm3', 'black-2026-member-annual-pix', 90) = 'billing-plan-amount-mismatch',
    'the full price is not accepted for the promo plan either');

  v_claim := public.claim_woovi_checkout_attempt(
    'attempt:' || v_monthly::text || ':m1', v_monthly, 'bf@example.invalid', v_monthly::text || ':m1',
    'black-2026-member-annual-pix', 59
  );
  select * into v_attempt from public.billing_attempts where provider = 'woovi' and attempt_key = 'attempt:' || v_monthly::text || ':m1';
  perform pg_temp.assert_true(v_attempt.context = '{"replaces":{"asaas":"sub_bf_monthly"}}'::jsonb,
    'a monthly card member migrating to the year records the card subscription to pause');

  perform pg_temp.assert_true(pg_temp.claim_error(v_annual, 'm1', 'black-2026-member-annual-pix', 59) = 'billing-plan-not-eligible',
    'an annual member already pays the year');
  perform pg_temp.assert_true(pg_temp.claim_error(v_patron, 'm1', 'black-2026-member-annual-pix', 59) = 'billing-plan-not-eligible',
    'a Patrono does not buy the member year');
  perform pg_temp.assert_true(pg_temp.claim_error(v_lifetime_member, 'm1', 'black-2026-member-annual-pix', 59) = 'billing-plan-not-eligible',
    'a lifetime member does not buy the member year');
  perform pg_temp.assert_true(pg_temp.claim_error(v_native, 'm1', 'black-2026-member-annual-pix', 59) = 'billing-plan-not-eligible',
    'a store subscriber is never sold a web plan the server cannot pause');

  perform pg_temp.assert_true(pg_temp.claim_error(v_patron, 'p1', 'black-2026-patron-annual-pix', 179) is null,
    'a monthly Patrono can take the Patrono year');
  perform pg_temp.assert_true(pg_temp.claim_error(v_lifetime_member, 'p1', 'black-2026-patron-annual-pix', 179) is null,
    'a lifetime member can take the Patrono year');
  perform pg_temp.assert_true(pg_temp.claim_error(v_lifetime_patron, 'p1', 'black-2026-patron-annual-pix', 179) = 'billing-plan-not-eligible',
    'a lifetime Patrono has nothing left to buy');

  -- The R$15 upgrade is for a member who still pays every cycle on a web rail.
  perform pg_temp.assert_true(pg_temp.claim_error(v_monthly, 'u1', 'black-2026-patron-upgrade-pix', 15) is null,
    'a recurring card member takes the R$15 upgrade');
  perform pg_temp.assert_true(pg_temp.claim_error(v_woovi, 'u1', 'black-2026-patron-upgrade-pix', 15) is null,
    'a Pix Automático member takes the R$15 upgrade');
  perform pg_temp.assert_true(pg_temp.claim_error(v_free, 'u1', 'black-2026-patron-upgrade-pix', 15) = 'billing-plan-not-eligible',
    'a free account cannot take the upgrade price');
  perform pg_temp.assert_true(pg_temp.claim_error(v_once, 'u1', 'black-2026-patron-upgrade-pix', 15) = 'billing-plan-not-eligible',
    'a one-off Pix member is not recurring');
  perform pg_temp.assert_true(pg_temp.claim_error(v_patron, 'u1', 'black-2026-patron-upgrade-pix', 15) = 'billing-plan-not-eligible',
    'a Patrono is not upgraded again');
  perform pg_temp.assert_true(pg_temp.claim_error(v_lifetime_member, 'u1', 'black-2026-patron-upgrade-pix', 15) = 'billing-plan-not-eligible',
    'a lifetime member keeps the reduced Patrono price instead');
  select * into v_attempt from public.billing_attempts where provider = 'woovi' and attempt_key = 'attempt:' || v_woovi::text || ':u1';
  perform pg_temp.assert_true(v_attempt.amount = 15 and v_attempt.context is null,
    'the Pix upgrade is one Patrono month on top of the member rail, which keeps running');
end;
$$;

-- 3. Inside the window: the card offer gives the price and the rails the webhook pauses.
do $$
declare
  v_free uuid := '00000000-0000-4000-8000-000000017801';
  v_monthly uuid := '00000000-0000-4000-8000-000000017802';
  v_woovi uuid := '00000000-0000-4000-8000-000000017807';
  v_offer jsonb;
begin
  v_offer := public.membership_card_offer(v_free, 'black-2026-member-annual-card');
  perform pg_temp.assert_true((v_offer->>'amount')::numeric = 59 and v_offer->>'promoKey' = 'black-2026-member-annual'
    and v_offer->'replaces' = '{}'::jsonb, 'the card offer prices the member year at R$59');
  v_offer := public.membership_card_offer(v_monthly, 'black-2026-patron-annual-card');
  perform pg_temp.assert_true((v_offer->>'amount')::numeric = 179 and v_offer->'replaces' = '{"asaas":"sub_bf_monthly"}'::jsonb,
    'the Patrono year replaces the card subscription the member pays on');
  v_offer := public.membership_card_offer(v_woovi, 'black-2026-patron-upgrade-card');
  perform pg_temp.assert_true((v_offer->>'amount')::numeric = 15 and v_offer->'replaces' = '{"woovi":"woovi_bf_mandate"}'::jsonb,
    'the card upgrade replaces the Pix Automático member mandate');
  perform pg_temp.assert_true(pg_temp.offer_error(v_free, 'black-2026-patron-upgrade-card') = 'billing-plan-not-eligible',
    'the card upgrade is for recurring members only');
  perform pg_temp.assert_true(pg_temp.offer_error(v_free, 'card') = 'billing-plan-unknown',
    'the offer RPC never prices a plan outside the offers');
  perform pg_temp.assert_true(pg_temp.offer_error(v_free, 'black-2026-member-annual-pix') = 'billing-plan-unknown',
    'the card offer never prices a Pix plan');
  perform pg_temp.assert_true((public.membership_card_offer(v_free, 'patron-card-annual')->>'amount')::numeric = 360,
    'the full annual Patrono plan costs 12 x R$30');
  perform pg_temp.assert_true(
    not has_function_privilege('authenticated', 'public.membership_card_offer(uuid,text)', 'execute')
      and not has_function_privilege('anon', 'public.membership_card_offer(uuid,text)', 'execute')
      and has_function_privilege('service_role', 'public.membership_card_offer(uuid,text)', 'execute'),
    'only the checkout function asks for a card offer'
  );
end;
$$;

do $$
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000017801"}', true);
  perform pg_temp.assert_true(pg_temp.offer_error('00000000-0000-4000-8000-000000017801', 'black-2026-member-annual-card') = 'service-role-only',
    'a browser session cannot call the card offer even as owner');
  perform pg_temp.assert_true(pg_temp.claim_error('00000000-0000-4000-8000-000000017801', 'x1', 'black-2026-member-annual-pix', 59) = 'service-role-only',
    'a browser session cannot claim a Pix checkout');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;

-- 4. The account notice: once per account, only while the window is open.
do $$
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000017801"}', true);
  perform pg_temp.assert_true(public.claim_black_friday_notice('black-friday-2026'), 'the first visit claims the notice');
  perform pg_temp.assert_true(not public.claim_black_friday_notice('black-friday-2026'), 'another device does not show it again');
  perform pg_temp.assert_true(not public.claim_black_friday_notice('black-friday-2025'), 'an unknown campaign creates no record');
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000017806"}', true);
  perform pg_temp.assert_true(not public.claim_black_friday_notice('black-friday-2026'), 'a lifetime Patrono gets no offer notice');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.claim_black_friday_notice(text)', 'execute')
      and has_function_privilege('authenticated', 'public.claim_black_friday_notice(text)', 'execute'),
    'only signed-in sessions claim the notice'
  );
  perform pg_temp.assert_true(
    (select count(*) = 3 from public.membership_promo_status() where key like 'black-2026-%' and active),
    'the public status reports the open window'
  );
end;
$$;

-- 5. A misconfigured promo row never sells, and a sold-out one stops too.
do $$
declare
  v_free uuid := '00000000-0000-4000-8000-000000017801';
begin
  update public.membership_promos set amount_brl = 49 where key = 'black-2026-member-annual';
  perform pg_temp.assert_true(pg_temp.claim_error(v_free, 'c1', 'black-2026-member-annual-pix', 59) = 'billing-promo-misconfigured',
    'the Pix claim refuses a promo row whose banner price differs from the charge');
  perform pg_temp.assert_true(pg_temp.offer_error(v_free, 'black-2026-member-annual-card') = 'billing-promo-misconfigured',
    'the card offer refuses it too');
  update public.membership_promos set amount_brl = 59, sold = quota where key = 'black-2026-member-annual';
  perform pg_temp.assert_true(pg_temp.claim_error(v_free, 'c2', 'black-2026-member-annual-pix', 59) = 'billing-promo-sold-out',
    'a full quota stops the Pix claim');
  perform pg_temp.assert_true(pg_temp.offer_error(v_free, 'black-2026-member-annual-card') = 'billing-promo-sold-out',
    'a full quota stops the card offer');
end;
$$;

-- 6. Kill switch: closing the window in the database takes everything off the air.
do $$ begin perform pg_temp.bf_window(now() - interval '2 days', now() - interval '1 second'); end $$;

do $$
declare
  v_free uuid := '00000000-0000-4000-8000-000000017801';
  v_monthly uuid := '00000000-0000-4000-8000-000000017802';
  v_existing public.billing_attempts%rowtype;
  v_claim jsonb;
begin
  perform pg_temp.assert_true(pg_temp.claim_error(v_free, 'k1', 'black-2026-member-annual-pix', 59) = 'billing-promo-closed',
    'no Pix checkout at the promo price after the window');
  perform pg_temp.assert_true(pg_temp.offer_error(v_free, 'black-2026-patron-annual-card') = 'billing-promo-closed',
    'no card checkout at the promo price after the window');
  perform pg_temp.assert_true(pg_temp.claim_error(v_monthly, 'k1', 'black-2026-patron-upgrade-pix', 15) = 'billing-promo-closed',
    'the upgrade price closes with the window');
  -- Every Black Friday plan, on both rails, for an account each offer would otherwise accept.
  perform pg_temp.assert_true(
    (select bool_and(case catalog.method
        when 'pix' then pg_temp.claim_error(v_monthly, 'k-' || catalog.plan, catalog.plan, catalog.amount)
        else pg_temp.offer_error(v_monthly, catalog.plan) end = 'billing-promo-closed')
     from public.membership_plan_catalog() catalog where catalog.plan like 'black-2026-%'),
    'no Black Friday plan sells on any rail after the window'
  );
  perform pg_temp.assert_true((public.membership_card_offer(v_free, 'patron-card-annual')->>'amount')::numeric = 360,
    'the full annual Patrono plan keeps selling after the campaign');
  perform pg_temp.assert_true(
    (select count(*) = 3 from public.membership_promo_status() where key like 'black-2026-%' and not active),
    'the public status reports the closed window, so the site hides the campaign'
  );

  -- A retry of a claim made inside the window: the provider never created the charge, so no QR
  -- at the promo price appears after the window.
  select * into v_existing from public.billing_attempts where provider = 'woovi' and attempt_key = 'attempt:' || v_free::text || ':m1';
  begin
    perform public.claim_woovi_checkout_attempt(
      v_existing.attempt_key, v_free, 'bf@example.invalid', v_existing.checkout_id,
      v_existing.plan, 59, v_existing.updated_at
    );
    perform pg_temp.assert_true(false, 'a retry without a provider charge must not reopen the promo price');
  exception when others then
    perform pg_temp.assert_true(sqlerrm = 'billing-promo-closed', 'a retry without a provider charge reports the closed window');
  end;
  -- Once the provider created the charge inside the window, the same QR can still be shown and paid.
  update public.billing_attempts set payment_id = 'charge_bf_free' where provider = 'woovi' and attempt_key = v_existing.attempt_key
  returning * into v_existing;
  v_claim := public.claim_woovi_checkout_attempt(
    v_existing.attempt_key, v_free, 'bf@example.invalid', v_existing.checkout_id,
    v_existing.plan, 59, v_existing.updated_at
  );
  perform pg_temp.assert_true((v_claim->>'claimed')::boolean and (v_claim->>'amount')::numeric = 59,
    'a charge created inside the window keeps its price on retry');

  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000017802"}', true);
  perform pg_temp.assert_true(not public.claim_black_friday_notice('black-friday-2026'),
    'a closed window shows no notice and records nothing');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;

-- 7. Not started yet: a window in the future sells nothing either. Extending is one update.
do $$ begin perform pg_temp.bf_window(now() + interval '1 hour', now() + interval '2 days'); end $$;

do $$
begin
  perform pg_temp.assert_true(
    pg_temp.claim_error('00000000-0000-4000-8000-000000017801', 'f1', 'black-2026-patron-annual-pix', 179) = 'billing-promo-closed',
    'a window that has not started does not sell'
  );
  update public.membership_promos set starts_at = now() - interval '1 minute' where key like 'black-2026-%';
  perform pg_temp.assert_true(
    pg_temp.claim_error('00000000-0000-4000-8000-000000017801', 'f2', 'black-2026-patron-annual-pix', 179) is null,
    'moving the window in the database reopens the sale with no deploy'
  );
end;
$$;

-- 8. The lifetime promo keeps its own rules through the shared gate.
do $$
begin
  update public.membership_promos set starts_at = null, ends_at = null where key in ('lifetime-member', 'lifetime-patron');
  perform pg_temp.assert_true(
    pg_temp.claim_error('00000000-0000-4000-8000-000000017801', 'l1', 'lifetime-member', 90) = 'billing-promo-closed',
    'a lifetime promo without a window stays closed'
  );
end;
$$;

-- 9. One promotional purchase per account and offer (lead decision, 11/11), on either rail. A paid
-- offer never sells again to the same account, and a Patrono who already holds a year is not sold
-- a second Patrono year at the promo price.
do $$ begin perform pg_temp.bf_window(now() - interval '1 hour', now() + interval '1 day'); end $$;

create function pg_temp.retry_error(p_user uuid, p_attempt text)
returns text
language plpgsql
as $$
declare
  v_existing public.billing_attempts%rowtype;
begin
  select * into v_existing from public.billing_attempts
  where provider = 'woovi' and attempt_key = 'attempt:' || p_user::text || ':' || p_attempt;
  perform public.claim_woovi_checkout_attempt(
    v_existing.attempt_key, p_user, 'bf@example.invalid', v_existing.checkout_id,
    v_existing.plan, v_existing.amount, v_existing.updated_at
  );
  return null;
exception when others then
  return sqlerrm;
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000017810', 'bf-two-qr@example.invalid'),
  ('00000000-0000-4000-8000-000000017811', 'bf-card-open@example.invalid'),
  ('00000000-0000-4000-8000-000000017812', 'bf-status@example.invalid'),
  ('00000000-0000-4000-8000-000000017813', 'bf-card-bought@example.invalid'),
  ('00000000-0000-4000-8000-000000017814', 'bf-annual-patron@example.invalid'),
  ('00000000-0000-4000-8000-000000017815', 'bf-patron-44@example.invalid'),
  ('00000000-0000-4000-8000-000000017816', 'bf-abacatepay@example.invalid');

insert into public.profiles (id, paid, paid_until, patron_until, abacatepay_subscription_id, abacatepay_canceled) values
  ('00000000-0000-4000-8000-000000017810', false, null, null, null, false),
  ('00000000-0000-4000-8000-000000017811', false, null, null, null, false),
  ('00000000-0000-4000-8000-000000017812', false, null, null, null, false),
  ('00000000-0000-4000-8000-000000017813', false, null, null, null, false),
  ('00000000-0000-4000-8000-000000017814', true, now() + interval '200 days', now() + interval '200 days', null, false),
  ('00000000-0000-4000-8000-000000017815', true, now() + interval '44 days', now() + interval '44 days', null, false),
  ('00000000-0000-4000-8000-000000017816', true, now() + interval '20 days', null, 'abacate_sub_bf', false)
on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
  patron_until = excluded.patron_until, abacatepay_subscription_id = excluded.abacatepay_subscription_id,
  abacatepay_canceled = excluded.abacatepay_canceled;

do $$
declare
  v_free uuid := '00000000-0000-4000-8000-000000017801';
  v_monthly uuid := '00000000-0000-4000-8000-000000017802';
  v_card_bought uuid := '00000000-0000-4000-8000-000000017813';
  v_annual_patron uuid := '00000000-0000-4000-8000-000000017814';
  v_patron_44 uuid := '00000000-0000-4000-8000-000000017815';
  v_offer jsonb;
begin
  -- The free account's R$59 Pix year (claim m1) is paid: the webhook approves the claim.
  update public.billing_attempts set status = 'approved'
  where provider = 'woovi' and attempt_key = 'attempt:' || v_free::text || ':m1';
  perform pg_temp.assert_true(pg_temp.claim_error(v_free, 'm9', 'black-2026-member-annual-pix', 59) = 'billing-promo-already-used',
    'a paid member year is not sold again by Pix');
  perform pg_temp.assert_true(pg_temp.offer_error(v_free, 'black-2026-member-annual-card') = 'billing-promo-already-used',
    'nor by card');
  v_offer := public.membership_card_offer(v_free, 'black-2026-patron-annual-card');
  perform pg_temp.assert_true((v_offer->>'amount')::numeric = 179,
    'the limit is per offer: the same account still takes the Patrono year');

  -- The R$15 upgrade (claim u1 of the monthly member) is paid: no second one, on either rail.
  update public.billing_attempts set status = 'approved'
  where provider = 'woovi' and attempt_key = 'attempt:' || v_monthly::text || ':u1';
  perform pg_temp.assert_true(pg_temp.claim_error(v_monthly, 'u9', 'black-2026-patron-upgrade-pix', 15) = 'billing-promo-already-used',
    'a paid R$15 upgrade is not sold again by Pix');
  perform pg_temp.assert_true(pg_temp.offer_error(v_monthly, 'black-2026-patron-upgrade-card') = 'billing-promo-already-used',
    'nor by card');

  -- A card purchase counts the same: the Asaas webhook writes the payment row as approved.
  insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, plan, status, amount, currency, tier)
  values ('asaas', 'payment:pay_bf_card_bought', v_card_bought, 'pay_bf_card_bought', 'black-2026-patron-annual-card',
    'approved', 179, 'BRL', 'patron');
  perform pg_temp.assert_true(pg_temp.claim_error(v_card_bought, 'p9', 'black-2026-patron-annual-pix', 179) = 'billing-promo-already-used',
    'a Patrono year paid by card is not sold again by Pix');
  perform pg_temp.assert_true(pg_temp.offer_error(v_card_bought, 'black-2026-patron-annual-card') = 'billing-promo-already-used',
    'nor by card');
  perform pg_temp.assert_true((public.membership_card_offer(v_card_bought, 'patron-card-annual')->>'amount')::numeric = 360,
    'the limit is on the promo price only: the full annual Patrono plan keeps selling');

  -- An account that already holds a Patrono year (more than 45 days left) is not sold another one.
  perform pg_temp.assert_true(pg_temp.claim_error(v_annual_patron, 'p1', 'black-2026-patron-annual-pix', 179) = 'billing-plan-not-eligible',
    'an annual Patrono does not buy the R$179 year by Pix');
  perform pg_temp.assert_true(pg_temp.offer_error(v_annual_patron, 'black-2026-patron-annual-card') = 'billing-plan-not-eligible',
    'nor by card');
  perform pg_temp.assert_true(pg_temp.claim_error(v_patron_44, 'p1', 'black-2026-patron-annual-pix', 179) is null,
    'a Patrono with 44 days left still moves to the year');

  -- A claim made before the other purchase was paid never shows its QR again.
  perform pg_temp.assert_true(pg_temp.retry_error(v_free, 'f2') is null,
    'an open claim of another offer still resumes');
  insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, plan, status, amount, currency, tier)
  values ('asaas', 'payment:pay_bf_free_patron', v_free, 'pay_bf_free_patron', 'black-2026-patron-annual-card',
    'approved', 179, 'BRL', 'patron');
  perform pg_temp.assert_true(pg_temp.retry_error(v_free, 'f2') = 'billing-promo-already-used',
    'once the offer was paid on the other rail, the open Pix claim of it never shows its QR again');
end;
$$;

-- 10. One open promotional charge per account and offer. A second Pix claim waits for the first
-- (woovi-checkout resumes it); a hosted card checkout inside its 60 minutes blocks a Pix claim
-- until asaas-checkout or woovi-checkout closes it.
do $$
declare
  v_two uuid := '00000000-0000-4000-8000-000000017810';
  v_card_open uuid := '00000000-0000-4000-8000-000000017811';
  v_open jsonb;
begin
  perform pg_temp.assert_true(pg_temp.claim_error(v_two, 'a', 'black-2026-member-annual-pix', 59) is null,
    'the first QR of the member year opens');
  perform pg_temp.assert_true(pg_temp.claim_error(v_two, 'b', 'black-2026-member-annual-pix', 59) = 'billing-promo-pending',
    'a second QR of the same offer does not open while the first can be paid');
  v_open := public.membership_promo_open_charge(v_two, 'black-2026-member-annual', 'attempt:' || v_two::text || ':b');
  perform pg_temp.assert_true(v_open->>'provider' = 'woovi' and v_open->>'attemptKey' = 'attempt:' || v_two::text || ':a'
    and v_open->>'plan' = 'black-2026-member-annual-pix', 'the open QR is reported so the checkout resumes it');
  perform pg_temp.assert_true(public.membership_promo_open_charge(v_two, 'black-2026-member-annual', 'attempt:' || v_two::text || ':a') is null,
    'an attempt never blocks itself');
  perform pg_temp.assert_true(pg_temp.retry_error(v_two, 'a') is null, 'the first QR still resumes');
  perform pg_temp.assert_true((public.membership_card_offer(v_two, 'black-2026-member-annual-card')->'open'->>'attemptKey')
    = 'attempt:' || v_two::text || ':a', 'the card offer reports the open Pix so asaas-checkout closes it first');
  perform pg_temp.assert_true(pg_temp.claim_error(v_two, 'c', 'black-2026-patron-annual-pix', 179) is null,
    'another offer is not blocked');

  -- The first QR is closed (expired, or closed by a card checkout): the next one opens.
  update public.billing_attempts set status = 'canceled', error = 'promo-superseded'
  where provider = 'woovi' and attempt_key = 'attempt:' || v_two::text || ':a';
  perform pg_temp.assert_true(pg_temp.retry_error(v_two, 'a') = 'billing-promo-attempt-closed',
    'a closed QR never shows again; the checkout starts a fresh attempt');
  perform pg_temp.assert_true(pg_temp.claim_error(v_two, 'b', 'black-2026-member-annual-pix', 59) is null,
    'once the first QR is closed, the next one opens');

  -- A hosted card checkout of the offer opened 5 minutes ago blocks a Pix claim; 2 hours ago it expired.
  insert into public.billing_attempts (provider, attempt_key, user_id, checkout_id, plan, status, amount, currency, tier, context, created_at)
  values ('asaas', 'checkout:chk_bf_open', v_card_open, 'chk_bf_open', 'black-2026-member-annual-card', 'started', 59, 'BRL',
    'member', '{"checkoutUrl":"https://www.asaas.com/c/chk_bf_open"}'::jsonb, now() - interval '5 minutes');
  perform pg_temp.assert_true(pg_temp.claim_error(v_card_open, 'a', 'black-2026-member-annual-pix', 59) = 'billing-promo-pending',
    'an open card checkout of the offer blocks a Pix QR');
  v_open := public.membership_card_offer(v_card_open, 'black-2026-member-annual-card')->'open';
  perform pg_temp.assert_true(v_open->>'provider' = 'asaas' and v_open->>'checkoutId' = 'chk_bf_open'
    and v_open->>'checkoutUrl' = 'https://www.asaas.com/c/chk_bf_open', 'the card offer reports the open checkout for reuse');
  update public.billing_attempts set created_at = now() - interval '2 hours'
  where provider = 'asaas' and attempt_key = 'checkout:chk_bf_open';
  perform pg_temp.assert_true(pg_temp.claim_error(v_card_open, 'a', 'black-2026-member-annual-pix', 59) is null,
    'an expired card checkout blocks nothing');
  perform pg_temp.assert_true((public.membership_card_offer(v_card_open, 'black-2026-member-annual-card')->'open'->>'provider') = 'woovi',
    'the newest open charge is the one reported');
end;
$$;

-- 11. The public status says which offers the signed-in account may buy, with the same rules.
do $$
declare
  v_status uuid := '00000000-0000-4000-8000-000000017812';
  v_eligible jsonb;
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform pg_temp.assert_true((select bool_and(eligible is null) from public.membership_promo_status()),
    'a visitor gets no per-account answer');
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000017812"}', true);
  select jsonb_object_agg(key, eligible) into v_eligible from public.membership_promo_status();
  perform pg_temp.assert_true(v_eligible = '{"black-2026-member-annual": true, "black-2026-patron-annual": true,
      "black-2026-patron-upgrade": false, "lifetime-member": null, "lifetime-patron": null, "trial-7d": false}'::jsonb,
    'a free account may buy both years but not the member upgrade; lifetime rows carry no answer; the closed trial is not offered');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, plan, status, amount, currency, tier)
  values ('woovi', 'payment:charge_bf_status', v_status, 'charge_bf_status', 'black-2026-member-annual-pix',
    'approved', 59, 'BRL', 'member');
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000017812"}', true);
  perform pg_temp.assert_true((select eligible from public.membership_promo_status() where key = 'black-2026-member-annual') = false,
    'an offer already bought is hidden');
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000017816"}', true);
  perform pg_temp.assert_true(
    (select bool_and(eligible = false) from public.membership_promo_status() where key like 'black-2026-%'),
    'an AbacatePay subscriber sees no offer the server would refuse'
  );
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000017814"}', true);
  perform pg_temp.assert_true((select eligible from public.membership_promo_status() where key = 'black-2026-patron-annual') = false,
    'an annual Patrono is not offered the Patrono year');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(
    has_function_privilege('anon', 'public.membership_promo_status()', 'execute')
      and has_function_privilege('authenticated', 'public.membership_promo_status()', 'execute'),
    'visitors and accounts still read the status'
  );
  perform pg_temp.assert_true(
    not has_function_privilege('authenticated', 'public.membership_promo_open_charge(uuid,text,text)', 'execute')
      and not has_function_privilege('authenticated', 'public.membership_plan_ineligibility(profiles,uuid,text)', 'execute')
      and not has_function_privilege('authenticated', 'public.membership_promo_purchased(uuid,text)', 'execute')
      and not has_function_privilege('anon', 'public.membership_promo_open_charge(uuid,text,text)', 'execute'),
    'the purchase and open-charge lookups stay on the server'
  );
end;
$$;

-- 12. The hosted card checkout of an offer is recorded under the same per-account lock as the Pix
-- claim: while another charge of the offer is open, or once the offer was paid, it is refused, and
-- asaas-checkout cancels the checkout it just created. A Pix claim whose status poll failed
-- (`error`) may still have a payable QR, so it stays the open charge of its offer.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000017817', 'bf-card-record@example.invalid'),
  ('00000000-0000-4000-8000-000000017818', 'bf-pix-error@example.invalid');

insert into public.profiles (id, paid, paid_until, patron_until) values
  ('00000000-0000-4000-8000-000000017817', false, null, null),
  ('00000000-0000-4000-8000-000000017818', false, null, null)
on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until, patron_until = excluded.patron_until;

create function pg_temp.record_error(p_user uuid, p_checkout text, p_plan text)
returns text
language plpgsql
as $$
begin
  perform public.record_card_offer_checkout(
    p_user, p_plan, p_checkout, 'bf@example.invalid', 'https://www.asaas.com/c/' || p_checkout, '{"asaas":"sub_bf_old"}'::jsonb
  );
  return null;
exception when others then
  return sqlerrm;
end;
$$;

do $$
declare
  v_user uuid := '00000000-0000-4000-8000-000000017817';
  v_error_user uuid := '00000000-0000-4000-8000-000000017818';
  v_row public.billing_attempts%rowtype;
  v_open jsonb;
begin
  perform pg_temp.assert_true(pg_temp.record_error(v_user, 'chk_rec_1', 'black-2026-member-annual-card') is null,
    'the first card checkout of an offer is recorded');
  select * into v_row from public.billing_attempts where provider = 'asaas' and attempt_key = 'checkout:chk_rec_1';
  perform pg_temp.assert_true(v_row.status = 'started' and v_row.user_id = v_user and v_row.plan = 'black-2026-member-annual-card'
    and v_row.amount = 59 and v_row.tier = 'member' and v_row.checkout_id = 'chk_rec_1'
    and v_row.context = '{"replaces":{"asaas":"sub_bf_old"},"checkoutUrl":"https://www.asaas.com/c/chk_rec_1"}'::jsonb,
    'it stores the catalog price, the rails to pause and the URL a next click reuses');
  perform pg_temp.assert_true(pg_temp.record_error(v_user, 'chk_rec_2', 'black-2026-member-annual-card') = 'billing-promo-pending',
    'a second hosted checkout of the offer is refused while the first is open (two clicks at once)');
  perform pg_temp.assert_true(pg_temp.record_error(v_user, 'chk_rec_1', 'black-2026-member-annual-card') is null,
    'recording the same checkout again never blocks itself');
  perform pg_temp.assert_true(pg_temp.claim_error(v_user, 'x1', 'black-2026-member-annual-pix', 59) = 'billing-promo-pending',
    'nor does a Pix QR of the offer open next to it');
  perform pg_temp.assert_true(pg_temp.record_error(v_user, 'chk_rec_3', 'black-2026-patron-annual-card') is null,
    'another offer is not blocked');
  perform pg_temp.assert_true(pg_temp.record_error(v_user, 'chk_rec_x', 'patron-card-annual') = 'billing-plan-unknown'
    and pg_temp.record_error(v_user, 'chk_rec_y', 'black-2026-member-annual-pix') = 'billing-plan-unknown',
    'only the Black Friday card plans are recorded this way');

  -- The checkout closed (cancelled for a Pix, or expired): the next one is recorded. When the
  -- webhook already wrote that checkout's event, the record keeps its status and adds the rest.
  update public.billing_attempts set status = 'canceled', error = 'promo-superseded'
  where provider = 'asaas' and attempt_key = 'checkout:chk_rec_1';
  insert into public.billing_attempts (provider, attempt_key, checkout_id, status, provider_status, event_type, currency)
  values ('asaas', 'checkout:chk_rec_4', 'chk_rec_4', 'started', 'ACTIVE', 'CHECKOUT_CREATED', 'BRL');
  perform pg_temp.assert_true(pg_temp.record_error(v_user, 'chk_rec_4', 'black-2026-member-annual-card') is null,
    'once the first checkout closed, the next one is recorded');
  select * into v_row from public.billing_attempts where provider = 'asaas' and attempt_key = 'checkout:chk_rec_4';
  perform pg_temp.assert_true(v_row.user_id = v_user and v_row.plan = 'black-2026-member-annual-card' and v_row.amount = 59
    and v_row.provider_status = 'ACTIVE' and v_row.context->>'checkoutUrl' = 'https://www.asaas.com/c/chk_rec_4',
    'a checkout event the webhook wrote first keeps its provider status and gains the plan and the context');

  -- Paid: no other checkout of the offer is recorded.
  insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, checkout_id, plan, status, amount, currency, tier)
  values ('asaas', 'payment:pay_rec_4', v_user, 'pay_rec_4', 'chk_rec_4', 'black-2026-member-annual-card', 'approved', 59, 'BRL', 'member');
  perform pg_temp.assert_true(pg_temp.record_error(v_user, 'chk_rec_5', 'black-2026-member-annual-card') = 'billing-promo-already-used',
    'a paid offer records no other card checkout');

  -- A failed status poll leaves the claim in `error`: its QR may still be paid, so it stays open.
  perform pg_temp.assert_true(pg_temp.claim_error(v_error_user, 'e1', 'black-2026-patron-annual-pix', 179) is null,
    'the first Patrono-year QR opens');
  update public.billing_attempts set status = 'error', error = 'woovi-api-timeout'
  where provider = 'woovi' and attempt_key = 'attempt:' || v_error_user::text || ':e1';
  perform pg_temp.assert_true(pg_temp.claim_error(v_error_user, 'e2', 'black-2026-patron-annual-pix', 179) = 'billing-promo-pending',
    'a claim in error still blocks a second QR of the offer');
  v_open := public.membership_promo_open_charge(v_error_user, 'black-2026-patron-annual', 'attempt:' || v_error_user::text || ':e2');
  perform pg_temp.assert_true(v_open->>'attemptKey' = 'attempt:' || v_error_user::text || ':e1' and v_open->>'status' = 'error',
    'and is reported as the open charge, so the checkout resumes or closes it');
  perform pg_temp.assert_true(pg_temp.retry_error(v_error_user, 'e1') is null,
    'its own QR can still be shown again');
  update public.billing_attempts set status = 'canceled', error = 'promo-expired'
  where provider = 'woovi' and attempt_key = 'attempt:' || v_error_user::text || ':e1';
  perform pg_temp.assert_true(pg_temp.claim_error(v_error_user, 'e2', 'black-2026-patron-annual-pix', 179) is null,
    'once closed at the provider, the next QR opens');

  perform pg_temp.assert_true(
    not has_function_privilege('authenticated', 'public.record_card_offer_checkout(uuid,text,text,text,text,jsonb)', 'execute')
      and not has_function_privilege('anon', 'public.record_card_offer_checkout(uuid,text,text,text,text,jsonb)', 'execute')
      and has_function_privilege('service_role', 'public.record_card_offer_checkout(uuid,text,text,text,text,jsonb)', 'execute'),
    'only the checkout function records a card checkout'
  );
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000017817"}', true);
  perform pg_temp.assert_true(pg_temp.record_error(v_user, 'chk_rec_6', 'black-2026-patron-upgrade-card') = 'service-role-only',
    'a browser session cannot record one even for its own account');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;

-- 13. The lifetime promo rows stay outside the Black Friday rules: the migration's price check, the
-- one-purchase rule and the per-account answer read only the three black-2026 rows. 0178 writes no
-- lifetime row (tests/black-friday-billing.test.ts pins the statements).
do $$
begin
  perform pg_temp.assert_true(
    public.membership_promo_once_key('lifetime-member') is null and public.membership_promo_once_key('lifetime-patron') is null,
    'the lifetime plans are not Black Friday offers'
  );
  update public.membership_promos set amount_brl = amount_brl + 1 where key in ('lifetime-member', 'lifetime-patron');
  perform pg_temp.assert_true(
    not exists (
      select 1 from public.membership_plan_catalog() catalog
      join public.membership_promos promo on promo.key = public.membership_promo_once_key(catalog.plan)
      where promo.amount_brl::numeric <> catalog.amount
    ),
    'a lifetime price changed in the admin dashboard never fails the Black Friday price check'
  );
end;
$$;

-- 14. One reason for one situation on both rails (QA, 11/11). Buying an offer can itself take the
-- account out of the offer rules: the member year leaves more than 45 days of member, the R$15
-- upgrade makes a Patrono. A second purchase is still refused as already used, by Pix, by card and
-- when a card checkout is recorded; an account that never bought the offer keeps the rules' reason.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000017819', 'bf-year-bought@example.invalid'),
  ('00000000-0000-4000-8000-000000017820', 'bf-year-not-bought@example.invalid'),
  ('00000000-0000-4000-8000-000000017821', 'bf-upgrade-bought@example.invalid'),
  ('00000000-0000-4000-8000-000000017822', 'bf-upgrade-not-bought@example.invalid');

insert into public.profiles (id, paid, paid_until, patron_until, asaas_subscription_id, asaas_canceled) values
  -- The member year the webhook granted (370 days), and the same clock bought at full price.
  ('00000000-0000-4000-8000-000000017819', true, now() + interval '370 days', null, null, false),
  ('00000000-0000-4000-8000-000000017820', true, now() + interval '370 days', null, null, false),
  -- A monthly card member after the R$15 upgrade (33 days of Patrono), and a Patrono who never took it.
  ('00000000-0000-4000-8000-000000017821', true, now() + interval '20 days', now() + interval '33 days', 'sub_bf_upgrade_bought', false),
  ('00000000-0000-4000-8000-000000017822', true, now() + interval '20 days', now() + interval '33 days', 'sub_bf_upgrade_held', false)
on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until,
  patron_until = excluded.patron_until, asaas_subscription_id = excluded.asaas_subscription_id,
  asaas_canceled = excluded.asaas_canceled;

-- The payment rows the webhooks write: the member year paid by Pix, the upgrade paid by card.
insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, plan, status, amount, currency, tier) values
  ('woovi', 'payment:charge_bf_year_bought', '00000000-0000-4000-8000-000000017819', 'charge_bf_year_bought',
    'black-2026-member-annual-pix', 'approved', 59, 'BRL', 'member'),
  ('asaas', 'payment:pay_bf_upgrade_bought', '00000000-0000-4000-8000-000000017821', 'pay_bf_upgrade_bought',
    'black-2026-patron-upgrade-card', 'approved', 15, 'BRL', 'patron');

do $$
declare
  v_year uuid := '00000000-0000-4000-8000-000000017819';
  v_year_held uuid := '00000000-0000-4000-8000-000000017820';
  v_upgrade uuid := '00000000-0000-4000-8000-000000017821';
  v_upgrade_held uuid := '00000000-0000-4000-8000-000000017822';
begin
  -- The offer rules alone refuse both clocks, with their own reason.
  perform pg_temp.assert_true(pg_temp.claim_error(v_year_held, 'y1', 'black-2026-member-annual-pix', 59) = 'billing-plan-not-eligible'
      and pg_temp.offer_error(v_year_held, 'black-2026-member-annual-card') = 'billing-plan-not-eligible'
      and pg_temp.record_error(v_year_held, 'chk_year_held', 'black-2026-member-annual-card') = 'billing-plan-not-eligible',
    'an annual member who never bought the offer is refused by the offer rules on both rails');
  perform pg_temp.assert_true(pg_temp.claim_error(v_upgrade_held, 'u1', 'black-2026-patron-upgrade-pix', 15) = 'billing-plan-not-eligible'
      and pg_temp.offer_error(v_upgrade_held, 'black-2026-patron-upgrade-card') = 'billing-plan-not-eligible'
      and pg_temp.record_error(v_upgrade_held, 'chk_upgrade_held', 'black-2026-patron-upgrade-card') = 'billing-plan-not-eligible',
    'a Patrono who never took the upgrade is refused by the offer rules on both rails');

  -- Bought: the purchase is the reason on every rail, whatever else the account now fails.
  perform pg_temp.assert_true(pg_temp.claim_error(v_year, 'y1', 'black-2026-member-annual-pix', 59) = 'billing-promo-already-used',
    'the member year bought (370 days on the clock) is refused as already used by Pix');
  perform pg_temp.assert_true(pg_temp.offer_error(v_year, 'black-2026-member-annual-card') = 'billing-promo-already-used',
    'and by card, with the same reason');
  perform pg_temp.assert_true(pg_temp.record_error(v_year, 'chk_year', 'black-2026-member-annual-card') = 'billing-promo-already-used',
    'and when a card checkout of it is recorded');
  perform pg_temp.assert_true(pg_temp.claim_error(v_upgrade, 'u1', 'black-2026-patron-upgrade-pix', 15) = 'billing-promo-already-used',
    'the R$15 upgrade bought (now a Patrono) is refused as already used by Pix');
  perform pg_temp.assert_true(pg_temp.offer_error(v_upgrade, 'black-2026-patron-upgrade-card') = 'billing-promo-already-used',
    'and by card, with the same reason');
  perform pg_temp.assert_true(pg_temp.record_error(v_upgrade, 'chk_upgrade', 'black-2026-patron-upgrade-card') = 'billing-promo-already-used',
    'and when a card checkout of it is recorded');
  perform pg_temp.assert_true(
    not exists (select 1 from public.billing_attempts where user_id in (v_year, v_year_held, v_upgrade, v_upgrade_held)
      and status = 'started'),
    'no refused checkout leaves a claim or a card checkout behind'
  );
end;
$$;

rollback;
\echo 'All Black Friday billing assertions passed.'
