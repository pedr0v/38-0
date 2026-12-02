-- Black Friday 2026 (Pedro, 11/11): Membro anual R$59 no 1º ano, Patrono anual R$179 no 1º ano
-- (a new annual Patrono plan, renewing at R$360 = 12 x R$30) and the Membro -> Patrono upgrade with
-- the first month at R$15. Web only, Pix and card, Brazil only.
--
-- The window lives in membership_promos, like the lifetime promo (0115/0127). To extend the
-- campaign, update ends_at; to end it now (kill switch), close the window:
--   update public.membership_promos set ends_at = now() where key like 'black-2026-%';
-- The UI, the notice and every checkout read that row on the server. The client only names a plan:
-- the claim (Pix, Woovi) and the card offer (card, Asaas) price it, gate it and date it.
--
-- Prices stay in membership_plan_catalog(), the one SQL catalog every charge reads. A promo row
-- carries the same amount for display, and a checkout refuses to sell while the two disagree.

begin;

-- ---------------------------------------------------------------------------
-- 1. The catalog gains the annual Patrono plan and the six Black Friday plans.
-- `tests/membership-tiers.test.ts` asserts these rows equal `_shared/brPlans.ts`.

create or replace function public.membership_plan_catalog()
returns table (
  plan text,
  method text,
  tier text,
  amount numeric,
  access_days integer,
  gift boolean,
  lifetime boolean,
  recurring boolean,
  eligibility text
)
language sql
immutable
as $$
  select *
  from (values
    ('card',                                 'card', 'member',  10::numeric,    33, false, false, true,  'any'),
    ('pix',                                  'pix',  'member',  12::numeric,    33, false, false, false, 'any'),
    ('pix-recurring',                        'pix',  'member',  10::numeric,    33, false, false, true,  'any'),
    ('card-annual',                          'card', 'member',  90::numeric,   370, false, false, true,  'any'),
    ('pix-annual',                           'pix',  'member',  90::numeric,   370, false, false, false, 'any'),
    ('patron-card',                          'card', 'patron',  30::numeric,    33, false, false, true,  'any'),
    ('patron-card-lifetime-member',          'card', 'patron',  20::numeric,    33, false, false, true,  'lifetime-member'),
    ('patron-card-annual',                   'card', 'patron', 360::numeric,   370, false, false, true,  'patron-annual'),
    ('patron-pix',                           'pix',  'patron',  36::numeric,    33, false, false, false, 'any'),
    ('patron-pix-recurring',                 'pix',  'patron',  30::numeric,    33, false, false, true,  'any'),
    ('patron-pix-lifetime-member',           'pix',  'patron',  24::numeric,    33, false, false, false, 'lifetime-member'),
    ('patron-pix-recurring-lifetime-member', 'pix',  'patron',  20::numeric,    33, false, false, true,  'lifetime-member'),
    ('patron-pix-annual',                    'pix',  'patron', 360::numeric,   370, false, false, false, 'patron-annual'),
    ('patron-upgrade-pix',                   'pix',  'patron',  30::numeric,    33, false, false, false, 'recurring-member'),
    ('gift-pix',                             'pix',  'member',  12::numeric,    33, true,  false, false, 'any'),
    ('gift-patron-pix',                      'pix',  'patron',  36::numeric,    33, true,  false, false, 'any'),
    ('lifetime-member',                      'pix',  'member',  90::numeric, 20000, false, true,  false, 'promo'),
    ('lifetime-patron',                      'pix',  'patron', 270::numeric, 20000, false, true,  false, 'promo'),
    ('black-2026-member-annual-card',        'card', 'member',  59::numeric,   370, false, false, true,  'promo'),
    ('black-2026-member-annual-pix',         'pix',  'member',  59::numeric,   370, false, false, false, 'promo'),
    ('black-2026-patron-annual-card',        'card', 'patron', 179::numeric,   370, false, false, true,  'promo'),
    ('black-2026-patron-annual-pix',         'pix',  'patron', 179::numeric,   370, false, false, false, 'promo'),
    ('black-2026-patron-upgrade-card',       'card', 'patron',  15::numeric,    33, false, false, true,  'promo'),
    ('black-2026-patron-upgrade-pix',        'pix',  'patron',  15::numeric,    33, false, false, false, 'promo')
  ) as catalog(plan, method, tier, amount, access_days, gift, lifetime, recurring, eligibility);
