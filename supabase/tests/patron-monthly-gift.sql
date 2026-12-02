\set ON_ERROR_STOP on
-- The Patrono monthly gift (0219): an active Patrono gives 30 days of Membro once per calendar month
-- (São Paulo time) to an account that is not a member. Free time, never a paid tier for the Weekend
-- League Pix. One transaction, rolled back. now() does not move inside it; the calendar month of a
-- call comes from the p_at of patron_gift_send_at, so nothing here depends on the real date.
begin;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'db:verify assertion failed: %', p_name using errcode = 'P0001';
  end if;
end;
$$;

-- A test account with a public slug and a nick, free until a test writes its clocks.
create function pg_temp.account(p_id uuid, p_slug text, p_name text)
returns uuid
language plpgsql
as $$
begin
  insert into auth.users(id, email) values (p_id, 'patron-gift-' || p_id || '@example.invalid');
  insert into public.profiles(id, paid) values (p_id, false) on conflict (id) do update set paid = false;
  update public.profiles set multiplayer_slug = p_slug, display_name = p_name where id = p_id;
  return p_id;
end;
$$;

create function pg_temp.claims(p_user uuid)
returns void
language sql
as $$
  select set_config('request.jwt.claims',
    case when p_user is null then '{"role":"anon"}'
         else json_build_object('role', 'authenticated', 'sub', p_user)::text end,
    true);
$$;

-- The answer code of a call: 'ok' or the refusal.
create function pg_temp.code(p_result jsonb)
returns text
language sql
as $$ select case when (p_result->>'ok')::boolean then 'ok' else coalesce(p_result->>'error', 'no-error') end; $$;

-- Instants in São Paulo, far from the real date.
create function pg_temp.sp(p_local text)
returns timestamptz
language sql
as $$ select (p_local::timestamp) at time zone 'America/Sao_Paulo'; $$;

do $$
declare
  patron uuid := pg_temp.account('00000000-0000-0000-0000-000000216001', 'gift-patron', 'Patrono Teste');
  friend uuid := pg_temp.account('00000000-0000-0000-0000-000000216002', 'gift-friend', 'Amigo');
  friend_two uuid := pg_temp.account('00000000-0000-0000-0000-000000216003', 'gift-friend-two', 'Amiga');
  member uuid := pg_temp.account('00000000-0000-0000-0000-000000216004', 'gift-member', 'Membro');
  lifetime uuid := pg_temp.account('00000000-0000-0000-0000-000000216005', 'gift-lifetime', 'Vitalício');
  open_member uuid := pg_temp.account('00000000-0000-0000-0000-000000216006', 'gift-open', 'Cartão');
  store uuid := pg_temp.account('00000000-0000-0000-0000-000000216007', 'gift-store', 'Loja');
  other_patron uuid := pg_temp.account('00000000-0000-0000-0000-000000216008', 'gift-other-patron', 'Outro Patrono');
  free uuid := pg_temp.account('00000000-0000-0000-0000-000000216009', 'gift-free', 'Grátis');
  lapsed uuid := pg_temp.account('00000000-0000-0000-0000-000000216010', 'gift-lapsed', 'Ex-Patrono');
  live_patron uuid := pg_temp.account('00000000-0000-0000-0000-000000216011', 'gift-live-patron', 'Patrono Real');
  live_friend uuid := pg_temp.account('00000000-0000-0000-0000-000000216012', 'gift-live-friend', 'Amigo Real');
  march timestamptz := pg_temp.sp('2031-03-15 12:00');
  result jsonb;
  status jsonb;
  friend_key text;
  rows_before integer;
  denied integer := 0;
  seen integer;
  seen_other integer;
  wrapper_status jsonb;
  wrapper_result jsonb;
