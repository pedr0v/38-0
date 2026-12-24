-- A recovered Asaas payment lost its days when Stripe ended the access of the account.
--
-- `grant_asaas_payment` with `p_recovery` (asaas-admin-reconcile and the recovery of card trials)
-- writes the payment and the profile by itself, not through `grant_billing_entitlement`. So 0273 did
-- not reach it: on a member clock that Stripe holds open it kept the clock open, as it should, and
-- saved no end. When Stripe ended, the access ended with it and the days paid on Asaas were lost.
--
-- The recovery now saves the end and the renewal date of its period on the row of the payment, like
-- the other payments made on an open clock. What it saves follows its own rule: the period counts
-- from the payment, not from today, and the later end wins. It is never added to another period.
--
-- What stays: a period already over saves nothing, a payment already recorded changes nothing, and a
-- lifetime clock, a timed one, the Patrono clock and a payment that is not a recovery are as before.
-- A payment recovered before this migration is not recounted.
--
-- Everything else in the function is 0115 as it was. It needs 0273 applied first (the columns) and no
-- deploy: the signature, the answers and the fields the functions send are the same.
--
-- Replayable: `create or replace` keeps the grants of the function.
create or replace function public.grant_asaas_payment(
  p_user_id uuid,
  p_payment_id text,
  p_checkout_id text,
  p_initial_payment_id text,
  p_event_id text,
  p_event_type text,
  p_payment_at timestamptz,
  p_access_seconds integer,
  p_renews_at timestamptz,
  p_profile_patch jsonb,
  p_recovery boolean default false,
  p_tier text default 'member',
  p_lifetime boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_payment_event public.billing_webhook_events%rowtype;
  v_checkout_event public.billing_webhook_events%rowtype;
  v_payment_key text;
  v_checkout_key text;
  v_initial_payment_id text;
  v_patch jsonb := coalesce(p_profile_patch, '{}'::jsonb);
  v_payment_exists boolean;
  v_checkout_exists boolean := false;
  v_checkout_is_alias boolean := false;
  v_granted boolean;
  v_owner uuid;
  v_recovered_until timestamptz;
  v_paid_until timestamptz;
  v_patron_until timestamptz;
  v_lifetime_until timestamptz := public.membership_lifetime_until();
  v_saved_until timestamptz;
  v_saved_renews_at timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;

  v_payment_key := 'payment:' || coalesce(nullif(btrim(p_payment_id), ''), '');
  v_checkout_key := case
    when nullif(btrim(p_checkout_id), '') is not null
      then 'checkout:' || btrim(p_checkout_id)
    else null
  end;
  v_initial_payment_id := nullif(btrim(p_initial_payment_id), '');

  if p_user_id is null
     or v_payment_key = 'payment:'
     or p_payment_at is null
     or p_access_seconds is null
     or p_access_seconds <= 0
     or coalesce(p_tier, 'member') not in ('member', 'patron')
     or jsonb_typeof(v_patch) <> 'object' then
    raise exception 'invalid Asaas payment grant' using errcode = '22000';
  end if;

  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    insert into public.profiles (id) values (p_user_id) on conflict (id) do nothing;
    select * into v_profile from public.profiles where id = p_user_id for update;
    if not found then
      raise exception 'profile-not-found' using errcode = 'P0002';
    end if;
  end if;

  select attempt.user_id into v_owner
  from public.billing_attempts attempt
  where attempt.provider = 'asaas'
    and attempt.attempt_key = v_payment_key
  for update;
  if found and v_owner is distinct from p_user_id then
    raise exception 'Asaas payment belongs to another user' using errcode = '22000';
  end if;

  if v_checkout_key is not null then
    select session.user_id into v_owner
    from public.asaas_checkout_sessions session
    where session.checkout_id = btrim(p_checkout_id)
    for update;
    if found and v_owner is distinct from p_user_id then
      raise exception 'Asaas checkout belongs to another user' using errcode = '22000';
    end if;
  end if;

  select * into v_payment_event
  from public.billing_webhook_events event
  where event.provider = 'asaas' and event.grant_key = v_payment_key
  for update;
  v_payment_exists := found;
  if v_payment_exists and v_payment_event.user_id is distinct from p_user_id then
    raise exception 'Asaas payment grant belongs to another user' using errcode = '22000';
  end if;

  if v_checkout_key is not null then
    select * into v_checkout_event
    from public.billing_webhook_events event
    where event.provider = 'asaas' and event.grant_key = v_checkout_key
    for update;
    v_checkout_exists := found;
    if v_checkout_exists and v_checkout_event.user_id is distinct from p_user_id then
      raise exception 'Asaas checkout grant belongs to another user' using errcode = '22000';
    end if;
    v_checkout_is_alias := v_checkout_exists and v_checkout_event.event_type = 'CHECKOUT_PAYMENT_ALIAS';
  end if;

  -- Convert only a proven initial-payment alias. The conversion itself does not grant access.
  if v_initial_payment_id = btrim(p_payment_id) and v_checkout_exists and not v_checkout_is_alias then
    if v_payment_exists then
      update public.billing_webhook_events event set
        event_id = coalesce(event.event_id, v_checkout_event.event_id),
        event_type = coalesce(event.event_type, v_checkout_event.event_type)
      where event.provider = 'asaas' and event.grant_key = v_payment_key;
    else
      insert into public.billing_webhook_events (
        provider, grant_key, event_id, event_type, user_id, created_at
      ) values (
        'asaas', v_payment_key, v_checkout_event.event_id, v_checkout_event.event_type,
        p_user_id, v_checkout_event.created_at
      );
    end if;
    update public.billing_webhook_events event set
      event_id = btrim(p_payment_id),
      event_type = 'CHECKOUT_PAYMENT_ALIAS'
    where event.provider = 'asaas' and event.grant_key = v_checkout_key;
    return false;
  end if;

  if v_payment_exists then return false; end if;

  if coalesce(p_recovery, false) is not true then
    v_granted := public.grant_billing_entitlement(
      'asaas',
      v_payment_key,
      p_event_id,
      p_event_type,
      p_user_id,
      p_access_seconds,
      p_renews_at,
      v_patch,
      coalesce(p_tier, 'member'),
      coalesce(p_lifetime, false)
    );
    if v_granted then
      update public.billing_webhook_events event set
        created_at = p_payment_at
      where event.provider = 'asaas'
        and event.grant_key = v_payment_key
        and event.user_id = p_user_id;
      if v_checkout_key is not null then
        insert into public.billing_webhook_events (
          provider, grant_key, event_id, event_type, user_id, created_at
        ) values (
          'asaas', v_checkout_key, btrim(p_payment_id), 'CHECKOUT_PAYMENT_ALIAS',
          p_user_id, p_payment_at
        ) on conflict (provider, grant_key) do nothing;
        if not found then
          select event.user_id into v_owner
          from public.billing_webhook_events event
          where event.provider = 'asaas'
            and event.grant_key = v_checkout_key;
          if v_owner is distinct from p_user_id then
            raise exception 'Asaas checkout grant belongs to another user' using errcode = '22000';
          end if;
        end if;
      end if;
      return true;
    end if;

    select event.user_id into v_owner
    from public.billing_webhook_events event
    where event.provider = 'asaas'
      and event.grant_key = v_payment_key;
    if found and v_owner is distinct from p_user_id then
      raise exception 'Asaas payment grant belongs to another user' using errcode = '22000';
    end if;
    return false;
  end if;

  insert into public.billing_webhook_events (
    provider, grant_key, event_id, event_type, user_id, created_at
  ) values (
    'asaas', v_payment_key, p_event_id, p_event_type, p_user_id, p_payment_at
  ) on conflict (provider, grant_key) do nothing;
  if not found then
    select event.user_id into v_owner
    from public.billing_webhook_events event
    where event.provider = 'asaas'
      and event.grant_key = v_payment_key;
    if v_owner is distinct from p_user_id then
      raise exception 'Asaas payment grant belongs to another user' using errcode = '22000';
    end if;
    return false;
  end if;

  v_recovered_until := p_payment_at + make_interval(secs => p_access_seconds);

  -- 0277: the clock is open, or Stripe closed it at a saved end (0273), so the end of this period is
  -- saved too. The latest saved end counts, so it never adds to another payment nor shortens it.
  select event.access_until, event.access_renews_at
    into v_saved_until, v_saved_renews_at
  from public.billing_webhook_events event
  where event.user_id = p_user_id and event.access_until is not null
  order by event.access_until desc, event.access_renews_at desc nulls last
  limit 1;
  if coalesce(p_lifetime, false) is false
     and v_recovered_until > now()
     and v_profile.paid is true
     and (v_profile.paid_until is null or v_profile.paid_until = v_saved_until) then
    update public.billing_webhook_events set
      access_until = v_recovered_until,
      access_renews_at = case when v_profile.asaas_canceled is true then v_saved_renews_at else p_renews_at end
    where provider = 'asaas' and grant_key = v_payment_key;
  end if;

  if coalesce(p_lifetime, false) then
    v_paid_until := v_lifetime_until;
  elsif v_profile.paid_until = v_lifetime_until then
    v_paid_until := v_lifetime_until;
  elsif v_profile.paid is true and v_profile.paid_until is null then
    -- A never-expiring member keeps an open member clock. A recovered payment must not close it.
    v_paid_until := null;
  else
    v_paid_until := greatest(coalesce(v_profile.paid_until, v_recovered_until), v_recovered_until);
  end if;

  if coalesce(p_tier, 'member') <> 'patron' then
    v_patron_until := v_profile.patron_until;
  elsif coalesce(p_lifetime, false) or v_profile.patron_until = v_lifetime_until then
    v_patron_until := v_lifetime_until;
  else
    v_patron_until := greatest(coalesce(v_profile.patron_until, v_recovered_until), v_recovered_until);
  end if;

  update public.profiles set
    paid = true,
    paid_until = v_paid_until,
    patron_until = v_patron_until,
    renews_at = case
      when asaas_canceled is true or v_recovered_until <= now() then renews_at
      else greatest(renews_at, p_renews_at)
    end,
    asaas_customer_id = coalesce(asaas_customer_id, nullif(v_patch->>'asaas_customer_id', '')),
    asaas_subscription_id = coalesce(asaas_subscription_id, nullif(v_patch->>'asaas_subscription_id', '')),
    asaas_checkout_id = coalesce(asaas_checkout_id, nullif(v_patch->>'asaas_checkout_id', ''))
  where id = p_user_id;

  if v_checkout_key is not null then
    insert into public.billing_webhook_events (
      provider, grant_key, event_id, event_type, user_id, created_at
    ) values (
      'asaas', v_checkout_key, btrim(p_payment_id), 'CHECKOUT_PAYMENT_ALIAS',
      p_user_id, p_payment_at
    ) on conflict (provider, grant_key) do nothing;
    if not found then
      select event.user_id into v_owner
      from public.billing_webhook_events event
      where event.provider = 'asaas' and event.grant_key = v_checkout_key;
      if v_owner is distinct from p_user_id then
        raise exception 'Asaas checkout grant belongs to another user' using errcode = '22000';
      end if;
    end if;
  end if;

  return true;
end;
$$;
