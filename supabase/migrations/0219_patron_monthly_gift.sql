-- Patrono monthly gift: an active Patrono gives one month (30 days) of Membro, once per calendar
-- month (America/Sao_Paulo), to an account that is not a member. Free: no checkout, no money.
--
-- Rules (the server owns all of them; the client only asks):
--   giver      an active Patrono at the call: public.is_patron(profile), the rule of 0115.
--   allowance  one gift per Patrono per calendar month in São Paulo time. An unused month is lost:
--              nothing accumulates. public.patron_monthly_gifts holds one row per (Patrono, month);
--              its primary key is the guard, also against two calls at once.
--   recipient  a profile link, /u/<key|slug>, @slug or the bare value, cleaned by the client
--              (src/membershipGifts.ts parseGiftRecipient) and resolved here by
--              public.membership_gift_recipient (the lookup of the paid gift claim, 0115 / 0133).
--              Not the giver, and not a member at the call: no running member clock, no lifetime
--              clock, no store subscription, no Patrono clock.
--   grant      30 days on the recipient's member clock from now, as grant_billing_entitlement
--              writes a timed gift on a lapsed clock (paid = true, paid_until = now + period). The
--              row goes into public.membership_gifts (plan 'patron-monthly-gift', tier 'member'),
--              so the recipient gets the gift notice of the paid gift (membership_my_gifts,
--              GiftNotice) and the gift list of the subscription page.
--   refusals   answered as {ok: false, error: <code>} before anything is written:
--              patron-gift-not-patron, patron-gift-already-used, patron-gift-recipient-required,
--              patron-gift-recipient-not-found, patron-gift-self, patron-gift-recipient-member,
--              patron-gift-message-too-long. A call without a session raises not-authenticated.
--
-- Weekend League: the gifted month is free time, not a paid tier. public.membership_free_time
-- records the stretch of the member clock the gift adds, written BEFORE the profile UPDATE (the
-- 0139/0193 snapshot trigger fires inside that UPDATE), and public.weekend_paid_tier (re-created
-- from 0193, its only definition) leaves that time out exactly as it leaves out League prize time.
-- Without it the recipient would read as a paying member at the snapshot of the next edition and
-- could take the member Pix while holding only the gift.
--
-- Rollout: db push only. No Edge Function changes. The front end calls the two RPCs below.
begin;

-- ---------------------------------------------------------------------------
-- 1. Free time on a clock that nobody paid for. Today: the Patrono monthly gift.