begin
  update public.profiles set paid = true, paid_until = now() + interval '40 days', patron_until = now() + interval '40 days'
  where id in (patron, other_patron, live_patron);
  update public.profiles set paid = true, paid_until = now() + interval '10 days' where id = member;
  update public.profiles set paid = true, paid_until = public.membership_lifetime_until() where id = lifetime;
  update public.profiles set paid = true, paid_until = null where id = open_member;
  update public.profiles set native_store_platform = 'apple', native_subscription_expires_at = now() + interval '10 days' where id = store;
  update public.profiles set paid = true, paid_until = now() + interval '40 days', patron_until = now() - interval '1 day' where id = lapsed;
  -- A lapsed member clock: the gift starts from now, like a timed paid gift.
  update public.profiles set paid = true, paid_until = now() - interval '5 days' where id = friend_two;
  select user_key into friend_key from public.profiles where id = friend;

  -- A Weekend edition whose snapshot is still open: the gift must not make the friend a paying member.
  insert into public.weekend_league_events(id, starts_at, ends_at, patron_cutoff_at)
  values ('gift-w1', now() + interval '3 days', now() + interval '3 days' + interval '2 days 13 hours', now() + interval '3 days');

  -- Status before any gift.
  status := public.patron_gift_status_at(patron, march);
  perform pg_temp.assert_true(
    (status->>'patron')::boolean and (status->>'available')::boolean and not (status->>'usedThisMonth')::boolean
      and status->>'month' = '2031-03' and status->'lastGift' = 'null'::jsonb
      and (status->>'nextAt')::timestamptz = pg_temp.sp('2031-04-01 00:00'),
    'patron gift: a Patrono has this month''s gift available, next month opens at midnight in São Paulo');
  status := public.patron_gift_status_at(free, march);
  perform pg_temp.assert_true(
    not (status->>'patron')::boolean and not (status->>'available')::boolean,
    'patron gift: a free account has no gift');

  -- Refusals, before anything is written.
  perform pg_temp.assert_true(pg_temp.code(public.patron_gift_send_at(free, 'gift-friend', null, march)) = 'patron-gift-not-patron',
    'patron gift: a free account cannot gift');
  perform pg_temp.assert_true(pg_temp.code(public.patron_gift_send_at(member, 'gift-friend', null, march)) = 'patron-gift-not-patron',
    'patron gift: a member who is not a Patrono cannot gift');
  perform pg_temp.assert_true(pg_temp.code(public.patron_gift_send_at(lapsed, 'gift-friend', null, march)) = 'patron-gift-not-patron',
    'patron gift: a lapsed Patrono cannot gift');
  perform pg_temp.assert_true(pg_temp.code(public.patron_gift_send_at(patron, '  ', null, march)) = 'patron-gift-recipient-required',
    'patron gift: an empty recipient is refused');
  perform pg_temp.assert_true(pg_temp.code(public.patron_gift_send_at(patron, 'nobody-here', null, march)) = 'patron-gift-recipient-not-found',
    'patron gift: an unknown recipient is refused');
  perform pg_temp.assert_true(pg_temp.code(public.patron_gift_send_at(patron, 'gift-patron', null, march)) = 'patron-gift-self',
    'patron gift: a Patrono cannot gift itself');
  perform pg_temp.assert_true(pg_temp.code(public.patron_gift_send_at(patron, 'gift-friend', repeat('x', 141), march)) = 'patron-gift-message-too-long',
    'patron gift: a note over 140 characters is refused');
  perform pg_temp.assert_true(
    pg_temp.code(public.patron_gift_send_at(patron, 'gift-member', null, march)) = 'patron-gift-recipient-member'
      and pg_temp.code(public.patron_gift_send_at(patron, 'gift-lifetime', null, march)) = 'patron-gift-recipient-member'
      and pg_temp.code(public.patron_gift_send_at(patron, 'gift-open', null, march)) = 'patron-gift-recipient-member'
      and pg_temp.code(public.patron_gift_send_at(patron, 'gift-store', null, march)) = 'patron-gift-recipient-member'
      and pg_temp.code(public.patron_gift_send_at(patron, 'gift-other-patron', null, march)) = 'patron-gift-recipient-member',
    'patron gift: a member, lifetime, open-clock, store or Patrono recipient is refused');
  perform pg_temp.assert_true(
    not exists (select 1 from public.patron_monthly_gifts where patron_user_id = patron)
      and not exists (select 1 from public.membership_gifts where payer_user_id = patron)
      and not exists (select 1 from public.membership_free_time where user_id in (friend, member, lifetime, open_member, store)),
    'patron gift: a refusal writes nothing');

  -- The gift, by the friend's user key in upper case as a pasted value would come.
  result := public.patron_gift_send_at(patron, upper(friend_key), '  Bom jogo!  ', march);
  perform pg_temp.assert_true(
    pg_temp.code(result) = 'ok' and result->>'recipientName' = 'Amigo' and (result->>'days')::integer = 30
      and (result->>'nextAt')::timestamptz = pg_temp.sp('2031-04-01 00:00'),
    'patron gift: the gift goes out and names the friend');
  perform pg_temp.assert_true(
    (select paid and paid_until = now() + interval '30 days' and patron_until is null from public.profiles where id = friend),
    'patron gift: the friend gets 30 days on the member clock from now');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.membership_gifts g
      where g.recipient_user_id = friend and g.payer_user_id = patron and g.plan = 'patron-monthly-gift'
        and g.tier = 'member' and g.access_seconds = 30 * 86400 and g.message = 'Bom jogo!'
        and g.grant_key = 'patron-gift:' || patron::text || ':2031-03' and g.seen_at is null),
    'patron gift: one gift row in membership_gifts with a deterministic grant key');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.patron_monthly_gifts m
      join public.membership_gifts g on g.id = m.gift_id
      where m.patron_user_id = patron and m.gift_month = date '2031-03-01' and m.recipient_user_id = friend),
    'patron gift: the month of the Patrono is taken');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.membership_free_time f
      where f.user_id = friend and f.tier = 'member' and f.starts_at = now() and f.ends_at = now() + interval '30 days'
        and f.source_key = 'patron-gift:' || patron::text || ':2031-03'),
    'patron gift: the gifted stretch is on record as free time');

  -- Weekend League: the snapshot of the open edition reads the gifted month as no paid tier.
  perform pg_temp.assert_true(
    public.weekend_paid_tier((select p from public.profiles p where p.id = friend), now() + interval '3 days') is null,
    'patron gift: the gifted month is no paid tier');
  perform pg_temp.assert_true(
    (select s.paid_tier is null and not s.eligible from public.weekend_league_patron_snapshot s
      where s.event_id = 'gift-w1' and s.user_id = friend),
    'patron gift: the Weekend snapshot keeps the gifted friend out of the member Pix');

  -- The status after the gift.
  status := public.patron_gift_status_at(patron, march);
  perform pg_temp.assert_true(
    not (status->>'available')::boolean and (status->>'usedThisMonth')::boolean
      and status->'lastGift'->>'recipientName' = 'Amigo' and (status->'lastGift'->>'sentAt')::timestamptz = now(),
    'patron gift: the status says who got it and that the month is used');

  -- Two calls, one gift: the same friend again, then another friend, in the same month, up to the
  -- last second of March in São Paulo (02:59 UTC on April 1st).
  select count(*) into rows_before from public.membership_gifts;
  perform pg_temp.assert_true(
    pg_temp.code(public.patron_gift_send_at(patron, 'gift-friend', null, march)) = 'patron-gift-already-used'
      and pg_temp.code(public.patron_gift_send_at(patron, 'gift-friend-two', null, pg_temp.sp('2031-03-31 23:59:59'))) = 'patron-gift-already-used'
      and pg_temp.code(public.patron_gift_send_at(patron, 'gift-friend-two', null, timestamptz '2031-04-01 02:59:59+00')) = 'patron-gift-already-used',
    'patron gift: a second gift in the same São Paulo month is refused');
  perform pg_temp.assert_true(
    (select count(*) from public.membership_gifts) = rows_before
      and (select paid_until = now() + interval '30 days' from public.profiles where id = friend)
      and (select not paid or paid_until < now() from public.profiles where id = friend_two),
    'patron gift: a refused second gift writes nothing');
  begin
    insert into public.patron_monthly_gifts(patron_user_id, gift_month) values (patron, date '2031-03-01');
    perform pg_temp.assert_true(false, 'patron gift: the month key is unique');
  exception when unique_violation then null;
  end;

  -- An unused month is lost; the next month opens a new gift.
  result := public.patron_gift_send_at(patron, 'gift-friend-two', null, pg_temp.sp('2031-04-01 00:00'));
  perform pg_temp.assert_true(pg_temp.code(result) = 'ok' and result->>'recipientName' = 'Amiga',
    'patron gift: the next month allows a new gift');
  perform pg_temp.assert_true(
    (select paid_until = now() + interval '30 days' from public.profiles where id = friend_two)
      and (select count(*) = 2 from public.patron_monthly_gifts where patron_user_id = patron),
    'patron gift: a lapsed member clock restarts from now');
  status := public.patron_gift_status_at(patron, pg_temp.sp('2031-04-20 10:00'));
  perform pg_temp.assert_true(status->'lastGift'->>'recipientName' = 'Amiga' and status->>'month' = '2031-04',
    'patron gift: the status names the latest gift');
  status := public.patron_gift_status_at(patron, pg_temp.sp('2031-06-02 10:00'));
  perform pg_temp.assert_true((status->>'available')::boolean,
    'patron gift: a later month is available again, nothing piles up');

  -- A Patrono whose clock ran out: no gift, and the status says so.
  update public.profiles set patron_until = now() - interval '1 minute' where id = patron;
  perform pg_temp.assert_true(
    pg_temp.code(public.patron_gift_send_at(patron, 'gift-free', null, pg_temp.sp('2031-06-02 10:00'))) = 'patron-gift-not-patron'
      and not (public.patron_gift_status_at(patron, pg_temp.sp('2031-06-02 10:00'))->>'available')::boolean,
    'patron gift: a Patrono that lapsed loses the gift');

  -- The client RPCs as the real roles. The Patrono gifts now, the friend reads the notice.
  perform pg_temp.claims(live_patron);
  set local role authenticated;
  wrapper_status := public.patron_gift_status();
  wrapper_result := public.patron_gift_send('gift-live-friend', 'Valeu');
  begin
    perform public.patron_gift_send_at(live_patron, 'gift-free', null, now());
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform count(*) from public.patron_monthly_gifts;
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform count(*) from public.membership_free_time;
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    insert into public.membership_gifts(recipient_user_id, plan, access_seconds, grant_key)
    values (live_patron, 'patron-monthly-gift', 86400, 'forged');
  exception when insufficient_privilege then denied := denied + 1;
  end;
  -- RLS: the Patrono is the payer of two gifts here and reads none of them.
  select count(*) into seen_other from public.membership_gifts;
  reset role;
  perform pg_temp.assert_true((wrapper_status->>'available')::boolean and pg_temp.code(wrapper_result) = 'ok',
    'patron gift: the client RPCs answer the caller''s own status and send the gift');
  perform pg_temp.assert_true(denied = 4,
    'patron gift: the browser cannot call the dated function nor touch the gift tables');
  perform pg_temp.assert_true(seen_other = 0, 'patron gift: nobody reads gifts of other accounts');

  perform pg_temp.claims(live_friend);
  set local role authenticated;
  select count(*) into seen from public.membership_my_gifts() g
  where g.payer_name = 'Patrono Real' and g.days = 30 and g.tier = 'member' and g.message = 'Valeu' and g.seen_at is null;
  select count(*) into seen_other from public.membership_gifts where recipient_user_id <> live_friend;
  reset role;
  perform pg_temp.assert_true(seen = 1 and seen_other = 0,
    'patron gift: the friend reads the gift notice and only their own gifts');

  perform pg_temp.claims(null);
  denied := 0;
  set local role anon;
  begin
    perform public.patron_gift_send('gift-free', null);
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform public.patron_gift_status();
  exception when insufficient_privilege then denied := denied + 1;
  end;
  reset role;
  perform pg_temp.assert_true(denied = 2, 'patron gift: a visitor cannot call the RPCs');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- The free time ends where the gift ends: a payment on top of it is a paid tier again.
  update public.profiles set paid = true, paid_until = paid_until + interval '33 days' where id = friend;
  perform pg_temp.assert_true(
    (select s.paid_tier = 'member' from public.weekend_league_patron_snapshot s where s.event_id = 'gift-w1' and s.user_id = friend),
    'patron gift: paid time after the gift still counts as a paid tier');
end;
$$;

rollback;