$$;

-- ---------------------------------------------------------------------------
-- 2. Which promo row dates a plan, which offer rules gate it, and whether it replaces the rails
-- the account already pays on. TypeScript mirrors these in `_shared/brPlans.ts`.

create or replace function public.membership_plan_promo_key(p_plan text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_plan in ('lifetime-member', 'lifetime-patron') then p_plan
    when p_plan in ('black-2026-member-annual-card', 'black-2026-member-annual-pix') then 'black-2026-member-annual'
    when p_plan in ('black-2026-patron-annual-card', 'black-2026-patron-annual-pix') then 'black-2026-patron-annual'
    when p_plan in ('black-2026-patron-upgrade-card', 'black-2026-patron-upgrade-pix') then 'black-2026-patron-upgrade'
  end;
$$;

revoke all on function public.membership_plan_promo_key(text) from public, anon, authenticated;
grant execute on function public.membership_plan_promo_key(text) to service_role;

create or replace function public.membership_plan_offer(p_plan text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_plan in ('black-2026-member-annual-card', 'black-2026-member-annual-pix') then 'member-annual'
    when p_plan in ('black-2026-patron-annual-card', 'black-2026-patron-annual-pix',
                    'patron-card-annual', 'patron-pix-annual') then 'patron-annual'
    when p_plan in ('black-2026-patron-upgrade-card', 'black-2026-patron-upgrade-pix') then 'patron-upgrade'
  end;
$$;

revoke all on function public.membership_plan_offer(text) from public, anon, authenticated;
grant execute on function public.membership_plan_offer(text) to service_role;

-- A plan that covers the member clock and renews on its own (or lasts a year) replaces the monthly
-- rail the account pays on today, so the player never pays twice. The R$15 Pix upgrade is a single
-- Patrono month on top of the member rail, which keeps running.
create or replace function public.membership_plan_replaces_rails(p_plan text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_plan in (
    'black-2026-member-annual-card', 'black-2026-member-annual-pix',
    'black-2026-patron-annual-card', 'black-2026-patron-annual-pix',
    'black-2026-patron-upgrade-card',
    'patron-card-annual', 'patron-pix-annual'
  ), false);
$$;

revoke all on function public.membership_plan_replaces_rails(text) from public, anon, authenticated;
grant execute on function public.membership_plan_replaces_rails(text) to service_role;

-- The recurring web rails the account pays on now. The webhook pauses exactly these once a
-- replacing plan is paid, and never the subscription that plan itself created.
create or replace function public.membership_active_rails(p profiles)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'asaas', case when p.asaas_subscription_id is not null and p.asaas_canceled is not true
      then p.asaas_subscription_id end,
    'woovi', case when p.woovi_subscription_id is not null and p.woovi_canceled is not true
      then p.woovi_subscription_id end
  ));
$$;

revoke execute on function public.membership_active_rails(profiles) from public, anon, authenticated;
grant execute on function public.membership_active_rails(profiles) to service_role;

-- Why an account cannot take an offer, or null when it can. The Pix claim and the card offer both
-- call it, so the two rails can never disagree. A missing profile is a free account.
create or replace function public.membership_offer_ineligibility(p profiles, p_offer text)
returns text
language plpgsql
stable
set search_path = public
as $$
declare
  v_member boolean := coalesce(public.is_member(p), false);
  v_patron boolean := coalesce(public.is_patron(p), false);
  v_lifetime_member boolean := coalesce(p.paid_until = public.membership_lifetime_until(), false);
  v_lifetime_patron boolean := coalesce(p.patron_until = public.membership_lifetime_until(), false);
  v_rail text := public.membership_subscription_rail(p);
  v_recurring boolean := (p.asaas_subscription_id is not null and p.asaas_canceled is not true)
    or (p.woovi_subscription_id is not null and p.woovi_canceled is not true);
