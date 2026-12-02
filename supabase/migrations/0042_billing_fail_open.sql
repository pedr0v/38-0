-- Billing fail-open for paying users (July 2026 billing audit).
--
-- Product rule: an approved payment must always become access — when in doubt, grant. This
-- migration removes two fail-closed paths that could strand a payer without membership forever:
--
--   1. grant_billing_entitlement and relink_discord_account raised 'profile-not-found' when the
--      profiles row was missing (0036 dropped the v1 upsert), turning a paid webhook into an
--      eternal 500 retry loop. They now provision the row exactly like the auth trigger
--      create_safe_profile_for_auth_user (0036) — `insert into profiles (id)` with defaults —
--      re-lock it, and continue. apply_stripe_entitlement gets the same treatment for the same
--      reason. The final raise stays as a guard for a user that truly no longer exists.
--
--   2. apply_stripe_entitlement was deliberately fail-closed on event.created ties: a grant could
--      NEVER apply at the same second as the stored event. A checkout.session.completed that first
--      stored paid=false (transient subscription state at retrieve time) also stamped
--      stripe_event_created_at, so every subsequent grant from the same checkout (same/earlier
--      created) was rejected — and there is no stripe-reconcile job to repair it. Ties now apply
--      whichever side changes the state:
--        * grant  over unpaid -> APPLY (a grant is never blocked by the tiebreak; fail-open)
--        * revoke over paid   -> APPLY (a same-second revocation still overrides a grant, as in 0036)
--        * same state         -> duplicate no-op, return false
--      Strictly older events are still rejected (anti-replay for revocations preserved).
--
-- The three functions are otherwise identical to migration 0036: row locks, the
-- billing_webhook_events (provider, grant_key) idempotency claim, and outbox generation bumps are
-- all preserved.

