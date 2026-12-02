-- Broadcast audiences for the Black Friday email (card t_1887f984). No email is sent by this
-- migration. Apply it before the Edge Functions of the same PR.
--
--   1. public.email_account_language(): the language an account reads its emails in, one of
--      pt / en / es. The automations keep their own pt / en answer.
--   2. public.email_broadcast_audience_page() takes a fourth argument, p_language: with it, a page
--      keeps only the accounts of that language, so one campaign can go out as three payloads, one
--      per language. Without it every audience answers as before.
--   3. Two audiences:
--      - active-30d-non-members: active-30d without the accounts that are members now;
--      - benefits-viewers:<campaign>: the accounts that were sent <campaign>, are still not
--        members, and opened the membership page in the last 7 days. It is the audience of a
--        reminder of that campaign.
begin;

-- ---------------------------------------------------------------------------
-- 1. The language of an account is what the site wrote on it at sign-up
--    (auth.users.raw_user_meta_data ->> 'language'). An account without it is Portuguese.

create or replace function public.email_account_language(p_user_meta jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_user_meta->>'language' in ('en', 'es') then p_user_meta->>'language' else 'pt' end;
$$;

revoke all on function public.email_account_language(jsonb) from public, anon, authenticated;
grant execute on function public.email_account_language(jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 2. The audiences. Copy of the 0192 body plus the language filter on every audience and the two
--    audiences above. The three-argument function goes away: a call that names three arguments
--    (the Edge Function deployed before this PR) resolves to this one, with p_language null.

drop function if exists public.email_broadcast_audience_page(text, integer, integer);

create or replace function public.email_broadcast_audience_page(
  p_audience text,
  p_page integer default 1,
  p_page_size integer default 500,
  p_language text default null
)
returns table (user_id uuid, email text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_notice_key text;
  v_first_campaign text;
  v_active_since timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_audience ~ '^account-notice:[a-z0-9][a-z0-9._-]{0,99}$' then
    v_notice_key := substr(p_audience, length('account-notice:') + 1);
  -- The campaign id format of the engine: up to 120 characters.
  elsif p_audience ~ '^benefits-viewers:[a-z0-9][a-z0-9._-]{0,119}$' then
    v_first_campaign := substr(p_audience, length('benefits-viewers:') + 1);
  elsif p_audience is null
     or p_audience not in ('all', 'members', 'non-members', 'non-members-30d', 'active-30d', 'active-90d', 'active-30d-non-members') then
    raise exception 'invalid-email-broadcast-audience' using errcode = '22000';
  end if;
  if p_language is not null and p_language not in ('pt', 'en', 'es') then
    raise exception 'invalid-email-broadcast-language' using errcode = '22000';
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
      and auth_user.email_confirmed_at is not null
      and (p_language is null or public.email_account_language(auth_user.raw_user_meta_data) = p_language)
    order by auth_user.created_at asc, auth_user.id asc
    offset ((p_page::bigint - 1) * p_page_size::bigint)
    limit (p_page_size + 1);
    return;
  end if;

  if v_first_campaign is not null then
    return query
    select
      auth_user.id,
      auth_user.email::text,
      auth_user.created_at
    from public.email_sends first_send
    join auth.users auth_user on auth_user.id = first_send.user_id
    left join public.profiles profile on profile.id = auth_user.id
    -- Only an email the provider accepted: a failed or pending send may never have arrived.
    where first_send.campaign = v_first_campaign
      and first_send.status = 'sent'
      and auth_user.email_confirmed_at is not null
      and not public.email_is_school_address(auth_user.email)
      and not coalesce(public.is_member(profile), false)
      and (p_language is null or public.email_account_language(auth_user.raw_user_meta_data) = p_language)
      -- Opened the membership page: came from a link of that email (every link of a sales
      -- campaign opens it), or clicked a membership call inside the game, which is what
      -- membership_cta_events records.
      and (
        first_send.visited_at >= now() - interval '7 days'
        or exists (
          select 1 from public.membership_cta_events cta
          where cta.user_id = auth_user.id and cta.created_at >= now() - interval '7 days'
        )
      )
    -- The window moves with the clock and a purchase takes an account out: run the pages again
    -- from 1 after the last one, as for the active audiences.
    order by auth_user.created_at asc, auth_user.id asc
    offset ((p_page::bigint - 1) * p_page_size::bigint)
    limit (p_page_size + 1);
    return;
  end if;

  if p_audience in ('active-30d', 'active-90d', 'active-30d-non-members') then
    v_active_since := now() - case p_audience when 'active-90d' then interval '90 days' else interval '30 days' end;
    return query
    select
      auth_user.id,
      auth_user.email::text,
      auth_user.created_at
    from auth.users auth_user
    left join public.profiles profile on profile.id = auth_user.id
    where auth_user.email_confirmed_at is not null
      and not public.email_is_school_address(auth_user.email)
      and (p_audience <> 'active-30d-non-members' or not coalesce(public.is_member(profile), false))
      and (p_language is null or public.email_account_language(auth_user.raw_user_meta_data) = p_language)
      and auth_user.id in (
        select daily.user_id from public.daily_challenge_scores daily where daily.created_at >= v_active_since
        union
        select result.user_id from public.multiplayer_results result where result.created_at >= v_active_since
        union
        select trophies.user_id from public.trophy_room trophies where trophies.updated_at >= v_active_since
      )
    -- The window moves with the clock, so an account can leave the audience between two pages and
    -- shift the ones after it. The send dedupes by (user, campaign): run the pages again from 1.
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
  where auth_user.email_confirmed_at is not null
    and not public.email_is_school_address(auth_user.email)
    and (p_language is null or public.email_account_language(auth_user.raw_user_meta_data) = p_language)
    and (
      p_audience = 'all'
      or (p_audience = 'members' and coalesce(public.is_member(profile), false))
      or (p_audience = 'non-members' and not coalesce(public.is_member(profile), false))
      or (
        p_audience = 'non-members-30d'
        and not coalesce(public.is_member(profile), false)
        and auth_user.created_at >= now() - interval '30 days'
      )
    )
  -- WHY: OFFSET without a deterministic order silently dropped users in a prior paged job.
  -- New Auth users append to this ascending order instead of shifting already-read pages.
  order by auth_user.created_at asc, auth_user.id asc
  offset ((p_page::bigint - 1) * p_page_size::bigint)
  -- One probe row tells the Edge Function whether a next page exists.
  limit (p_page_size + 1);
end;
$$;

revoke execute on function public.email_broadcast_audience_page(text, integer, integer, text)
  from public, anon, authenticated;
grant execute on function public.email_broadcast_audience_page(text, integer, integer, text)
  to service_role;

commit;
