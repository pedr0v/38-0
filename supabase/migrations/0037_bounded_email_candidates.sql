-- Keep scheduled email work proportional to the number of messages sent, not to the total account,
-- billing, Daily, or multiplayer history. Source-table triggers maintain at most one candidate per
-- user/campaign; the worker reads a hard-limited, indexed queue through a service-role-only RPC.

create table if not exists public.email_automation_candidate_state (
  user_id uuid not null references auth.users(id) on delete cascade,
  campaign text not null check (campaign in ('checkout-abandoned-v1', 'active-nonmember-v1')),
  provider text not null check (provider in ('asaas', 'abacatepay', 'stripe', 'activity')),
  language text not null check (language in ('pt', 'en')),
  attempted_at timestamptz not null,
  attempt_key text not null check (char_length(attempt_key) between 1 and 256),
  source text not null check (char_length(source) between 1 and 80),
  variant text check (variant is null or variant in ('a', 'b')),
  updated_at timestamptz not null default now(),
  primary key (user_id, campaign)
);

create index if not exists email_automation_candidate_due_idx
  on public.email_automation_candidate_state (campaign, attempted_at, user_id);

alter table public.email_automation_candidate_state enable row level security;
revoke all on table public.email_automation_candidate_state from anon, authenticated;
grant all on table public.email_automation_candidate_state to service_role;

alter table public.email_sends
  add column if not exists next_attempt_at timestamptz,
  add column if not exists dead_lettered_at timestamptz;

-- 0036 incremented attempts when taking a claim. A row may therefore be pending while this migration
-- replaces those functions, including at attempts = 5 after a worker crash. The stable provider
-- idempotency key makes it safe to give every in-flight legacy claim a fresh completed-failure budget.
update public.email_sends set attempts = 0, dead_lettered_at = null
where status = 'pending';
update public.email_sends set next_attempt_at = now()
where status = 'failed' and attempts < 5 and next_attempt_at is null;
update public.email_sends set dead_lettered_at = coalesce(dead_lettered_at, now())
where status = 'failed' and attempts >= 5;

create index if not exists email_sends_retry_due_idx
  on public.email_sends (status, next_attempt_at, claimed_at)
  where status in ('pending', 'failed');

