-- Pix Automático (Woovi) renewals extend the access again (card t_03245377, 12/11/2026).
--
-- The bug: no renewal installment (2, 3, ...) of a Pix Automático subscription moved paid_until.
-- The webhook took the period from the installment's createdAt, but Woovi creates installment 2
-- with the subscription and every later one when the previous is paid, so a renewal recomputed the
-- month already paid, and grant_billing_entitlement kept the larger clock. In production every
-- installment 2 and 3 since 14/10 moved paid_until by a few milliseconds, and the members lost the
-- access they had paid for (the lead added the month by hand on 12/11).
--
-- 1. grant_billing_entitlement (copied from 0115; only the `v_renewal` lines are new): a Woovi
--    grant with `_membership_renewal` (any installment but the first; the webhook sets it) adds
--    one calendar month to the running period under the profile lock, once per installment (the
--    installment grant key is still claimed first). A lapsed period restarts from the payment and
--    never ends before one calendar month from now(). A patron installment renews the patron
--    clock by the same rule. Every other grant behaves as before.
-- 2. repair_woovi_renewal_gaps(): the guard. woovi-reconcile calls it on every run (every 5 min).
--    The latest paid installment of each account (billing_webhook_events, `installment:` keys)
--    must keep its access at least one calendar month after the installment was granted (the
--    first installment of a subscription: after it was paid, since its grant counts the month from
--    the payment). When it does not, the clock goes up to that month and the three-day grace (never
--    down, and never a month on top of a clock that already covers it: a second run changes
--    nothing), the change is logged with the tag [woovi-renewal-gap] and returned to the caller,
--    which logs it too. An account with paid = false (access revoked by hand) is left alone.
begin;

-- ---------------------------------------------------------------------------
-- 1. A renewal installment adds a month to the running period.

