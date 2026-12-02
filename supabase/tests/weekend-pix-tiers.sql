\set ON_ERROR_STOP on
-- The Weekend League Pix by paid tier (0193, 0194): R$50 for the champion who pays Patrono, R$25 for
-- the champion who pays the membership, and no paid tier from time won as a League prize. Since 0215
-- no champion wins a month of Patrono: the member Pix comes alone, and a champion without the Pix
-- gets a month of membership, member or not.
-- scripts/verify-migrations.mjs replaces the "@migration" lines below with the text of that
-- migration, so the start step that runs here on fixtures is the migration file itself. Run without
-- that step, nothing is applied and the first assertion after the marker fails.
-- One transaction, rolled back. Every clock is built from now(), which does not move inside it.
begin;
select set_config('request.jwt.claims','{"role":"service_role"}',true);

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

-- A test account. The profile exists before any clock is written.
create function pg_temp.account(p_id uuid)
returns uuid
language plpgsql
as $$
begin
  insert into auth.users(id, email) values (p_id, 'pix-tier-' || p_id || '@example.invalid');
  insert into public.profiles(id, paid) values (p_id, false) on conflict (id) do update set paid = false;
  return p_id;
end;
$$;

-- An edition that opens in p_opens, with the snapshot at the opening, as maintain_weekend_league
-- creates it. It names no member Pix: the default of 0193 gives it.
create function pg_temp.edition(p_id text, p_opens interval)
returns void
language sql
as $$
  insert into public.weekend_league_events(id, starts_at, ends_at, patron_cutoff_at)
  values (p_id, now() + p_opens, now() + p_opens + interval '2 days 13 hours', now() + p_opens);
$$;

-- The paid tier and the 0139 answer the snapshot of an edition holds for an account.
create function pg_temp.snapshot_tier(p_event text, p_user uuid)
returns text
language sql
as $$
  select coalesce(s.paid_tier, 'none') || '/' || s.eligible::text
  from public.weekend_league_patron_snapshot s where s.event_id = p_event and s.user_id = p_user;
$$;

-- Closes an edition with p_winner as its overall champion and settles it. The snapshot was taken
-- while the cutoff was ahead; moving the edition to the past leaves it as it is.
create function pg_temp.settle_with(p_event text, p_winner uuid)
returns boolean
language plpgsql
as $$
begin
  update public.weekend_league_events
  set starts_at = now() - interval '3 days', patron_cutoff_at = now() - interval '3 days', ends_at = now() - interval '1 second'
  where id = p_event;
  insert into public.multiplayer_results(room_id, room_code, competition, user_id, display_name, final_rank, engine_version, server_verified, human_count, season_started_at, weekend_event_id)
  values (gen_random_uuid(), 'PIX' || upper(substr(md5(p_event), 1, 5)), 'weekend', p_winner, 'Champion', 1, 7, true, 4, now() - interval '1 day', p_event);
  return public.settle_weekend_league(p_event);
end;
$$;

-- The reward of an edition: reward / Pix owed / paid tier.
create function pg_temp.reward_of(p_event text, p_user uuid)
returns text
language sql
as $$
  select r.reward || '/' || coalesce(r.pix_brl::text, 'no-pix') || '/' || coalesce(r.paid_tier, 'none')
  from public.weekend_league_rewards r where r.event_id = p_event and r.user_id = p_user and r.pix_paid_at is null;
$$;

-- An event of a Stripe member subscription as stripe-webhook grants it: paid or not, and the end of
-- the period Stripe charged (none once the subscription is over). It never adds to the member clock.
create function pg_temp.stripe_event(p_user uuid, p_order integer, p_paid boolean, p_period_end timestamptz)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'stripe', 'evt_pix_tier_' || p_user || '_' || p_order, 'evt_pix_tier_' || p_user || '_' || p_order,
    case when p_paid then 'customer.subscription.updated' else 'customer.subscription.deleted' end, p_user,
    0, p_period_end,
    jsonb_build_object('_stripe_event_created_at', 1800000000 + p_order, '_membership_paid', p_paid, 'stripe_customer_id', 'cus_pix_tier_' || p_user),
    'member', false
  );
$$;

-- A payment as the Asaas webhook grants it: 33 days of the tier, added to the running clock.
create function pg_temp.pays(p_user uuid, p_tier text, p_key text)
returns boolean
language sql
as $$
  select public.grant_billing_entitlement(
    'asaas', 'payment:' || p_key, p_key, 'PAYMENT_RECEIVED', p_user,
    33 * 86400, null, '{}'::jsonb, p_tier, false
  );
$$;

-- ---------------------------------------------------------------------------
-- What the migrations left on the database they built.
do $$
begin
  perform pg_temp.assert_true(
    not exists (select 1 from public.weekend_league_events where starts_at > now() and champion_member_pix_brl is distinct from 25),
    'every edition that has not opened pays R$25 to the member champion');
  perform pg_temp.assert_true(
    (select column_default = '25' from information_schema.columns
      where table_schema = 'public' and table_name = 'weekend_league_events' and column_name = 'champion_member_pix_brl'),
    'an edition created from now on gets the member Pix by default');
  perform pg_temp.assert_true(
    (select relrowsecurity from pg_class where oid = 'public.weekend_league_prize_time'::regclass),
    'the prize time has RLS');
  perform pg_temp.assert_true(
    not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'weekend_league_prize_time'),
    'the prize time has no policy');
end;
$$;
select pg_temp.assert_true(not has_table_privilege(role_name, 'public.weekend_league_prize_time', privilege),
  'the prize time is server-only: ' || role_name || ' ' || privilege)
from unnest(array['anon', 'authenticated']) role_name
cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) privilege;
select pg_temp.assert_true(not has_function_privilege(role_name, 'public.' || fn, 'EXECUTE'),
  'server-only function: ' || role_name || ' ' || fn)
from unnest(array['anon', 'authenticated']) role_name
cross join unnest(array['weekend_paid_tier(public.profiles,timestamptz)', 'membership_store_subscription_renews(public.profiles,timestamptz)',
  'settle_weekend_league(text)', 'maintain_weekend_league()',
  'capture_weekend_patron()', 'configure_weekend_edition(text,numeric,boolean,integer,text)']) fn;