begin
  if p_offer is null then
    return null;
  end if;
  if p_offer not in ('member-annual', 'patron-annual', 'patron-upgrade') then
    return 'billing-plan-not-eligible';
  end if;
  -- The server pauses only the web rails it bills itself. A store, Stripe or AbacatePay
  -- subscription would keep charging next to the new plan.
  if v_rail in ('native', 'stripe-card')
    or (p.abacatepay_subscription_id is not null and p.abacatepay_canceled is not true) then
    return 'billing-plan-not-eligible';
  end if;

  if p_offer = 'member-annual' then
    -- Free accounts and monthly members. An annual, lifetime or Patrono account already pays more.
    if v_patron or v_lifetime_member then
      return 'billing-plan-not-eligible';
    end if;
    if v_member and (p.paid_until is null or p.paid_until > now() + interval '45 days') then
      return 'billing-plan-not-eligible';
    end if;
    return null;
  end if;

  if p_offer = 'patron-annual' then
    if v_lifetime_patron then
      return 'billing-plan-not-eligible';
    end if;
    return null;
  end if;

  -- patron-upgrade: a member who still pays every cycle on a web rail, not yet a Patrono.
  if not v_member or v_patron or v_lifetime_member or not v_recurring then
    return 'billing-plan-not-eligible';
  end if;
  return null;
end;
$$;

revoke execute on function public.membership_offer_ineligibility(profiles, text) from public, anon, authenticated;
grant execute on function public.membership_offer_ineligibility(profiles, text) to service_role;

-- The promo row of a plan, open now, or the reason it does not sell. Locks the row like the claim.
create or replace function public.membership_promo_gate(p_plan text, p_amount numeric)
returns text
language plpgsql
volatile
set search_path = public
as $$
declare
  v_promo public.membership_promos%rowtype;
begin
  select * into v_promo from public.membership_promos
  where key = public.membership_plan_promo_key(p_plan)
  for update;
  if not found or v_promo.starts_at is null or now() < v_promo.starts_at
    or (v_promo.ends_at is not null and now() > v_promo.ends_at) then
    return 'billing-promo-closed';
  end if;
  if v_promo.sold >= v_promo.quota then
    return 'billing-promo-sold-out';
  end if;
  -- The banner reads amount_brl; the charge reads the catalog. Never sell while they differ.
  if v_promo.amount_brl::numeric is distinct from p_amount then
    return 'billing-promo-misconfigured';
  end if;
  return null;
end;
$$;

revoke execute on function public.membership_promo_gate(text, numeric) from public, anon, authenticated;
grant execute on function public.membership_promo_gate(text, numeric) to service_role;