create or replace function public.grant_billing_entitlement(
  p_provider text,
  p_grant_key text,
  p_event_id text,
  p_event_type text,
  p_user_id uuid,
  p_access_seconds integer,
  p_renews_at timestamptz default null,
  p_profile_patch jsonb default '{}'::jsonb,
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
  v_paid_until timestamptz;
  v_patron_until timestamptz;
  v_requested_paid_until timestamptz;
  v_requested_patron_until timestamptz;
  v_lifetime_until timestamptz := public.membership_lifetime_until();
  v_event_created bigint;
  v_paid boolean;
  v_preserve_membership boolean;
  v_promo_key text;
  v_promo public.membership_promos%rowtype;
  v_renewal boolean;
  v_renewal_floor timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_provider not in ('stripe', 'asaas', 'abacatepay', 'woovi')
     or nullif(btrim(p_grant_key), '') is null
     or p_user_id is null
     or coalesce(p_tier, 'member') not in ('member', 'patron') then
    raise exception 'invalid billing grant' using errcode = '22000';
  end if;

  if p_provider = 'stripe' then
    v_event_created := nullif(p_profile_patch->>'_stripe_event_created_at', '')::bigint;
    v_paid := nullif(p_profile_patch->>'_membership_paid', '')::boolean;
    if v_event_created is null or v_event_created <= 0 or v_paid is null then
      raise exception 'invalid stripe entitlement event' using errcode = '22000';
    end if;
  elsif p_access_seconds is null or p_access_seconds <= 0 then
    raise exception 'invalid billing grant' using errcode = '22000';
  end if;

  select * into v_profile
  from public.profiles
  where id = p_user_id
  for update;
  if not found then
    insert into public.profiles (id) values (p_user_id) on conflict (id) do nothing;
    select * into v_profile
    from public.profiles
    where id = p_user_id
    for update;
    if not found then
      raise exception 'profile-not-found' using errcode = 'P0002';
    end if;
  end if;

  insert into public.billing_webhook_events (
    provider, grant_key, event_id, event_type, user_id
  ) values (
    p_provider, p_grant_key, p_event_id, p_event_type, p_user_id
  ) on conflict (provider, grant_key) do nothing;
  if not found then return false; end if;

  if p_provider = 'stripe' then
    if v_profile.stripe_event_created_at is not null
       and v_event_created < v_profile.stripe_event_created_at then
      return false;
    end if;
    if v_profile.stripe_event_created_at is not null
       and v_event_created = v_profile.stripe_event_created_at then
      if v_paid is true then
        if v_profile.paid is true then return false; end if;
      else
        if v_profile.paid is not true then return false; end if;
      end if;
    end if;

    v_preserve_membership := v_paid is false
      and v_profile.paid_until is not null
      and public.is_member(v_profile);

    -- A Stripe patron subscription carries its own clock. Cancellation leaves it to run out.
    v_requested_patron_until := nullif(p_profile_patch->>'_membership_patron_until', '')::timestamptz;
    if v_paid is true and p_tier = 'patron' and v_requested_patron_until is not null then
      v_patron_until := greatest(coalesce(v_profile.patron_until, v_requested_patron_until), v_requested_patron_until);
    else
      v_patron_until := v_profile.patron_until;
    end if;

    update public.profiles set
      paid = case when v_preserve_membership then paid else v_paid end,
      renews_at = p_renews_at,
      patron_until = v_patron_until,
      stripe_customer_id = coalesce(
        nullif(p_profile_patch->>'stripe_customer_id', ''),
        stripe_customer_id
      ),
      stripe_event_created_at = v_event_created
    where id = p_user_id;
    return true;
  end if;

  if p_provider = 'woovi' and p_profile_patch ? '_membership_paid_until' then
    v_requested_paid_until := nullif(p_profile_patch->>'_membership_paid_until', '')::timestamptz;
  end if;

  -- 0182: an installment of a Pix Automático subscription other than the first (the webhook sets
  -- `_membership_renewal`) buys the month after the running period. The grant key claimed above
  -- makes it count once. A lapsed period restarts from the payment, and never ends before one
  -- calendar month from now(), whatever the request says.
  v_renewal := p_provider = 'woovi' and coalesce(p_profile_patch->>'_membership_renewal', '') = 'true';
  if v_renewal then
    v_renewal_floor := greatest(
      v_requested_paid_until,
      (now() at time zone 'UTC' + interval '1 month') at time zone 'UTC'
    );
  end if;

  if coalesce(p_lifetime, false) then
    v_paid_until := v_lifetime_until;
  elsif v_profile.paid_until = v_lifetime_until then
    -- A lifetime clock never moves. Extending it would break lifetime detection.
    v_paid_until := v_lifetime_until;
  elsif v_profile.paid is true and v_profile.paid_until is null then
    -- A never-expiring member keeps an open member clock. Stripe members carry no paid_until, so a
    -- timed grant (a gift, or a patron month) must leave the clock open instead of closing it in 33
    -- days. The patron clock below still extends normally.
    v_paid_until := null;
  elsif coalesce(p_profile_patch->>'_membership_patron_until_sync', '') = 'true'
    and v_profile.paid_until is not null
    and v_profile.paid_until > now() then
    -- A pro-rata upgrade buys only the rest of the running cycle. The member subscription keeps
    -- renewing this clock, so the upgrade must not hand out another 33 free member days.
    v_paid_until := v_profile.paid_until;
  elsif v_renewal then
    -- One calendar month after the running period, with the three-day grace kept after it (the
    -- grace of wooviRecurringPeriod in _shared/woovi.ts). A null clock (no access yet) takes the floor.
    v_paid_until := greatest(
      v_renewal_floor,
      ((v_profile.paid_until at time zone 'UTC') - interval '3 days' + interval '1 month' + interval '3 days')
        at time zone 'UTC'
    );
  elsif v_requested_paid_until is not null and v_requested_paid_until > now() then
    v_paid_until := greatest(now(), coalesce(v_profile.paid_until, now()), v_requested_paid_until);
  else
    v_paid_until := greatest(now(), coalesce(v_profile.paid_until, now()))
      + make_interval(secs => p_access_seconds);
  end if;

  if p_tier <> 'patron' then
    v_patron_until := v_profile.patron_until;
  elsif coalesce(p_lifetime, false) then
    v_patron_until := v_lifetime_until;
  elsif v_profile.patron_until = v_lifetime_until then
    v_patron_until := v_lifetime_until;
  elsif coalesce(p_profile_patch->>'_membership_patron_until_sync', '') = 'true'
    and v_profile.paid_until is not null
    and v_profile.paid_until <> v_lifetime_until
    and v_profile.paid_until > now() then
    -- A pro-rata upgrade buys the REST of the running member cycle, not another full month. The
    -- credit already paid for those days, so the patron clock simply matches the member clock.
    v_patron_until := greatest(coalesce(v_profile.patron_until, v_profile.paid_until), v_profile.paid_until);
  elsif v_renewal then
    -- A patron installment renews the patron clock by the same rule.
    v_patron_until := greatest(
      v_renewal_floor,
      ((v_profile.patron_until at time zone 'UTC') - interval '3 days' + interval '1 month' + interval '3 days')
        at time zone 'UTC'
    );
  else
    v_requested_patron_until := nullif(p_profile_patch->>'_membership_patron_until', '')::timestamptz;
    if v_requested_patron_until is not null and v_requested_patron_until > now() then
      v_patron_until := greatest(now(), coalesce(v_profile.patron_until, now()), v_requested_patron_until);
    else
      v_patron_until := greatest(now(), coalesce(v_profile.patron_until, now()))
        + make_interval(secs => p_access_seconds);
    end if;
  end if;

  update public.profiles set
    paid = true,
    paid_until = v_paid_until,
    patron_until = v_patron_until,
    renews_at = coalesce(p_renews_at, renews_at),
    asaas_customer_id = coalesce(nullif(p_profile_patch->>'asaas_customer_id', ''), asaas_customer_id),
    asaas_subscription_id = coalesce(nullif(p_profile_patch->>'asaas_subscription_id', ''), asaas_subscription_id),
    asaas_checkout_id = coalesce(nullif(p_profile_patch->>'asaas_checkout_id', ''), asaas_checkout_id),
    abacatepay_customer_id = coalesce(nullif(p_profile_patch->>'abacatepay_customer_id', ''), abacatepay_customer_id),
    abacatepay_subscription_id = coalesce(nullif(p_profile_patch->>'abacatepay_subscription_id', ''), abacatepay_subscription_id),
    abacatepay_checkout_id = coalesce(nullif(p_profile_patch->>'abacatepay_checkout_id', ''), abacatepay_checkout_id),
    woovi_customer_id = coalesce(nullif(p_profile_patch->>'woovi_customer_id', ''), woovi_customer_id),
    woovi_subscription_id = case
      when nullif(p_profile_patch->>'woovi_subscription_id', '') is null then woovi_subscription_id
      when woovi_subscription_id is null
        or woovi_subscription_id = nullif(p_profile_patch->>'woovi_subscription_id', '')
        or woovi_canceled is true
        then nullif(p_profile_patch->>'woovi_subscription_id', '')
      else woovi_subscription_id
    end,
    woovi_charge_id = coalesce(nullif(p_profile_patch->>'woovi_charge_id', ''), woovi_charge_id),
    asaas_canceled = case
      when p_profile_patch ? 'asaas_canceled' then (p_profile_patch->>'asaas_canceled')::boolean
      else asaas_canceled
    end,
    abacatepay_canceled = case
      when p_profile_patch ? 'abacatepay_canceled' then (p_profile_patch->>'abacatepay_canceled')::boolean
      else abacatepay_canceled
    end,
    woovi_canceled = case
      when p_profile_patch ? 'woovi_canceled'
        and (
          nullif(p_profile_patch->>'woovi_subscription_id', '') is null
          or woovi_subscription_id is null
          or woovi_subscription_id = nullif(p_profile_patch->>'woovi_subscription_id', '')
          or woovi_canceled is true
        ) then (p_profile_patch->>'woovi_canceled')::boolean
      else woovi_canceled
    end
  where id = p_user_id;

  -- A promo sale counts in the same transaction. A race that oversells never blocks a paid grant.
  v_promo_key := nullif(p_profile_patch->>'_membership_promo_key', '');
  if coalesce(p_lifetime, false) and v_promo_key is not null then
    update public.membership_promos set sold = sold + 1
    where key = v_promo_key
    returning * into v_promo;
    if found and v_promo.sold > v_promo.quota then
      raise notice 'membership promo % oversold: % of %', v_promo_key, v_promo.sold, v_promo.quota;
    end if;
  end if;

  return true;
end;
$$;

revoke execute on function public.grant_billing_entitlement(
  text, text, text, text, uuid, integer, timestamptz, jsonb, text, boolean
) from public, anon, authenticated;
grant execute on function public.grant_billing_entitlement(
  text, text, text, text, uuid, integer, timestamptz, jsonb, text, boolean
) to service_role;

-- ---------------------------------------------------------------------------
-- 2. The guard: a paid installment that did not extend the access is repaired.

create function public.repair_woovi_renewal_gaps(p_limit integer default 50)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_gap record;
  v_profile public.profiles%rowtype;
  v_target timestamptz;
  v_paid_until timestamptz;
  v_patron_until timestamptz;
  v_repaired jsonb := '[]'::jsonb;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 500 then
    raise exception 'invalid woovi renewal repair' using errcode = '22000';
  end if;

  for v_gap in
    with latest as (
      -- The newest installment granted to each account. Its month covers the older ones.
      select distinct on (event.user_id)
        event.user_id,
        event.grant_key,
        event.created_at as granted_at,
        audit.created_at as audited_at,
        audit.subscription_id,
        coalesce(audit.tier, 'member') as tier
      from public.billing_webhook_events event
      left join public.billing_attempts audit
        on audit.provider = 'woovi'
       and audit.attempt_key = 'payment:' || substr(event.grant_key, length('installment:') + 1)
      where event.provider = 'woovi'
        and event.grant_key like 'installment:%'
        and event.user_id is not null
        and event.created_at > now() - interval '45 days'
      order by event.user_id, event.created_at desc, event.grant_key desc
    ), anchored as (
      -- The month runs from the grant, except for the first installment of a subscription: its grant
      -- counts the month from the payment (the installment's createdAt, kept as created_at of its
      -- payment audit row), so a grant days after the payment (webhook lost, reconcile late) is no
      -- gap. A renewal never takes its audit date: the rows written before 0182 hold the
      -- installment's createdAt, inside the month already paid.
      select latest.*,
        case
          when latest.subscription_id is not null and not exists (
            select 1
            from public.billing_webhook_events other
            join public.billing_attempts other_audit
              on other_audit.provider = 'woovi'
             and other_audit.attempt_key = 'payment:' || substr(other.grant_key, length('installment:') + 1)
            where other.provider = 'woovi'
              and other.grant_key like 'installment:%'
              and other.user_id = latest.user_id
              and other.grant_key <> latest.grant_key
              and other_audit.subscription_id = latest.subscription_id
          ) then least(latest.granted_at, latest.audited_at)
          else latest.granted_at
        end as month_from
      from latest
    ), due as (
      select anchored.*,
        ((anchored.month_from at time zone 'UTC') + interval '1 month') at time zone 'UTC' as covered_until,
        ((anchored.month_from at time zone 'UTC') + interval '1 month' + interval '3 days') at time zone 'UTC' as target
      from anchored
    )
    -- A null paid_until with paid = true is an open member clock; a lifetime clock (2999) is never
    -- short of a month.
    select due.*
    from due
    join public.profiles profile on profile.id = due.user_id
    where due.target > now()
      and profile.paid is true
      and (
        profile.paid_until < due.covered_until
        or (due.tier = 'patron' and coalesce(profile.patron_until, '-infinity'::timestamptz) < due.covered_until)
      )
    order by due.granted_at, due.user_id
    limit p_limit
  loop
    -- Check again under the lock: a grant may have landed since the scan.
    select * into v_profile from public.profiles where id = v_gap.user_id for update;
    if not found or v_profile.paid is not true then
      continue;
    end if;
    v_target := v_gap.target;
    v_paid_until := v_profile.paid_until;
    if v_paid_until < v_gap.covered_until then
      v_paid_until := v_target;
    end if;
    v_patron_until := v_profile.patron_until;
    if v_gap.tier = 'patron' and coalesce(v_patron_until, '-infinity'::timestamptz) < v_gap.covered_until then
      v_patron_until := v_target;
    end if;
    if v_paid_until is not distinct from v_profile.paid_until
      and v_patron_until is not distinct from v_profile.patron_until then
      continue;
    end if;

    update public.profiles set
      paid_until = v_paid_until,
      patron_until = v_patron_until,
      renews_at = greatest(renews_at, v_gap.covered_until)
    where id = v_gap.user_id;

    raise warning '[woovi-renewal-gap] user % installment % granted % (month from %) did not extend the access: paid_until % -> %, patron_until % -> %',
      v_gap.user_id, v_gap.grant_key, v_gap.granted_at, v_gap.month_from,
      v_profile.paid_until, v_paid_until, v_profile.patron_until, v_patron_until;
    v_repaired := v_repaired || jsonb_build_array(jsonb_build_object(
      'userId', v_gap.user_id,
      'grantKey', v_gap.grant_key,
      'tier', v_gap.tier,
      'grantedAt', v_gap.granted_at,
      'monthFrom', v_gap.month_from,
      'paidUntilBefore', v_profile.paid_until,
      'paidUntilAfter', v_paid_until,
      'patronUntilBefore', v_profile.patron_until,
      'patronUntilAfter', v_patron_until
    ));
  end loop;
  return v_repaired;
end;
$$;

revoke all on function public.repair_woovi_renewal_gaps(integer) from public, anon, authenticated;
grant execute on function public.repair_woovi_renewal_gaps(integer) to service_role;

commit;
