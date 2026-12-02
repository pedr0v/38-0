-- FdS edição Black (Pedro, 11/11): the Weekend League edition of Friday 27/11 to Sunday 29/11,
-- weekend-20261127 (FDS #9), counts double the whole edition and pays R$100 by Pix to its overall
-- champion. Regular editions keep R$50 and 1.5x from Saturday 00:00.
--
-- Each edition keeps its configuration in its own weekend_league_events row, on the server:
--   points_multiplier and multiplier_starts_at (0143): a room that starts from multiplier_starts_at
--     on is stamped with points_multiplier, and its results keep that stamp. maintain_weekend_league
--     creates regular editions at 1.50 from Saturday 00:00. The Black edition has 2.00 from its
--     opening, so every room of the edition counts double.
--   champion_pix_brl (new): the Pix of the overall champion who is a Patron when the edition opens
--     (the 0139 snapshot rule). settle_weekend_league records it as the reward pix_<amount>, paid by
--     hand (pix_paid_at). 50 by default, 100 in the Black edition.
--   edition_theme (new): null in a regular edition, 'black' in the Black edition. weekend_status
--     sends it to the client with the other columns, for the notice, the card and the notice key.
-- configure_weekend_edition() (new, service role) writes that configuration for one edition. This
-- migration calls it for the Black edition. Before the edition ends, the same call with the regular
-- values (1.50, false, 50, null) gives a regular edition back.
--
-- The Black edition has its own notice key, <event>:black. claim_weekend_league_notice accepts only
-- that key while a themed edition is open, so the notice opens once per account for everyone in this
-- edition (#48: once per edition, the mode draw stays inside the notice). Bundles from before this
-- release only know <event>, <event>:rotation and their ':multiplier' variants, and their notice says
-- R$50 and 1.5x from Saturday: the claim refuses those keys in a themed edition, so a signed-in player
-- on an old bundle sees no notice instead of a wrong one, and sees the Black notice once after the
-- update. Regular editions accept the same keys as 0177.
--
-- Rollout: this migration first, then multiplayer-room (weekend_status selects the new columns), then
-- the front end. The Black frames are 0181.
begin;

alter table public.weekend_league_events
  add column champion_pix_brl integer not null default 50,
  add column edition_theme text;
alter table public.weekend_league_events
  add constraint weekend_league_events_champion_pix_brl_check check (champion_pix_brl in (50, 100)),
  add constraint weekend_league_events_edition_theme_check check (edition_theme in ('black'));
comment on column public.weekend_league_events.champion_pix_brl is
  'Pix, in reais, of the overall champion who is a Patron when the edition opens. settle_weekend_league records it as the reward pix_<amount> (0180).';
comment on column public.weekend_league_events.edition_theme is
  'Theme of a special edition (black: the FdS edição Black), or null for a regular edition. Its notice key is <event>:<theme> (0180).';

-- Every amount an edition may pay has its reward key, so a configured edition always settles.
alter table public.weekend_league_rewards drop constraint weekend_league_rewards_reward_check;
alter table public.weekend_league_rewards add constraint weekend_league_rewards_reward_check
  check (reward in ('member_month','patron_month','pix_50','pix_100'));

-- Copy of the 0139 body. The difference: the Pix reward carries the amount of the edition.
create or replace function public.settle_weekend_league(p_event_id text) returns boolean
language plpgsql security definer set search_path=public as $$
declare e public.weekend_league_events%rowtype; winner uuid; prize text; p public.profiles%rowtype; until_at timestamptz;
begin
 select * into e from public.weekend_league_events where id=p_event_id for update;
 if not found or not e.enabled or now()<e.ends_at or e.settled_at is not null then return false; end if;
 if exists(select 1 from public.multiplayer_rooms r where r.settings->>'weekendEventId'=e.id
   and r.started_at<e.ends_at and (r.status<>'finished' or not exists(select 1 from public.multiplayer_results res where res.room_id=r.id))) then return false; end if;
 select user_id into winner from public.weekend_league_ranking(e.id) where rank=1;
 if winner is null then return false; end if;
 insert into public.profiles(id) values(winner) on conflict do nothing;
 select * into p from public.profiles where id=winner for update;
 prize:=case when exists(select 1 from public.weekend_league_patron_snapshot s where s.event_id=e.id and s.user_id=winner and s.eligible)
   then 'pix_'||e.champion_pix_brl when public.is_member(p) then 'patron_month' else 'member_month' end;
 insert into public.weekend_league_rewards(event_id,user_id,reward) values(e.id,winner,prize);
 if prize='patron_month' then
   until_at:=case when p.patron_until=public.membership_lifetime_until() then p.patron_until else greatest(now(),coalesce(p.patron_until,now()))+interval '1 month' end;
   update public.profiles set paid=true,patron_until=until_at,
     paid_until=case when paid and paid_until is null then null else greatest(coalesce(paid_until,now()),until_at) end where id=winner;
 elsif prize='member_month' then
   update public.profiles set paid=true,paid_until=greatest(now(),coalesce(paid_until,now()))+interval '1 month' where id=winner;
 end if;
 insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank)
 values(winner,'weekend_champion',e.id,1) on conflict do nothing;
 update public.weekend_league_events set settled_at=now() where id=e.id;
 return true;
end $$;
revoke all on function public.settle_weekend_league(text) from public,anon,authenticated;
grant execute on function public.settle_weekend_league(text) to service_role;

-- Copy of the 0177 body. The difference: a themed edition answers only to the key of its theme.
create or replace function public.claim_weekend_league_notice(p_campaign text) returns boolean
language plpgsql security definer set search_path=public as $$
declare inserted integer; notice_key text;
begin
 notice_key:=case when p_campaign like '%:multiplier' then left(p_campaign,-length(':multiplier')) else p_campaign end;
 if auth.uid() is null or not exists(
   select 1 from public.weekend_league_events event
   where event.enabled
     and event.starts_at<=clock_timestamp() and event.ends_at>clock_timestamp()
     and case when event.edition_theme is null
       then notice_key in (event.id, event.id||':rotation')
       else notice_key=event.id||':'||event.edition_theme end
 ) then return false; end if;
 insert into public.membership_promo_notices(user_id,campaign)
 values(auth.uid(),notice_key) on conflict do nothing;
 get diagnostics inserted=row_count;
 return inserted=1;
end $$;
revoke all on function public.claim_weekend_league_notice(text) from public,anon;
grant execute on function public.claim_weekend_league_notice(text) to authenticated;

-- Configures one edition, weekend-YYYYMMDD of a Friday: the multiplier (from the opening, or from
-- Saturday 00:00 as in a regular edition), the Pix of the champion and the theme. An edition that
-- does not exist yet is created as maintain_weekend_league creates every edition (Friday 08:00 to
-- Sunday 21:00, Patron snapshot at the opening, taken now and kept current by the 0139 trigger);
-- maintain then finds the row and leaves it alone. An existing edition keeps its schedule and its
-- snapshot. A room keeps the multiplier it was stamped with when it started. Returns false, and
-- changes nothing, once the edition has ended or settled. The table checks reject a value no
-- edition may have.
create function public.configure_weekend_edition(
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
  insert into public.weekend_league_patron_snapshot(event_id, user_id, eligible)
  select event.id, p.id, coalesce(p.paid and (p.paid_until is null or p.paid_until > event.patron_cutoff_at) and p.patron_until > event.patron_cutoff_at, false)
  from public.weekend_league_events event cross join public.profiles p
  where event.id = configured and clock_timestamp() <= event.patron_cutoff_at
  on conflict (event_id, user_id) do nothing;
  return true;
end $$;
revoke all on function public.configure_weekend_edition(text, numeric, boolean, integer, text) from public, anon, authenticated;
grant execute on function public.configure_weekend_edition(text, numeric, boolean, integer, text) to service_role;

-- The FdS edição Black: 2x from the opening, R$100 by Pix, the black theme.
select public.configure_weekend_edition('weekend-20261127', 2.00, true, 100, 'black');

commit;
