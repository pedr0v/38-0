-- The reminder replaces pending lifetime and iPhone announcements.
create or replace function public.claim_lifetime_promo_notice(p_campaign text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare inserted integer;
begin
  if auth.uid() is null or p_campaign is null or p_campaign not in
    ('lifetime-2026-10-05', 'lifetime-reminder-2026-09-30') then return false; end if;
  if p_campaign = 'lifetime-reminder-2026-09-30' and exists (
    select 1 from public.profiles where id = auth.uid()
      and (paid_until = public.membership_lifetime_until()
        or patron_until = public.membership_lifetime_until())
  ) then return false; end if;
  if not exists (select 1 from public.membership_promos
    where key in ('lifetime-member', 'lifetime-patron')
      and starts_at <= now() and ends_at > now() and sold < quota) then return false; end if;
  insert into public.membership_promo_notices (user_id, campaign)
  values (auth.uid(), p_campaign) on conflict do nothing;
  get diagnostics inserted = row_count;
  if p_campaign = 'lifetime-reminder-2026-09-30' then
    insert into public.membership_promo_notices (user_id, campaign)
    values (auth.uid(), 'lifetime-2026-10-05'), (auth.uid(), 'iphone-launch-2026-09')
    on conflict do nothing;
  end if;
  return inserted = 1;
end;
$$;
revoke all on function public.claim_lifetime_promo_notice(text) from public, anon;
grant execute on function public.claim_lifetime_promo_notice(text) to authenticated;