create or replace function public.grant_billing_entitlement(
  p_provider text,
  p_grant_key text,
  p_event_id text,
  p_event_type text,
  p_user_id uuid,
  p_access_seconds integer,
  p_renews_at timestamptz default null,
  p_profile_patch jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_paid_until timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_provider not in ('asaas', 'abacatepay') or nullif(btrim(p_grant_key), '') is null
     or p_user_id is null or p_access_seconds <= 0 then
    raise exception 'invalid billing grant' using errcode = '22000';
  end if;

  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    -- Fail-open for the payer: provision the same safe row the auth trigger creates
    -- (create_safe_profile_for_auth_user, 0036) and continue with the grant instead of looping
    -- the paid webhook on 'profile-not-found' forever.
    insert into public.profiles (id) values (p_user_id) on conflict (id) do nothing;
    select * into v_profile from public.profiles where id = p_user_id for update;
    if not found then raise exception 'profile-not-found' using errcode = 'P0002'; end if;
  end if;

  insert into public.billing_webhook_events (
    provider, grant_key, event_id, event_type, user_id
  ) values (
    p_provider, p_grant_key, p_event_id, p_event_type, p_user_id
  ) on conflict (provider, grant_key) do nothing;
  if not found then return false; end if;

  v_paid_until := greatest(now(), coalesce(v_profile.paid_until, now()))
    + make_interval(secs => p_access_seconds);

  update public.profiles set
    paid = true,
    paid_until = v_paid_until,
    renews_at = coalesce(p_renews_at, renews_at),
    asaas_customer_id = coalesce(nullif(p_profile_patch->>'asaas_customer_id', ''), asaas_customer_id),
    asaas_subscription_id = coalesce(nullif(p_profile_patch->>'asaas_subscription_id', ''), asaas_subscription_id),
    asaas_checkout_id = coalesce(nullif(p_profile_patch->>'asaas_checkout_id', ''), asaas_checkout_id),
    abacatepay_customer_id = coalesce(nullif(p_profile_patch->>'abacatepay_customer_id', ''), abacatepay_customer_id),
    abacatepay_subscription_id = coalesce(nullif(p_profile_patch->>'abacatepay_subscription_id', ''), abacatepay_subscription_id),
    abacatepay_checkout_id = coalesce(nullif(p_profile_patch->>'abacatepay_checkout_id', ''), abacatepay_checkout_id),
    asaas_canceled = case when p_profile_patch ? 'asaas_canceled' then (p_profile_patch->>'asaas_canceled')::boolean else asaas_canceled end,
    abacatepay_canceled = case when p_profile_patch ? 'abacatepay_canceled' then (p_profile_patch->>'abacatepay_canceled')::boolean else abacatepay_canceled end
  where id = p_user_id;
  return true;
end;
$$;

revoke execute on function public.grant_billing_entitlement(text, text, text, text, uuid, integer, timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function public.grant_billing_entitlement(text, text, text, text, uuid, integer, timestamptz, jsonb)
  to service_role;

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
  v_last bigint;
  v_current_paid boolean;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_event_created is null or p_event_created <= 0 or p_paid is null then
    raise exception 'invalid stripe entitlement event' using errcode = '22000';
  end if;
  select stripe_event_created_at, paid into v_last, v_current_paid from public.profiles
  where id = p_user_id for update;
  if not found then
    -- Fail-open for the payer: provision the safe profile row (mirrors
    -- create_safe_profile_for_auth_user, 0036) instead of looping the paid webhook on 500.
    insert into public.profiles (id) values (p_user_id) on conflict (id) do nothing;
    select stripe_event_created_at, paid into v_last, v_current_paid from public.profiles
    where id = p_user_id for update;
    if not found then raise exception 'profile-not-found' using errcode = 'P0002'; end if;
  end if;
  if v_last is not null and p_event_created < v_last then return false; end if;
  -- Stripe timestamps have one-second resolution. On a tie, only a state change applies: a grant
  -- over an unpaid profile is never blocked by the tiebreak (money paid must become access), a
  -- same-second revocation still overrides a grant (as in 0036), and a same-state duplicate is a
  -- no-op. Strictly older events never apply.
  if v_last is not null and p_event_created = v_last then
    if p_paid is true then
      if v_current_paid is true then return false; end if;
    else
      if v_current_paid is not true then return false; end if;
    end if;
  end if;
  update public.profiles set
    paid = p_paid,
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

create or replace function public.relink_discord_account(p_user_id uuid, p_discord_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_new_id text := nullif(btrim(p_discord_id), '');
  v_member boolean;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if v_new_id is null then raise exception 'invalid-discord-id' using errcode = '22000'; end if;
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    -- Same fail-open provisioning as grant_billing_entitlement: a signed-in user linking Discord
    -- must not dead-end on a missing profiles row (mirrors create_safe_profile_for_auth_user).
    insert into public.profiles (id) values (p_user_id) on conflict (id) do nothing;
    select * into v_profile from public.profiles where id = p_user_id for update;
    if not found then raise exception 'profile-not-found' using errcode = 'P0002'; end if;
  end if;

  if v_profile.discord_id is not null and v_profile.discord_id <> v_new_id then
    insert into public.discord_role_outbox (user_id, discord_id, action, status, next_attempt_at, updated_at)
    values (p_user_id, v_profile.discord_id, 'remove', 'pending', now(), now())
    on conflict (discord_id) do update set
      user_id = excluded.user_id, action = excluded.action, status = 'pending',
      generation = public.discord_role_outbox.generation + 1, attempts = 0,
      next_attempt_at = now(), last_error = null, updated_at = now();
  end if;

  update public.profiles set discord_id = v_new_id where id = p_user_id;
  v_member := v_profile.paid is true and (
    v_profile.paid_until is null or v_profile.paid_until > now()
  );
  insert into public.discord_role_outbox (user_id, discord_id, action, status, next_attempt_at, updated_at)
  values (p_user_id, v_new_id, case when v_member then 'add' else 'remove' end, 'pending', now(), now())
  on conflict (discord_id) do update set
    user_id = excluded.user_id, action = excluded.action, status = 'pending',
    generation = public.discord_role_outbox.generation + 1, attempts = 0,
    next_attempt_at = now(), last_error = null, updated_at = now();
end;
$$;

revoke execute on function public.relink_discord_account(uuid, text) from public, anon, authenticated;
grant execute on function public.relink_discord_account(uuid, text) to service_role;