-- The member Pix of an edition: R$25 or R$50, never above the Patron Pix, or none (the 0180 rule).
do $$
begin
  perform pg_temp.edition('pix-config', interval '40 days');
  perform pg_temp.assert_true((select champion_member_pix_brl = 25 and champion_pix_brl = 50 from public.weekend_league_events where id = 'pix-config'),
    'a new edition: R$50 for the Patron champion, R$25 for the member champion');
  begin
    update public.weekend_league_events set champion_member_pix_brl = 30 where id = 'pix-config';
    raise exception 'db:verify assertion failed: a member Pix of R$30 was accepted';
  exception when check_violation then null;
  end;
  begin
    update public.weekend_league_events set champion_member_pix_brl = 100 where id = 'pix-config';
    raise exception 'db:verify assertion failed: a member Pix of R$100 was accepted';
  exception when check_violation then null;
  end;
  update public.weekend_league_events set champion_pix_brl = 100, champion_member_pix_brl = 50 where id = 'pix-config';
  begin
    update public.weekend_league_events set champion_pix_brl = 50, champion_member_pix_brl = 50 where id = 'pix-config';
    update public.weekend_league_events set champion_member_pix_brl = null where id = 'pix-config';
  exception when check_violation then
    raise exception 'db:verify assertion failed: a member Pix equal to the Patron Pix, or none, was refused';
  end;
  delete from public.weekend_league_patron_snapshot where event_id = 'pix-config';
  delete from public.weekend_league_events where id = 'pix-config';
end;
$$;

-- ---------------------------------------------------------------------------
-- The paid tier of an account with no prize time: the clocks as the 0139 snapshot read them.
do $$
declare
  u uuid := pg_temp.account(gen_random_uuid());
  p public.profiles%rowtype;
  at_ timestamptz := now() + interval '7 days';
begin
  select * into p from public.profiles where id = u;
  perform pg_temp.assert_true(public.weekend_paid_tier(p, at_) is null, 'a free account has no paid tier');
  update public.profiles set paid = true, paid_until = now() + interval '20 days' where id = u returning * into p;
  perform pg_temp.assert_true(public.weekend_paid_tier(p, at_) = 'member', 'a member whose clock runs past the moment: member');
  perform pg_temp.assert_true(public.weekend_paid_tier(p, now() + interval '20 days') is null, 'a member clock that ends at the moment: none');
  update public.profiles set paid_until = null where id = u returning * into p;
  perform pg_temp.assert_true(public.weekend_paid_tier(p, at_) = 'member', 'an open member clock (a card subscription): member');
  update public.profiles set patron_until = now() + interval '20 days' where id = u returning * into p;
  perform pg_temp.assert_true(public.weekend_paid_tier(p, at_) = 'patron', 'an open member clock with Patrono: patron');
  update public.profiles set paid_until = now() + interval '20 days' where id = u returning * into p;
  perform pg_temp.assert_true(public.weekend_paid_tier(p, at_) = 'patron', 'both clocks past the moment: patron');
  perform pg_temp.assert_true(public.weekend_paid_tier(p, now() + interval '20 days') is null, 'both clocks ending at the moment: none');
  update public.profiles set patron_until = now() + interval '5 days' where id = u returning * into p;
  perform pg_temp.assert_true(public.weekend_paid_tier(p, at_) = 'member', 'a Patrono clock that ends before the moment: member');
  update public.profiles set patron_until = public.membership_lifetime_until(), paid_until = public.membership_lifetime_until() where id = u returning * into p;
  perform pg_temp.assert_true(public.weekend_paid_tier(p, at_) = 'patron', 'a lifetime Patron: patron');
  update public.profiles set paid = false, paid_until = now() + interval '20 days', patron_until = now() + interval '20 days' where id = u returning * into p;
  perform pg_temp.assert_true(public.weekend_paid_tier(p, at_) is null, 'an account that is not paid has no tier, whatever its clocks');
end;
$$;

-- ---------------------------------------------------------------------------
-- The member who pays wins an edition: R$25 by Pix and nothing else (0215; until then it came with a
-- month of Patrono). The clocks do not move, so the next editions read the same member. Paying
-- Patrono makes it a Patron, and the Patron champion gets R$50.
do $$
declare
  m uuid := pg_temp.account(gen_random_uuid());
  paid_member timestamptz := now() + interval '20 days';
  patron_paid timestamptz;
  member_paid timestamptz;
