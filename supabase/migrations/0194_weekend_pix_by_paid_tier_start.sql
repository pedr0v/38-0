-- Starts the Weekend League Pix by paid tier (0193) on the data that exists when it is applied.
--
-- 1. The Pix of the rewards from before 0193 goes to pix_brl, so every Pix owed reads from one
--    column (`pix_brl is not null and pix_paid_at is null`).
-- 2. The prize months granted before 0193 go to weekend_league_prize_time, so they are no paid tier
--    either: a month of Patrono from the settlement (the edition in progress may still settle with
--    one before this is applied), a month of membership from the settlement. The settlement of
--    before did not keep where each month started, so the row is the month from the grant: exact
--    for a champion whose clock was not running, which is who got those prizes (a free champion
--    for the member month; a member without Patrono for the Patrono month). Two stretches are not
--    rebuilt, because their start is not on record, and read as paid until they end: the month of
--    Patrono of a champion whose Patrono clock was already running at the grant (the prize sits
--    after the time that champion paid for), and the member clock a month of Patrono extended (one
--    month after the grant at most). The settlement of 0193 records both from now on.
-- 3. Every edition that has not opened yet moves to the new rule: R$25 for the member champion, and
--    the paid tier of each account in its snapshot, which the 0139 trigger keeps current until the
--    cutoff. An edition that is open, or closed, keeps champion_member_pix_brl null and settles by
--    the rule of 0180. `eligible` is not rewritten.
--
-- This file has no transaction of its own and can be applied twice: its test
-- (supabase/tests/weekend-pix-tiers.sql) applies it on fixtures, and then again.

update public.weekend_league_rewards set pix_brl = substr(reward, 5)::integer
where reward in ('pix_50', 'pix_100') and pix_brl is null;

insert into public.weekend_league_prize_time(event_id, user_id, tier, starts_at, ends_at)
select r.event_id, r.user_id, case r.reward when 'patron_month' then 'patron' else 'member' end,
  r.granted_at, r.granted_at + interval '1 month'
from public.weekend_league_rewards r
where r.reward in ('patron_month', 'member_month')
  and not exists (select 1 from public.weekend_league_prize_time t where t.event_id = r.event_id)
  -- A lifetime Patrono clock never moves: that month of Patrono added no time.
  and not (r.reward = 'patron_month' and exists (
    select 1 from public.profiles p where p.id = r.user_id and p.patron_until = public.membership_lifetime_until()))
on conflict do nothing;

update public.weekend_league_events set champion_member_pix_brl = 25
where champion_member_pix_brl is null and settled_at is null and starts_at > now() and patron_cutoff_at >= now();

insert into public.weekend_league_patron_snapshot(event_id, user_id, eligible, paid_tier)
select event.id, p.id,
  coalesce(p.paid and (p.paid_until is null or p.paid_until > event.patron_cutoff_at) and p.patron_until > event.patron_cutoff_at, false),
  public.weekend_paid_tier(p, event.patron_cutoff_at)
from public.weekend_league_events event cross join public.profiles p
where now() <= event.patron_cutoff_at
on conflict (event_id, user_id) do update set paid_tier = excluded.paid_tier
where public.weekend_league_patron_snapshot.paid_tier is distinct from excluded.paid_tier;
