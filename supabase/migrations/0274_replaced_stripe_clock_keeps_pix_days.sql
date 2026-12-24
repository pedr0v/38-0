-- Three cases the saved end of 0273 did not reach.
--
-- 1. A Stripe member pays a Pix month and then a Patrono that ends the Stripe subscription.
--    `settle_replaced_stripe_clock` (0214) closed the open clock at the Patrono end plus the Stripe
--    days left, and the Pix month was lost: 33 days of Pix, 33 of Patrono and 10 of Stripe gave 43
--    days, not 76. It now counts from the later of the Patrono end and the saved end.
--
-- 2. Stripe closes the clock at the saved end, and an active event of the same second arrives after
--    it. `paid` stays true through that close, so the event read as already applied and was refused:
--    a subscription that charges had a clock that ends. The close now leaves its second on its own
--    row of `billing_webhook_events` (`stripe_closed_at`), and only an active event of that second
--    passes. The mark goes away when the clock opens again, or when the subscription is replaced.
--    Dates alone cannot tell the cases apart: a settlement with no Stripe day left also ends the
--    clock at the saved end.
--
-- 3. A Stripe Patrono pays a Patrono on another rail. Its period goes after the Stripe days on the
--    Patrono clock, while the saved end counted it from the payment: paid on day 10, the Patrono went
--    to day 66 and Stripe closed the access on day 43, and the Patrono with it. The saved end is now
--    the later of the two clocks as that payment leaves them. A Patrono only Stripe paid, a member
--    payment on top of it and a gift save what they did.
--
-- Everything else in the two functions is 0273 and 0214 as they were. It needs 0273 applied first
-- and no deploy: signatures, answers and the fields stripe-webhook sends are the same.
--
-- Replayable: `create or replace` keeps the grants of the functions.
alter table public.billing_webhook_events
  add column if not exists stripe_closed_at bigint;

comment on column public.billing_webhook_events.stripe_closed_at is
  'The second (Stripe `created`) of the event of this row, while the member clock it closed at the saved end stays closed. Null on every other row (0274).';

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
  v_takes_mandate boolean;
  v_open_clock boolean;
  v_member_clock timestamptz;
  v_saved_until timestamptz;
  v_saved_renews_at timestamptz;
  v_stands_on_saved boolean;
  v_keeps_saved boolean;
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

  -- 0273: the end saved by the payments that found the clock open. The clock stands on it while
  -- Stripe holds it open, and after Stripe closed it there. A clock anything else moved does not.
  select event.access_until, event.access_renews_at
    into v_saved_until, v_saved_renews_at
  from public.billing_webhook_events event
  where event.user_id = p_user_id and event.access_until is not null
  order by event.access_until desc, event.access_renews_at desc nulls last
  limit 1;
  v_open_clock := v_profile.paid is true and v_profile.paid_until is null;
  v_stands_on_saved := v_open_clock
    or coalesce(v_profile.paid is true and v_profile.paid_until = v_saved_until, false);

  if p_provider = 'stripe' then
    if v_profile.stripe_event_created_at is not null
       and v_event_created < v_profile.stripe_event_created_at then
      return false;
    end if;
    if v_profile.stripe_event_created_at is not null
       and v_event_created = v_profile.stripe_event_created_at then
      if v_paid is true then
        -- 0274: after a close at the saved end the row still reads as paid. Only the mark of that
        -- close, made in this same second, tells it from a clock that Stripe already holds open.
        if v_profile.paid is true and not (v_stands_on_saved and exists (
          select 1 from public.billing_webhook_events event
          where event.user_id = p_user_id and event.stripe_closed_at = v_event_created
        )) then return false; end if;
      else
        if v_profile.paid is not true then return false; end if;
      end if;
    end if;

    -- 0273: Stripe ends its access, and days paid on another rail are still ahead.
    v_keeps_saved := v_paid is false
      and v_stands_on_saved
      and coalesce(v_saved_until > now(), false);

    -- 0272: stripe-webhook takes back a checkout it granted before reading its subscription. Another
    -- payment may have come in since it looked at the profile, and only such a payment fills
    -- `renews_at` while the row still stands at that event: the access is then paid for, and stays.
    if v_paid is false
       and not v_keeps_saved
       and coalesce(p_profile_patch->>'_stripe_unless_renewing', '') = 'true'
       and v_profile.renews_at is not null then
      return false;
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
      paid = case when v_preserve_membership or v_keeps_saved then paid else v_paid end,
      -- 0188: a timed member clock that already ended no longer keeps a paying Stripe account out.
      -- 0273: nor does the saved end, once Stripe charges again.
      paid_until = case
        when v_keeps_saved then v_saved_until
        when v_paid is true and paid_until is not null
          and (paid_until <= now() or v_stands_on_saved) then null
        else paid_until
      end,
      renews_at = case when v_keeps_saved then v_saved_renews_at else p_renews_at end,
      patron_until = v_patron_until,
      stripe_customer_id = coalesce(
        nullif(p_profile_patch->>'stripe_customer_id', ''),
        stripe_customer_id
      ),
      stripe_event_created_at = v_event_created
    where id = p_user_id;
    if v_keeps_saved then
      update public.billing_webhook_events set stripe_closed_at = v_event_created
      where provider = p_provider and grant_key = p_grant_key;
    elsif v_paid is true then
      update public.billing_webhook_events set stripe_closed_at = null
      where user_id = p_user_id and stripe_closed_at is not null;
    end if;
    return true;
  end if;

  if p_provider = 'woovi' and p_profile_patch ? '_membership_paid_until' then
    v_requested_paid_until := nullif(p_profile_patch->>'_membership_paid_until', '')::timestamptz;
  end if;

  -- 0224: the first installment of a Patrono Pix Automático mandate whose checkout opened while the
  -- account paid the membership on another mandate (woovi-checkout names that one on the attempt,
  -- and the payment sends it as `_woovi_replaces`). The new mandate takes its place on the profile,
  -- and the payment code then cancels the member one at Woovi. Only while the profile still points
  -- at the mandate the checkout named and that one still runs: a newer mandate keeps its place, and
  -- a member payment never moves the profile off a running mandate. The grant key claimed above
  -- makes a replay of the installment change nothing.
  v_takes_mandate := p_provider = 'woovi'
    and coalesce(p_tier, 'member') = 'patron'
    and nullif(p_profile_patch->>'woovi_subscription_id', '') is not null
    and v_profile.woovi_canceled is not true
    and v_profile.woovi_subscription_id is not null
    and v_profile.woovi_subscription_id = nullif(p_profile_patch->>'_woovi_replaces', '');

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

  -- 0273: an open clock counts from the saved end, which this payment then moves.
  v_member_clock := case when v_open_clock then v_saved_until else v_profile.paid_until end;
  if coalesce(p_lifetime, false) then
    v_paid_until := v_lifetime_until;
  elsif v_profile.paid_until = v_lifetime_until then
    -- A lifetime clock never moves. Extending it would break lifetime detection.
    v_paid_until := v_lifetime_until;
  elsif coalesce(p_profile_patch->>'_membership_patron_until_sync', '') = 'true'
    and v_member_clock is not null
    and v_member_clock > now() then
    -- A pro-rata upgrade buys only the rest of the running cycle. The member subscription keeps
    -- renewing this clock, so the upgrade must not hand out another 33 free member days.
    v_paid_until := v_member_clock;
  elsif v_renewal then
    -- One calendar month after the running period, with the three-day grace kept after it (the
    -- grace of wooviRecurringPeriod in _shared/woovi.ts). A null clock (no access yet) takes the floor.
    v_paid_until := greatest(
      v_renewal_floor,
      ((v_member_clock at time zone 'UTC') - interval '3 days' + interval '1 month' + interval '3 days')
        at time zone 'UTC'
    );
  elsif v_requested_paid_until is not null and v_requested_paid_until > now() then
    v_paid_until := greatest(now(), coalesce(v_member_clock, now()), v_requested_paid_until);
  else
    v_paid_until := greatest(now(), coalesce(v_member_clock, now()))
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

  -- 0274: a Patrono paid while the clock is open may end after it, behind the days of a Stripe Patrono.
  -- The saved end covers it, since a Patrono needs the member access. A Patrono period that Stripe adds
  -- later does not move it.
  if v_stands_on_saved
     and v_paid_until <> v_lifetime_until
     and (p_provider <> 'woovi' or nullif(p_profile_patch->>'woovi_charge_id', '') is not null) then
    update public.billing_webhook_events set
      access_until = case
        when v_open_clock and p_tier = 'patron' and v_patron_until <> v_lifetime_until
          then greatest(v_paid_until, v_patron_until)
        else v_paid_until
      end,
      access_renews_at = coalesce(p_renews_at, v_saved_renews_at)
    where provider = p_provider and grant_key = p_grant_key;
  end if;
  if v_open_clock and coalesce(p_lifetime, false) is false then
    -- A never-expiring member keeps an open member clock. Stripe members carry no paid_until, so a
    -- timed grant (a gift, or a patron month) must leave the clock open instead of closing it in 33
    -- days. The patron clock below still extends normally.
    v_paid_until := null;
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
      -- 0224: a Patrono mandate takes the place of the member mandate its checkout named.
      when v_takes_mandate then nullif(p_profile_patch->>'woovi_subscription_id', '')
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