begin
  perform pg_temp.edition('pix-m1', interval '1 hour');
  perform pg_temp.edition('pix-m2', interval '7 days');
  perform pg_temp.edition('pix-m3', interval '14 days');
  perform pg_temp.edition('pix-m4', interval '25 days');
  update public.profiles set paid = true, paid_until = paid_member where id = m;
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-m1', m) = 'member/false' and pg_temp.snapshot_tier('pix-m3', m) = 'member/false',
    'the snapshot keeps the member who pays as member');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-m4', m) = 'none/false',
    'an edition that opens after the paid month ends has no paid tier for that account yet');

  perform pg_temp.assert_true(pg_temp.settle_with('pix-m1', m), 'the edition of the member champion settles');
  perform pg_temp.assert_true(not public.settle_weekend_league('pix-m1'), 'that settlement is idempotent');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-m1', m) = 'pix_25/25/member',
    'the member champion gets R$25 by Pix, paid by hand, and no month of Patrono');
  perform pg_temp.assert_true((select paid and patron_until is null and paid_until = paid_member from public.profiles where id = m),
    'the member Pix moves no clock: no Patrono, no extra member month');
  perform pg_temp.assert_true(not exists (select 1 from public.weekend_league_prize_time where user_id = m),
    'the member champion with the Pix gets no prize time');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-m1', m) = 'member/false', 'a settled edition keeps its snapshot');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-m2', m) = 'member/false' and pg_temp.snapshot_tier('pix-m3', m) = 'member/false',
    'in the next editions the member champion is still a member, never a Patron');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-m4', m) = 'none/false',
    'once the paid month is over, the account has no paid tier');

  perform pg_temp.assert_true(pg_temp.settle_with('pix-m2', m), 'the next edition settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-m2', m) = 'pix_25/25/member',
    'the member champion gets R$25 again, never R$50 nor a month of Patrono');
  perform pg_temp.assert_true((select patron_until is null and paid_until = paid_member from public.profiles where id = m),
    'two member titles move no clock');

  -- Paying the membership again keeps it a member.
  perform pg_temp.assert_true(pg_temp.pays(m, 'member', 'pix-tier-m-member'), 'the member payment is granted');
  select paid_until into member_paid from public.profiles where id = m;
  perform pg_temp.assert_true((select patron_until is null and paid_until = paid_member + make_interval(secs => 33 * 86400) from public.profiles where id = m),
    'a member payment moves the member clock only');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-m3', m) = 'member/false' and pg_temp.snapshot_tier('pix-m4', m) = 'member/false',
    'a member payment keeps the account a paid member');

  -- Paying Patrono makes it a paid Patron.
  perform pg_temp.assert_true(pg_temp.pays(m, 'patron', 'pix-tier-m-patron'), 'the Patrono payment is granted');
  select patron_until, paid_until into patron_paid, member_paid from public.profiles where id = m;
  perform pg_temp.assert_true(patron_paid = now() + make_interval(secs => 33 * 86400),
    'a Patrono payment adds its period to the Patrono clock');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-m3', m) = 'patron/true' and pg_temp.snapshot_tier('pix-m4', m) = 'patron/true',
    'the account that pays Patrono is a paid Patron');
  perform pg_temp.assert_true(pg_temp.settle_with('pix-m3', m), 'the edition of the paying Patron settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-m3', m) = 'pix_50/50/patron', 'the champion who pays Patrono gets R$50 by Pix');
  perform pg_temp.assert_true(not exists (select 1 from public.weekend_league_prize_time where user_id = m),
    'the Patron champion gets no prize month');
  perform pg_temp.assert_true((select patron_until = patron_paid and paid_until = member_paid from public.profiles where id = m),
    'the Pix of the Patron champion moves no clock');
end;
$$;

-- A champion who never paid: a month of membership, then one more month of membership per title
-- (0215; until then the member by prize got months of Patrono), and never a Pix.
do $$
declare
  f uuid := pg_temp.account(gen_random_uuid());
  month_1 timestamptz := now() + interval '1 month';
  month_2 timestamptz := (now() + interval '1 month') + interval '1 month';
  month_3 timestamptz := ((now() + interval '1 month') + interval '1 month') + interval '1 month';
begin
  perform pg_temp.edition('pix-f1', interval '1 hour');
  perform pg_temp.edition('pix-f2', interval '7 days');
  perform pg_temp.edition('pix-f3', interval '14 days');
  update public.profiles set paid = false where id = f;
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-f1', f) = 'none/false', 'a free account has no paid tier in the snapshot');
  perform pg_temp.assert_true(pg_temp.settle_with('pix-f1', f), 'the edition of the free champion settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-f1', f) = 'member_month/no-pix/none', 'the champion who is not a member gets the month of membership, no Pix');
  perform pg_temp.assert_true((select paid and paid_until = month_1 and patron_until is null from public.profiles where id = f),
    'the month of membership as before');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.weekend_league_prize_time where event_id = 'pix-f1' and user_id = f and tier = 'member' and starts_at = now() and ends_at = month_1)
    and (select count(*) = 1 from public.weekend_league_prize_time where event_id = 'pix-f1'),
    'the month of membership is on record as prize time');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-f2', f) = 'none/false', 'a member by prize has no paid tier');

  perform pg_temp.assert_true(pg_temp.settle_with('pix-f2', f), 'the second edition of that champion settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-f2', f) = 'member_month/no-pix/none',
    'a member by prize, outside the Pix, gets one more month of membership, never a month of Patrono');
  perform pg_temp.assert_true((select paid and paid_until = month_2 and patron_until is null from public.profiles where id = f),
    'the second month of membership starts where the first ends; the Patrono clock does not move');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.weekend_league_prize_time where event_id = 'pix-f2' and tier = 'member' and starts_at = month_1 and ends_at = month_2)
    and (select count(*) = 1 from public.weekend_league_prize_time where event_id = 'pix-f2'),
    'the second month of membership is on record after the first');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-f3', f) = 'none/false', 'two prize months are still no paid tier');

  perform pg_temp.assert_true(pg_temp.settle_with('pix-f3', f), 'the third edition of that champion settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-f3', f) = 'member_month/no-pix/none', 'three titles without paying: never a Pix');
  perform pg_temp.assert_true((select paid_until = month_3 and patron_until is null from public.profiles where id = f),
    'three titles without paying: three months of membership and no Patrono');
  perform pg_temp.assert_true(not exists (select 1 from public.weekend_league_rewards where user_id = f and pix_brl is not null),
    'no Pix owed to an account that never paid');
end;
$$;

-- The Patron who pays, a regular edition and one that pays R$100 (the FdS edição Black); the member
-- who pays in that edition; and the account that starts paying after the snapshot.
do $$
declare
  patron uuid := pg_temp.account(gen_random_uuid());
  member uuid := pg_temp.account(gen_random_uuid());
  late uuid := pg_temp.account(gen_random_uuid());
  clocks timestamptz := now() + interval '20 days';
