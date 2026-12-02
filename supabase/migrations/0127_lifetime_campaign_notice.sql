-- Campaign notice deduplication only.
-- Dates and quotas are configured in existing membership_promos rows; preserve them here.

create table public.membership_promo_notices (
  user_id uuid not null references auth.users(id) on delete cascade,
  campaign text not null,
  seen_at timestamptz not null default now(),
  primary key (user_id, campaign)
);
alter table public.membership_promo_notices enable row level security;
revoke all on public.membership_promo_notices from public, anon, authenticated;
grant all on public.membership_promo_notices to service_role;

-- Atomic: only the first device claims the automatic popup. No buyer data exposed.
create or replace function public.claim_lifetime_promo_notice(p_campaign text)
returns boolean language plpgsql security definer set search_path = public as $$
declare inserted integer;
begin
  if auth.uid() is null or p_campaign is distinct from 'lifetime-2026-10-05' then return false; end if;
  if not exists (select 1 from public.membership_promos
    where key in ('lifetime-member', 'lifetime-patron')
      and starts_at <= now() and ends_at > now() and sold < quota) then return false; end if;
  insert into public.membership_promo_notices (user_id, campaign)
  values (auth.uid(), p_campaign) on conflict do nothing;
  get diagnostics inserted = row_count;
  return inserted = 1;
end;
$$;
revoke all on function public.claim_lifetime_promo_notice(text) from public, anon;
grant execute on function public.claim_lifetime_promo_notice(text) to authenticated;
