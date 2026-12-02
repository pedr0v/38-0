-- Email delivery hygiene (email review of 18/11/2026, card t_f2fe9165). No email is sent by this
-- migration. Apply it before the Edge Functions of the same PR.
--
--   1. Every engine mails only an address its owner confirmed (auth.users.email_confirmed_at).
--   2. School addresses get no commercial email. The login code (Supabase Auth) and the account
--      notices (the Pix renewal reminder and the `account-notice:<key>` broadcast audience) still
--      reach them. public.email_is_school_address() is the one place that says what a school is.
--   3. Broadcast audiences read public.is_member() and not profiles.paid, which stays true after a
--      one-off Pix period ends. New audiences: active-30d and active-90d.
--   4. Each sales automation holds 10% of its candidates out as a control group. The claim writes
--      their row with status 'holdout' and sends nothing. An account notice (the Pix renewal
--      reminder) has no control group: it goes to every member it is due to.
begin;

-- ---------------------------------------------------------------------------
-- 1. A fourth status. A 'holdout' row is a candidate the claim kept in the control group: it
--    counts as a send for the cooldowns, so the two groups differ only by the email itself.

alter table public.email_sends drop constraint if exists email_sends_status_check;
alter table public.email_sends add constraint email_sends_status_check
  check (status in ('pending', 'sent', 'failed', 'holdout'));

-- ---------------------------------------------------------------------------
-- 2. What counts as a school address. The rule reads the domain only:
--    - a label `edu` (x.edu, x.edu.br, edu.x.gov.br) or a label `g12` / `k12`;
--    - a school word anywhere in the domain: alun(o), estudante, escola, discente, academico,
--      educa(cao), colegio, ensino, student, school, senai, and sesi at the start of a label;
--    - the school domains with 15 or more accounts on 18/11/2026 that no rule above reaches.

create or replace function public.email_is_school_address(p_email text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    domain ~ '(^|\.)edu(\.|$)'
      or domain ~ '(^|\.)(g12|k12)\.'
      or domain ~ '(alun|estudante|escola|discente|academico|educa|colegio|ensino|student|school|senai)'
      or domain ~ '(^|[.-])(portal)?sesi'
      or domain ~ '(^|\.)(cnsrosario\.com\.br|bomjesus\.br|ienh\.com\.br|beityaacov\.com\.br|ckennedy\.com\.br|sousalvatoriano\.org\.br)$',
    false)
  from (select lower(split_part(btrim(p_email), '@', 2)) as domain) address;
$$;

revoke all on function public.email_is_school_address(text) from public, anon, authenticated;
grant execute on function public.email_is_school_address(text) to service_role;

