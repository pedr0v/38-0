-- The Weekend League notice opens once per edition (Pedro, 06/11).
--
-- Until this release the client claimed one more key once the Saturday multiplier started
-- (<event>:multiplier, or <event>:rotation:multiplier with the rotation on), so the notice opened
-- again every Saturday for players who had seen it on Friday. The new bundle claims only the edition
-- key (<event>, or <event>:rotation) and shows the multiplier inside the notice.
--
-- Bundles that have not updated yet still send the ':multiplier' keys: native apps keep the old bundle
-- until the player taps "Update now", and a tab keeps it until it reloads. Such a key now claims the
-- edition key itself, at any time of the edition: the notice stays closed for a player who has seen
-- it, and opens once for a player who has not. The ':multiplier' keys stay accepted, so no client
-- gets an error.
begin;

-- Copy of the 0173 body. The difference: a ':multiplier' key is the edition key without the suffix,
-- with no wait for the multiplier.
create or replace function public.claim_weekend_league_notice(p_campaign text) returns boolean
language plpgsql security definer set search_path=public as $$
declare inserted integer; notice_key text;
begin
 notice_key:=case when p_campaign like '%:multiplier' then left(p_campaign,-length(':multiplier')) else p_campaign end;
 if auth.uid() is null or not exists(
   select 1 from public.weekend_league_events event
   where event.enabled
     and event.starts_at<=clock_timestamp() and event.ends_at>clock_timestamp()
     and notice_key in (event.id, event.id||':rotation')
 ) then return false; end if;
 insert into public.membership_promo_notices(user_id,campaign)
 values(auth.uid(),notice_key) on conflict do nothing;
 get diagnostics inserted=row_count;
 return inserted=1;
end $$;
revoke all on function public.claim_weekend_league_notice(text) from public,anon;
grant execute on function public.claim_weekend_league_notice(text) to authenticated;

commit;