create or replace function public.settle_replaced_stripe_clock(
  p_user_id uuid,
  p_stripe_customer_id text,
  p_paid_through timestamptz default null
)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_lifetime_until timestamptz := public.membership_lifetime_until();
  v_until timestamptz;
  v_saved_until timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or nullif(btrim(p_stripe_customer_id), '') is null then
    raise exception 'invalid stripe clock settlement' using errcode = '22000';
  end if;

  select * into v_profile
  from public.profiles
  where id = p_user_id
  for update;
  -- Never the clock of an account that does not name the customer whose subscription ended.
  if not found or v_profile.stripe_customer_id is distinct from p_stripe_customer_id then
    return null;
  end if;

  -- 0274: this subscription is over for good, so none of its late events opens the clock again.
  update public.billing_webhook_events set stripe_closed_at = null
  where user_id = p_user_id and stripe_closed_at is not null;

  if v_profile.paid is not true or v_profile.paid_until is not null then
    -- A timed clock, or no access at all: nothing was left open, and no clock is written.
    update public.profiles set stripe_canceled = true
    where id = p_user_id and stripe_canceled is not true;
    return v_profile.paid_until;
  end if;

  -- 0274: the saved end (0273) already counts every payment made on the open clock, the Patrono
  -- among them. So the later of the two is the base, never their sum.
  select max(event.access_until) into v_saved_until
  from public.billing_webhook_events event
  where event.user_id = p_user_id;

  -- The time paid on the Brazilian rails, then the days Stripe was paid for and did not deliver.
  v_until := least(
    v_lifetime_until,
    greatest(coalesce(v_profile.patron_until, now()), coalesce(v_saved_until, now()), now())
      + greatest(coalesce(p_paid_through, now()) - now(), interval '0')
  );
  update public.profiles set
    paid_until = v_until,
    stripe_canceled = true
  where id = p_user_id;
  return v_until;
end;
$$;
