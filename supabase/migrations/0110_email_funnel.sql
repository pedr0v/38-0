-- Conversion-focused email sequence and first-party, per-send measurement.
-- No emails are sent by this migration. Apply before the runner and frontend.
begin;

create or replace function public.email_send_cooldown(next_campaign text, previous_campaign text)
returns interval language sql immutable set search_path = public as $$
  select case
    when next_campaign like 'welcome-d_-v1' and previous_campaign like 'welcome-d_-v1'
      then interval '1 day'
    when next_campaign = 'checkout-abandoned-v1' or next_campaign like 'pix-renewal-v1:%'
      then interval '1 day'
    else interval '7 days' end;
$$;
revoke all on function public.email_send_cooldown(text, text) from public, anon, authenticated;
grant execute on function public.email_send_cooldown(text, text) to service_role;

alter table public.email_sends
  add column if not exists attribution_token uuid not null default gen_random_uuid(),
  add column if not exists funnel_version text,
  add column if not exists visited_at timestamptz,
  add column if not exists checkout_started_at timestamptz,
  add column if not exists checkout_method text,
  add column if not exists checkout_cycle text,
  add column if not exists checkout_was_member boolean,
  add column if not exists converted_at timestamptz;
create unique index if not exists email_sends_attribution_token_idx on public.email_sends(attribution_token);
create index if not exists email_sends_conversion_pending_idx on public.email_sends(user_id, checkout_started_at desc)
  where converted_at is null and checkout_started_at is not null;

