\set ON_ERROR_STOP on
-- A store subscription blocks the website plans (0184). While an account's App Store or Google Play
-- subscription may still charge, every checkout of a plan for the account itself is refused with
-- 'billing-store-subscription-active': the Pix claim, the card offer and the card checkouts
-- (membership_checkout_ineligibility), the Black Friday and annual Patrono offers included. A gift for
-- another account still sells, and an account whose store subscription no longer charges (canceled,
-- expired, revoked) gets the same answer as before 0184 on every plan.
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

-- The error a Pix claim raises, or null when it claims.
create function pg_temp.claim_error(p_user uuid, p_attempt text, p_plan text, p_amount numeric, p_recipient text default null)
returns text
language plpgsql
as $$
begin
  perform public.claim_woovi_checkout_attempt(
    'attempt:' || p_user::text || ':' || p_attempt, p_user, 'store@example.invalid',
    p_user::text || ':' || p_attempt, p_plan, p_amount, null, p_recipient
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

create function pg_temp.renews(p_user uuid)
returns boolean
language sql
as $$
  select public.membership_store_subscription_renews(profile) from public.profiles profile where profile.id = p_user;
$$;

-- The answer of membership_plan_ineligibility() before 0184 (0178): one purchase per Black Friday
-- offer, the offer rules, then no second Patrono year. An account whose store subscription does not
-- charge must still get exactly this answer, on every plan.
create function pg_temp.answer_0178(p_user uuid, p_plan text)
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

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000018401', 'store-apple@example.invalid'),
  ('00000000-0000-4000-8000-000000018402', 'store-google@example.invalid'),
  ('00000000-0000-4000-8000-000000018403', 'store-google-canceled@example.invalid'),
  ('00000000-0000-4000-8000-000000018404', 'store-expired-web@example.invalid'),
  ('00000000-0000-4000-8000-000000018405', 'store-expired-unknown@example.invalid'),
  ('00000000-0000-4000-8000-000000018406', 'store-apple-patron@example.invalid'),
  ('00000000-0000-4000-8000-000000018407', 'store-apple-and-card@example.invalid'),
  ('00000000-0000-4000-8000-000000018408', 'store-web-pix@example.invalid'),
  ('00000000-0000-4000-8000-000000018409', 'store-free@example.invalid'),
  ('00000000-0000-4000-8000-000000018410', 'store-revoked@example.invalid'),
  ('00000000-0000-4000-8000-000000018411', 'store-gift-recipient@example.invalid'),
  ('00000000-0000-4000-8000-000000018412', 'store-apple-again@example.invalid'),
  ('00000000-0000-4000-8000-000000018413', 'store-apple-again-validated@example.invalid'),
  ('00000000-0000-4000-8000-000000018414', 'store-revoked-web@example.invalid'),
  ('00000000-0000-4000-8000-000000018415', 'store-revoked-by-hand@example.invalid'),
  ('00000000-0000-4000-8000-000000018416', 'store-apple-black-bought@example.invalid'),
  ('00000000-0000-4000-8000-000000018417', 'store-web-card@example.invalid'),
  ('00000000-0000-4000-8000-000000018418', 'store-web-lifetime@example.invalid');

-- The store columns as native-store-webhook and native-store-validate write them. Apple leaves the
-- renewal unknown (null) while the subscription runs and writes false only on a revoke or an expiry;
-- Google reports it on every notification. 18404 left the App Store and pays a PIX on the website now;
-- 18405 is the same without the expiry notification (renewal still unknown). 18412 subscribed in the
-- App Store again after an expiry: the old false stays, the webhook wrote 'active'. 18413 is the same
-- before the webhook, when only the app's validation ran (it writes no status for Apple). 18414 had
-- its App Store purchase refunded and pays a PIX on the website. 18415 lost the membership by hand
-- (paid = false) while the store row still reads active. 18416 pays the App Store and bought the Black
-- Friday member year on the website before. 18417 pays a card subscription on the website and 18418
-- owns a lifetime member clock: neither has a store.
insert into public.profiles (id, paid, paid_until, patron_until, native_store_platform, native_subscription_status,
  native_subscription_renews, native_subscription_expires_at, asaas_subscription_id, asaas_canceled) values
  ('00000000-0000-4000-8000-000000018401', true, now() + interval '20 days', null, 'apple', 'active', null, now() + interval '20 days', null, false),
  ('00000000-0000-4000-8000-000000018402', true, now() + interval '20 days', null, 'google', 'SUBSCRIPTION_STATE_ACTIVE', true, now() + interval '20 days', null, false),
  ('00000000-0000-4000-8000-000000018403', true, now() + interval '20 days', null, 'google', 'SUBSCRIPTION_STATE_CANCELED', false, now() + interval '20 days', null, false),
  ('00000000-0000-4000-8000-000000018404', true, now() + interval '20 days', null, 'apple', 'expired', false, now() - interval '10 days', null, false),
  ('00000000-0000-4000-8000-000000018405', true, now() + interval '20 days', null, 'apple', 'active', null, now() - interval '10 days', null, false),
  ('00000000-0000-4000-8000-000000018406', true, now() + interval '20 days', now() + interval '20 days', 'apple', 'active', null, now() + interval '20 days', null, false),
  ('00000000-0000-4000-8000-000000018407', true, now() + interval '20 days', null, 'apple', 'active', null, now() + interval '20 days', 'sub_store_card', false),
  ('00000000-0000-4000-8000-000000018408', true, now() + interval '20 days', null, null, null, null, null, null, false),
  ('00000000-0000-4000-8000-000000018409', false, null, null, null, null, null, null, null, false),
  ('00000000-0000-4000-8000-000000018410', false, now() + interval '20 days', null, 'apple', 'revoked', false, now() + interval '20 days', null, false),
  ('00000000-0000-4000-8000-000000018411', false, null, null, null, null, null, null, null, false),
  ('00000000-0000-4000-8000-000000018412', true, now() + interval '20 days', null, 'apple', 'active', false, now() + interval '20 days', null, false),
  ('00000000-0000-4000-8000-000000018413', true, now() + interval '20 days', null, 'apple', 'expired', false, now() + interval '20 days', null, false),
  ('00000000-0000-4000-8000-000000018414', true, now() + interval '20 days', null, 'apple', 'revoked', false, now() + interval '20 days', null, false),
  ('00000000-0000-4000-8000-000000018415', false, now() + interval '20 days', null, 'apple', 'active', null, now() + interval '20 days', null, false),
  ('00000000-0000-4000-8000-000000018416', true, now() + interval '20 days', null, 'apple', 'active', null, now() + interval '20 days', null, false),
  ('00000000-0000-4000-8000-000000018417', true, now() + interval '20 days', null, null, null, null, null, 'sub_web_card', false),
  ('00000000-0000-4000-8000-000000018418', true, public.membership_lifetime_until(), null, null, null, null, null, null, false)
on conflict (id) do update set paid = excluded.paid, paid_until = excluded.paid_until, patron_until = excluded.patron_until,
  native_store_platform = excluded.native_store_platform, native_subscription_status = excluded.native_subscription_status,
  native_subscription_renews = excluded.native_subscription_renews,
  native_subscription_expires_at = excluded.native_subscription_expires_at,
  asaas_subscription_id = excluded.asaas_subscription_id, asaas_canceled = excluded.asaas_canceled;

update public.profiles set multiplayer_slug = 'store-gift-recipient' where id = '00000000-0000-4000-8000-000000018411';

-- The Black Friday member year 18416 paid by card on the website, as the Asaas webhook writes it.
insert into public.billing_attempts (provider, attempt_key, user_id, payment_id, plan, status, amount, currency, tier)
values ('asaas', 'payment:pay_store_black_bought', '00000000-0000-4000-8000-000000018416', 'pay_store_black_bought',
  'black-2026-member-annual-card', 'approved', 59, 'BRL', 'member');

-- 1. Which store subscriptions may still charge.
do $$
begin
  perform pg_temp.assert_true(pg_temp.renews('00000000-0000-4000-8000-000000018401'),
    'an App Store subscription with an unknown renewal may still charge');
  perform pg_temp.assert_true(pg_temp.renews('00000000-0000-4000-8000-000000018402'),
    'a Google Play subscription that reports its renewal may still charge');
  perform pg_temp.assert_true(pg_temp.renews('00000000-0000-4000-8000-000000018406')
      and pg_temp.renews('00000000-0000-4000-8000-000000018407'),
    'an App Store Patrono, and an App Store member who also pays by card, may still be charged by the store');
  perform pg_temp.assert_true(pg_temp.renews('00000000-0000-4000-8000-000000018412')
      and pg_temp.renews('00000000-0000-4000-8000-000000018413'),
    'an App Store subscription taken again after an expiry counts, though the old expiry left the renewal false');
  perform pg_temp.assert_true(not pg_temp.renews('00000000-0000-4000-8000-000000018403'),
    'a canceled Google Play subscription charges nothing more');
  perform pg_temp.assert_true(not pg_temp.renews('00000000-0000-4000-8000-000000018404')
      and not pg_temp.renews('00000000-0000-4000-8000-000000018405'),
    'an expired store subscription charges nothing, even with the platform still set and the renewal unknown');
  perform pg_temp.assert_true(not pg_temp.renews('00000000-0000-4000-8000-000000018410')
      and not pg_temp.renews('00000000-0000-4000-8000-000000018414'),
    'a revoked App Store subscription charges nothing, also for a member who pays on the website');
  perform pg_temp.assert_true(not pg_temp.renews('00000000-0000-4000-8000-000000018408')
      and not pg_temp.renews('00000000-0000-4000-8000-000000018409')
      and not pg_temp.renews('00000000-0000-4000-8000-000000018417')
      and not pg_temp.renews('00000000-0000-4000-8000-000000018418'),
    'a website member and a free account have no store subscription');
  perform pg_temp.assert_true(not pg_temp.renews('00000000-0000-4000-8000-000000018415'),
    'an account that is no member counts no store subscription, whatever the store row says');
  perform pg_temp.assert_true(
    (select public.membership_subscription_rail(profile) = 'native' from public.profiles profile
     where profile.id = '00000000-0000-4000-8000-000000018404'),
    'the rail still reads native for the account that left the store, which is why the rule reads the store expiry'
  );
end;
$$;

-- 2. The Pix claim refuses every plan for the account itself while the store subscription may charge,
-- whatever else the plan asks: the Patrono upgrade of a website subscription, the lifetime member
-- price, the lifetime promo, the annual Patrono plan and the Black Friday offers included.
do $$
declare
  v_apple uuid := '00000000-0000-4000-8000-000000018401';
  v_google uuid := '00000000-0000-4000-8000-000000018402';
  v_patron uuid := '00000000-0000-4000-8000-000000018406';
  v_card uuid := '00000000-0000-4000-8000-000000018407';
  v_again uuid := '00000000-0000-4000-8000-000000018412';
  v_plan text;
  v_amount numeric;
  v_count integer := 0;
begin
  for v_plan, v_amount in
    select catalog.plan, catalog.amount from public.membership_plan_catalog() catalog
    where catalog.method = 'pix' and not catalog.gift
  loop
    perform pg_temp.assert_true(
      pg_temp.claim_error(v_apple, 'p-' || v_plan, v_plan, v_amount) = 'billing-store-subscription-active',
      format('an App Store member gets no %s on the website', v_plan)
    );
    perform pg_temp.assert_true(
      pg_temp.claim_error(v_google, 'p-' || v_plan, v_plan, v_amount) = 'billing-store-subscription-active',
      format('a Google Play member gets no %s on the website', v_plan)
    );
    v_count := v_count + 1;
  end loop;
  perform pg_temp.assert_true(v_count = 14, format('every Pix plan for the account itself was claimed (%s)', v_count));
  perform pg_temp.assert_true(pg_temp.claim_error(v_again, 'upgrade', 'patron-pix', 36) = 'billing-store-subscription-active',
    'nor does a member who subscribed in the App Store again');
  perform pg_temp.assert_true(pg_temp.claim_error(v_patron, 'renew', 'patron-pix', 36) = 'billing-store-subscription-active',
    'an App Store Patrono renews Patrono in the store, not by Pix');
  perform pg_temp.assert_true(pg_temp.claim_error(v_patron, 'black', 'black-2026-patron-annual-pix', 179) = 'billing-store-subscription-active',
    'nor does it buy the Black Friday Patrono year');
  -- The upgrade rail plan exists for a member who pays a website subscription. This account pays one
  -- (a card) and the App Store at once: the store still charges next to the upgrade.
  perform pg_temp.assert_true(pg_temp.claim_error(v_card, 'upgrade', 'patron-upgrade-pix', 30) = 'billing-store-subscription-active',
    'an App Store member who also pays by card gets no Patrono upgrade by Pix');

  perform pg_temp.assert_true(pg_temp.claim_error(v_apple, 'gift', 'gift-patron-pix', 36, 'store-gift-recipient') is null,
    'an App Store member still gives Patrono to another account');
  perform pg_temp.assert_true(exists (select 1 from public.billing_attempts where user_id = v_apple and plan = 'gift-patron-pix'
      and beneficiary_user_id = '00000000-0000-4000-8000-000000018411' and status = 'started'),
    'the gift claim names its recipient');
  perform pg_temp.assert_true(
    not exists (select 1 from public.billing_attempts where user_id in (v_apple, v_google, v_patron, v_card, v_again)
      and beneficiary_user_id is null),
    'no refused plan leaves a claim behind'
  );
end;
$$;

-- 3. The card checkouts and the card offers ask the same question, and get the same answer.
do $$
declare
  v_store uuid[] := array[
    '00000000-0000-4000-8000-000000018401', '00000000-0000-4000-8000-000000018402',
    '00000000-0000-4000-8000-000000018406', '00000000-0000-4000-8000-000000018407',
    '00000000-0000-4000-8000-000000018412', '00000000-0000-4000-8000-000000018413'
  ]::uuid[];
  v_user uuid;
  v_plan text;
  v_count integer := 0;
begin
  foreach v_user in array v_store loop
    for v_plan in select catalog.plan from public.membership_plan_catalog() catalog where not catalog.gift loop
      perform pg_temp.assert_true(
        public.membership_checkout_ineligibility(v_user, v_plan) = 'billing-store-subscription-active',
        format('the checkout refuses %s to store member %s', v_plan, v_user)
      );
      v_count := v_count + 1;
    end loop;
    perform pg_temp.assert_true(
      public.membership_checkout_ineligibility(v_user, 'gift-pix') is null
        and public.membership_checkout_ineligibility(v_user, 'gift-patron-pix') is null,
      format('a gift is never refused for the payer''s own store subscription (%s)', v_user)
    );
  end loop;
  perform pg_temp.assert_true(v_count = 6 * 22, format('every plan for the account itself was asked (%s)', v_count));

  -- The card offers (Black Friday, the annual Patrono plan) say it too, before their offer rules,
  -- which refuse a store account by its rail.
  foreach v_user in array v_store loop
    for v_plan in select catalog.plan from public.membership_plan_catalog() catalog
      where catalog.method = 'card' and public.membership_plan_offer(catalog.plan) is not null
    loop
      perform pg_temp.assert_true(pg_temp.offer_error(v_user, v_plan) = 'billing-store-subscription-active',
        format('the card offer %s says where store member %s changes its plan', v_plan, v_user));
    end loop;
  end loop;
end;
$$;

-- 4. An offer the account already bought is still refused as bought, on both rails, before the store:
-- woovi-checkout asks the purchase before the claim, so any other order would make the card and the
-- Pix give different reasons. The other offers say where the plan changes.
do $$
declare
  v_bought uuid := '00000000-0000-4000-8000-000000018416';
begin
  perform pg_temp.assert_true(
    pg_temp.claim_error(v_bought, 'again', 'black-2026-member-annual-pix', 59) = 'billing-promo-already-used'
      and pg_temp.offer_error(v_bought, 'black-2026-member-annual-card') = 'billing-promo-already-used'
      and public.membership_checkout_ineligibility(v_bought, 'black-2026-member-annual-card') = 'billing-promo-already-used',
    'a store member who bought the Black Friday member year before reads that it was bought'
  );
  perform pg_temp.assert_true(
    pg_temp.claim_error(v_bought, 'year', 'black-2026-patron-annual-pix', 179) = 'billing-store-subscription-active'
      and pg_temp.offer_error(v_bought, 'black-2026-patron-upgrade-card') = 'billing-store-subscription-active',
    'and where its plan changes for the other offers'
  );
end;
$$;

-- 5. Accounts whose store subscription does not charge get the answer they got before 0184, on every
-- plan, and buy on the website as before.
do $$
declare
  v_canceled uuid := '00000000-0000-4000-8000-000000018403';
  v_left uuid := '00000000-0000-4000-8000-000000018404';
  v_unknown uuid := '00000000-0000-4000-8000-000000018405';
  v_web uuid := '00000000-0000-4000-8000-000000018408';
  v_free uuid := '00000000-0000-4000-8000-000000018409';
  v_revoked uuid := '00000000-0000-4000-8000-000000018410';
  v_refunded uuid := '00000000-0000-4000-8000-000000018414';
  v_by_hand uuid := '00000000-0000-4000-8000-000000018415';
  v_web_card uuid := '00000000-0000-4000-8000-000000018417';
  v_lifetime uuid := '00000000-0000-4000-8000-000000018418';
  v_others uuid[];
  v_user uuid;
  v_pairs integer;
  v_refused integer;
  v_changed text;
begin
  v_others := array[v_canceled, v_left, v_unknown, v_web, v_free, v_revoked, v_refunded, v_by_hand, v_web_card, v_lifetime];
  select count(*), count(*) filter (where pg_temp.answer_0178(account.id, catalog.plan) is not null),
    string_agg(format('%s %s: %s', account.id, catalog.plan,
      coalesce(public.membership_checkout_ineligibility(account.id, catalog.plan), 'null')), '; ')
      filter (where public.membership_checkout_ineligibility(account.id, catalog.plan)
        is distinct from pg_temp.answer_0178(account.id, catalog.plan))
    into v_pairs, v_refused, v_changed
  from unnest(v_others) as account(id)
  cross join public.membership_plan_catalog() catalog;
  perform pg_temp.assert_true(v_changed is null, format('no answer changed for an account without a charging store (%s)', v_changed));
  perform pg_temp.assert_true(v_pairs = 10 * 24 and v_refused > 0,
    format('every plan of every such account was compared, refusals included (%s pairs, %s refused)', v_pairs, v_refused));

  -- The rail still reads native for an account whose store no longer charges: the offers refuse it as
  -- before, with their own reason.
  foreach v_user in array array[v_canceled, v_left, v_refunded] loop
    perform pg_temp.assert_true(
      pg_temp.claim_error(v_user, 'black', 'black-2026-member-annual-pix', 59) = 'billing-plan-not-eligible'
        and pg_temp.offer_error(v_user, 'black-2026-patron-annual-card') = 'billing-plan-not-eligible'
        and pg_temp.offer_error(v_user, 'patron-card-annual') = 'billing-plan-not-eligible',
      format('the offers keep their own answer for %s', v_user)
    );
  end loop;

  -- The Pix plan rules keep their answer: the Patrono upgrade is for a member who pays a website
  -- subscription, the reduced Patrono price for a lifetime member.
  foreach v_user in array array[v_canceled, v_left, v_web, v_free, v_refunded] loop
    perform pg_temp.assert_true(
      pg_temp.claim_error(v_user, 'rail', 'patron-upgrade-pix', 30) = 'billing-plan-not-eligible'
        and pg_temp.claim_error(v_user, 'lifetime', 'patron-pix-lifetime-member', 24) = 'billing-plan-not-eligible',
      format('the upgrade and lifetime prices keep their own answer for %s', v_user)
    );
  end loop;
  perform pg_temp.assert_true(pg_temp.claim_error(v_web_card, 'rail', 'patron-upgrade-pix', 30) is null,
    'a member who pays a card subscription on the website still upgrades by Pix');
  perform pg_temp.assert_true(pg_temp.claim_error(v_lifetime, 'lifetime', 'patron-pix-lifetime-member', 24) is null,
    'a lifetime member still buys the reduced Patrono price');

  foreach v_user in array array[v_canceled, v_left, v_unknown, v_web, v_refunded] loop
    perform pg_temp.assert_true(pg_temp.claim_error(v_user, 'upgrade', 'patron-pix', 36) is null,
      format('member %s upgrades to Patrono by Pix', v_user));
    perform pg_temp.assert_true(public.membership_checkout_ineligibility(v_user, 'patron-card') is null,
      format('member %s upgrades to Patrono by card', v_user));
  end loop;
  perform pg_temp.assert_true(
    pg_temp.claim_error(v_free, 'member', 'pix', 12) is null
      and public.membership_checkout_ineligibility(v_free, 'card') is null
      and pg_temp.claim_error(v_revoked, 'member', 'pix', 12) is null
      and public.membership_checkout_ineligibility(v_revoked, 'card') is null
      and pg_temp.claim_error(v_by_hand, 'member', 'pix', 12) is null
      and public.membership_checkout_ineligibility(v_by_hand, 'card') is null,
    'a free account, a revoked store account and an account revoked by hand become members on the website'
  );
end;
$$;

-- 6. Only the server asks.
do $$
begin
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.membership_checkout_ineligibility(uuid,text)', 'execute')
      and not has_function_privilege('authenticated', 'public.membership_checkout_ineligibility(uuid,text)', 'execute')
      and not has_function_privilege('authenticated', 'public.membership_store_subscription_renews(profiles)', 'execute')
      and has_function_privilege('service_role', 'public.membership_checkout_ineligibility(uuid,text)', 'execute'),
    'the checkout question stays on the server'
  );
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000018401"}', true);
  begin
    perform public.membership_checkout_ineligibility('00000000-0000-4000-8000-000000018409', 'card');
    raise exception 'db:verify assertion failed: %', 'an account asked about another account' using errcode = 'P0001';
  exception when insufficient_privilege then
    null;
  end;
  perform pg_temp.assert_true(
    (select bool_and(eligible = false) from public.membership_promo_status() where key like 'black-2026-%'),
    'the site still shows a store member no Black Friday offer'
  );
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;

rollback;
\echo 'All store subscription assertions passed.'
