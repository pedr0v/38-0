-- The website sells no plan of its own to an account whose App Store or Google Play subscription
-- may still charge. The store keeps charging next to any website plan, and the server cannot pause a
-- store subscription the way it pauses its own rails (membership_active_rails, 0178): the player
-- would pay twice, and a refund gets muddled. A gift for another account still sells.
--
-- Until now only the Black Friday offers and the annual Patrono plan refused a store account
-- (membership_offer_ineligibility, by rail). The Patrono upgrade (Pix and card), the lifetime promo
-- and the member plans went through, and the site offered the upgrade to these accounts.
--
-- 1. membership_store_subscription_renews(p): the store subscription may still charge. The site
--    mirrors it (src/storeSubscription.ts) to hide those offers.
-- 2. membership_plan_ineligibility() (0178) refuses every plan for the account itself meanwhile,
--    with 'billing-store-subscription-active', before the Black Friday and annual Patrono offer rules.
--    The Pix claim (claim_woovi_checkout_attempt) and the card offer (membership_card_offer,
--    record_card_offer_checkout) already call it.
-- 3. membership_checkout_ineligibility(user, plan): the same answer for the card checkouts that sell
--    plans with no offer row (asaas-checkout, create-checkout).
-- 4. The Pix claim asks it before the plan's own rules (the Patrono upgrade, the lifetime member
--    price), so a store account reads the same answer on every Pix plan.

begin;

-- ---------------------------------------------------------------------------
-- 1. A member whose store entitlement has not expired and whose store has not said the renewal is
-- off. Google reports the renewal on every notification (native_subscription_renews, false once the
-- player cancels). Apple does not: native-store-webhook writes false only on a revoke or an expiry
-- and never sets it back, so a player who subscribes again keeps the false of the old expiry. An
-- Apple subscription therefore counts while it runs and was not revoked: an unknown renewal may
-- still charge. A store entitlement that already expired charges nothing, even when
-- native_store_platform stays set on an account that now pays on the website.

create function public.membership_store_subscription_renews(p profiles)
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(
    public.is_member(p)
      and p.native_subscription_expires_at > now()
      and case p.native_store_platform
        when 'apple' then p.native_subscription_status is distinct from 'revoked'
        when 'google' then p.native_subscription_renews is distinct from false
        else false
      end,
    false
  );
$$;

revoke execute on function public.membership_store_subscription_renews(profiles) from public, anon, authenticated;
grant execute on function public.membership_store_subscription_renews(profiles) to service_role;

-- ---------------------------------------------------------------------------
-- 2. 0178's rules, with the store subscription right after the purchase. A store account reads where
-- its plan changes on every plan, the Black Friday and annual Patrono offers included, whose offer
-- rules would refuse it by its rail (membership_subscription_rail reads native) without saying why. An
-- offer bought before still answers first, so the card and the Pix give the same reason for it
-- (woovi-checkout asks the purchase before the claim). For an account whose store subscription does
-- not charge, the store check is false and every answer stays the one of 0178. A plan missing from the
-- catalog is not refused here: the claim and the checkouts refuse it themselves.

create or replace function public.membership_plan_ineligibility(p profiles, p_user_id uuid, p_plan text)
returns text
language plpgsql
stable
set search_path = public
as $$
declare
  v_key text := public.membership_promo_once_key(p_plan);
  v_error text;
begin
  if v_key is not null and public.membership_promo_purchased(p_user_id, v_key) then
    return 'billing-promo-already-used';
  end if;
  -- A plan for the account itself while its App Store or Google Play subscription may still charge:
  -- the store keeps charging next to it. A gift goes to another account and still sells.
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

