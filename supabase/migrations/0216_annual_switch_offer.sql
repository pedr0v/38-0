-- The annual plan offered to a member who pays the monthly membership (card t_c79c342a, item 6 of the
-- conversion study t_5cbb1dde): "12 meses pelo preço de 9". It is the annual card plan that already
-- exists (`card-annual`, R$90 a year), offered after the second monthly payment. No price, plan or
-- checkout is new; no email is sent by this migration.
--
-- 1. public.membership_annual_switch_offers: one row per account that saw the offer on the website
--    (Minha assinatura, the account drawer): first and last view, the clicks, the dismissal. Server
--    only: the browser writes through membership_annual_switch_event().
-- 2. public.membership_annual_switch_state(profile, at): the one rule of who gets the offer. Every
--    reader asks it: the website card, the email candidates and the email claim. An account gets it
--    while all of this holds:
--    - the offer has started: 28/11/2026 00:00 in Brasília, or later while a Black Friday 2026
--      window is still open (membership_annual_switch_starts_at(): extending the Black moves it);
--    - a member on a timed clock (no lifetime, no open clock), not a Patrono;
--    - it pays the membership every month on a website rail that the annual card plan ends after its
--      payment: a PIX Automático mandate (Woovi) or a card subscription (Asaas), still renewing. No
--      store subscription, no Stripe, no AbacatePay subscription;
--    - the newest payment of that rail is a monthly member payment (`pix-recurring` or `card`): an
--      annual subscription or a Patrono plan is not offered the annual;
--    - the account made at least two monthly member payments (public.billing_payments, one row per
--      payment); the time of the second one is answered;
--    - it did not dismiss the offer in the last 90 days.
-- 3. membership_annual_switch_offer() / membership_annual_switch_event(): the website card. The answer
--    names the plan (`card-annual`) and the two catalog prices; the client never prices anything.
-- 4. The email `annual-switch-v1`: one per account, from the 3rd day after the second monthly payment
--    (email_annual_switch_candidates). A sales email: confirmed address, no school address, the 10%
--    control group and the cooldowns of 0192. claim_email_send asks the rule again before the send:
--    copy of the 0192 body where a member is refused, except for this campaign, which asks
--    membership_annual_switch_state() instead.
-- 5. membership_annual_switch_report(): who saw, clicked, dismissed, got the email (or was held out),
--    and who paid the annual plan after it.
--
-- How the switch never charges twice nor loses a day (no SQL of this file takes part in it):
-- - asaas-checkout (same PR) charges the annual today when it takes the place of a rail that still
--   charges, instead of deferring the first charge to the end of the paid period: that rail would
--   charge once more before a deferred date;
-- - the annual card payment adds its 370 days after the end of the paid period (Asaas grant,
--   grant_billing_entitlement: greatest(now, paid_until) + the period);
-- - asaas-checkout names the monthly card subscription and the PIX Automático mandate the account pays
--   on (`context.replaces`); after the first annual payment is granted, the card subscription is
--   removed at Asaas with its pending charges (replaceCardSubscription, #130) and the member mandate is
--   cancelled at Woovi (replacePixMandate, #140), with a pending row and the scheduled retry when a
--   provider refuses.
--
-- Rollout: this migration, then the Edge Functions email-automation (it asks
-- email_annual_switch_candidates) and asaas-checkout, then the website. The website card answers null
-- until this migration is applied, and everything answers nothing before 28/11/2026 in Brasília.
begin;

-- ---------------------------------------------------------------------------
-- 1. What the website recorded.

create table public.membership_annual_switch_offers (
  user_id uuid primary key references auth.users (id) on delete cascade,
  first_seen_at timestamptz,
  last_seen_at timestamptz,
  seen_count integer not null default 0 check (seen_count >= 0),
  first_surface text check (first_surface is null or first_surface in ('subscription', 'account_drawer')),
  first_clicked_at timestamptz,
  last_clicked_at timestamptz,
  click_count integer not null default 0 check (click_count >= 0),
  dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.membership_annual_switch_offers is
  'The annual plan offered to monthly members (0216): views, clicks and the dismissal of each account. Server only.';

alter table public.membership_annual_switch_offers enable row level security;
revoke all on public.membership_annual_switch_offers from public, anon, authenticated;
grant select, insert, update, delete on public.membership_annual_switch_offers to service_role;

-- ---------------------------------------------------------------------------
-- 2. The rule.

-- When the offer starts: after the Black Friday 2026 (0178), so the two offers never mix. An operator
-- who extends the Black windows moves the start with them; closing them early does not bring it forward.
create function public.membership_annual_switch_starts_at()
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select greatest(
    timestamptz '2026-11-28 03:00:00+00',
    coalesce(
      (select max(promo.ends_at) from public.membership_promos promo where promo.key like 'black-2026-%'),
      '-infinity'::timestamptz
    )
  );
$$;

revoke all on function public.membership_annual_switch_starts_at() from public, anon, authenticated;
grant execute on function public.membership_annual_switch_starts_at() to service_role;

-- The monthly member plans the offer replaces.
create function public.membership_annual_switch_monthly_plan(p_plan text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_plan in ('card', 'pix-recurring'), false);
$$;

revoke all on function public.membership_annual_switch_monthly_plan(text) from public, anon, authenticated;

-- The rail the offer replaces and when the account made its second monthly member payment. No row
-- when the account does not get the offer at p_at. Reads public.billing_payments, which only
-- service_role reads: callers are security definer functions owned by postgres.
create function public.membership_annual_switch_state(p public.profiles, p_at timestamptz)
returns table (rail text, second_paid_at timestamptz)
language plpgsql
stable
set search_path = ''
as $$
declare
  v_rail text;
  v_provider text;
  v_subscription text;
  v_newest_plan text;
  v_second timestamptz;
begin
  if p.id is null or p_at is null or p_at < public.membership_annual_switch_starts_at() then
    return;
  end if;
  -- A member on a timed clock that is not a Patrono, and no subscription the annual plan leaves running.
  if p.paid is not true
    or p.paid_until is null
    or p.paid_until <= p_at
    or p.paid_until = public.membership_lifetime_until()
    or coalesce(p.patron_until > p_at, false)
    or p.native_store_platform is not null
    or public.membership_store_subscription_renews(p, p_at)
    or (p.abacatepay_subscription_id is not null and p.abacatepay_canceled is not true) then
    return;
  end if;
  if p.woovi_subscription_id is not null and p.woovi_canceled is not true then
    v_rail := 'woovi-pix-recurring';
    v_provider := 'woovi';
    v_subscription := p.woovi_subscription_id;
  elsif p.asaas_subscription_id is not null and p.asaas_canceled is not true then
    v_rail := 'asaas-card';
    v_provider := 'asaas';
    v_subscription := p.asaas_subscription_id;
  else
    return;
  end if;

  -- What the rail bills now: its newest payment. A card subscription keeps its id when Asaas moves
  -- its price, and the profile records no plan for a plain one, so the payment says it.
  select pay.plan into v_newest_plan
  from public.billing_payments pay
  where pay.user_id = p.id and pay.provider = v_provider and pay.subscription_id = v_subscription
    and pay.paid_at <= p_at
  order by pay.paid_at desc, pay.payment_key desc
  limit 1;
  if not public.membership_annual_switch_monthly_plan(v_newest_plan) then
    return;
  end if;

  select pay.paid_at into v_second
  from public.billing_payments pay
  where pay.user_id = p.id and pay.provider in ('asaas', 'woovi')
    and public.membership_annual_switch_monthly_plan(pay.plan)
    and pay.paid_at <= p_at
  order by pay.paid_at, pay.payment_key
  offset 1
  limit 1;
  if v_second is null then
    return;
  end if;

  if exists (
    select 1 from public.membership_annual_switch_offers offer
    where offer.user_id = p.id and offer.dismissed_at > p_at - interval '90 days'
  ) then
    return;
  end if;

  rail := v_rail;
  second_paid_at := v_second;
  return next;
end;
$$;

revoke all on function public.membership_annual_switch_state(public.profiles, timestamptz) from public, anon, authenticated;
grant execute on function public.membership_annual_switch_state(public.profiles, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 3. The website card.

-- The offer of the caller, or null. The plan is the annual card plan; the prices come from the catalog.
create function public.membership_annual_switch_offer()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_state record;
  v_annual numeric;
  v_monthly numeric;
begin
  if v_user is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    return null;
  end if;
  select * into v_profile from public.profiles where id = v_user;
  if not found then
    return null;
  end if;
  select * into v_state from public.membership_annual_switch_state(v_profile, now()) limit 1;
  if v_state.rail is null then
    return null;
  end if;
  select catalog.amount into v_annual from public.membership_plan_catalog() catalog where catalog.plan = 'card-annual';
  select catalog.amount into v_monthly from public.membership_plan_catalog() catalog
  where catalog.plan = case v_state.rail when 'woovi-pix-recurring' then 'pix-recurring' else 'card' end;
  if v_annual is null or v_monthly is null or v_monthly <= 0 then
    return null;
  end if;
  return jsonb_build_object(
    'plan', 'card-annual',
    'rail', v_state.rail,
    'annualBrl', v_annual,
    'monthlyBrl', v_monthly,
    'paidUntil', v_profile.paid_until
  );
end;
$$;

revoke all on function public.membership_annual_switch_offer() from public, anon;
grant execute on function public.membership_annual_switch_offer() to authenticated;

-- What the caller did with the card: 'seen', 'clicked' or 'dismissed', on one surface. Only while the
-- offer applies to the caller; true when it was recorded. A dismissal hides the card for 90 days.
create function public.membership_annual_switch_event(p_event text, p_surface text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_now timestamptz := now();
begin
  if v_user is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'annual-switch-sign-in-required' using errcode = '42501';
  end if;
  if p_event is null or p_event not in ('seen', 'clicked', 'dismissed')
    or p_surface is null or p_surface not in ('subscription', 'account_drawer') then
    raise exception 'annual-switch-invalid-event' using errcode = '22023';
  end if;
  select * into v_profile from public.profiles where id = v_user;
  if not found or not exists (select 1 from public.membership_annual_switch_state(v_profile, v_now)) then
    return false;
  end if;

  insert into public.membership_annual_switch_offers as offer (
    user_id, first_seen_at, last_seen_at, seen_count, first_surface,
    first_clicked_at, last_clicked_at, click_count, dismissed_at, created_at, updated_at
  ) values (
    v_user,
    case when p_event = 'seen' then v_now end,
    case when p_event = 'seen' then v_now end,
    case when p_event = 'seen' then 1 else 0 end,
    case when p_event = 'seen' then p_surface end,
    case when p_event = 'clicked' then v_now end,
    case when p_event = 'clicked' then v_now end,
    case when p_event = 'clicked' then 1 else 0 end,
    case when p_event = 'dismissed' then v_now end,
    v_now,
    v_now
  )
  on conflict (user_id) do update set
    first_seen_at = case when p_event = 'seen' then coalesce(offer.first_seen_at, v_now) else offer.first_seen_at end,
    last_seen_at = case when p_event = 'seen' then v_now else offer.last_seen_at end,
    seen_count = offer.seen_count + case when p_event = 'seen' then 1 else 0 end,
    first_surface = coalesce(offer.first_surface, case when p_event = 'seen' then p_surface end),
    first_clicked_at = case when p_event = 'clicked' then coalesce(offer.first_clicked_at, v_now) else offer.first_clicked_at end,
    last_clicked_at = case when p_event = 'clicked' then v_now else offer.last_clicked_at end,
    click_count = offer.click_count + case when p_event = 'clicked' then 1 else 0 end,
    dismissed_at = case when p_event = 'dismissed' then v_now else offer.dismissed_at end,
    updated_at = v_now;
  return true;
end;
$$;

revoke all on function public.membership_annual_switch_event(text, text) from public, anon;
grant execute on function public.membership_annual_switch_event(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. The email.

-- The accounts the email annual-switch-v1 is due to: the offer applies, the second monthly payment is
-- at least 3 days old, and the account never got the email (nor was held out of it). A sales email:
-- a confirmed address, no school address, no unsubscribed account, and the cooldown of 0192.
create function public.email_annual_switch_candidates(p_limit integer default 100)
returns table (user_id uuid, email text, language text, attempted_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if now() < public.membership_annual_switch_starts_at() then
    return;
  end if;

  return query
  select auth_user.id,
    btrim(auth_user.email)::text,
    case when auth_user.raw_user_meta_data ->> 'language' in ('en', 'es') then 'en' else 'pt' end,
    state.second_paid_at + interval '3 days'
  from public.profiles profile
  join auth.users auth_user on auth_user.id = profile.id
  cross join lateral public.membership_annual_switch_state(profile, now()) state
  where profile.paid is true
    and profile.paid_until > now()
    and ((profile.woovi_subscription_id is not null and profile.woovi_canceled is not true)
      or (profile.asaas_subscription_id is not null and profile.asaas_canceled is not true))
    and state.second_paid_at <= now() - interval '3 days'
    and nullif(btrim(auth_user.email), '') is not null
    and auth_user.email_confirmed_at is not null
    and not public.email_is_school_address(auth_user.email)
    and not exists (
      select 1 from public.email_suppressions suppression where suppression.user_id = profile.id
    )
    and not exists (
      select 1 from public.email_sends send
      where send.user_id = profile.id
        and send.campaign = 'annual-switch-v1'
        and (
          send.status in ('sent', 'holdout')
          or send.dead_lettered_at is not null
          or (send.status = 'failed' and coalesce(send.next_attempt_at, now()) > now())
          or (send.status = 'pending' and send.claimed_at >= now() - interval '15 minutes')
        )
    )
    and not exists (
      select 1 from public.email_sends recent
      where recent.user_id = profile.id
        and recent.campaign <> 'annual-switch-v1'
        and (
          (recent.status in ('sent', 'holdout')
            and recent.sent_at >= now() - public.email_send_cooldown('annual-switch-v1', recent.campaign))
          or (recent.status = 'pending' and recent.claimed_at >= now() - interval '15 minutes')
        )
    )
  order by state.second_paid_at, auth_user.id
  limit greatest(1, least(coalesce(p_limit, 100), 400));
end;
$$;

revoke all on function public.email_annual_switch_candidates(integer) from public, anon, authenticated;
grant execute on function public.email_annual_switch_candidates(integer) to service_role;

-- ---------------------------------------------------------------------------
-- 4b. The claim, the last decision before a send. Copy of the 0192 body; the one change is marked
--     "0216:". A member is still refused by every other campaign but the Pix renewal reminder.

create or replace function public.claim_email_send(
  p_user_id uuid, p_campaign text, p_variant text default null
)
returns setof public.email_sends
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.email_sends%rowtype;
  v_email text;
  v_confirmed_at timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_user_id::text), 3801);
  if exists (select 1 from public.email_suppressions where user_id = p_user_id) then return; end if;
  select u.email, u.email_confirmed_at into v_email, v_confirmed_at
  from auth.users u where u.id = p_user_id;
  if v_confirmed_at is null or nullif(btrim(v_email), '') is null then return; end if;
  if not public.email_campaign_is_account_notice(p_campaign)
     and public.email_is_school_address(v_email) then
    return;
  end if;
  -- Recheck membership at the last possible point, not only during candidate selection.
  -- 0216: the annual offer goes to members, so it asks its own rule instead (the offer still
  -- applies: monthly rail, second payment, not dismissed).
  if p_campaign = 'annual-switch-v1' then
    if not exists (
      select 1 from public.profiles p
      cross join lateral public.membership_annual_switch_state(p, now()) state
      where p.id = p_user_id
    ) then return; end if;
  elsif p_campaign not like 'pix-renewal-v1:%' and exists (
    select 1 from public.profiles p where p.id = p_user_id and public.is_member(p)
  ) then return; end if;
  if exists (
    select 1 from public.email_sends send
    where send.user_id = p_user_id
      and send.campaign <> p_campaign
      and (
        (send.status in ('sent', 'holdout')
          and send.sent_at >= now() - public.email_send_cooldown(p_campaign, send.campaign))
        or (send.status = 'pending' and send.claimed_at >= now() - interval '15 minutes')
      )
  ) then
    return;
  end if;

  -- Control group (sales automations only: email_automation_holdout() is false for an account
  -- notice). Only a send that was never tried can enter it: a row that already exists may have
  -- reached the inbox.
  if public.email_automation_holdout(p_user_id, p_campaign) and not exists (
    select 1 from public.email_sends send
    where send.user_id = p_user_id and send.campaign = p_campaign
  ) then
    insert into public.email_sends (user_id, campaign, variant, status, claimed_at, sent_at, attempts)
    values (p_user_id, p_campaign, p_variant, 'holdout', null, now(), 0);
    return;
  end if;

  insert into public.email_sends (
    user_id, campaign, variant, status, claimed_at, sent_at, attempts,
    next_attempt_at, dead_lettered_at
  ) values (
    p_user_id, p_campaign, p_variant, 'pending', now(), now(), 0, null, null
  )
  on conflict (user_id, campaign) do update set
    status = 'pending',
    claimed_at = now(),
    variant = excluded.variant,
    next_attempt_at = null,
    last_error = null
  where public.email_sends.dead_lettered_at is null
    and public.email_sends.attempts < 5 and (
    (public.email_sends.status = 'failed'
      and coalesce(public.email_sends.next_attempt_at, '-infinity'::timestamptz) <= now())
    or (public.email_sends.status = 'pending'
      and public.email_sends.claimed_at < now() - interval '15 minutes')
  )
  returning * into v_row;
  if found then return next v_row; end if;
end;
$$;

revoke execute on function public.claim_email_send(uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_email_send(uuid, text, text) to service_role;


-- ---------------------------------------------------------------------------
-- 5. The report. Accounts, not events: who saw the card, clicked it, dismissed it, got the email or
--    was held out of it (the 10% control group of 0192), and among each group who paid the annual
--    card plan (`card-annual`, public.billing_payments) at or after that moment. `eligible_now` is
--    the audience of today.

create function public.membership_annual_switch_report()
returns table (
  eligible_now bigint,
  seen bigint,
  clicked bigint,
  dismissed bigint,
  emailed bigint,
  email_holdout bigint,
  accepted_seen bigint,
  accepted_clicked bigint,
  accepted_emailed bigint,
  accepted_holdout bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;

  return query
  with annual as (
    select pay.user_id, max(pay.paid_at) as last_paid_at
    from public.billing_payments pay
    where pay.plan = 'card-annual'
    group by pay.user_id
  ),
  email as (
    select send.user_id, send.status, send.sent_at
    from public.email_sends send
    where send.campaign = 'annual-switch-v1' and send.status in ('sent', 'holdout')
  ),
  audience as (
    select count(*) as total
    from public.profiles profile
    cross join lateral public.membership_annual_switch_state(profile, now()) state
    where profile.paid is true
      and profile.paid_until > now()
      and ((profile.woovi_subscription_id is not null and profile.woovi_canceled is not true)
        or (profile.asaas_subscription_id is not null and profile.asaas_canceled is not true))
  ),
  card as (
    select
      count(*) filter (where offer.first_seen_at is not null) as seen,
      count(*) filter (where offer.first_clicked_at is not null) as clicked,
      count(*) filter (where offer.dismissed_at is not null) as dismissed,
      count(*) filter (where offer.first_seen_at is not null and annual.last_paid_at >= offer.first_seen_at) as accepted_seen,
      count(*) filter (where offer.first_clicked_at is not null and annual.last_paid_at >= offer.first_clicked_at) as accepted_clicked
    from public.membership_annual_switch_offers offer
    left join annual on annual.user_id = offer.user_id
  ),
  mail as (
    select
      count(*) filter (where email.status = 'sent') as emailed,
      count(*) filter (where email.status = 'holdout') as email_holdout,
      count(*) filter (where email.status = 'sent' and annual.last_paid_at >= email.sent_at) as accepted_emailed,
      count(*) filter (where email.status = 'holdout' and annual.last_paid_at >= email.sent_at) as accepted_holdout
    from email
    left join annual on annual.user_id = email.user_id
  )
  select audience.total, card.seen, card.clicked, card.dismissed, mail.emailed, mail.email_holdout,
    card.accepted_seen, card.accepted_clicked, mail.accepted_emailed, mail.accepted_holdout
  from audience, card, mail;
end;
$$;

revoke all on function public.membership_annual_switch_report() from public, anon, authenticated;
grant execute on function public.membership_annual_switch_report() to service_role;

commit;