begin
  perform pg_temp.edition('pix-p1', interval '1 hour');
  perform pg_temp.edition('pix-b1', interval '2 hours');
  perform pg_temp.edition('pix-b2', interval '3 hours');
  perform pg_temp.edition('pix-l1', interval '4 hours');
  update public.weekend_league_events set champion_pix_brl = 100 where id in ('pix-b1', 'pix-b2');
  update public.profiles set paid = true, paid_until = clocks, patron_until = clocks where id = patron;
  update public.profiles set paid = true, paid_until = clocks where id = member;
  update public.profiles set paid = false where id = late;
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-p1', patron) = 'patron/true' and pg_temp.snapshot_tier('pix-b1', patron) = 'patron/true',
    'the snapshot keeps the Patron who pays as patron');

  perform pg_temp.assert_true(pg_temp.settle_with('pix-p1', patron), 'the edition of the Patron champion settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-p1', patron) = 'pix_50/50/patron', 'the Patron champion gets R$50 by Pix');
  perform pg_temp.assert_true((select paid_until = clocks and patron_until = clocks from public.profiles where id = patron)
    and not exists (select 1 from public.weekend_league_prize_time where user_id = patron),
    'the Patron champion keeps the clocks and gets no prize time');

  perform pg_temp.assert_true(pg_temp.settle_with('pix-b1', patron), 'an edition that pays R$100 settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-b1', patron) = 'pix_100/100/patron', 'the Patron champion of that edition gets R$100');
  perform pg_temp.assert_true(pg_temp.settle_with('pix-b2', member), 'the same edition with a member champion settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-b2', member) = 'pix_25/25/member', 'the member champion of that edition gets R$25');
  perform pg_temp.assert_true((select paid_until = clocks and patron_until is null from public.profiles where id = member)
    and not exists (select 1 from public.weekend_league_prize_time where user_id = member),
    'the member champion of that edition gets no month of Patrono and no prize time');

  -- The snapshot freezes at the cutoff: paying after it changes nothing in that edition.
  update public.weekend_league_events set patron_cutoff_at = now() - interval '1 minute', starts_at = now() - interval '1 minute' where id = 'pix-l1';
  update public.profiles set paid = true, paid_until = clocks, patron_until = clocks where id = late;
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-l1', late) = 'none/false', 'a payment after the cutoff does not enter the snapshot');
  perform pg_temp.assert_true(pg_temp.settle_with('pix-l1', late), 'the edition of the late payer settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-l1', late) = 'member_month/no-pix/none',
    'the champion who paid after the cutoff gets a month of membership, no Pix and no month of Patrono');
  perform pg_temp.assert_true((select paid and paid_until = clocks + interval '1 month' and patron_until = clocks from public.profiles where id = late),
    'the month of membership starts where the paid member clock ends; the Patrono clock does not move');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.weekend_league_prize_time where event_id = 'pix-l1' and user_id = late and tier = 'member'
      and starts_at = clocks and ends_at = clocks + interval '1 month')
    and (select count(*) = 1 from public.weekend_league_prize_time where event_id = 'pix-l1'),
    'that month is on record as member prize time, from where the paid clock ends');
end;
$$;

-- A member outside the Pix (0215): the champion who became a member after the cutoff gets one more
-- month of membership and never a month of Patrono, in an edition of either rule. A member clock
-- that is open (a card subscription) or lifetime has nothing to add: it stays as it is.
do $$
declare
  late_member uuid := pg_temp.account(gen_random_uuid());
  open_member uuid := pg_temp.account(gen_random_uuid());
  lifetime_member uuid := pg_temp.account(gen_random_uuid());
  old_member uuid := pg_temp.account(gen_random_uuid());
  clocks timestamptz := now() + interval '20 days';
begin
  perform pg_temp.edition('pix-lm1', interval '1 hour');
  perform pg_temp.edition('pix-lm2', interval '2 hours');
  perform pg_temp.edition('pix-lm3', interval '3 hours');
  perform pg_temp.edition('pix-lm4', interval '4 hours');
  update public.weekend_league_events set champion_member_pix_brl = null where id = 'pix-lm4';
  -- The snapshot of the four editions, taken while their cutoff is ahead: four free accounts.
  update public.profiles set paid = false where id in (late_member, open_member, lifetime_member, old_member);
  update public.weekend_league_events set patron_cutoff_at = now() - interval '1 minute', starts_at = now() - interval '1 minute'
  where id in ('pix-lm1', 'pix-lm2', 'pix-lm3', 'pix-lm4');
  update public.profiles set paid = true, paid_until = clocks where id in (late_member, old_member);
  update public.profiles set paid = true, paid_until = null where id = open_member;
  update public.profiles set paid = true, paid_until = public.membership_lifetime_until() where id = lifetime_member;
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-lm1', late_member) = 'none/false' and pg_temp.snapshot_tier('pix-lm2', open_member) = 'none/false'
    and pg_temp.snapshot_tier('pix-lm3', lifetime_member) = 'none/false' and pg_temp.snapshot_tier('pix-lm4', old_member) = 'none/false',
    'members who joined after the cutoff are outside the snapshot');

  perform pg_temp.assert_true(pg_temp.settle_with('pix-lm1', late_member), 'the edition of the late member settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-lm1', late_member) = 'member_month/no-pix/none',
    'a member outside the Pix gets a month of membership, never a month of Patrono');
  perform pg_temp.assert_true((select paid and paid_until = clocks + interval '1 month' and patron_until is null from public.profiles where id = late_member),
    'that month extends the member clock from where it ends');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.weekend_league_prize_time where event_id = 'pix-lm1' and tier = 'member' and starts_at = clocks and ends_at = clocks + interval '1 month')
    and (select count(*) = 1 from public.weekend_league_prize_time where event_id = 'pix-lm1'),
    'only the extra member month is prize time');

  perform pg_temp.assert_true(pg_temp.settle_with('pix-lm2', open_member), 'the edition of the late card subscriber settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-lm2', open_member) = 'member_month/no-pix/none', 'the late card subscriber gets the month of membership');
  perform pg_temp.assert_true((select paid and paid_until is null and patron_until is null from public.profiles where id = open_member)
    and not exists (select 1 from public.weekend_league_prize_time where event_id = 'pix-lm2'),
    'an open member clock stays open: no end date, no Patrono, no prize time');

  perform pg_temp.assert_true(pg_temp.settle_with('pix-lm3', lifetime_member), 'the edition of the late lifetime member settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-lm3', lifetime_member) = 'member_month/no-pix/none', 'the lifetime member gets the month of membership');
  perform pg_temp.assert_true((select paid and paid_until = public.membership_lifetime_until() and patron_until is null from public.profiles where id = lifetime_member)
    and not exists (select 1 from public.weekend_league_prize_time where event_id = 'pix-lm3'),
    'a lifetime member clock does not move: no Patrono, no prize time');

  perform pg_temp.assert_true(pg_temp.settle_with('pix-lm4', old_member), 'an edition of the 0180 rule with a member champion settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-lm4', old_member) = 'member_month/no-pix/none',
    'in an edition of the 0180 rule the member champion also gets a month of membership, never a month of Patrono');
  perform pg_temp.assert_true((select paid and paid_until = clocks + interval '1 month' and patron_until is null from public.profiles where id = old_member),
    'that month extends the member clock too');

  perform pg_temp.assert_true(not exists (select 1 from public.weekend_league_rewards where reward = 'patron_month'
      and event_id in ('pix-lm1', 'pix-lm2', 'pix-lm3', 'pix-lm4', 'pix-l1', 'pix-b2', 'pix-m1', 'pix-m2', 'pix-f2', 'pix-f3')),
    'no settlement gives a month of Patrono');
