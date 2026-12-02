-- Reuse account-scoped notice receipts; no entitlements or payments change.
create or replace function public.claim_app_launch_notice(p_campaign text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare inserted integer;
begin
  if auth.uid() is null or p_campaign is distinct from 'iphone-launch-2026-09' then return false; end if;
  insert into public.membership_promo_notices (user_id, campaign)
  values (auth.uid(), p_campaign) on conflict do nothing;
  get diagnostics inserted = row_count;
  return inserted = 1;
end;
$$;
revoke all on function public.claim_app_launch_notice(text) from public, anon;
grant execute on function public.claim_app_launch_notice(text) to authenticated;
