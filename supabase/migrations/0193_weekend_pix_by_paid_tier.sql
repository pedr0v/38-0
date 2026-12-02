-- Weekend League Pix by paid tier (Pedro, 18/11): the overall champion who pays Patrono gets R$50 by
-- Pix, and the overall champion who pays the membership gets R$25. Until now only a Patron got a Pix
-- (0139, 0180).
--
-- What decides the Pix is the tier the champion pays for at the snapshot of the edition
-- (patron_cutoff_at, the opening of every edition maintain_weekend_league creates), frozen there as
-- before:
--   paid tier 'patron': the Pix of the edition, champion_pix_brl (50; 100 in the FdS edição Black),
--     as before.
--   paid tier 'member': champion_member_pix_brl (new, 25), plus the month of Patrono a member
--     champion already got.
--   no paid tier: the prize of before, without a Pix (a month of Patrono for a member, a month of
--     membership for anyone else).
--
-- Time won as a League prize is not a paid tier. Without this, a member champion got a month of
-- Patrono, was a Patron when the next edition opened, and took the Patron Pix from then on.
--   weekend_league_prize_time (new) records the time each prize adds to an account: the stretch of
--     the Patrono clock (patron_until) and of the member clock (paid_until) the settlement wrote.
--   weekend_paid_tier(profile, at) reads a clock as paid only when it runs past the prize time still
--     ahead of that moment, so an account with nothing but prize time has no paid tier, and an
--     account that pays keeps its tier while it also holds a prize month. A Pix or an Asaas payment
--     adds the period bought to the clock (grant_billing_entitlement); a member payment never moves
--     the Patrono clock.
--     Two rails do not add to the member clock, and count by their own period instead: a store
--     subscription (the store writes its own expiry) and a Stripe subscription (0188 leaves a
--     paid_until that is still ahead where it was, and keeps the period Stripe charged in
--     renews_at). Without the second, a member by prize who then subscribed by Stripe read as not
--     paying for as long as the prize month lasted.
--   weekend_league_patron_snapshot.paid_tier (new) keeps that answer per account and edition. The
--     0139 trigger keeps it current until the cutoff, then it is frozen. The settlement writes the
--     prize time before it moves the clocks, so the snapshot of the next edition reads the prize.
--   `eligible` keeps the 0139 rule and decides the editions that opened before this migration.
--
-- The rule of an edition is on its own row: champion_member_pix_brl is null on every edition that
-- exists when this migration runs, and those settle by the rule of 0180. Every edition created from
-- now on gets 25 by default (maintain_weekend_league and configure_weekend_edition do not name the
-- column). 0194 moves the editions that have not opened yet to the new rule.
--
-- weekend_league_rewards keeps one row per edition. `reward` still names the prize of before
-- (pix_<amount> for the Patron champion, patron_month, member_month); pix_brl (new) is the Pix owed
-- for that row, whatever the reward, and paid_tier (new) the tier it came from. The Pix is paid by
-- hand: the rows to pay are `pix_brl is not null and pix_paid_at is null`.
--
-- Rollout: this migration and 0194, then multiplayer-room (weekend_status selects
-- champion_member_pix_brl, and fails on a database without it), then the front end.
begin;

alter table public.weekend_league_events add column champion_member_pix_brl integer;
alter table public.weekend_league_events
  add constraint weekend_league_events_champion_member_pix_brl_check
  check (champion_member_pix_brl in (25, 50) and champion_member_pix_brl <= champion_pix_brl);
-- The default comes after the column: the editions that already exist keep null, the rule of 0180.
alter table public.weekend_league_events alter column champion_member_pix_brl set default 25;
comment on column public.weekend_league_events.champion_member_pix_brl is
  'Pix, in reais, of the overall champion whose paid tier at the snapshot is member. Null: the edition opened before 0193 and settles by the 0180 rule, where only a Patron gets a Pix (0193).';
comment on column public.weekend_league_events.champion_pix_brl is
  'Pix, in reais, of the overall champion whose paid tier at the snapshot is patron (0193); in an edition from before 0193, of the champion who is a Patron at the snapshot (0180).';

alter table public.weekend_league_patron_snapshot add column paid_tier text;
alter table public.weekend_league_patron_snapshot
  add constraint weekend_league_patron_snapshot_paid_tier_check check (paid_tier in ('member', 'patron'));
comment on column public.weekend_league_patron_snapshot.paid_tier is
  'The tier the account pays for at the cutoff of the edition, League prize time left out (weekend_paid_tier): patron, member or null. Decides the Pix of an edition with champion_member_pix_brl (0193).';