end;
$$;

-- A store subscription that still charges is a paid membership even when the member clock shows
-- nothing past the prize time (the store rewrites paid_until with its own expiry). It is read at the
-- cutoff of each edition, not at the moment the snapshot is taken: a period that ends before the
-- cutoff is no paid membership there until the store renews it.
do $$
declare
  s uuid := pg_temp.account(gen_random_uuid());
begin
  perform pg_temp.edition('pix-s1', interval '1 hour');
  perform pg_temp.edition('pix-s2', interval '7 days');
  perform pg_temp.edition('pix-s3', interval '25 days');
  perform pg_temp.assert_true(pg_temp.settle_with('pix-s1', s), 'the edition of the future store subscriber settles');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-s2', s) = 'none/false', 'a member by prize has no paid tier before subscribing');
  update public.profiles set paid = true, native_store_platform = 'apple', native_subscription_expires_at = now() + interval '20 days' where id = s;
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-s2', s) = 'member/false', 'a store subscription that charges is a paid membership');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-s3', s) = 'none/false',
    'a store subscription that ends before the cutoff of an edition is no paid membership in it');
  update public.profiles set paid = true, native_subscription_expires_at = now() + interval '50 days' where id = s;
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-s2', s) = 'member/false' and pg_temp.snapshot_tier('pix-s3', s) = 'member/false',
    'the store renewal carries the paid membership past that cutoff');
  update public.profiles set paid = true, native_subscription_status = 'revoked' where id = s;
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-s2', s) = 'none/false' and pg_temp.snapshot_tier('pix-s3', s) = 'none/false',
    'a revoked store subscription is not');
  -- The Stripe customer of a subscription from before the store, with the period the store wrote.
  update public.profiles set paid = true, stripe_customer_id = 'cus_pix_tier_' || s, renews_at = now() + interval '50 days' where id = s;
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-s2', s) = 'none/false' and pg_temp.snapshot_tier('pix-s3', s) = 'none/false',
    'nor does a Stripe customer make it one: the rail of that account is the store');
end;
$$;

-- The store rule at a moment (0193) and the store rule of the checkouts (0184, at now()) are one
-- rule: the same answer at now() for every state of the columns they read, and 24 of the 486 states
-- charge. Then the moment itself: the subscription and the member clock must both run past it.
do $$
declare
  u uuid := pg_temp.account(gen_random_uuid());
  p public.profiles%rowtype;
  charging integer := 0;
  states integer := 0;
  v_paid boolean; v_paid_until timestamptz; v_platform text; v_expires timestamptz; v_status text; v_renews boolean;
begin
  select * into p from public.profiles where id = u;
  for v_paid, v_paid_until, v_platform, v_expires, v_status, v_renews in
    select paid.v, paid_until.v, platform.v, expires.v, status.v, renews.v
    from unnest(array[true, false]) as paid(v),
      unnest(array[null, now() - interval '1 day', now() + interval '40 days']::timestamptz[]) as paid_until(v),
      unnest(array[null, 'apple', 'google']::text[]) as platform(v),
      unnest(array[null, now() - interval '1 day', now() + interval '20 days']::timestamptz[]) as expires(v),
      unnest(array[null, 'active', 'revoked']::text[]) as status(v),
      unnest(array[null, true, false]::boolean[]) as renews(v)
  loop
    p.paid := v_paid; p.paid_until := v_paid_until; p.native_store_platform := v_platform;
    p.native_subscription_expires_at := v_expires; p.native_subscription_status := v_status; p.native_subscription_renews := v_renews;
    states := states + 1;
    if public.membership_store_subscription_renews(p, now()) then charging := charging + 1; end if;
    perform pg_temp.assert_true(
      public.membership_store_subscription_renews(p, now()) is not distinct from public.membership_store_subscription_renews(p),
      'the store rule at now() is the store rule of the checkouts');
  end loop;
  perform pg_temp.assert_true(states = 486 and charging = 24, 'the store rule charges in 24 of its 486 states');

  p.paid := true; p.paid_until := now() + interval '40 days'; p.native_store_platform := 'google';
  p.native_subscription_expires_at := now() + interval '20 days'; p.native_subscription_status := 'active'; p.native_subscription_renews := true;
  perform pg_temp.assert_true(public.membership_store_subscription_renews(p, now() + interval '7 days'),
    'a store subscription that runs past the moment charges at it');
  perform pg_temp.assert_true(not public.membership_store_subscription_renews(p, now() + interval '20 days')
    and not public.membership_store_subscription_renews(p, now() + interval '30 days'),
    'a store subscription that ends at the moment, or before it, does not');
  p.paid_until := now() + interval '5 days';
  perform pg_temp.assert_true(not public.membership_store_subscription_renews(p, now() + interval '7 days'),
    'nor does the store subscription of an account that is no longer a member at the moment');
end;
$$;

-- A Stripe subscription never adds to the member clock: grant_billing_entitlement leaves a
-- paid_until that is still ahead where it was. So the account that wins a month of membership and
-- then subscribes by Stripe shows nothing past the prize on the clock, and it pays. What makes it a
-- paid membership is the period Stripe charged (renews_at), while it runs past the cutoff.
do $$
declare
  c uuid := pg_temp.account(gen_random_uuid());
  month_1 timestamptz := now() + interval '1 month';
