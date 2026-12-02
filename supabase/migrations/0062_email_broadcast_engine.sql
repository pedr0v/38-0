-- Payload-driven email broadcasts need two server-only primitives:
-- 1. deterministic Auth paging, because unordered OFFSET paging silently skipped real users;
-- 2. immutable campaign registration, because reusing an id with different copy corrupts
--    (user_id, campaign) dedupe history and can produce an irreversible mixed broadcast.
--
-- Edge Functions call both with the service role. Browser roles receive no table or function access.

create table if not exists public.email_broadcast_campaigns (
  campaign text primary key,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);

alter table public.email_broadcast_campaigns enable row level security;

revoke all on table public.email_broadcast_campaigns from public, anon, authenticated;
grant all on table public.email_broadcast_campaigns to service_role;

create or replace function public.ensure_email_broadcast_campaign(
  p_campaign text,
  p_payload_hash text,
  p_register boolean default false
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payload_hash text;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if nullif(btrim(p_campaign), '') is null
     or p_payload_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid-email-broadcast-campaign' using errcode = '22000';
  end if;

  select campaign.payload_hash
  into v_payload_hash
  from public.email_broadcast_campaigns campaign
  where campaign.campaign = p_campaign;

  if found then
    return case when v_payload_hash = p_payload_hash then 'matched' else 'mismatch' end;
  end if;
  if not coalesce(p_register, false) then
    return 'unregistered';
  end if;

  insert into public.email_broadcast_campaigns (campaign, payload_hash)
  values (p_campaign, p_payload_hash)
  on conflict (campaign) do nothing;

  select campaign.payload_hash
  into v_payload_hash
  from public.email_broadcast_campaigns campaign
  where campaign.campaign = p_campaign;

  return case
    when v_payload_hash = p_payload_hash then 'registered'
    else 'mismatch'
  end;
end;
$$;

revoke execute on function public.ensure_email_broadcast_campaign(text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.ensure_email_broadcast_campaign(text, text, boolean)
  to service_role;

create or replace function public.email_broadcast_audience_page(
  p_audience text,
  p_page integer default 1,
  p_page_size integer default 500
)
returns table (user_id uuid, email text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_audience not in ('all', 'members', 'non-members') then
    raise exception 'invalid-email-broadcast-audience' using errcode = '22000';
  end if;
  if p_page is null or p_page < 1
     or p_page_size is null or p_page_size < 1 or p_page_size > 500 then
    raise exception 'invalid-email-broadcast-page' using errcode = '22000';
  end if;

  return query
  select
    auth_user.id,
    auth_user.email::text,
    auth_user.created_at
  from auth.users auth_user
  left join public.profiles profile on profile.id = auth_user.id
  where p_audience = 'all'
     or (p_audience = 'members' and profile.paid is true)
     or (p_audience = 'non-members' and coalesce(profile.paid, false) is false)
  -- WHY: OFFSET without a deterministic order silently dropped users in a prior paged job.
  -- New Auth users append to this ascending order instead of shifting already-read pages.
  order by auth_user.created_at asc, auth_user.id asc
  offset ((p_page::bigint - 1) * p_page_size::bigint)
  -- One probe row tells the Edge Function whether a next page exists.
  limit (p_page_size + 1);
end;
$$;

revoke execute on function public.email_broadcast_audience_page(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.email_broadcast_audience_page(text, integer, integer)
  to service_role;
