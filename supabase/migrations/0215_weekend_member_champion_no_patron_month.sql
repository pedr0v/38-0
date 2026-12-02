-- Weekend League: a member champion never wins a month of Patrono (Pedro and the team lead, 20/11).
--
-- The prize of the overall champion, by the paid tier of the snapshot (0193):
--   paid tier 'patron': the Patron Pix of the edition (champion_pix_brl). Unchanged.
--   paid tier 'member': the member Pix of the edition (champion_member_pix_brl), and nothing else.
--     Until now it came with a month of Patrono.
--   no paid tier, not a member: a month of membership. Unchanged.
--   no paid tier, a member (became one after the cutoff, or a member by a League prize): one more
--     month of membership on the member clock. Until now it was a month of Patrono.
-- An edition without a member Pix (it opened before 0193, the 0180 rule): the Patron of the 0139
-- snapshot gets the Pix, as before; any other champion gets a month of membership, a member
-- included. Until now a member got a month of Patrono there too.
--
-- The reward of a member Pix is 'pix_<member Pix>' ('pix_25', or 'pix_50' in an edition that pays the
-- member R$50); the reward constraint gains 'pix_25'. 'patron_month' stays allowed: the rewards
-- already settled are not touched, and neither are the clocks or the prize time they wrote.
--
-- A month of membership on a member clock that is open (paid, no paid_until: a card subscription)
-- or lifetime adds nothing to it: the clock stays as it is and no prize time is written. On any
-- other member clock the month starts where the clock ends, and that stretch is the prize time
-- (weekend_league_prize_time), written before the profile UPDATE as 0193 requires.
--
-- Rollout: db push only. No column changes, no Edge Function reads anything new. The front end text
-- changes with the same PR.
begin;

alter table public.weekend_league_rewards drop constraint weekend_league_rewards_reward_check;
alter table public.weekend_league_rewards add constraint weekend_league_rewards_reward_check
  check (reward in ('member_month','patron_month','pix_25','pix_50','pix_100'));

-- Copy of the 0193 body. The differences:
--   the member champion of the snapshot gets the member Pix only (reward pix_<amount>);
--   a champion without the Pix gets a month of membership, member or not, in an edition of either
--     rule: no settlement gives a month of Patrono any more;
--   that month starts where a running member clock ends (prize time from there), and leaves an open
--     or lifetime member clock as it is.
create or replace function public.settle_weekend_league(p_event_id text) returns boolean
language plpgsql security definer set search_path=public as $$
declare e public.weekend_league_events%rowtype; winner uuid; prize text; p public.profiles%rowtype;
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
   if exists(select 1 from public.weekend_league_patron_snapshot s where s.event_id=e.id and s.user_id=winner and s.eligible) then
     prize:='pix_'||e.champion_pix_brl; pix:=e.champion_pix_brl;
   else prize:='member_month';
   end if;
 else
   select s.paid_tier into tier from public.weekend_league_patron_snapshot s where s.event_id=e.id and s.user_id=winner;
   if tier='patron' then prize:='pix_'||e.champion_pix_brl; pix:=e.champion_pix_brl;
   elsif tier='member' then prize:='pix_'||e.champion_member_pix_brl; pix:=e.champion_member_pix_brl;
   else prize:='member_month';
   end if;
 end if;
 insert into public.weekend_league_rewards(event_id,user_id,reward,pix_brl,paid_tier) values(e.id,winner,prize,pix,tier);
 if prize='member_month' then
   if public.is_member(p) and (p.paid_until is null or p.paid_until=public.membership_lifetime_until()) then
     -- An open or lifetime member clock: a month adds nothing to it.
     null;
   else
     member_until:=greatest(now(),coalesce(p.paid_until,now()))+interval '1 month';
     -- A member's month starts where the paid member clock ends; anyone else's starts now.
     prize_from:=case when public.is_member(p) then greatest(now(),p.paid_until) else now() end;
     insert into public.weekend_league_prize_time(event_id,user_id,tier,starts_at,ends_at) values(e.id,winner,'member',prize_from,member_until);
     update public.profiles set paid=true,paid_until=member_until where id=winner;
   end if;
 end if;
 insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank)
 values(winner,'weekend_champion',e.id,1) on conflict do nothing;
 update public.weekend_league_events set settled_at=now() where id=e.id;
 return true;
end $$;
revoke all on function public.settle_weekend_league(text) from public,anon,authenticated;
grant execute on function public.settle_weekend_league(text) to service_role;

commit;