begin
  perform pg_temp.edition('pix-c1', interval '1 hour');
  perform pg_temp.edition('pix-c2', interval '7 days');
  perform pg_temp.edition('pix-c3', interval '14 days');
  perform pg_temp.assert_true(pg_temp.settle_with('pix-c1', c), 'the edition of the future Stripe subscriber settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-c1', c) = 'member_month/no-pix/none', 'its champion gets the month of membership');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-c2', c) = 'none/false' and pg_temp.snapshot_tier('pix-c3', c) = 'none/false',
    'a member by prize has no paid tier before subscribing by Stripe');

  perform pg_temp.assert_true(pg_temp.stripe_event(c, 1, true, now() + interval '10 days'), 'the Stripe subscription is granted');
  perform pg_temp.assert_true(
    (select paid and paid_until = month_1 and renews_at = now() + interval '10 days' and stripe_customer_id is not null
      and public.membership_subscription_rail(profile) = 'stripe-card' from public.profiles profile where id = c),
    'a Stripe subscription leaves the member clock of the prize month where it was');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-c2', c) = 'member/false',
    'a Stripe subscription whose charged period runs past the cutoff is a paid membership, over a prize month too');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-c3', c) = 'none/false',
    'a Stripe period that ends before the cutoff of an edition is no paid membership in it');

  perform pg_temp.assert_true(pg_temp.stripe_event(c, 2, true, now() + interval '40 days'), 'the Stripe renewal is granted');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-c2', c) = 'member/false' and pg_temp.snapshot_tier('pix-c3', c) = 'member/false',
    'the Stripe renewal carries the paid membership past that cutoff');
  perform pg_temp.assert_true(pg_temp.settle_with('pix-c2', c), 'the edition of the Stripe member champion settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-c2', c) = 'pix_25/25/member',
    'the Stripe member champion with a prize month gets R$25 by Pix and nothing else');
  perform pg_temp.assert_true((select paid_until = month_1 and patron_until is null from public.profiles where id = c),
    'the Pix of the Stripe member champion moves no clock');

  -- The subscription ends. The prize months keep the account a member, with the Stripe customer of
  -- before and nothing paid.
  perform pg_temp.assert_true(pg_temp.stripe_event(c, 3, false, null), 'the end of the Stripe subscription is recorded');
  perform pg_temp.assert_true(
    (select paid and renews_at is null and public.membership_subscription_rail(profile) = 'stripe-card' from public.profiles profile where id = c),
    'the prize month keeps the membership of the account whose Stripe subscription ended');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-c3', c) = 'none/false',
    'a Stripe subscription that ended is no paid membership: the account holds prize time only');
end;
$$;

-- An edition that opened before 0193 (no member Pix on its row) settles by the 0180 rule: only the
-- Patron of the 0139 snapshot gets a Pix, and a member gets no Pix. Since 0215 that member gets a
-- month of membership, not of Patrono. Its prize months still go on record.
do $$
declare
  x uuid := pg_temp.account(gen_random_uuid());
  paid_member timestamptz := now() + interval '20 days';
begin
  perform pg_temp.edition('pix-o1', interval '1 hour');
  perform pg_temp.edition('pix-o2', interval '7 days');
  update public.weekend_league_events set champion_member_pix_brl = null where id in ('pix-o1', 'pix-o2');
  update public.profiles set paid = true, paid_until = paid_member where id = x;
  perform pg_temp.assert_true(pg_temp.settle_with('pix-o1', x), 'an edition from before 0193 settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-o1', x) = 'member_month/no-pix/none',
    'its member champion gets a month of membership and no Pix, never a month of Patrono');
  perform pg_temp.assert_true((select paid_until = paid_member + interval '1 month' and patron_until is null from public.profiles where id = x),
    'that month extends the member clock');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.weekend_league_prize_time where event_id = 'pix-o1' and tier = 'member' and starts_at = paid_member and ends_at = paid_member + interval '1 month')
    and (select count(*) = 1 from public.weekend_league_prize_time where event_id = 'pix-o1'),
    'its prize month goes on record');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-o2', x) = 'member/false', 'the snapshot of the next one: member by paid tier, no Patron by the 0139 rule');
  update public.profiles set paid = true, patron_until = now() + interval '20 days' where id = x;
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-o2', x) = 'patron/true', 'paying Patrono before the cutoff makes it the Patron of the 0139 snapshot');
  perform pg_temp.assert_true(pg_temp.settle_with('pix-o2', x), 'the next edition from before 0193 settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-o2', x) = 'pix_50/50/none', 'an edition from before 0193 keeps the 0180 rule: R$50 for the Patron of the 0139 snapshot');
end;
$$;

-- A reward that goes takes its prize time with it.
do $$
declare
  before_rows integer;
begin
  select count(*) into before_rows from public.weekend_league_prize_time;
  perform pg_temp.assert_true(exists (select 1 from public.weekend_league_prize_time where event_id = 'pix-o1'), 'the reward has prize time');
  delete from public.weekend_league_rewards where event_id = 'pix-o1';
  perform pg_temp.assert_true((select count(*) = before_rows - 1 from public.weekend_league_prize_time)
    and not exists (select 1 from public.weekend_league_prize_time where event_id = 'pix-o1'),
    'deleting a reward deletes its prize time, and no other');
end;
$$;

-- maintain_weekend_league and configure_weekend_edition take the snapshot of a new edition with the
-- paid tier of every account.
do $$
declare
  patron uuid := pg_temp.account(gen_random_uuid());
  member uuid := pg_temp.account(gen_random_uuid());
  prize uuid := pg_temp.account(gen_random_uuid());
  next_id text;
  far_id text := 'weekend-' || to_char(((date_trunc('week', now() at time zone 'America/Sao_Paulo') + interval '4 days')::date + 70), 'YYYYMMDD');