-- One promotional purchase per account and offer, and one open promotional charge at a time
-- (lead decision, 11/11, with Pedro's authorization of 04/11). Each Black Friday promo row sells
-- its offer once per account, on either rail. The lifetime promo keeps its own rules.

-- The Black Friday promo row of a plan, or null. TypeScript mirrors it in `brPromoOnceKey()`.
create or replace function public.membership_promo_once_key(p_plan text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when public.membership_plan_promo_key(p_plan) like 'black-2026-%'
    then public.membership_plan_promo_key(p_plan) end;
$$;

revoke all on function public.membership_promo_once_key(text) from public, anon, authenticated;
grant execute on function public.membership_promo_once_key(text) to service_role;

-- Whether the account already paid for this offer. Both webhooks write the payment row with the
-- plan it was sold as and status 'approved' (Woovi approves its claim row too).
create or replace function public.membership_promo_purchased(p_user_id uuid, p_promo_key text)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (
    select 1 from public.billing_attempts attempt
    where attempt.user_id = p_user_id
      and attempt.status = 'approved'
      and attempt.plan like 'black-2026-%'
      and public.membership_plan_promo_key(attempt.plan) = p_promo_key
  );
$$;

revoke all on function public.membership_promo_purchased(uuid, text) from public, anon, authenticated;
grant execute on function public.membership_promo_purchased(uuid, text) to service_role;

-- The newest open promotional charge of the offer, other than p_except_attempt, or null. A Pix
-- claim stays open until it is paid or closed: the status poll, the webhook and the checkouts
-- close an expired or replaced one. A claim in `error` (a failed status poll) may still have a
-- payable QR, so it counts too. A hosted card checkout expires after 60 minutes (asaas-checkout).
-- The checkouts reuse it on the same rail or close it at the provider before they open another one.
create or replace function public.membership_promo_open_charge(
  p_user_id uuid,
  p_promo_key text,
  p_except_attempt text default null
)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'provider', attempt.provider,
    'attemptKey', attempt.attempt_key,
    'plan', attempt.plan,
    'status', attempt.status,
    'checkoutId', attempt.checkout_id,
    'paymentId', attempt.payment_id,
    'providerStatus', attempt.provider_status,
    'createdAt', attempt.created_at,
    'updatedAt', attempt.updated_at,
    'checkoutUrl', attempt.context->>'checkoutUrl'
  )
  from public.billing_attempts attempt
  where attempt.user_id = p_user_id
    and attempt.plan like 'black-2026-%'
    and public.membership_plan_promo_key(attempt.plan) = p_promo_key
    and attempt.attempt_key is distinct from p_except_attempt
    and (
      (attempt.provider = 'woovi' and attempt.attempt_key like 'attempt:%' and attempt.status in ('started', 'error'))
      or (attempt.provider = 'asaas' and attempt.attempt_key like 'checkout:%' and attempt.status = 'started'
        and attempt.created_at > now() - interval '65 minutes')
    )
  order by attempt.created_at desc
  limit 1;
$$;

revoke all on function public.membership_promo_open_charge(uuid, text, text) from public, anon, authenticated;
grant execute on function public.membership_promo_open_charge(uuid, text, text) to service_role;

-- Why the account cannot buy this plan now, or null: for a Black Friday plan one purchase per account
-- and offer, then the offer rules, then no second Patrono year for an account that already holds one
-- (more than 45 days of Patrono left, the same line as the member year). The purchase comes first:
-- buying an offer can itself fail the rules (the member year leaves more than 45 days of member, the
-- R$15 upgrade makes a Patrono), and both rails must give the same reason for a second purchase (QA,
-- 11/11). The Pix claim, the card offer, the card checkout record and the public status (`eligible`)
-- all call it, so the site hides what the server refuses.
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
-- 3. The window. starts_at is the moment this migration runs; ends_at is Friday 27/11 23:59:59
-- in Brasília. No quota: the row needs a positive number, so it carries one nobody reaches.
-- Re-running the file never reopens or moves a window an operator already changed. Only the three
-- Black Friday rows are written or checked here: the lifetime rows (lifetime-member R$90,
-- lifetime-patron R$270, window closed on 06/10) are never touched by this migration.

insert into public.membership_promos (key, tier, amount_brl, quota, starts_at, ends_at)
values
  ('black-2026-member-annual',  'member',  59, 1000000, now(), timestamptz '2026-11-28 02:59:59+00'),
  ('black-2026-patron-annual',  'patron', 179, 1000000, now(), timestamptz '2026-11-28 02:59:59+00'),
  ('black-2026-patron-upgrade', 'patron',  15, 1000000, now(), timestamptz '2026-11-28 02:59:59+00')
on conflict (key) do nothing;

do $$
begin
  if exists (
    select 1
    from public.membership_plan_catalog() catalog
    join public.membership_promos promo on promo.key = public.membership_promo_once_key(catalog.plan)
    where promo.amount_brl::numeric <> catalog.amount
  ) then
    raise exception 'Black Friday promo amounts differ from the plan catalog';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. The Pix claim. Same contract as 0133: the original claim of a provider charge stays
-- authoritative across retries, so a retry never reprices a charge. New here: the offer rules,
-- the promo row keyed by membership_plan_promo_key(), the rails a replacing plan will pause, and
-- no promotional charge first created after the window closed.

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

  -- The upgrade rail plan exists only for a member who is still paying every month.
  if v_plan.eligibility = 'recurring-member' and coalesce(v_upgrade_from, '') not in ('card', 'pix-recurring') then
    raise exception 'billing-plan-not-eligible' using errcode = '22023';
  end if;

  -- The discounted patron prices exist only for an account that already owns a lifetime member clock.
  if v_plan.eligibility = 'lifetime-member'
    and coalesce(v_profile.paid_until, timestamptz '-infinity') <> public.membership_lifetime_until() then
    raise exception 'billing-plan-not-eligible' using errcode = '22023';
  end if;

  -- Black Friday and the annual Patrono plan: who may buy them (0178). Claims of the same account and
  -- Black Friday offer queue on one lock, so two claims at once still see each other.
  v_once_key := public.membership_promo_once_key(v_plan.plan);
  if v_once_key is not null then
    perform pg_advisory_xact_lock(hashtextextended('membership-promo:' || p_user_id::text || ':' || v_once_key, 0));
  end if;
  v_offer_error := public.membership_plan_ineligibility(v_profile, p_user_id, v_plan.plan);
  if v_offer_error is not null then
    raise exception '%', v_offer_error using errcode = '22023';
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

-- ---------------------------------------------------------------------------
-- 5. The card offer. asaas-checkout asks this before it opens a hosted checkout for a Black
-- Friday or annual Patrono card plan, and charges exactly the amount it returns.

create or replace function public.membership_card_offer(p_user_id uuid, p_plan text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan record;
  v_profile public.profiles%rowtype;
  v_error text;
  v_once_key text;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null then
    raise exception 'invalid card offer' using errcode = '22000';
  end if;
  select * into v_plan from public.membership_plan_catalog() where plan = p_plan and method = 'card';
  if not found or public.membership_plan_offer(p_plan) is null then
    raise exception 'billing-plan-unknown' using errcode = '22023';
  end if;
  select * into v_profile from public.profiles where id = p_user_id;

  v_error := public.membership_plan_ineligibility(v_profile, p_user_id, v_plan.plan);
  if v_error is not null then
    raise exception '%', v_error using errcode = '22023';
  end if;
  if v_plan.eligibility = 'promo' then
    v_error := public.membership_promo_gate(v_plan.plan, v_plan.amount);
    if v_error is not null then
      raise exception '%', v_error using errcode = '22023';
    end if;
  end if;
  v_once_key := public.membership_promo_once_key(v_plan.plan);

  return jsonb_build_object(
    'plan', v_plan.plan,
    'amount', v_plan.amount,
    'tier', v_plan.tier,
    'promoKey', public.membership_plan_promo_key(v_plan.plan),
    'replaces', case when public.membership_plan_replaces_rails(v_plan.plan)
      then public.membership_active_rails(v_profile) else '{}'::jsonb end,
    -- The open promotional charge of this offer: asaas-checkout reuses it or closes it first.
    'open', case when v_once_key is not null
      then public.membership_promo_open_charge(p_user_id, v_once_key) end
  );
end;
$$;

revoke execute on function public.membership_card_offer(uuid, text) from public, anon, authenticated;
grant execute on function public.membership_card_offer(uuid, text) to service_role;

-- The hosted card checkout of a Black Friday offer, recorded under the same per-account lock as the
-- Pix claim. asaas-checkout calls it right after Asaas created the checkout. When another charge of
-- the offer is open (two checkouts at once) or the offer was paid meanwhile, it raises, and
-- asaas-checkout cancels the checkout it just created, so two charges of one offer never stay open.
create or replace function public.record_card_offer_checkout(
  p_user_id uuid,
  p_plan text,
  p_checkout_id text,
  p_email text default null,
  p_checkout_url text default null,
  p_replaces jsonb default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan record;
  v_profile public.profiles%rowtype;
  v_once_key text;
  v_error text;
  v_context jsonb;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or nullif(btrim(coalesce(p_checkout_id, '')), '') is null then
    raise exception 'invalid card offer checkout' using errcode = '22000';
  end if;
  select * into v_plan from public.membership_plan_catalog() where plan = p_plan and method = 'card';
  if not found or public.membership_promo_once_key(p_plan) is null then
    raise exception 'billing-plan-unknown' using errcode = '22023';
  end if;
  v_once_key := public.membership_promo_once_key(p_plan);
  perform pg_advisory_xact_lock(hashtextextended('membership-promo:' || p_user_id::text || ':' || v_once_key, 0));

  select * into v_profile from public.profiles where id = p_user_id;
  v_error := public.membership_plan_ineligibility(v_profile, p_user_id, v_plan.plan);
  if v_error is not null then
    raise exception '%', v_error using errcode = '22023';
  end if;
  if public.membership_promo_open_charge(p_user_id, v_once_key, 'checkout:' || p_checkout_id) is not null then
    raise exception 'billing-promo-pending' using errcode = '22023';
  end if;

  v_context := jsonb_strip_nulls(jsonb_build_object(
    'replaces', case when p_replaces is not null and jsonb_typeof(p_replaces) = 'object'
      and p_replaces <> '{}'::jsonb then p_replaces end,
    'checkoutUrl', nullif(btrim(coalesce(p_checkout_url, '')), '')
  ));
  -- A checkout event the webhook already wrote for this checkout keeps its status; this adds the plan,
  -- the price and the context the webhook and the next checkout read.
  insert into public.billing_attempts (
    provider, attempt_key, user_id, email, checkout_id, plan, status, provider_status,
    amount, currency, tier, context, updated_at
  ) values (
    'asaas', 'checkout:' || p_checkout_id, p_user_id, p_email, p_checkout_id, v_plan.plan, 'started',
    'CHECKOUT_CREATED', v_plan.amount, 'BRL', v_plan.tier, nullif(v_context, '{}'::jsonb), now()
  )
  on conflict (provider, attempt_key) do update set
    user_id = excluded.user_id,
    email = coalesce(excluded.email, billing_attempts.email),
    checkout_id = excluded.checkout_id,
    plan = excluded.plan,
    amount = excluded.amount,
    currency = excluded.currency,
    tier = excluded.tier,
    context = nullif(coalesce(billing_attempts.context, '{}'::jsonb) || coalesce(excluded.context, '{}'::jsonb), '{}'::jsonb),
    updated_at = excluded.updated_at;
  return true;
end;
$$;

revoke execute on function public.record_card_offer_checkout(uuid, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_card_offer_checkout(uuid, text, text, text, text, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 5b. The public status also says, per Black Friday row, whether the signed-in account may buy
-- it (`eligible`, from membership_plan_ineligibility), so the site never shows an offer the server
-- refuses (an AbacatePay subscriber, an offer already bought). Null for visitors and for the lifetime
-- rows. Adding a column to the result needs a drop; old clients read the columns they know.

drop function if exists public.membership_promo_status();

create function public.membership_promo_status()
returns table (
  key text,
  tier text,
  amount_brl integer,
  remaining integer,
  starts_at timestamptz,
  ends_at timestamptz,
  active boolean,
  eligible boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select promo.key,
    promo.tier,
    promo.amount_brl,
    greatest(promo.quota - promo.sold, 0)::integer,
    promo.starts_at,
    promo.ends_at,
    (promo.starts_at is not null
      and now() >= promo.starts_at
      and (promo.ends_at is null or now() <= promo.ends_at)
      and promo.sold < promo.quota) as active,
    case when auth.uid() is null or promo.key not like 'black-2026-%' then null
      else public.membership_plan_ineligibility(
        (select account from public.profiles account where account.id = auth.uid()),
        auth.uid(),
        (select min(catalog.plan) from public.membership_plan_catalog() catalog
          where public.membership_plan_promo_key(catalog.plan) = promo.key)
      ) is null
    end as eligible
  from public.membership_promos promo
  order by promo.key;
$$;

revoke all on function public.membership_promo_status() from public;
grant execute on function public.membership_promo_status() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. One "BLACK FRIDAY 38-0" notice per account, across devices, while the window is open.

create or replace function public.claim_black_friday_notice(p_campaign text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare inserted integer;
begin
  if auth.uid() is null or p_campaign is distinct from 'black-friday-2026' then
    return false;
  end if;
  -- A lifetime Patrono has no offer left to take.
  if exists (
    select 1 from public.profiles
    where id = auth.uid() and patron_until = public.membership_lifetime_until()
  ) then
    return false;
  end if;
  if not exists (
    select 1 from public.membership_promos
    where key in ('black-2026-member-annual', 'black-2026-patron-annual', 'black-2026-patron-upgrade')
      and starts_at is not null and starts_at <= now()
      and (ends_at is null or ends_at > now())
      and sold < quota
  ) then
    return false;
  end if;
  insert into public.membership_promo_notices (user_id, campaign)
  values (auth.uid(), p_campaign) on conflict do nothing;
  get diagnostics inserted = row_count;
  return inserted = 1;
end;
$$;

revoke all on function public.claim_black_friday_notice(text) from public, anon;
grant execute on function public.claim_black_friday_notice(text) to authenticated;

commit;