-- The automations that are account or billing notices and not sales. They reach school addresses
-- and have no control group: a member who is not told the paid period is ending loses access
-- without warning. An automation that tells an account something about its own access or its own
-- charges belongs here; one that sells does not.
create or replace function public.email_campaign_is_account_notice(p_campaign text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(split_part(p_campaign, ':', 1) = 'pix-renewal-v1', false);
$$;

revoke all on function public.email_campaign_is_account_notice(text) from public, anon, authenticated;
grant execute on function public.email_campaign_is_account_notice(text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. The control group of the sales automations: 1 candidate in 10, decided by the account and the
--    send key alone, so every run and every retry gives the same answer. Never an account notice.

create or replace function public.email_automation_holdout(p_user_id uuid, p_campaign text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    not public.email_campaign_is_account_notice(p_campaign)
      and ('x' || substr(md5(p_user_id::text || ':' || p_campaign), 1, 8))::bit(32)::bigint % 10 = 0,
    false);
$$;

revoke all on function public.email_automation_holdout(uuid, text) from public, anon, authenticated;
grant execute on function public.email_automation_holdout(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. The claim is the last decision before a send. Copy of the 0110 body plus: the confirmed
--    address, the school rule, the cooldown that also reads holdout rows, and the control group.

create or replace function public.claim_email_send(
  p_user_id uuid, p_campaign text, p_variant text default null
)
returns setof public.email_sends
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.email_sends%rowtype;
  v_email text;
  v_confirmed_at timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_user_id::text), 3801);
  if exists (select 1 from public.email_suppressions where user_id = p_user_id) then return; end if;
  select u.email, u.email_confirmed_at into v_email, v_confirmed_at
  from auth.users u where u.id = p_user_id;
  if v_confirmed_at is null or nullif(btrim(v_email), '') is null then return; end if;
  if not public.email_campaign_is_account_notice(p_campaign)
     and public.email_is_school_address(v_email) then
    return;
  end if;
  -- Recheck membership at the last possible point, not only during candidate selection.
  if p_campaign not like 'pix-renewal-v1:%' and exists (
    select 1 from public.profiles p where p.id = p_user_id and public.is_member(p)
  ) then return; end if;
  if exists (
    select 1 from public.email_sends send
    where send.user_id = p_user_id
      and send.campaign <> p_campaign
      and (
        (send.status in ('sent', 'holdout')
          and send.sent_at >= now() - public.email_send_cooldown(p_campaign, send.campaign))
        or (send.status = 'pending' and send.claimed_at >= now() - interval '15 minutes')
      )
  ) then
    return;
  end if;

  -- Control group (sales automations only: email_automation_holdout() is false for an account
  -- notice). Only a send that was never tried can enter it: a row that already exists may have
  -- reached the inbox.
  if public.email_automation_holdout(p_user_id, p_campaign) and not exists (
    select 1 from public.email_sends send
    where send.user_id = p_user_id and send.campaign = p_campaign
  ) then
    insert into public.email_sends (user_id, campaign, variant, status, claimed_at, sent_at, attempts)
    values (p_user_id, p_campaign, p_variant, 'holdout', null, now(), 0);
    return;
  end if;

  insert into public.email_sends (
    user_id, campaign, variant, status, claimed_at, sent_at, attempts,
    next_attempt_at, dead_lettered_at
  ) values (
    p_user_id, p_campaign, p_variant, 'pending', now(), now(), 0, null, null
  )
  on conflict (user_id, campaign) do update set
    status = 'pending',
    claimed_at = now(),
    variant = excluded.variant,
    next_attempt_at = null,
    last_error = null
  where public.email_sends.dead_lettered_at is null
    and public.email_sends.attempts < 5 and (
    (public.email_sends.status = 'failed'
      and coalesce(public.email_sends.next_attempt_at, '-infinity'::timestamptz) <= now())
    or (public.email_sends.status = 'pending'
      and public.email_sends.claimed_at < now() - interval '15 minutes')
  )
  returning * into v_row;
  if found then return next v_row; end if;
end;
$$;

revoke execute on function public.claim_email_send(uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_email_send(uuid, text, text) to service_role;

-- A held-out candidate leaves the checkout queue like a sent one. Copy of the 0037 body.
create or replace function public.remove_ineligible_email_candidates()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_table_name = 'profiles' then
    if new.paid is true and (
      case
        when new.paid_until is not null then new.paid_until > now()
        when new.renews_at is not null then new.renews_at > now()
        else true
      end
    ) then
      delete from public.email_automation_candidate_state where user_id = new.id;
    end if;
  elsif tg_table_name = 'email_sends' then
    if new.status in ('sent', 'holdout') then
      delete from public.email_automation_candidate_state
      where user_id = new.user_id and campaign = new.campaign;
    end if;
  else
    delete from public.email_automation_candidate_state where user_id = new.user_id;
  end if;
  return new;
end;
$$;

revoke execute on function public.remove_ineligible_email_candidates() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Candidates. Each list drops the accounts the claim would refuse, so a run never spends its
--    budget on them.

-- Copy of the 0110 body plus the confirmed address, the school rule, public.is_member() and the
-- holdout rows.
create or replace function public.email_automation_candidates(
  p_campaign text,
  p_limit integer default 100
)
returns table (
  user_id uuid,
  email text,
  provider text,
  language text,
  attempted_at timestamptz,
  attempt_key text,
  source text,
  variant text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_campaign is null or p_campaign not in ('checkout-abandoned-v1', 'active-nonmember-v1') then
    raise exception 'invalid email campaign' using errcode = '22000';
  end if;

  return query
  select candidate.user_id,
    btrim(users.email)::text,
    candidate.provider,
    candidate.language,
    candidate.attempted_at,
    candidate.attempt_key,
    candidate.source,
    candidate.variant
  from public.email_automation_candidate_state candidate
  join public.profiles profile on profile.id = candidate.user_id
  join auth.users users on users.id = candidate.user_id
  where candidate.campaign = p_campaign
    and nullif(btrim(users.email), '') is not null
    and users.email_confirmed_at is not null
    and not public.email_is_school_address(users.email)
    and (
      (p_campaign = 'checkout-abandoned-v1' and candidate.attempted_at <= now() - interval '1 day')
      -- ACTIVE_NONMEMBER_MIN_ACCOUNT_AGE: tune this literal to change the account holdback.
      or (p_campaign = 'active-nonmember-v1' and candidate.attempted_at >= now() - interval '21 days'
        and users.created_at <= now() - interval '7 days')
    )
    and not public.is_member(profile)
    and not exists (
      select 1 from public.email_suppressions suppression
      where suppression.user_id = candidate.user_id
    )
    and not exists (
      select 1 from public.email_sends sent
      where sent.user_id = candidate.user_id
        and sent.campaign = candidate.campaign
        and sent.status in ('sent', 'holdout')
    )
    and not exists (
      select 1 from public.email_sends retry
      where retry.user_id = candidate.user_id
        and retry.campaign = candidate.campaign
        and (
          retry.dead_lettered_at is not null
          or (retry.status = 'failed' and coalesce(retry.next_attempt_at, now()) > now())
          or (retry.status = 'pending' and retry.claimed_at >= now() - interval '15 minutes')
        )
    )
    and not exists (
      select 1 from public.email_sends recent
      where recent.user_id = candidate.user_id
        and recent.status in ('sent', 'holdout')
        and recent.sent_at >= now() - public.email_send_cooldown(p_campaign, recent.campaign)
    )
  order by candidate.attempted_at, candidate.user_id
  limit greatest(1, least(coalesce(p_limit, 100), 400));
end;
$$;

revoke execute on function public.email_automation_candidates(text, integer)
  from public, anon, authenticated;
grant execute on function public.email_automation_candidates(text, integer)
  to service_role;

-- Copy of the 0110 body plus the confirmed address, the school rule and the holdout rows.
create or replace function public.email_welcome_candidates(p_campaign text, p_limit integer default 100)
returns table(user_id uuid, email text, language text, attempted_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare youngest interval; oldest interval;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  case p_campaign
    when 'welcome-d0-v1' then youngest := interval '1 hour'; oldest := interval '1 day';
    when 'welcome-d2-v1' then youngest := interval '2 days'; oldest := interval '4 days';
    when 'welcome-d5-v1' then youngest := interval '5 days'; oldest := interval '8 days';
    else raise exception 'invalid welcome campaign' using errcode = '22000';
  end case;
  return query select u.id, btrim(u.email)::text,
    case when u.raw_user_meta_data->>'language' in ('en','es') then 'en' else 'pt' end,
    u.created_at
  from auth.users u
  join public.profiles p on p.id = u.id
  where u.created_at between now() - oldest and now() - youngest
    and nullif(btrim(u.email), '') is not null
    and u.email_confirmed_at is not null
    and not public.email_is_school_address(u.email)
    and not public.is_member(p)
    and not exists(select 1 from public.email_suppressions x where x.user_id = u.id)
    and not exists(select 1 from public.email_sends s where s.user_id = u.id and (
      (s.campaign = p_campaign and (s.status in ('sent', 'holdout') or s.dead_lettered_at is not null
        or (s.status = 'failed' and s.next_attempt_at > now())
        or (s.status = 'pending' and s.claimed_at >= now() - interval '15 minutes')))
      or (s.status in ('sent', 'holdout')
        and s.sent_at >= now() - public.email_send_cooldown(p_campaign, s.campaign))
      or (s.status = 'pending' and s.claimed_at >= now() - interval '15 minutes')
    ))
  order by u.created_at, u.id
  limit greatest(1, least(coalesce(p_limit, 100), 400));
end; $$;

revoke all on function public.email_welcome_candidates(text, integer) from public, anon, authenticated;
grant execute on function public.email_welcome_candidates(text, integer) to service_role;

-- The address and the language of the candidates the Edge Function builds itself (Pix renewal,
-- expired member, lost Daily Challenge, membership page visit). It answers only for the accounts
-- that may get that campaign, in one query instead of one Auth call per account.
create or replace function public.email_automation_recipients(p_user_ids uuid[], p_campaign text)
returns table (user_id uuid, email text, language text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_campaign is null or p_campaign not in (
    'pix-renewal-v1', 'member-expired-v1', 'daily-lost-v1', 'cta-winback-v1'
  ) then
    raise exception 'invalid email campaign' using errcode = '22000';
  end if;
  if coalesce(cardinality(p_user_ids), 0) > 400 then
    raise exception 'too-many-email-recipients' using errcode = '22000';
  end if;

  return query
  select auth_user.id,
    btrim(auth_user.email)::text,
    case when auth_user.raw_user_meta_data->>'language' in ('en', 'es') then 'en' else 'pt' end
  from auth.users auth_user
  where auth_user.id = any(p_user_ids)
    and nullif(btrim(auth_user.email), '') is not null
    and auth_user.email_confirmed_at is not null
    and (
      public.email_campaign_is_account_notice(p_campaign)
      or not public.email_is_school_address(auth_user.email)
    )
  order by auth_user.id;
end;
$$;

revoke all on function public.email_automation_recipients(uuid[], text) from public, anon, authenticated;
grant execute on function public.email_automation_recipients(uuid[], text) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Broadcast audiences. Copy of the 0183 body plus:
--    - every audience, the account notice included, keeps only confirmed addresses;
--    - the named audiences drop school addresses; an account notice still reaches them;
--    - members / non-members read public.is_member() (a missing profile is a non-member);
--    - active-30d / active-90d: accounts with a Daily Challenge result, a multiplayer result or a
--      trophy room save in the last 30 / 90 days, members or not.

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
  v_active_since timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_audience ~ '^account-notice:[a-z0-9][a-z0-9._-]{0,99}$' then
    v_notice_key := substr(p_audience, length('account-notice:') + 1);
  elsif p_audience is null
     or p_audience not in ('all', 'members', 'non-members', 'non-members-30d', 'active-30d', 'active-90d') then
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
      and auth_user.email_confirmed_at is not null
    order by auth_user.created_at asc, auth_user.id asc
    offset ((p_page::bigint - 1) * p_page_size::bigint)
    limit (p_page_size + 1);
    return;
  end if;

  if p_audience in ('active-30d', 'active-90d') then
    v_active_since := now() - case p_audience when 'active-30d' then interval '30 days' else interval '90 days' end;
    return query
    select
      auth_user.id,
      auth_user.email::text,
      auth_user.created_at
    from auth.users auth_user
    where auth_user.email_confirmed_at is not null
      and not public.email_is_school_address(auth_user.email)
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

revoke execute on function public.email_broadcast_audience_page(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.email_broadcast_audience_page(text, integer, integer)
  to service_role;

commit;