begin
  update public.profiles set paid = true, paid_until = now() + interval '200 days', patron_until = now() + interval '200 days' where id = patron;
  update public.profiles set paid = true, paid_until = now() + interval '200 days' where id = member;
  perform pg_temp.edition('pix-n1', interval '1 hour');
  perform pg_temp.assert_true(pg_temp.settle_with('pix-n1', prize), 'the edition of the prize member settles');
  -- The next Friday edition does not exist: maintain creates it again, snapshot included.
  select id into next_id from public.weekend_league_events
  where id ~ '^weekend-[0-9]{8}$' and starts_at > now() order by starts_at limit 1;
  perform pg_temp.assert_true(next_id is not null, 'maintain_weekend_league prepared the next edition');
  delete from public.weekend_league_patron_snapshot where event_id = next_id;
  delete from public.weekend_league_events where id = next_id;
  perform public.maintain_weekend_league();
  perform pg_temp.assert_true((select champion_member_pix_brl = 25 and champion_pix_brl = 50 from public.weekend_league_events where id = next_id),
    'the edition maintain_weekend_league creates pays R$50 and R$25');
  perform pg_temp.assert_true(pg_temp.snapshot_tier(next_id, patron) = 'patron/true' and pg_temp.snapshot_tier(next_id, member) = 'member/false'
    and pg_temp.snapshot_tier(next_id, prize) = 'none/false',
    'its snapshot has the paid tier of every account');
  perform pg_temp.assert_true((select count(*) from public.weekend_league_patron_snapshot where event_id = next_id) = (select count(*) from public.profiles),
    'its snapshot has every account');
  perform pg_temp.assert_true(public.configure_weekend_edition(far_id, 2.00, true, 100, 'black'), 'configure_weekend_edition creates an edition');
  perform pg_temp.assert_true((select champion_member_pix_brl = 25 and champion_pix_brl = 100 from public.weekend_league_events where id = far_id),
    'the edition configure_weekend_edition creates pays R$25 to the member champion');
  perform pg_temp.assert_true(pg_temp.snapshot_tier(far_id, patron) = 'patron/true' and pg_temp.snapshot_tier(far_id, member) = 'member/false'
    and pg_temp.snapshot_tier(far_id, prize) = 'none/false',
    'its snapshot has the paid tier of every account');
end;
$$;

-- ---------------------------------------------------------------------------
-- The start step (0194) on the data of a database from before 0193: rewards without pix_brl, prize
-- months without prize time, an edition that has not opened and one that is open, both without a
-- member Pix, and a snapshot without paid tiers.
create temp table pix_tier_writes(relation text not null, operation text not null);
create function pg_temp.count_write() returns trigger language plpgsql as $$
begin
  insert into pix_tier_writes values (tg_table_name, tg_op);
  return null;
end;
$$;
create trigger pix_tier_writes_rewards after insert or update or delete on public.weekend_league_rewards for each row execute function pg_temp.count_write();
create trigger pix_tier_writes_prize_time after insert or update or delete on public.weekend_league_prize_time for each row execute function pg_temp.count_write();
create trigger pix_tier_writes_events after insert or update or delete on public.weekend_league_events for each row execute function pg_temp.count_write();
create trigger pix_tier_writes_snapshot after insert or update or delete on public.weekend_league_patron_snapshot for each row execute function pg_temp.count_write();

insert into auth.users(id, email) values
  ('00000000-0000-4000-8000-000000191001', 'pix-start-patron@test.local'),
  ('00000000-0000-4000-8000-000000191002', 'pix-start-member@test.local'),
  ('00000000-0000-4000-8000-000000191003', 'pix-start-free@test.local'),
  ('00000000-0000-4000-8000-000000191004', 'pix-start-prize-patron@test.local'),
  ('00000000-0000-4000-8000-000000191005', 'pix-start-prize-member@test.local'),
  ('00000000-0000-4000-8000-000000191006', 'pix-start-lifetime@test.local');
insert into public.profiles(id, paid) values
  ('00000000-0000-4000-8000-000000191001', false), ('00000000-0000-4000-8000-000000191002', false),
  ('00000000-0000-4000-8000-000000191003', false), ('00000000-0000-4000-8000-000000191004', false),
  ('00000000-0000-4000-8000-000000191005', false), ('00000000-0000-4000-8000-000000191006', false)
on conflict (id) do update set paid = false;
insert into public.weekend_league_events(id, starts_at, ends_at, patron_cutoff_at, enabled, settled_at) values
  ('pix-old-a', now() - interval '40 days', now() - interval '38 days', now() - interval '40 days', true, now() - interval '38 days'),
  ('pix-old-b', now() - interval '12 days', now() - interval '10 days', now() - interval '12 days', true, now() - interval '10 days'),
  ('pix-old-c', now() - interval '7 days', now() - interval '5 days', now() - interval '7 days', true, now() - interval '5 days'),
  ('pix-old-d', now() - interval '26 days', now() - interval '24 days', now() - interval '26 days', true, now() - interval '24 days'),
  ('pix-old-open', now() - interval '1 day', now() + interval '1 day', now() - interval '1 day', true, null),
  ('pix-old-next', now() + interval '2 days', now() + interval '4 days', now() + interval '2 days', true, null);
update public.weekend_league_events set champion_member_pix_brl = null where id like 'pix-old-%';
-- The rewards as the settlement of 0180 left them: a Pix for a Patron, a month of Patrono for a
-- member who pays (10 days ago), a month of membership for a free champion (5 days ago), and a month
-- of Patrono that added nothing to a lifetime Patron.
insert into public.weekend_league_rewards(event_id, user_id, reward, granted_at) values
  ('pix-old-a', '00000000-0000-4000-8000-000000191001', 'pix_50', now() - interval '38 days'),
  ('pix-old-b', '00000000-0000-4000-8000-000000191004', 'patron_month', now() - interval '10 days'),
  ('pix-old-c', '00000000-0000-4000-8000-000000191005', 'member_month', now() - interval '5 days'),
  ('pix-old-d', '00000000-0000-4000-8000-000000191006', 'patron_month', now() - interval '24 days');
