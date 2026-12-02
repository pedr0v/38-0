-- One announcement across devices, including existing lifetime Patrons.
create or replace function public.claim_patron_news_notice(p_campaign text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare inserted integer;
begin
  if auth.uid() is null or p_campaign is distinct from 'patron-club-2026-10-05'
    or now() >= timestamptz '2026-10-12 00:00:00-03' then return false; end if;
  insert into public.membership_promo_notices(user_id,campaign)
    values(auth.uid(),p_campaign) on conflict do nothing;
  get diagnostics inserted = row_count;
  return inserted = 1;
end $$;
revoke all on function public.claim_patron_news_notice(text) from public,anon;
grant execute on function public.claim_patron_news_notice(text) to authenticated;
