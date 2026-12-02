-- Stripe subscription events share profiles.paid with every other billing provider. A Stripe
-- revocation must advance Stripe's event-order state without removing access still owned by PIX,
-- AbacatePay, Apple, or Google. The function continues to return whether the incoming Stripe event
-- was applied so webhook side effects can remain idempotent.

create or replace function public.apply_stripe_entitlement(
  p_user_id uuid,
  p_event_created bigint,
  p_paid boolean,
  p_renews_at timestamptz,
  p_customer_id text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_preserve_membership boolean;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_event_created is null or p_event_created <= 0 or p_paid is null then
    raise exception 'invalid stripe entitlement event' using errcode = '22000';
  end if;
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    -- Fail-open for the payer: provision the safe profile row (mirrors
    -- create_safe_profile_for_auth_user, 0036) instead of looping the paid webhook on 500.
    insert into public.profiles (id) values (p_user_id) on conflict (id) do nothing;
    select * into v_profile from public.profiles where id = p_user_id for update;
    if not found then raise exception 'profile-not-found' using errcode = 'P0002'; end if;
  end if;
  if v_profile.stripe_event_created_at is not null
     and p_event_created < v_profile.stripe_event_created_at then return false; end if;
  -- Stripe timestamps have one-second resolution. On a tie, only a state change applies: a grant
  -- over an unpaid profile is never blocked by the tiebreak (money paid must become access), a
  -- same-second revocation still overrides a grant (as in 0036), and a same-state duplicate is a
  -- no-op. Strictly older events never apply.
  if v_profile.stripe_event_created_at is not null
     and p_event_created = v_profile.stripe_event_created_at then
    if p_paid is true then
      if v_profile.paid is true then return false; end if;
    else
      if v_profile.paid is not true then return false; end if;
    end if;
  end if;

  -- paid_until is written only by non-Stripe granting paths, so a future paid_until is the sole
  -- evidence of another provider's active access. Provider ids alone must not preserve membership:
  -- checkout creation records ids before payment, and a Stripe-owned membership has paid_until null.
  v_preserve_membership := p_paid is false and v_profile.paid is true
    and v_profile.paid_until is not null and v_profile.paid_until > now();

  update public.profiles set
    paid = case when v_preserve_membership then paid else p_paid end,
    renews_at = p_renews_at,
    stripe_customer_id = coalesce(nullif(p_customer_id, ''), stripe_customer_id),
    stripe_event_created_at = p_event_created
  where id = p_user_id;
  return true;
end;
$$;

revoke execute on function public.apply_stripe_entitlement(uuid, bigint, boolean, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.apply_stripe_entitlement(uuid, bigint, boolean, timestamptz, text)
  to service_role;