alter table public.weekend_league_rewards add column pix_brl integer, add column paid_tier text;
alter table public.weekend_league_rewards
  add constraint weekend_league_rewards_pix_brl_check check (pix_brl in (25, 50, 100)),
  add constraint weekend_league_rewards_paid_tier_check check (paid_tier in ('member', 'patron'));
comment on column public.weekend_league_rewards.pix_brl is
  'Pix owed to the champion for this edition, in reais, or null. Paid by hand: pix_paid_at (0193).';
comment on column public.weekend_league_rewards.paid_tier is
  'The paid tier of the champion at the snapshot, in an edition settled by the 0193 rule.';

-- The time a League prize adds to an account. A row belongs to its reward and goes with it.
create table public.weekend_league_prize_time (
  event_id text not null references public.weekend_league_rewards(event_id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  tier text not null check (tier in ('member', 'patron')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  primary key (event_id, tier),
  check (starts_at < ends_at)
);
create index weekend_league_prize_time_user_idx on public.weekend_league_prize_time(user_id, tier, ends_at);
comment on table public.weekend_league_prize_time is
  'The stretch of the member clock (paid_until) and of the Patrono clock (patron_until) that a Weekend League prize added. weekend_paid_tier leaves it out of the paid tier (0193).';
alter table public.weekend_league_prize_time enable row level security;
revoke all on public.weekend_league_prize_time from public, anon, authenticated;
grant all on public.weekend_league_prize_time to service_role;

-- The store subscription may still charge at p_at: the rule of 0184
-- (membership_store_subscription_renews(p), which reads now()) at a given moment. The snapshot of an
-- edition is taken up to a week before its cutoff, so the subscription must run past the cutoff, as
-- the clocks must; the store renewal writes the profile and the 0139 trigger then reads it again.
-- The rule of 0184 stays as it is for the checkouts; the SQL test holds the two to the same answer
-- at now().
create function public.membership_store_subscription_renews(p public.profiles, p_at timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(
    p.paid is true and (p.paid_until is null or p.paid_until > p_at)
      and p.native_subscription_expires_at > p_at
      and case p.native_store_platform
        when 'apple' then p.native_subscription_status is distinct from 'revoked'
        when 'google' then p.native_subscription_renews is distinct from false
        else false
      end,
    false
  );
$$;
revoke all on function public.membership_store_subscription_renews(public.profiles, timestamptz) from public, anon, authenticated;
grant execute on function public.membership_store_subscription_renews(public.profiles, timestamptz) to service_role;

-- The tier the account pays for at p_at: 'patron', 'member' or null.
-- The account must be a member at p_at, as in the 0139 snapshot. Then each clock counts when it runs
-- past the League prize time still ahead of p_at: a clock that ends where the prize time ends holds
-- nothing but the prize. Paid as a member, whatever the member clock shows: an open member clock
-- (paid, no paid_until: a card subscription), a store subscription that still charges at p_at, and
-- a Stripe subscription (the rail of the account, membership_subscription_rail) whose charged
-- period runs past p_at. That period is renews_at, written by the same UPDATE as the clocks, so the
-- 0139 trigger reads it; the end of the subscription empties it, and the Stripe customer of an
-- account that no longer pays counts for nothing. A charge that is failing keeps the period open
-- until Stripe gives up, and reads as paid until then. Seconds are compared as exact numerics.
-- Not read here: the tier of the Stripe subscription. Stripe keeps the larger Patrono clock instead
-- of adding to it, so a Stripe Patron with more Patrono prize time ahead than its charged period
-- reads as a member until the period passes the prize.
create function public.weekend_paid_tier(p public.profiles, p_at timestamptz)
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
    from public.weekend_league_prize_time t
    where t.user_id = p.id and t.ends_at > p_at
  ) prize
$$;
revoke all on function public.weekend_paid_tier(public.profiles, timestamptz) from public, anon, authenticated;
grant execute on function public.weekend_paid_tier(public.profiles, timestamptz) to service_role;

-- Copy of the 0139 body. The difference: the snapshot also keeps the paid tier.
create or replace function public.capture_weekend_patron() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.weekend_league_patron_snapshot(event_id,user_id,eligible,paid_tier,captured_at)
  select e.id,new.id,
    coalesce(new.paid and (new.paid_until is null or new.paid_until > e.patron_cutoff_at)
      and new.patron_until > e.patron_cutoff_at,false),
    public.weekend_paid_tier(new, e.patron_cutoff_at), clock_timestamp()
  from public.weekend_league_events e where clock_timestamp() <= e.patron_cutoff_at
  on conflict (event_id,user_id) do update set eligible=excluded.eligible,paid_tier=excluded.paid_tier,captured_at=excluded.captured_at;
  return new;
end $$;
revoke all on function public.capture_weekend_patron() from public,anon,authenticated;

-- Copy of the 0143 body. The difference: the snapshot of a new edition also keeps the paid tier.
create or replace function public.maintain_weekend_league() returns void
language plpgsql security definer set search_path=public as $$
declare next_start timestamptz; multiplier_start timestamptz; event_key text; created_key text; closed record;
begin
 next_start:=(date_trunc('week',now() at time zone 'America/Sao_Paulo')+interval '4 days 8 hours') at time zone 'America/Sao_Paulo';
 if next_start<=now() then next_start:=next_start+interval '7 days'; end if;
 -- Skip the pilot's Friday: it has a deliberately later opening and cutoff.
 if (next_start at time zone 'America/Sao_Paulo')::date='2026-10-02'::date then next_start:=next_start+interval '7 days'; end if;
 multiplier_start:=(date_trunc('day',next_start at time zone 'America/Sao_Paulo')+interval '1 day') at time zone 'America/Sao_Paulo';
 event_key:='weekend-'||to_char(next_start at time zone 'America/Sao_Paulo','YYYYMMDD');
 insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,points_multiplier,multiplier_starts_at)
 values(event_key,next_start,next_start+interval '2 days 13 hours',next_start,1.50,multiplier_start)
 on conflict do nothing returning id into created_key;
 if created_key is not null then
   insert into public.weekend_league_patron_snapshot(event_id,user_id,eligible,paid_tier)
   select created_key,p.id,coalesce(p.paid and (p.paid_until is null or p.paid_until>next_start) and p.patron_until>next_start,false),
     public.weekend_paid_tier(p,next_start)
   from public.profiles p;
 end if;
 update public.multiplayer_rooms r set status='finished',updated_at=now()
 from public.weekend_league_events e where r.settings->>'weekendEventId'=e.id and r.status='lobby' and e.ends_at<=now();
 for closed in select id from public.weekend_league_events where ends_at<=now() and settled_at is null loop
   perform public.settle_weekend_league(closed.id);
 end loop;
end $$;
revoke all on function public.maintain_weekend_league() from public,anon,authenticated;
grant execute on function public.maintain_weekend_league() to service_role;

-- Copy of the 0180 body. The difference: the snapshot of a created edition also keeps the paid tier.
create or replace function public.configure_weekend_edition(
  p_event_id text,
  p_points_multiplier numeric,
  p_multiplier_from_opening boolean,
  p_champion_pix_brl integer,
  p_edition_theme text
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  edition_day date;
  opening timestamptz;
  configured text;
begin
  if p_event_id is null or p_event_id !~ '^weekend-[0-9]{8}$' then raise exception 'weekend-edition-invalid'; end if;
  edition_day := to_date(substr(p_event_id, 9), 'YYYYMMDD');
  if to_char(edition_day, 'YYYYMMDD') <> substr(p_event_id, 9) or extract(isodow from edition_day) <> 5 then
    raise exception 'weekend-edition-invalid';
  end if;
  if p_multiplier_from_opening is null then raise exception 'weekend-edition-invalid'; end if;
  opening := (edition_day + time '08:00') at time zone 'America/Sao_Paulo';
  insert into public.weekend_league_events(id, starts_at, ends_at, patron_cutoff_at, points_multiplier, multiplier_starts_at, champion_pix_brl, edition_theme)
  select p_event_id, opening, opening + interval '2 days 13 hours', opening, p_points_multiplier,
    case when p_multiplier_from_opening then opening else (edition_day + 1)::timestamp at time zone 'America/Sao_Paulo' end,
    p_champion_pix_brl, p_edition_theme
  where opening + interval '2 days 13 hours' > now()
  on conflict (id) do update set
    points_multiplier = excluded.points_multiplier,
    multiplier_starts_at = case when p_multiplier_from_opening then public.weekend_league_events.starts_at
      else (date_trunc('day', public.weekend_league_events.starts_at at time zone 'America/Sao_Paulo') + interval '1 day') at time zone 'America/Sao_Paulo' end,
    champion_pix_brl = excluded.champion_pix_brl,
    edition_theme = excluded.edition_theme
  where public.weekend_league_events.settled_at is null and public.weekend_league_events.ends_at > now()
  returning id into configured;
  if configured is null then return false; end if;
  insert into public.weekend_league_patron_snapshot(event_id, user_id, eligible, paid_tier)
  select event.id, p.id, coalesce(p.paid and (p.paid_until is null or p.paid_until > event.patron_cutoff_at) and p.patron_until > event.patron_cutoff_at, false),
    public.weekend_paid_tier(p, event.patron_cutoff_at)
  from public.weekend_league_events event cross join public.profiles p
  where event.id = configured and clock_timestamp() <= event.patron_cutoff_at
  on conflict (event_id, user_id) do nothing;
  return true;
end $$;
revoke all on function public.configure_weekend_edition(text, numeric, boolean, integer, text) from public, anon, authenticated;
grant execute on function public.configure_weekend_edition(text, numeric, boolean, integer, text) to service_role;

-- Copy of the 0180 body. The differences:
--   an edition with champion_member_pix_brl reads the paid tier of the champion in the snapshot: the
--     Patron Pix, or the member Pix with the month of Patrono, or the prize of before without a Pix;
--     an edition without it (it opened before 0193) keeps the 0180 rule;
--   the reward row keeps the Pix owed and the paid tier;
--   every prize month is written to weekend_league_prize_time before the clocks move, in an edition
--     of either rule: the 0139 trigger then takes the snapshot of the next edition with the prize
--     already on record. The clocks get the same values as in 0180.
create or replace function public.settle_weekend_league(p_event_id text) returns boolean
language plpgsql security definer set search_path=public as $$
declare e public.weekend_league_events%rowtype; winner uuid; prize text; p public.profiles%rowtype; until_at timestamptz;
  tier text; pix integer; member_until timestamptz; prize_from timestamptz;
begin
 select * into e from public.weekend_league_events where id=p_event_id for update;
 if not found or not e.enabled or now()<e.ends_at or e.settled_at is not null then return false; end if;
 if exists(select 1 from public.multiplayer_rooms r where r.settings->>'weekendEventId'=e.id
   and r.started_at<e.ends_at and (r.status<>'finished' or not exists(select 1 from public.multiplayer_results res where res.room_id=r.id))) then return false; end if;
 select user_id into winner from public.weekend_league_ranking(e.id) where rank=1;
 if winner is null then return false; end if;
 insert into public.profiles(id) values(winner) on conflict do nothing;
 select * into p from public.profiles where id=winner for update;
 if e.champion_member_pix_brl is null then
   prize:=case when exists(select 1 from public.weekend_league_patron_snapshot s where s.event_id=e.id and s.user_id=winner and s.eligible)
     then 'pix_'||e.champion_pix_brl when public.is_member(p) then 'patron_month' else 'member_month' end;
   if prize like 'pix\_%' then pix:=e.champion_pix_brl; end if;
 else
   select s.paid_tier into tier from public.weekend_league_patron_snapshot s where s.event_id=e.id and s.user_id=winner;
   if tier='patron' then prize:='pix_'||e.champion_pix_brl; pix:=e.champion_pix_brl;
   elsif tier='member' then prize:='patron_month'; pix:=e.champion_member_pix_brl;
   else prize:=case when public.is_member(p) then 'patron_month' else 'member_month' end;
   end if;
 end if;
 insert into public.weekend_league_rewards(event_id,user_id,reward,pix_brl,paid_tier) values(e.id,winner,prize,pix,tier);
 if prize='patron_month' then
   until_at:=case when p.patron_until=public.membership_lifetime_until() then p.patron_until else greatest(now(),coalesce(p.patron_until,now()))+interval '1 month' end;
   member_until:=case when p.paid and p.paid_until is null then null else greatest(coalesce(p.paid_until,now()),until_at) end;
   prize_from:=greatest(now(),coalesce(p.patron_until,now()));
   if until_at>prize_from then
     insert into public.weekend_league_prize_time(event_id,user_id,tier,starts_at,ends_at) values(e.id,winner,'patron',prize_from,until_at);
   end if;
   -- The member clock a month of Patrono extends. A champion who is no longer a member has no paid
   -- member time left: everything from now on is the prize.
   prize_from:=case when public.is_member(p) then greatest(now(),coalesce(p.paid_until,now())) else now() end;
   if member_until>prize_from then
     insert into public.weekend_league_prize_time(event_id,user_id,tier,starts_at,ends_at) values(e.id,winner,'member',prize_from,member_until);
   end if;
   update public.profiles set paid=true,patron_until=until_at,paid_until=member_until where id=winner;
 elsif prize='member_month' then
   member_until:=greatest(now(),coalesce(p.paid_until,now()))+interval '1 month';
   insert into public.weekend_league_prize_time(event_id,user_id,tier,starts_at,ends_at) values(e.id,winner,'member',now(),member_until);
   update public.profiles set paid=true,paid_until=member_until where id=winner;
 end if;
 insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank)
 values(winner,'weekend_champion',e.id,1) on conflict do nothing;
 update public.weekend_league_events set settled_at=now() where id=e.id;
 return true;
end $$;
revoke all on function public.settle_weekend_league(text) from public,anon,authenticated;
grant execute on function public.settle_weekend_league(text) to service_role;

commit;
