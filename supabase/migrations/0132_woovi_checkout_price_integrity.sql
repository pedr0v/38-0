-- Preserve the price of a PIX across creation, retries, polling and settlement.

-- Repair only the known catalog-price overwrite. Never infer that a charge was paid,
-- touch approved history, or grant access here; the provider backstop still confirms payment.
-- Retained as a service-only, idempotent recovery action so the coordinator can run it again
-- after replacing old edge functions during the migrations -> functions -> frontend rollout.
create or replace function public.repair_woovi_discounted_checkouts()
returns integer
language sql
security invoker
set search_path = ''
as $$
  with repaired as (
    update public.billing_attempts a set
      amount = greatest(c.amount - a.credit_brl, case when a.plan = 'patron-upgrade-pix' then 5 else 12 end),
      status = case when a.error in ('woovi-charge-query-mismatch', 'woovi-payment-amount-mismatch') then 'started' else a.status end,
      error = case when a.error in ('woovi-charge-query-mismatch', 'woovi-payment-amount-mismatch') then null else a.error end,
      updated_at = clock_timestamp()
    from public.membership_plan_catalog() c
    where a.provider = 'woovi' and a.attempt_key = 'attempt:' || a.checkout_id
      and a.plan = c.plan and a.plan = any(public.membership_upgrade_plans())
      and a.credit_brl > 0 and a.amount = c.amount
      and a.status in ('started', 'error')
      and greatest(c.amount - a.credit_brl, case when a.plan = 'patron-upgrade-pix' then 5 else 12 end) < a.amount
    returning a.checkout_id, a.user_id
  ), requeued as (
    update public.woovi_reconcile_targets t set
      state = 'pending', failures = 0, last_error = null,
      next_reconcile_at = clock_timestamp(), updated_at = clock_timestamp()
    from repaired r where t.correlation_id = r.checkout_id and t.user_id = r.user_id
      and t.state in ('pending', 'error')
    returning t.correlation_id
  ) select count(*)::integer from repaired;
$$;
revoke all on function public.repair_woovi_discounted_checkouts() from public, anon, authenticated;
grant execute on function public.repair_woovi_discounted_checkouts() to service_role;
select public.repair_woovi_discounted_checkouts();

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
  v_promo public.membership_promos%rowtype;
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
    if v_existing.amount is null or v_existing.amount <= 0 then
      raise exception 'woovi-upgrade-amount-missing' using errcode = '22023';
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

  if v_plan.eligibility = 'promo' then
    select * into v_promo from public.membership_promos where key = v_plan.plan for update;
    if not found or v_promo.starts_at is null or now() < v_promo.starts_at
      or (v_promo.ends_at is not null and now() > v_promo.ends_at) then
      raise exception 'billing-promo-closed' using errcode = '22023';
    end if;
    if v_promo.sold >= v_promo.quota then
      raise exception 'billing-promo-sold-out' using errcode = '22023';
    end if;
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

  insert into public.billing_attempts (
    provider, attempt_key, user_id, email, checkout_id, plan, status,
    provider_status, amount, currency, tier, lifetime, beneficiary_user_id, gift_message,
    credit_brl, credit_days, upgrade_from, updated_at
  ) values (
    'woovi', p_attempt_key, p_user_id, p_email, p_correlation_id, v_plan.plan, 'started',
    'CREATING', v_charged, 'BRL', v_plan.tier, v_plan.lifetime, v_beneficiary, v_message,
    v_credit.credit_brl, v_credit.credit_days,
    case when v_credit.credit_days > 0 then v_upgrade_from else null end, now()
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

