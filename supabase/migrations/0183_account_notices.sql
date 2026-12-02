-- Account notices: a club notice for a list of accounts, shown once per account across devices.
--
-- The first one apologizes to the members whose Pix Automático renewal was charged while an error
-- of ours did not renew their membership (card t_03245377). Their accounts were fixed by hand in
-- production: paid_until + 1 month and Patrono until the end of that period. The site and the app
-- show them the notice once (src/accountNotices.ts), and the same accounts get the apology by email
-- (email-broadcast with the audience 'account-notice:pix-renewal-2026-11',
-- campaigns/desculpas-pix-2026-11).
--
-- 1. public.account_notices: one row per account and notice. A migration (or the service role)
--    picks the accounts; the first device that shows the notice sets shown_at.
-- 2. public.claim_account_notice(p_campaign): the client claims its own notice. p_campaign is the
--    notice key, the contract of the other claim_*_notice functions (src/campaignNotice.ts).
-- 3. email_broadcast_audience_page accepts 'account-notice:<key>': the accounts with a row for that
--    notice, whether or not they have seen it. The request names a notice, never SQL or ids.
-- 4. The rows of 'pix-renewal-2026-11'. An id missing from auth.users is skipped, so the local
--    db:verify (no such accounts) inserts nothing.

begin;

-- ---------------------------------------------------------------------------
-- 1. The table. Browser roles get nothing: the client reaches it through the claim only.

create table public.account_notices (
  user_id uuid not null references auth.users (id) on delete cascade,
  notice_key text not null check (notice_key ~ '^[a-z0-9][a-z0-9._-]{0,99}$'),
  created_at timestamptz not null default now(),
  shown_at timestamptz,
  primary key (user_id, notice_key)
);

comment on table public.account_notices is
  'Club notices for a list of accounts (0183). The text lives in src/accountNotices.ts; shown_at is set by claim_account_notice, once per account across devices.';

alter table public.account_notices enable row level security;
revoke all on public.account_notices from public, anon, authenticated;
grant select, insert, update, delete on public.account_notices to service_role;

-- ---------------------------------------------------------------------------
-- 2. The claim: true once, for the first device of the account that asks. Another account's row,
--    a notice already shown and an unknown key all answer false.

create function public.claim_account_notice(p_campaign text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare claimed integer;
begin
  if auth.uid() is null or p_campaign is null then
    return false;
  end if;
  update public.account_notices
     set shown_at = now()
   where user_id = auth.uid()
     and notice_key = p_campaign
     and shown_at is null;
  get diagnostics claimed = row_count;
  return claimed = 1;
end;
$$;

revoke all on function public.claim_account_notice(text) from public, anon;
grant execute on function public.claim_account_notice(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Email audience of a notice. Copy of the 0119 body plus the 'account-notice:<key>' selector,
--    which reads the accounts from account_notices (seen or not) in the same deterministic order.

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
declare
  v_notice_key text;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_audience ~ '^account-notice:[a-z0-9][a-z0-9._-]{0,99}$' then
    v_notice_key := substr(p_audience, length('account-notice:') + 1);
  elsif p_audience is null
     or p_audience not in ('all', 'members', 'non-members', 'non-members-30d') then
    raise exception 'invalid-email-broadcast-audience' using errcode = '22000';
  end if;
  if p_page is null or p_page < 1
     or p_page_size is null or p_page_size < 1 or p_page_size > 500 then
    raise exception 'invalid-email-broadcast-page' using errcode = '22000';
  end if;

  if v_notice_key is not null then
    return query
    select
      auth_user.id,
      auth_user.email::text,
      auth_user.created_at
    from public.account_notices notice
    join auth.users auth_user on auth_user.id = notice.user_id
    where notice.notice_key = v_notice_key
    order by auth_user.created_at asc, auth_user.id asc
    offset ((p_page::bigint - 1) * p_page_size::bigint)
    limit (p_page_size + 1);
    return;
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

-- ---------------------------------------------------------------------------
-- 4. The Pix Automático renewal apology (Pedro, 13/11): the 8 accounts of card t_df6b744c. A ninth
--    affected account was answered by Pedro directly and is not on the list.

do $$
declare inserted integer;
begin
  insert into public.account_notices (user_id, notice_key)
  select auth_user.id, 'pix-renewal-2026-11'
  from auth.users auth_user
  where auth_user.id in (
    '00000000-0000-4000-8000-000000990102',
    '00000000-0000-4000-8000-000000990101',
    '00000000-0000-4000-8000-000000990106',
    '00000000-0000-4000-8000-000000990107',
    '00000000-0000-4000-8000-000000990103',
    '00000000-0000-4000-8000-000000990105',
    '00000000-0000-4000-8000-000000990108',
    '00000000-0000-4000-8000-000000990104'
  )
  on conflict do nothing;
  get diagnostics inserted = row_count;
  raise notice 'pix-renewal-2026-11: % of 8 accounts got the notice.', inserted;
end;
$$;

commit;