create table if not exists public.email_automation_job_lease (
  singleton boolean primary key default true check (singleton),
  lease_token uuid,
  lease_until timestamptz not null default '-infinity'::timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.email_automation_job_lease enable row level security;
revoke all on table public.email_automation_job_lease from anon, authenticated;
grant all on table public.email_automation_job_lease to service_role;

create or replace function public.claim_email_automation_job(
  p_lease_token uuid,
  p_ttl_seconds integer default 65
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_acquired boolean := false;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_lease_token is null then
    raise exception 'invalid email automation lease token' using errcode = '22000';
  end if;

  insert into public.email_automation_job_lease (
    singleton, lease_token, lease_until, updated_at
  ) values (
    true,
    p_lease_token,
    now() + make_interval(secs => greatest(5, least(coalesce(p_ttl_seconds, 65), 120))),
    now()
  )
  on conflict (singleton) do update set
    lease_token = excluded.lease_token,
    lease_until = excluded.lease_until,
    updated_at = now()
  where public.email_automation_job_lease.lease_until <= now()
     or public.email_automation_job_lease.lease_token = excluded.lease_token
  returning true into v_acquired;
  return coalesce(v_acquired, false);
end;
$$;

create or replace function public.release_email_automation_job(p_lease_token uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  update public.email_automation_job_lease set
    lease_token = null,
    lease_until = now(),
    updated_at = now()
  where singleton is true and lease_token = p_lease_token;
end;
$$;

revoke execute on function public.claim_email_automation_job(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.claim_email_automation_job(uuid, integer)
  to service_role;
revoke execute on function public.release_email_automation_job(uuid)
  from public, anon, authenticated;
grant execute on function public.release_email_automation_job(uuid)
  to service_role;

create or replace function public.email_automation_variant(p_user_id uuid)
returns text
language sql
immutable
strict
set search_path = pg_catalog
as $$
  select case
    when right(md5(p_user_id::text), 1) in ('0', '2', '4', '6', '8', 'a', 'c', 'e') then 'a'
    else 'b'
  end;
$$;

revoke execute on function public.email_automation_variant(uuid) from public, anon, authenticated;

create or replace function public.upsert_email_automation_candidate(
  p_user_id uuid,
  p_campaign text,
  p_provider text,
  p_language text,
  p_attempted_at timestamptz,
  p_attempt_key text,
  p_source text,
  p_variant text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
begin
  if p_user_id is null
     or p_campaign is null or p_campaign not in ('checkout-abandoned-v1', 'active-nonmember-v1')
     or p_provider is null or p_provider not in ('asaas', 'abacatepay', 'stripe', 'activity')
     or p_language is null or p_language not in ('pt', 'en')
     or p_attempted_at is null
     or nullif(btrim(p_attempt_key), '') is null
     or nullif(btrim(p_source), '') is null
     or (p_variant is not null and p_variant not in ('a', 'b')) then
    raise exception 'invalid email automation candidate' using errcode = '22000';
  end if;

  select * into v_profile from public.profiles where id = p_user_id;
  if not found then return; end if;
  if v_profile.paid is true and (
    case
      when v_profile.paid_until is not null then v_profile.paid_until > now()
      when v_profile.renews_at is not null then v_profile.renews_at > now()
      else true
    end
  ) then return; end if;
  if exists (select 1 from public.email_suppressions where user_id = p_user_id) then return; end if;
  if exists (
    select 1 from public.email_sends
    where user_id = p_user_id and campaign = p_campaign and status = 'sent'
  ) then return; end if;

  insert into public.email_automation_candidate_state (
    user_id, campaign, provider, language, attempted_at, attempt_key, source, variant, updated_at
  ) values (
    p_user_id, p_campaign, p_provider, p_language, p_attempted_at,
    left(btrim(p_attempt_key), 256), left(btrim(p_source), 80), p_variant, now()
  )
  on conflict (user_id, campaign) do update set
    provider = excluded.provider,
    language = excluded.language,
    attempted_at = excluded.attempted_at,
    attempt_key = excluded.attempt_key,
    source = excluded.source,
    variant = excluded.variant,
    updated_at = now()
  where excluded.attempted_at >= public.email_automation_candidate_state.attempted_at;
end;
$$;

revoke execute on function public.upsert_email_automation_candidate(
  uuid, text, text, text, timestamptz, text, text, text
) from public, anon, authenticated;

create or replace function public.queue_email_candidate_from_billing_attempt()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_status text := lower(coalesce(new.status, ''));
begin
  if new.user_id is null or new.provider not in ('asaas', 'abacatepay', 'stripe') then return new; end if;
  if v_status = 'approved' then
    delete from public.email_automation_candidate_state
    where user_id = new.user_id and campaign = 'checkout-abandoned-v1';
  elsif v_status = 'ignored' then
    delete from public.email_automation_candidate_state
    where user_id = new.user_id and campaign = 'checkout-abandoned-v1'
      and attempt_key = new.attempt_key;
  else
    perform public.upsert_email_automation_candidate(
      new.user_id,
      'checkout-abandoned-v1',
      new.provider,
      case when new.provider = 'stripe' then 'en' else 'pt' end,
      new.created_at,
      new.attempt_key,
      'billing_attempts',
      null
    );
  end if;
  return new;
end;
$$;

drop trigger if exists queue_email_candidate_from_billing_attempt on public.billing_attempts;
create trigger queue_email_candidate_from_billing_attempt
  after insert or update of user_id, provider, attempt_key, status, created_at on public.billing_attempts
  for each row execute function public.queue_email_candidate_from_billing_attempt();

create or replace function public.queue_email_candidate_from_asaas_session()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.upsert_email_automation_candidate(
    new.user_id, 'checkout-abandoned-v1', 'asaas', 'pt', new.created_at,
    'checkout:' || new.checkout_id, 'asaas_checkout_sessions', null
  );
  return new;
end;
$$;

drop trigger if exists queue_email_candidate_from_asaas_session on public.asaas_checkout_sessions;
create trigger queue_email_candidate_from_asaas_session
  after insert or update of user_id, created_at on public.asaas_checkout_sessions
  for each row execute function public.queue_email_candidate_from_asaas_session();

create or replace function public.queue_email_candidate_from_daily_activity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.verified is false then return new; end if;
  perform public.upsert_email_automation_candidate(
    new.user_id,
    'active-nonmember-v1',
    'activity',
    'pt',
    new.created_at,
    'activity:daily:' || new.id::text,
    'daily_challenge_scores',
    public.email_automation_variant(new.user_id)
  );
  return new;
end;
$$;

drop trigger if exists queue_email_candidate_from_daily_activity on public.daily_challenge_scores;
create trigger queue_email_candidate_from_daily_activity
  after insert on public.daily_challenge_scores
  for each row execute function public.queue_email_candidate_from_daily_activity();

create or replace function public.queue_email_candidate_from_multiplayer_activity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.server_verified is not true then return new; end if;
  perform public.upsert_email_automation_candidate(
    new.user_id,
    'active-nonmember-v1',
    'activity',
    'pt',
    new.created_at,
    'activity:multiplayer:' || new.id::text,
    'multiplayer_results',
    public.email_automation_variant(new.user_id)
  );
  return new;
end;
$$;

drop trigger if exists queue_email_candidate_from_multiplayer_activity on public.multiplayer_results;
create trigger queue_email_candidate_from_multiplayer_activity
  after insert on public.multiplayer_results
  for each row execute function public.queue_email_candidate_from_multiplayer_activity();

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
    if new.status = 'sent' then
      delete from public.email_automation_candidate_state
      where user_id = new.user_id and campaign = new.campaign;
    end if;
  else
    delete from public.email_automation_candidate_state where user_id = new.user_id;
  end if;
  return new;
end;
$$;

drop trigger if exists remove_paid_email_candidates on public.profiles;
create trigger remove_paid_email_candidates
  after update of paid, paid_until, renews_at on public.profiles
  for each row execute function public.remove_ineligible_email_candidates();

drop trigger if exists remove_sent_email_candidate on public.email_sends;
create trigger remove_sent_email_candidate
  after insert or update of status on public.email_sends
  for each row execute function public.remove_ineligible_email_candidates();

drop trigger if exists remove_suppressed_email_candidates on public.email_suppressions;
create trigger remove_suppressed_email_candidates
  after insert or update on public.email_suppressions
  for each row execute function public.remove_ineligible_email_candidates();

revoke execute on function public.queue_email_candidate_from_billing_attempt() from public, anon, authenticated;
revoke execute on function public.queue_email_candidate_from_asaas_session() from public, anon, authenticated;
revoke execute on function public.queue_email_candidate_from_daily_activity() from public, anon, authenticated;
revoke execute on function public.queue_email_candidate_from_multiplayer_activity() from public, anon, authenticated;
revoke execute on function public.remove_ineligible_email_candidates() from public, anon, authenticated;

-- One-time compatibility backfill. Ongoing cron runs never scan these source tables again.
with checkout_sources as (
  select attempt.user_id,
    attempt.provider,
    case when attempt.provider = 'stripe' then 'en' else 'pt' end as language,
    attempt.created_at as attempted_at,
    attempt.attempt_key,
    'billing_attempts'::text as source
  from public.billing_attempts attempt
  where attempt.user_id is not null
    and attempt.provider in ('asaas', 'abacatepay', 'stripe')
    and lower(coalesce(attempt.status, '')) not in ('approved', 'ignored')
  union all
  select session.user_id, 'asaas', 'pt', session.created_at,
    'checkout:' || session.checkout_id, 'asaas_checkout_sessions'
  from public.asaas_checkout_sessions session
  union all
  select profile.id, 'asaas', 'pt', profile.created_at,
    'checkout:' || profile.asaas_checkout_id, 'profiles.asaas_checkout_id'
  from public.profiles profile
  where profile.asaas_checkout_id is not null
), latest_checkout as (
  select distinct on (source.user_id) source.*
  from checkout_sources source
  order by source.user_id, source.attempted_at desc, source.attempt_key desc
)
insert into public.email_automation_candidate_state (
  user_id, campaign, provider, language, attempted_at, attempt_key, source, variant
)
select latest.user_id, 'checkout-abandoned-v1', latest.provider, latest.language,
  latest.attempted_at, left(latest.attempt_key, 256), left(latest.source, 80), null
from latest_checkout latest
join public.profiles profile on profile.id = latest.user_id
where not (profile.paid is true and (
    case
      when profile.paid_until is not null then profile.paid_until > now()
      when profile.renews_at is not null then profile.renews_at > now()
      else true
    end
  ))
  and not exists (
    select 1 from public.billing_attempts approved
    where approved.user_id = latest.user_id
      and lower(coalesce(approved.status, '')) = 'approved'
      and approved.created_at >= latest.attempted_at
  )
  and not exists (select 1 from public.email_suppressions where user_id = latest.user_id)
  and not exists (
    select 1 from public.email_sends
    where user_id = latest.user_id and campaign = 'checkout-abandoned-v1' and status = 'sent'
  )
on conflict (user_id, campaign) do update set
  provider = excluded.provider,
  language = excluded.language,
  attempted_at = excluded.attempted_at,
  attempt_key = excluded.attempt_key,
  source = excluded.source,
  variant = excluded.variant,
  updated_at = now()
where excluded.attempted_at >= public.email_automation_candidate_state.attempted_at;

with activity_sources as (
  select score.user_id, score.created_at as attempted_at,
    'activity:daily:' || score.id::text as attempt_key,
    'daily_challenge_scores'::text as source
  from public.daily_challenge_scores score
  where score.created_at >= now() - interval '21 days' and score.verified is distinct from false
  union all
  select result.user_id, result.created_at,
    'activity:multiplayer:' || result.id::text,
    'multiplayer_results'
  from public.multiplayer_results result
  where result.created_at >= now() - interval '21 days' and result.server_verified is true
), latest_activity as (
  select distinct on (source.user_id) source.*
  from activity_sources source
  order by source.user_id, source.attempted_at desc, source.attempt_key desc
)
insert into public.email_automation_candidate_state (
  user_id, campaign, provider, language, attempted_at, attempt_key, source, variant
)
select latest.user_id, 'active-nonmember-v1', 'activity', 'pt', latest.attempted_at,
  left(latest.attempt_key, 256), left(latest.source, 80), public.email_automation_variant(latest.user_id)
from latest_activity latest
join public.profiles profile on profile.id = latest.user_id
where not (profile.paid is true and (
    case
      when profile.paid_until is not null then profile.paid_until > now()
      when profile.renews_at is not null then profile.renews_at > now()
      else true
    end
  ))
  and not exists (select 1 from public.email_suppressions where user_id = latest.user_id)
  and not exists (
    select 1 from public.email_sends
    where user_id = latest.user_id and campaign = 'active-nonmember-v1' and status = 'sent'
  )
on conflict (user_id, campaign) do update set
  provider = excluded.provider,
  language = excluded.language,
  attempted_at = excluded.attempted_at,
  attempt_key = excluded.attempt_key,
  source = excluded.source,
  variant = excluded.variant,
  updated_at = now()
where excluded.attempted_at >= public.email_automation_candidate_state.attempted_at;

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
      or (p_campaign = 'active-nonmember-v1' and candidate.attempted_at >= now() - interval '21 days')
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
        and recent.sent_at >= now() - interval '7 days'
    )
  order by candidate.attempted_at, candidate.user_id
  limit greatest(1, least(coalesce(p_limit, 100), 400));
end;
$$;

revoke execute on function public.email_automation_candidates(text, integer)
  from public, anon, authenticated;
grant execute on function public.email_automation_candidates(text, integer)
  to service_role;

-- Override the 0036 outbox functions with bounded retry semantics while preserving the row id as
-- the stable Resend idempotency key. `attempts` counts completed provider failures, not claims: a
-- worker crash can therefore reclaim a stale pending row without silently spending its retry budget.
-- Four retryable failures back off; the fifth completed failure is a dead letter.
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
  if exists (
    select 1 from public.email_sends send
    where send.user_id = p_user_id
      and send.campaign <> p_campaign
      and (
        (send.status = 'sent' and send.sent_at >= now() - interval '7 days')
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

create or replace function public.complete_email_send(
  p_id uuid, p_sent boolean, p_provider_message_id text default null, p_error text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  update public.email_sends set
    status = case when p_sent then 'sent' else 'failed' end,
    sent_at = case when p_sent then now() else sent_at end,
    provider_message_id = case when p_sent then p_provider_message_id else provider_message_id end,
    attempts = case
      when p_sent or p_error = 'runtime-budget-exhausted' then attempts
      else attempts + 1
    end,
    next_attempt_at = case
      when not p_sent and p_error = 'runtime-budget-exhausted' then now()
      when p_sent or attempts >= 4 then null
      else now() + make_interval(secs => least(3600, (60 * power(2, attempts))::integer))
    end,
    dead_lettered_at = case
      when not p_sent and p_error is distinct from 'runtime-budget-exhausted' and attempts >= 4 then now()
      else null
    end,
    last_error = case when p_sent then null else left(p_error, 500) end
  where id = p_id and status = 'pending';
end;
$$;

revoke execute on function public.claim_email_send(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.claim_email_send(uuid, text, text)
  to service_role;
revoke execute on function public.complete_email_send(uuid, boolean, text, text)
  from public, anon, authenticated;
grant execute on function public.complete_email_send(uuid, boolean, text, text)
  to service_role;