create or replace function public.claim_email_send(
  p_user_id uuid, p_campaign text, p_variant text default null
)
returns setof public.email_sends
language plpgsql
security definer
set search_path = public
as $$
declare v_row public.email_sends%rowtype;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_user_id::text), 3801);
  if exists (select 1 from public.email_suppressions where user_id = p_user_id) then return; end if;
  -- Recheck membership at the last possible point, not only during candidate selection.
  if p_campaign not like 'pix-renewal-v1:%' and exists (
    select 1 from public.profiles p where p.id = p_user_id and public.is_member(p)
  ) then return; end if;
  if exists (
    select 1 from public.email_sends send
    where send.user_id = p_user_id
      and send.campaign <> p_campaign
      and (
        (send.status = 'sent' and send.sent_at >= now() - public.email_send_cooldown(p_campaign, send.campaign))
        or (send.status = 'pending' and send.claimed_at >= now() - interval '15 minutes')
      )
  ) then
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
    and (
      (p_campaign = 'checkout-abandoned-v1' and candidate.attempted_at <= now() - interval '1 day')
      -- ACTIVE_NONMEMBER_MIN_ACCOUNT_AGE: tune this literal to change the account holdback.
      or (p_campaign = 'active-nonmember-v1' and candidate.attempted_at >= now() - interval '21 days'
        and users.created_at <= now() - interval '7 days')
    )
    and not (profile.paid is true and (
      case
        when profile.paid_until is not null then profile.paid_until > now()
        when profile.renews_at is not null then profile.renews_at > now()
        else true
      end
    ))
    and not exists (
      select 1 from public.email_suppressions suppression
      where suppression.user_id = candidate.user_id
    )
    and not exists (
      select 1 from public.email_sends sent
      where sent.user_id = candidate.user_id
        and sent.campaign = candidate.campaign
        and sent.status = 'sent'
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
        and recent.status = 'sent'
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


-- Filter the small age window in PostgreSQL, rather than paging through all auth users in Edge.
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
    and not public.is_member(p)
    and not exists(select 1 from public.email_suppressions x where x.user_id = u.id)
    and not exists(select 1 from public.email_sends s where s.user_id = u.id and (
      (s.campaign = p_campaign and (s.status = 'sent' or s.dead_lettered_at is not null
        or (s.status = 'failed' and s.next_attempt_at > now())
        or (s.status = 'pending' and s.claimed_at >= now() - interval '15 minutes')))
      or (s.status = 'sent' and s.sent_at >= now() - public.email_send_cooldown(p_campaign, s.campaign))
      or (s.status = 'pending' and s.claimed_at >= now() - interval '15 minutes')
    ))
  order by u.created_at, u.id
  limit greatest(1, least(coalesce(p_limit, 100), 400));
end; $$;
revoke all on function public.email_welcome_candidates(text, integer) from public, anon, authenticated;
grant execute on function public.email_welcome_candidates(text, integer) to service_role;

-- Opaque per-send capability. A forwarded email can register a visit but never attribute
-- another user's checkout. No email address, user id or campaign is returned publicly.
create or replace function public.record_email_funnel_event(
  p_token uuid, p_stage text, p_method text default null, p_cycle text default null
) returns boolean language plpgsql security definer set search_path = public as $$
begin
  if p_stage = 'visited' then
    update public.email_sends set visited_at = coalesce(visited_at, now())
      where attribution_token = p_token and status = 'sent'
        and sent_at between now() - interval '7 days' and now();
  elsif p_stage = 'checkout_started' then
    if auth.uid() is null or p_method not in ('card','pix') or p_cycle not in ('monthly','annual')
      or p_method is null or p_cycle is null then return false; end if;
    update public.email_sends s set checkout_started_at = now(),
      checkout_method = p_method, checkout_cycle = p_cycle,
      checkout_was_member = public.is_member(p)
      from public.profiles p
      where s.attribution_token = p_token and s.user_id = auth.uid() and p.id = s.user_id
        and s.status = 'sent' and s.visited_at is not null and s.converted_at is null
        and s.sent_at between now() - interval '7 days' and now();
  else return false;
  end if;
  return found;
end; $$;
revoke all on function public.record_email_funnel_event(uuid, text, text, text) from public;
grant execute on function public.record_email_funnel_event(uuid, text, text, text) to anon, authenticated;

-- Count only actual entitlement activation/extension, never the browser's return URL.
-- One grant is attributed to at most one email, the last matching checkout within 7 days
-- of sending. This is attribution, not proof of incremental revenue.
create or replace function public.attribute_email_membership()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member(new) then return new; end if;
  if public.is_member(old) and (new.paid_until is null or old.paid_until is null or new.paid_until <= old.paid_until) then return new; end if;
  update public.email_sends set converted_at = now() where converted_at is null and id = (
    select s.id from public.email_sends s where s.user_id = new.id and s.status = 'sent'
      and s.sent_at >= now() - interval '7 days'
      and s.checkout_started_at is not null
    order by s.checkout_started_at desc, s.id limit 1
  );
  return new;
exception when others then
  -- Analytics must never prevent an approved payment from becoming access.
  raise warning 'email-attribution-failed: %', sqlerrm;
  return new;
end; $$;
revoke all on function public.attribute_email_membership() from public, anon, authenticated;
create trigger email_membership_conversion after update of paid, paid_until on public.profiles
  for each row execute function public.attribute_email_membership();

-- Denominators are sends in the requested cohort; visits and conversions remain attached
-- to those same sends. Mature sends have had the entire 7-day attribution window.
create or replace function public.email_funnel_report(p_from timestamptz, p_to timestamptz)
returns table(campaign text, variant text, accepted bigint, failed bigint, pending bigint,
  visited bigint, checkouts bigint, new_members bigint, renewals bigint,
  mature_accepted bigint, mature_new_members bigint)
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to <= p_from then
    raise exception 'invalid cohort range' using errcode = '22000';
  end if;
  return query select split_part(s.campaign, ':', 1), coalesce(s.variant, 'main'),
    count(*) filter(where s.status = 'sent'), count(*) filter(where s.status = 'failed'),
    count(*) filter(where s.status = 'pending'), count(*) filter(where s.visited_at is not null),
    count(*) filter(where s.checkout_started_at is not null),
    count(*) filter(where s.converted_at is not null and s.checkout_was_member is false),
    count(*) filter(where s.converted_at is not null and s.checkout_was_member is true),
    count(*) filter(where s.status = 'sent' and s.sent_at <= now() - interval '7 days'),
    count(*) filter(where s.converted_at is not null and s.checkout_was_member is false and s.sent_at <= now() - interval '7 days')
  from public.email_sends s where s.funnel_version = 'v2' and s.sent_at >= p_from and s.sent_at < p_to
  group by 1, 2 order by 1, 2;
end; $$;
revoke all on function public.email_funnel_report(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.email_funnel_report(timestamptz, timestamptz) to service_role;
commit;
