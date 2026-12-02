-- A fourth named audience selector: 'non-members-30d'.
-- WHY: recent signups are a warm audience for launch campaigns. A separate selector
-- lets a campaign reach only them instead of the whole non-member base.
--
-- The selector list stays closed on purpose. Request payloads never become SQL.
-- Membership still comes only from profiles.paid. The date window filters recency,
-- never membership.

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
  if p_audience not in ('all', 'members', 'non-members', 'non-members-30d') then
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
     or (
       p_audience = 'non-members-30d'
       and coalesce(profile.paid, false) is false
       and auth_user.created_at >= now() - interval '30 days'
     )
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