revoke execute on function public.membership_plan_ineligibility(profiles, uuid, text) from public, anon, authenticated;
grant execute on function public.membership_plan_ineligibility(profiles, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. asaas-checkout (card, and the legacy Pix) and create-checkout (Stripe) sell plans that have no
-- offer row, so nothing in SQL saw those checkouts. They ask this before they open a provider
-- checkout and refuse with its answer. The account is the caller's own: the functions pass the id
-- of the signed-in user.

create function public.membership_checkout_ineligibility(p_user_id uuid, p_plan text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or nullif(btrim(coalesce(p_plan, '')), '') is null then
    raise exception 'invalid checkout eligibility check' using errcode = '22000';
  end if;
  select * into v_profile from public.profiles where id = p_user_id;
  return public.membership_plan_ineligibility(v_profile, p_user_id, p_plan);
end;
$$;

revoke execute on function public.membership_checkout_ineligibility(uuid, text) from public, anon, authenticated;
grant execute on function public.membership_checkout_ineligibility(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. The Pix claim (0178) asks who may buy the plan before the plan's own rules: the Patrono upgrade
-- of a website subscription (patron-upgrade-pix) and the reduced Patrono prices of a lifetime member.
-- Those rules answered first with 'billing-plan-not-eligible', so a store account never read where its
-- plan changes. Nothing else moves. Those plans have no offer and no promo row, so for an account whose
-- store subscription does not charge membership_plan_ineligibility() answers null for them, and the
-- plan's rule gives the same answer as before. The rest of the body is 0178's.

create or replace function public.claim_woovi_checkout_attempt(
  p_attempt_key text,
  p_user_id uuid,
  p_email text,
  p_correlation_id text,
  p_plan text,
  p_amount numeric,
  p_expected_updated_at timestamptz default null,
  p_recipient text default null,
  p_gift_message text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan record;
  v_existing public.billing_attempts%rowtype;
  v_profile public.profiles%rowtype;
  v_reference text;
  v_recipient_key text;
  v_beneficiary uuid;
  v_recipient_name text;
  v_message text;
  v_claimed boolean;
  v_credit record;
  v_charged numeric;
  v_upgrade_from text;
  v_offer_error text;
  v_promo_error text;
  v_rails jsonb;
  v_once_key text;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null
    or nullif(btrim(p_attempt_key), '') is null
    or nullif(btrim(p_correlation_id), '') is null then
    raise exception 'invalid woovi checkout attempt' using errcode = '22000';
  end if;

  -- The correlation identifies a provider charge. Retrying must not reprice it as paid time
  -- passes, or rewrite its gift recipient. The original claim remains authoritative even
  -- when the promotion has since closed or the account has changed membership.
  if p_expected_updated_at is not null then
    select * into v_existing from public.billing_attempts
    where provider = 'woovi' and attempt_key = p_attempt_key
      and user_id = p_user_id and checkout_id = p_correlation_id and plan = p_plan
      and updated_at = p_expected_updated_at
    for update;
    if not found then
      return jsonb_build_object('claimed', false);
    end if;
    -- A Black Friday attempt that was closed (replaced by a checkout on the other rail, or expired)
    -- never shows its QR again; the checkout starts a fresh attempt instead. An open one (`error` is a
    -- failed status poll, its QR may still be payable) or a paid one may, but an open one never once
    -- another purchase of the offer was paid.
    v_once_key := public.membership_promo_once_key(v_existing.plan);
    if v_once_key is not null then
      if v_existing.status not in ('started', 'error', 'approved') then
        raise exception 'billing-promo-attempt-closed' using errcode = '22023';
      end if;
      if v_existing.status <> 'approved' and public.membership_promo_purchased(p_user_id, v_once_key) then
        raise exception 'billing-promo-already-used' using errcode = '22023';
      end if;
    end if;
    -- A provider charge has one recipient. Old clients may reuse a plan-only attempt id.
    -- Reject that mismatch before returning a QR or touching the original claim.
    if v_existing.beneficiary_user_id is not null then
      v_reference := lower(nullif(btrim(coalesce(p_recipient, '')), ''));
      select id into v_beneficiary from public.profiles
      where user_key = v_reference or multiplayer_slug = v_reference;
      if v_beneficiary is distinct from v_existing.beneficiary_user_id then
        raise exception 'billing-gift-recipient-mismatch' using errcode = '22023';
      end if;
    end if;
    if v_existing.amount is null or v_existing.amount <= 0 then
      raise exception 'woovi-upgrade-amount-missing' using errcode = '22023';
    end if;
    -- A promotional charge the provider never created cannot be created once the window closed.
    -- A charge it did create (inside the window) can still be shown again and paid.
    if public.membership_plan_promo_key(v_existing.plan) is not null
      and v_existing.payment_id is null and v_existing.subscription_id is null then
      v_promo_error := public.membership_promo_gate(v_existing.plan, v_existing.amount);
      if v_promo_error in ('billing-promo-closed', 'billing-promo-sold-out') then
        raise exception '%', v_promo_error using errcode = '22023';
      end if;
    end if;
    update public.billing_attempts set provider_status = 'CREATING', updated_at = clock_timestamp()
    where provider = 'woovi' and attempt_key = p_attempt_key;
    if v_existing.beneficiary_user_id is not null then
      select coalesce(nullif(btrim(display_name), ''), left(coalesce(user_key, ''), 8))
        into v_recipient_name from public.profiles where id = v_existing.beneficiary_user_id;
    end if;
    return jsonb_build_object(
      'claimed', true, 'tier', v_existing.tier, 'lifetime', v_existing.lifetime,
      'gift', v_existing.beneficiary_user_id is not null, 'recipientName', v_recipient_name,
      'amount', v_existing.amount, 'creditBrl', v_existing.credit_brl,
      'creditDays', v_existing.credit_days, 'upgradeFrom', v_existing.upgrade_from
    );
  end if;

  select * into v_plan from public.membership_plan_catalog() where plan = p_plan and method = 'pix';
  if not found then
    raise exception 'billing-plan-unknown' using errcode = '22023';
  end if;
  select * into v_profile from public.profiles where id = p_user_id;

  -- The server prices every upgrade itself. The client's amount is never trusted for these plans.
  v_upgrade_from := public.membership_upgrade_from(v_profile);
  select * into v_credit from public.membership_upgrade_credit(v_profile, v_plan.plan);
  v_charged := v_credit.charged_brl;
  if not (v_plan.plan = any (public.membership_upgrade_plans())) then
    if p_amount is distinct from v_plan.amount then
      raise exception 'billing-plan-amount-mismatch' using errcode = '22023';
    end if;
    v_charged := v_plan.amount;
  end if;

  -- Who may buy the plan: a Black Friday offer bought before, an App Store or Google Play subscription
  -- that may still charge (0184), then the Black Friday and annual Patrono offer rules (0178). Claims of
  -- the same account and Black Friday offer queue on one lock, so two claims at once still see each other.
  v_once_key := public.membership_promo_once_key(v_plan.plan);
  if v_once_key is not null then
    perform pg_advisory_xact_lock(hashtextextended('membership-promo:' || p_user_id::text || ':' || v_once_key, 0));
  end if;
  v_offer_error := public.membership_plan_ineligibility(v_profile, p_user_id, v_plan.plan);
  if v_offer_error is not null then
    raise exception '%', v_offer_error using errcode = '22023';
  end if;

  -- The plan's own rules answer after that (0184), so a store account reads where its plan changes.
  -- The upgrade rail plan exists only for a member who is still paying every month.
  if v_plan.eligibility = 'recurring-member' and coalesce(v_upgrade_from, '') not in ('card', 'pix-recurring') then
    raise exception 'billing-plan-not-eligible' using errcode = '22023';
  end if;

  -- The discounted patron prices exist only for an account that already owns a lifetime member clock.
  if v_plan.eligibility = 'lifetime-member'
    and coalesce(v_profile.paid_until, timestamptz '-infinity') <> public.membership_lifetime_until() then
    raise exception 'billing-plan-not-eligible' using errcode = '22023';
  end if;

  if v_plan.eligibility = 'promo' then
    v_promo_error := public.membership_promo_gate(v_plan.plan, v_plan.amount);
    if v_promo_error is not null then
      raise exception '%', v_promo_error using errcode = '22023';
    end if;
  end if;

  -- One open promotional charge per account and offer. woovi-checkout resumes or closes the open
  -- one first; this only catches a race between two checkouts.
  if v_once_key is not null
    and public.membership_promo_open_charge(p_user_id, v_once_key, p_attempt_key) is not null then
    raise exception 'billing-promo-pending' using errcode = '22023';
  end if;

  v_message := nullif(btrim(coalesce(p_gift_message, '')), '');
  v_reference := lower(nullif(btrim(coalesce(p_recipient, '')), ''));
  if v_plan.gift then
    if v_reference is null then
      raise exception 'billing-gift-recipient-required' using errcode = '22023';
    end if;
    if v_message is not null and char_length(v_message) > 140 then
      raise exception 'billing-gift-message-too-long' using errcode = '22023';
    end if;
    -- A recipient is addressed by a public identifier only. The UUID never leaves this function.
    if v_reference ~ '^[0-9a-f]{64}$' then
      select id, display_name, user_key into v_beneficiary, v_recipient_name, v_recipient_key
      from public.profiles where user_key = v_reference;
    else
      select id, display_name, user_key into v_beneficiary, v_recipient_name, v_recipient_key
      from public.profiles where multiplayer_slug = v_reference;
    end if;
    if v_beneficiary is null then
      raise exception 'billing-gift-recipient-not-found' using errcode = '22023';
    end if;
    if v_beneficiary = p_user_id then
      raise exception 'billing-gift-self' using errcode = '22023';
    end if;
    v_recipient_name := coalesce(nullif(btrim(v_recipient_name), ''), left(coalesce(v_recipient_key, ''), 8));
  else
    if v_reference is not null then
      raise exception 'billing-gift-not-supported' using errcode = '22023';
    end if;
    v_message := null;
  end if;

  -- The rails this payment will pause, read now so the webhook pauses exactly these.
  if public.membership_plan_replaces_rails(v_plan.plan) then
    v_rails := public.membership_active_rails(v_profile);
  end if;

  insert into public.billing_attempts (
    provider, attempt_key, user_id, email, checkout_id, plan, status,
    provider_status, amount, currency, tier, lifetime, beneficiary_user_id, gift_message,
    credit_brl, credit_days, upgrade_from, context, updated_at
  ) values (
    'woovi', p_attempt_key, p_user_id, p_email, p_correlation_id, v_plan.plan, 'started',
    'CREATING', v_charged, 'BRL', v_plan.tier, v_plan.lifetime, v_beneficiary, v_message,
    v_credit.credit_brl, v_credit.credit_days,
    case when v_credit.credit_days > 0 then v_upgrade_from else null end,
    case when v_rails is not null and v_rails <> '{}'::jsonb then jsonb_build_object('replaces', v_rails) end,
    now()
  ) on conflict do nothing;
  v_claimed := found;

  return jsonb_build_object(
    'claimed', v_claimed,
    'tier', v_plan.tier,
    'lifetime', v_plan.lifetime,
    'gift', v_plan.gift,
    'recipientName', v_recipient_name,
    'amount', v_charged,
    'creditBrl', v_credit.credit_brl,
    'creditDays', v_credit.credit_days,
    'upgradeFrom', case when v_credit.credit_days > 0 then v_upgrade_from else null end
  );
end;
$$;

revoke execute on function public.claim_woovi_checkout_attempt(
  text, uuid, text, text, text, numeric, timestamptz, text, text
) from public, anon, authenticated;
grant execute on function public.claim_woovi_checkout_attempt(
  text, uuid, text, text, text, numeric, timestamptz, text, text
) to service_role;

commit;
