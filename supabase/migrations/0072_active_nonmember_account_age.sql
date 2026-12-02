-- Activity can enqueue a membership upsell on an account's first day. Keep the existing
-- activity freshness window, but hold active-nonmember email candidates until the account
-- is one week old so brand-new players are not pitched immediately.

begin;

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

commit;