create table public.membership_free_time (
  source_key text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  tier text not null check (tier in ('member', 'patron')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  check (starts_at < ends_at)
);
create index membership_free_time_user_idx on public.membership_free_time(user_id, tier, ends_at);
comment on table public.membership_free_time is
  'Stretches of the member clock (paid_until) or Patrono clock (patron_until) granted for free outside the Weekend League (the Patrono monthly gift, 0219). weekend_paid_tier leaves them out of the paid tier.';
alter table public.membership_free_time enable row level security;
revoke all on public.membership_free_time from public, anon, authenticated;
grant all on public.membership_free_time to service_role;

-- Copy of the 0193 body. The difference: the time left out of the paid tier also counts the free
-- time of membership_free_time, next to the League prize time.
create or replace function public.weekend_paid_tier(p public.profiles, p_at timestamptz)
returns text language sql stable set search_path = '' as $$
  select case
    when not coalesce(p.paid and (p.paid_until is null or p.paid_until > p_at), false) then null
    when extract(epoch from p.patron_until) - extract(epoch from p_at) > prize.patron_seconds then 'patron'
    when p.paid_until is null
      or extract(epoch from p.paid_until) - extract(epoch from p_at) > prize.member_seconds
      or public.membership_store_subscription_renews(p, p_at)
      or (public.membership_subscription_rail(p) = 'stripe-card' and p.renews_at > p_at) then 'member'
    else null
  end
  from (
    select
      coalesce(sum(extract(epoch from t.ends_at) - extract(epoch from greatest(t.starts_at, p_at))) filter (where t.tier = 'patron'), 0) as patron_seconds,
      coalesce(sum(extract(epoch from t.ends_at) - extract(epoch from greatest(t.starts_at, p_at))) filter (where t.tier = 'member'), 0) as member_seconds
    from (
      select w.tier, w.starts_at, w.ends_at from public.weekend_league_prize_time w
      where w.user_id = p.id and w.ends_at > p_at
      union all
      select f.tier, f.starts_at, f.ends_at from public.membership_free_time f
      where f.user_id = p.id and f.ends_at > p_at
    ) t
  ) prize
$$;
revoke all on function public.weekend_paid_tier(public.profiles, timestamptz) from public, anon, authenticated;
grant execute on function public.weekend_paid_tier(public.profiles, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 2. The gift recipient by a public identifier: a 64-hex user key or a multiplayer slug, as the
-- paid gift claim reads it (claim_woovi_checkout_attempt, 0115 section 7 and 0133). The claim keeps
-- its own copy for now: re-creating it here would collide with the open billing PRs that change it.

create function public.membership_gift_recipient(p_reference text)
returns table (user_id uuid, display_name text)
language sql
stable
set search_path = ''
as $$
  select profile.id,
    coalesce(nullif(btrim(profile.display_name), ''), left(coalesce(profile.user_key, ''), 8))
  from public.profiles profile
  where case
    when lower(btrim(coalesce(p_reference, ''))) ~ '^[0-9a-f]{64}$'
      then profile.user_key = lower(btrim(p_reference))
    else profile.multiplayer_slug = lower(btrim(coalesce(p_reference, '')))
  end
  limit 1;
$$;
revoke all on function public.membership_gift_recipient(text) from public, anon, authenticated;
grant execute on function public.membership_gift_recipient(text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. One row per Patrono and calendar month (São Paulo). The primary key is the allowance.

create table public.patron_monthly_gifts (
  patron_user_id uuid not null references auth.users(id) on delete cascade,
  gift_month date not null check (gift_month = date_trunc('month', gift_month)::date),
  recipient_user_id uuid references auth.users(id) on delete set null,
  gift_id uuid references public.membership_gifts(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (patron_user_id, gift_month)
);
create index patron_monthly_gifts_recent_idx on public.patron_monthly_gifts(patron_user_id, created_at desc);
comment on table public.patron_monthly_gifts is
  'The monthly gift of a Patrono (0219): one row per Patrono and calendar month in America/Sao_Paulo. Read through patron_gift_status only.';
alter table public.patron_monthly_gifts enable row level security;
revoke all on public.patron_monthly_gifts from public, anon, authenticated;
grant all on public.patron_monthly_gifts to service_role;

-- The calendar month of an instant in São Paulo, and where the next one opens.
create function public.patron_gift_month(p_at timestamptz)
returns date
language sql
stable
set search_path = ''
as $$
  select date_trunc('month', p_at at time zone 'America/Sao_Paulo')::date;
$$;
revoke all on function public.patron_gift_month(timestamptz) from public, anon, authenticated;
grant execute on function public.patron_gift_month(timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Status and send, at a given instant. p_at decides only the calendar month the call counts in;
-- the Patrono rule, the recipient rule and the clocks read now(). Service role only: the SQL test
-- passes p_at to move between months, the client RPCs below pass now().

create function public.patron_gift_status_at(p_user uuid, p_at timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles%rowtype;
  v_month date := public.patron_gift_month(p_at);
  v_patron boolean := false;
  v_used boolean;
  v_last jsonb;
begin
  select * into v_profile from public.profiles where id = p_user;
  if found then v_patron := coalesce(public.is_patron(v_profile), false); end if;
  v_used := exists (
    select 1 from public.patron_monthly_gifts g where g.patron_user_id = p_user and g.gift_month = v_month
  );
  select jsonb_build_object(
      'recipientName', coalesce(nullif(btrim(r.display_name), ''), left(coalesce(r.user_key, ''), 8), ''),
      'sentAt', g.created_at,
      'month', to_char(g.gift_month, 'YYYY-MM'))
    into v_last
  from public.patron_monthly_gifts g
  left join public.profiles r on r.id = g.recipient_user_id
  where g.patron_user_id = p_user
  order by g.gift_month desc
  limit 1;
  return jsonb_build_object(
    'patron', v_patron,
    'available', v_patron and not v_used,
    'usedThisMonth', v_used,
    'month', to_char(v_month, 'YYYY-MM'),
    'nextAt', ((v_month + interval '1 month')::timestamp at time zone 'America/Sao_Paulo'),
    'lastGift', v_last
  );
end;
$$;
revoke all on function public.patron_gift_status_at(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.patron_gift_status_at(uuid, timestamptz) to service_role;

create function public.patron_gift_send_at(
  p_user uuid,
  p_recipient text,
  p_message text,
  p_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_days constant integer := 30;
  v_month date := public.patron_gift_month(p_at);
  v_grant_key text;
  v_patron public.profiles%rowtype;
  v_recipient public.profiles%rowtype;
  v_recipient_id uuid;
  v_recipient_name text;
  v_message text := nullif(btrim(coalesce(p_message, '')), '');
  v_paid_until timestamptz;
  v_gift_id uuid;
  v_now timestamptz := now();
begin
  if p_user is null then
    raise exception 'not-authenticated' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_recipient, '')), '') is null then
    return jsonb_build_object('ok', false, 'error', 'patron-gift-recipient-required');
  end if;
  if v_message is not null and char_length(v_message) > 140 then
    return jsonb_build_object('ok', false, 'error', 'patron-gift-message-too-long');
  end if;

  select r.user_id, r.display_name into v_recipient_id, v_recipient_name
  from public.membership_gift_recipient(p_recipient) r;

  -- Both rows are locked in one order (by id), so two gifts that cross never deadlock. A second
  -- call of the same Patrono waits here and then finds the month taken.
  perform 1 from public.profiles
  where id in (p_user, v_recipient_id)
  order by id
  for update;

  select * into v_patron from public.profiles where id = p_user;
  if not found or not coalesce(public.is_patron(v_patron), false) then
    return jsonb_build_object('ok', false, 'error', 'patron-gift-not-patron');
  end if;
  if exists (
    select 1 from public.patron_monthly_gifts g where g.patron_user_id = p_user and g.gift_month = v_month
  ) then
    return jsonb_build_object('ok', false, 'error', 'patron-gift-already-used');
  end if;
  if v_recipient_id is null then
    return jsonb_build_object('ok', false, 'error', 'patron-gift-recipient-not-found');
  end if;
  if v_recipient_id = p_user then
    return jsonb_build_object('ok', false, 'error', 'patron-gift-self');
  end if;
  select * into v_recipient from public.profiles where id = v_recipient_id;
  if coalesce(public.is_member(v_recipient), false)
    or v_recipient.paid_until = public.membership_lifetime_until()
    or v_recipient.patron_until = public.membership_lifetime_until()
    or coalesce(v_recipient.patron_until > v_now, false)
    or coalesce(public.membership_store_subscription_renews(v_recipient), false)
    or coalesce(v_recipient.native_subscription_expires_at > v_now, false) then
    return jsonb_build_object('ok', false, 'error', 'patron-gift-recipient-member');
  end if;

  -- The allowance first: the primary key turns a concurrent second call into a refusal.
  insert into public.patron_monthly_gifts (patron_user_id, gift_month, recipient_user_id, created_at)
  values (p_user, v_month, v_recipient_id, v_now)
  on conflict do nothing;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'patron-gift-already-used');
  end if;

  v_grant_key := 'patron-gift:' || p_user::text || ':' || to_char(v_month, 'YYYY-MM');
  insert into public.membership_gifts (
    payer_user_id, payer_key, recipient_user_id, plan, tier, access_seconds, grant_key, message, created_at
  ) values (
    p_user, v_patron.user_key, v_recipient_id, 'patron-monthly-gift', 'member', c_days * 86400,
    v_grant_key, v_message, v_now
  ) returning id into v_gift_id;
  update public.patron_monthly_gifts set gift_id = v_gift_id
  where patron_user_id = p_user and gift_month = v_month;

  -- The clock of a timed gift on a lapsed member clock (grant_billing_entitlement): it starts now.
  v_paid_until := greatest(v_now, coalesce(v_recipient.paid_until, v_now)) + make_interval(days => c_days);
  -- Free time goes on record before the clock moves: the Weekend snapshot trigger reads it inside
  -- the UPDATE below.
  insert into public.membership_free_time (source_key, user_id, tier, starts_at, ends_at)
  values (v_grant_key, v_recipient_id, 'member', greatest(v_now, coalesce(v_recipient.paid_until, v_now)), v_paid_until);
  update public.profiles set paid = true, paid_until = v_paid_until where id = v_recipient_id;

  return jsonb_build_object(
    'ok', true,
    'recipientName', coalesce(v_recipient_name, ''),
    'sentAt', v_now,
    'days', c_days,
    'paidUntil', v_paid_until,
    'nextAt', ((v_month + interval '1 month')::timestamp at time zone 'America/Sao_Paulo')
  );
end;
$$;
revoke all on function public.patron_gift_send_at(uuid, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.patron_gift_send_at(uuid, text, text, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 5. The client RPCs: the caller's own status and the caller's own gift, now.

create function public.patron_gift_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not-authenticated' using errcode = '42501';
  end if;
  return public.patron_gift_status_at(auth.uid(), now());
end;
$$;
revoke all on function public.patron_gift_status() from public, anon;
grant execute on function public.patron_gift_status() to authenticated, service_role;

create function public.patron_gift_send(p_recipient text, p_message text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if auth.uid() is null then
    raise exception 'not-authenticated' using errcode = '42501';
  end if;
  v_result := public.patron_gift_send_at(auth.uid(), p_recipient, p_message, now());
  -- A refusal leaves a trace in the logs: production can tell why a Patrono could not gift.
  if (v_result->>'ok')::boolean is not true then
    raise log 'patron-gift refused: % (patron %)', v_result->>'error', auth.uid();
  end if;
  return v_result;
end;
$$;
revoke all on function public.patron_gift_send(text, text) from public, anon;
grant execute on function public.patron_gift_send(text, text) to authenticated, service_role;

commit;