update public.profiles set paid = true, paid_until = now() + interval '20 days', patron_until = now() + interval '20 days'
where id = '00000000-0000-4000-8000-000000191001';
update public.profiles set paid = true, paid_until = now() + interval '20 days' where id = '00000000-0000-4000-8000-000000191002';
update public.profiles set paid = true, paid_until = (now() - interval '10 days') + interval '1 month', patron_until = (now() - interval '10 days') + interval '1 month'
where id = '00000000-0000-4000-8000-000000191004';
update public.profiles set paid = true, paid_until = (now() - interval '5 days') + interval '1 month' where id = '00000000-0000-4000-8000-000000191005';
update public.profiles set paid = true, paid_until = public.membership_lifetime_until(), patron_until = public.membership_lifetime_until()
where id = '00000000-0000-4000-8000-000000191006';
-- The snapshot of the edition that has not opened, as a database from before 0193 holds it.
update public.weekend_league_patron_snapshot set paid_tier = null where event_id in ('pix-old-next', 'pix-old-open');
delete from public.weekend_league_prize_time where event_id like 'pix-old-%';

create temp table pix_tier_before as
select 'reward' as kind, r.event_id as a, r.user_id::text as b, r.reward || '/' || coalesce(r.pix_brl::text, '-') || '/' || coalesce(r.paid_tier, '-') || '/' || r.granted_at as c from public.weekend_league_rewards r
union all select 'event', e.id, coalesce(e.champion_member_pix_brl::text, '-'), e.champion_pix_brl::text from public.weekend_league_events e
union all select 'snapshot', s.event_id, s.user_id::text, s.eligible::text || '/' || coalesce(s.paid_tier, '-') || '/' || s.captured_at from public.weekend_league_patron_snapshot s
union all select 'prize', t.event_id, t.user_id::text, t.tier || '/' || t.starts_at || '/' || t.ends_at from public.weekend_league_prize_time t;
delete from pix_tier_writes;

-- @migration 0194_weekend_pix_by_paid_tier_start.sql

do $$
declare
  patron uuid := '00000000-0000-4000-8000-000000191001';
  member uuid := '00000000-0000-4000-8000-000000191002';
  free uuid := '00000000-0000-4000-8000-000000191003';
  prize_patron uuid := '00000000-0000-4000-8000-000000191004';
  prize_member uuid := '00000000-0000-4000-8000-000000191005';
  lifetime uuid := '00000000-0000-4000-8000-000000191006';
begin
  perform pg_temp.assert_true(exists (select 1 from pix_tier_writes), '0194 was applied on the fixtures');
  perform pg_temp.assert_true((select pix_brl = 50 and paid_tier is null and pix_paid_at is null from public.weekend_league_rewards where event_id = 'pix-old-a'),
    'the Pix of a reward from before 0193 goes to pix_brl');
  perform pg_temp.assert_true(not exists (select 1 from public.weekend_league_rewards where event_id like 'pix-old-%' and reward not like 'pix\_%' and pix_brl is not null),
    'a prize month from before 0193 owes no Pix');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.weekend_league_prize_time where event_id = 'pix-old-b' and user_id = prize_patron and tier = 'patron'
      and starts_at = now() - interval '10 days' and ends_at = (now() - interval '10 days') + interval '1 month')
    and (select count(*) = 1 from public.weekend_league_prize_time where event_id = 'pix-old-c' and user_id = prize_member and tier = 'member'
      and starts_at = now() - interval '5 days' and ends_at = (now() - interval '5 days') + interval '1 month')
    and (select count(*) = 2 from public.weekend_league_prize_time where event_id like 'pix-old-%'),
    'the prize months from before 0193 go on record: the month from the grant, and none for a lifetime Patron');
  perform pg_temp.assert_true((select champion_member_pix_brl = 25 from public.weekend_league_events where id = 'pix-old-next'),
    'the edition that has not opened moves to the new rule');
  perform pg_temp.assert_true(not exists (select 1 from public.weekend_league_events where id like 'pix-old-%' and id <> 'pix-old-next' and champion_member_pix_brl is not null),
    'the open edition and the closed ones keep the rule of 0180');
  perform pg_temp.assert_true(
    pg_temp.snapshot_tier('pix-old-next', patron) = 'patron/true' and pg_temp.snapshot_tier('pix-old-next', member) = 'member/false'
    and pg_temp.snapshot_tier('pix-old-next', free) = 'none/false' and pg_temp.snapshot_tier('pix-old-next', lifetime) = 'patron/true',
    'the snapshot of the edition that has not opened gets the paid tier of the accounts that pay');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-old-next', prize_patron) = 'member/true',
    'the Patron by a prize from before 0193 enters it as a member');
  perform pg_temp.assert_true(pg_temp.snapshot_tier('pix-old-next', prize_member) = 'none/false',
    'the member by a prize from before 0193 enters it with no paid tier');
  perform pg_temp.assert_true(not exists (select 1 from public.weekend_league_patron_snapshot where event_id = 'pix-old-open' and paid_tier is not null),
    'the snapshot of the open edition is not touched');
  perform pg_temp.assert_true(not exists (
      select 1 from pix_tier_before b join public.weekend_league_patron_snapshot s on b.kind = 'snapshot' and b.a = s.event_id and b.b = s.user_id::text
      where split_part(b.c, '/', 1) <> s.eligible::text),
    '0194 rewrites no 0139 answer');
  perform pg_temp.assert_true(not exists (select 1 from pix_tier_writes where operation = 'DELETE'), '0194 deletes nothing');
end;
$$;

-- The second application writes nothing.
delete from pix_tier_writes;

-- @migration 0194_weekend_pix_by_paid_tier_start.sql

do $$
begin
  perform pg_temp.assert_true(not exists (select 1 from pix_tier_writes), 'the second application of 0194 writes nothing');
end;
$$;

-- The edition 0194 moved settles by the new rule.
do $$
declare
  prize_patron uuid := '00000000-0000-4000-8000-000000191004';
begin
  perform pg_temp.assert_true(pg_temp.settle_with('pix-old-next', prize_patron), 'the edition 0194 moved settles');
  perform pg_temp.assert_true(pg_temp.reward_of('pix-old-next', prize_patron) = 'pix_25/25/member',
    'its champion, a Patron by a prize from before 0193, gets R$25 and not R$50, and no month of Patrono');
end;
$$;

rollback;
