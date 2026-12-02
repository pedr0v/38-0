-- The day-5 warning of the 7-day free trial (docs/member-trial.md): two days before the first
-- charge, an email and a push. The in-game notice already exists (src/components/MemberTrialNotice.tsx).
-- Both read the one audience of 0259, public.membership_trial_reminders_due(p_now): trials still
-- running (not cancelled, not converted) whose first charge is at most 2 days ahead.
--
-- 1. Email `trial-ending-v1` (Edge Function email-automation). It is a billing notice, not a sale:
--    - email_campaign_is_account_notice names it, so it has no control group
--      (email_automation_holdout) and reaches school addresses;
--    - claim_email_send stops a member only for the sales automations: a trial account is a member;
--    - email_automation_recipients accepts it;
--    - email_send_cooldown: 1 day after another email, as the Pix renewal reminder.
--    The send key is `trial-ending-v1:<hash of campaign, account, first charge>`: one email per trial.
-- 2. Push kind `trial_ending`, under the switch "Minha assinatura" (category `account` of 0223, on
--    by default), next to the membership notice: both are about the account's own membership.
--    push_enqueue_scheduled queues one row per trial (dedupe key
--    trial_ending:<first charge day in Brasília>:<user id>), valid until the charge; push_claim_batch
--    asks membership_trial_reminders_due again before the send. Inside the cap of 2 pushes a day it
--    goes first: trial warning, invites, end of the league season, membership notice, the rest.
--    membership_trial_reminders_due answers only to the service role, which is how push-send calls
--    both functions.
--
-- Rollout: deploy push-send (which knows the kind) and email-automation BEFORE this migration. A row
-- an older push-send could not read (failed, 'unreadable') goes back to the queue on the next
-- enqueue, as 0223 does for its notice. The first enqueue after the migration queues every trial
-- already inside the window.
--
-- Every function is redefined from its latest text (0110, 0192, claim_email_send from 0216 with its
-- annual offer; the push functions and the kind check from 0223, which keeps membership_expiring);
-- every changed spot has a "-- 0260:" comment.
-- No transaction control: the file can be applied again.

-- ---------------------------------------------------------------------------
-- 1. Email.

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
  -- 0260: the warning before the first charge of the free trial (trial-ending-v1).
  select coalesce(split_part(p_campaign, ':', 1) in ('pix-renewal-v1', 'trial-ending-v1'), false);
$$;

revoke all on function public.email_campaign_is_account_notice(text) from public, anon, authenticated;
grant execute on function public.email_campaign_is_account_notice(text) to service_role;

create or replace function public.email_send_cooldown(next_campaign text, previous_campaign text)
returns interval language sql immutable set search_path = public as $$
  select case
    when next_campaign like 'welcome-d_-v1' and previous_campaign like 'welcome-d_-v1'
      then interval '1 day'
    when next_campaign = 'checkout-abandoned-v1' or next_campaign like 'pix-renewal-v1:%'
      -- 0260: the trial warning waits 1 day after another email, as the Pix renewal reminder.
      or next_campaign like 'trial-ending-v1:%'
      then interval '1 day'
    else interval '7 days' end;
$$;
revoke all on function public.email_send_cooldown(text, text) from public, anon, authenticated;
grant execute on function public.email_send_cooldown(text, text) to service_role;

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
  -- 0216: the annual offer goes to members, so it asks its own rule instead (the offer still
  -- applies: monthly rail, second payment, not dismissed).
  if p_campaign = 'annual-switch-v1' then
    if not exists (
      select 1 from public.profiles p
      cross join lateral public.membership_annual_switch_state(p, now()) state
      where p.id = p_user_id
    ) then return; end if;
  -- 0260: an account notice goes to members (the Pix renewal reminder, the trial warning), so
  -- only the sales automations stop at a member.
  elsif not public.email_campaign_is_account_notice(p_campaign) and exists (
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
    'pix-renewal-v1', 'member-expired-v1', 'daily-lost-v1', 'cta-winback-v1',
    -- 0260: the warning before the first charge of the free trial.
    'trial-ending-v1'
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
-- 2. Push. The functions are 0223's (push "membership_expiring") with trial_ending added: the
--    kind check keeps every kind of 0223, so this file also applies over an outbox that already
--    holds membership_expiring rows, and applying it again changes nothing.

alter table public.push_outbox drop constraint if exists push_outbox_kind_check;
alter table public.push_outbox
  add constraint push_outbox_kind_check
    check (kind in ('friend_request', 'league_invite', 'weekend_start', 'weekend_last_call', 'daily_ready', 'league_season_end',
                    'membership_expiring',
                    -- 0260:
                    'trial_ending'));

create or replace function public.push_category(p_kind text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_kind
    when 'friend_request' then 'invites'
    when 'league_invite' then 'invites'
    -- 0206: the end of the league season is league news, under the same switch as its invites.
    when 'league_season_end' then 'invites'
    when 'weekend_start' then 'weekend'
    when 'weekend_last_call' then 'weekend'
    when 'daily_ready' then 'daily'
    -- 0223:
    when 'membership_expiring' then 'account'
    -- 0260: the warning before the first charge of the free trial is about the account's own
    -- membership too: under the same switch as the membership notice (on by default).
    when 'trial_ending' then 'account'
  end;
$$;

revoke all on function public.push_category(text) from public, anon, authenticated;

create or replace function public.push_enqueue_scheduled(p_now timestamptz default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := coalesce(p_now, clock_timestamp());
  v_local timestamp := v_now at time zone 'America/Sao_Paulo';
  v_today date := (v_now at time zone 'America/Sao_Paulo')::date;
  v_daily_from timestamptz := (v_today + time '10:00') at time zone 'America/Sao_Paulo';
  v_daily_until timestamptz := (v_today + time '22:00') at time zone 'America/Sao_Paulo';
  v_count integer := 0;
  v_rows integer;
  e record;
begin
  for e in
    select w.id, w.starts_at, w.ends_at
      from public.weekend_league_events w
     where w.enabled and w.settled_at is null and w.starts_at <= v_now and w.ends_at > v_now
  loop
    if v_now >= e.starts_at + interval '4 hours' and v_now < e.starts_at + interval '14 hours' then
      insert into public.push_outbox (user_id, kind, dedupe_key, params, not_before, expires_at)
      select d.user_id, 'weekend_start', 'weekend_start:' || e.id || ':' || d.user_id,
             jsonb_build_object('event', e.id), e.starts_at + interval '4 hours', e.starts_at + interval '14 hours'
        from (select distinct pd.user_id from public.push_devices pd where pd.disabled_at is null) d
       where public.push_wants(d.user_id, 'weekend')
         and exists (select 1 from public.multiplayer_results r
                      where r.user_id = d.user_id and r.weekend_event_id is not null)
         and not exists (select 1 from public.weekend_league_entries en
                          where en.event_id = e.id and en.user_id = d.user_id)
      on conflict (dedupe_key) do nothing;
      get diagnostics v_rows = row_count;
      v_count := v_count + v_rows;
    end if;

    if v_now >= e.ends_at - interval '3 hours' and v_now < e.ends_at - interval '30 minutes' then
      insert into public.push_outbox (user_id, kind, dedupe_key, params, not_before, expires_at)
      select d.user_id, 'weekend_last_call', 'weekend_last_call:' || e.id || ':' || d.user_id,
             jsonb_build_object('event', e.id), e.ends_at - interval '3 hours', e.ends_at - interval '30 minutes'
        from (select distinct pd.user_id from public.push_devices pd where pd.disabled_at is null) d
       where public.push_wants(d.user_id, 'weekend')
         and exists (select 1 from public.multiplayer_results r
                      where r.user_id = d.user_id and r.weekend_event_id is not null)
      on conflict (dedupe_key) do nothing;
      get diagnostics v_rows = row_count;
      v_count := v_count + v_rows;
    end if;
  end loop;

  if v_now >= v_daily_from and v_now < v_daily_until then
    insert into public.push_outbox (user_id, kind, dedupe_key, params, not_before, expires_at)
    select d.user_id, 'daily_ready', 'daily_ready:' || v_today || ':' || d.user_id,
           jsonb_build_object('day', v_today), v_daily_from, v_daily_until
      from (select distinct pd.user_id from public.push_devices pd where pd.disabled_at is null) d
     where public.push_wants(d.user_id, 'daily')
       and not exists (select 1 from public.daily_challenge_scores s
                        where s.user_id = d.user_id and s.challenge_date = v_today)
    on conflict (dedupe_key) do nothing;
    get diagnostics v_rows = row_count;
    v_count := v_count + v_rows;
  end if;

  -- 0223: the member access of a one-off payer ends within 3 days. One row per account and paid
  -- period (the UTC date of paid_until), valid until the access ends.
  insert into public.push_outbox (user_id, kind, dedupe_key, params, not_before, expires_at)
  select d.user_id, 'membership_expiring',
         'membership_expiring:' || to_char(m.paid_until at time zone 'UTC', 'YYYY-MM-DD') || ':' || d.user_id,
         jsonb_build_object('until', to_char(m.paid_until at time zone 'UTC', 'YYYY-MM-DD')), v_now, m.paid_until
    from (select distinct pd.user_id from public.push_devices pd where pd.disabled_at is null) d
   cross join lateral (select public.push_membership_expiring_until(d.user_id, v_now) as paid_until) m
   where m.paid_until is not null
     and public.push_wants(d.user_id, 'account')
  -- A push-send from before this migration does not know the kind and ends the row as failed with
  -- the reason 'unreadable'. That row goes back to the queue, so the account still gets its notice
  -- once the new push-send is out, whichever of the two is deployed first.
  on conflict (dedupe_key) do update
     set status = 'pending', reason = null, claimed_at = null, finished_at = null, not_before = excluded.not_before
   where push_outbox.kind = 'membership_expiring'
     and push_outbox.status = 'failed'
     and push_outbox.reason = 'unreadable';
  get diagnostics v_rows = row_count;
  v_count := v_count + v_rows;

  -- 0260: trial_ending, two days before the first charge of a free trial that still runs
  -- (membership_trial_reminders_due, the audience of the email too), until the charge. One row
  -- per trial: the dedupe key carries the day of the charge in Brasília.
  insert into public.push_outbox (user_id, kind, dedupe_key, params, not_before, expires_at)
  select due.user_id, 'trial_ending',
         'trial_ending:' || to_char(due.first_charge_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') || ':' || due.user_id,
         jsonb_build_object('firstCharge', to_char(due.first_charge_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD')),
         v_now, due.first_charge_at
    from public.membership_trial_reminders_due(v_now) due
   where exists (select 1 from public.push_devices pd where pd.user_id = due.user_id and pd.disabled_at is null)
     and public.push_wants(due.user_id, public.push_category('trial_ending'))
  -- As the membership notice above: a row an older push-send could not read goes back to the queue.
  on conflict (dedupe_key) do update
     set status = 'pending', reason = null, claimed_at = null, finished_at = null, not_before = excluded.not_before
   where push_outbox.kind = 'trial_ending'
     and push_outbox.status = 'failed'
     and push_outbox.reason = 'unreadable';
  get diagnostics v_rows = row_count;
  v_count := v_count + v_rows;

  delete from public.push_outbox o
   where o.id in (select x.id from public.push_outbox x
                   where x.created_at < v_now - interval '45 days'
                   order by x.created_at limit 5000);
  delete from public.push_devices d
   where d.id in (select x.id from public.push_devices x
                   where x.disabled_at < v_now - interval '90 days'
                   order by x.disabled_at limit 5000);
  return v_count;
end;
$$;

revoke all on function public.push_enqueue_scheduled(timestamptz) from public, anon, authenticated;
grant execute on function public.push_enqueue_scheduled(timestamptz) to service_role;

create or replace function public.push_claim_batch(
  p_limit integer default 200,
  p_platforms text[] default array['ios', 'android'],
  p_now timestamptz default null
)
returns table (outbox_id bigint, kind text, payload jsonb, devices jsonb)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := coalesce(p_now, clock_timestamp());
  v_local timestamp := v_now at time zone 'America/Sao_Paulo';
  v_day_start timestamptz := date_trunc('day', v_now at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
  v_limit integer := greatest(1, least(coalesce(p_limit, 200), 500));
  v_platforms text[] := coalesce(p_platforms, array[]::text[]);
  v_from uuid;
  -- 0223: the end of the paid period a membership_expiring push is about.
  v_until timestamptz;
  v_reason text;
  v_payload jsonb;
  v_devices jsonb;
  r public.push_outbox%rowtype;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('push_claim_batch', 0)) then
    return;
  end if;

  update public.push_outbox o
     set status = 'skipped', reason = 'expired', finished_at = v_now
   where o.status = 'pending' and o.expires_at <= v_now;
  -- A run that died after the claim: the row is lost for this round (it does not count).
  update public.push_outbox o
     set status = 'failed', reason = 'claim_timeout', finished_at = v_now
   where o.status = 'sending' and o.claimed_at < v_now - interval '15 minutes';

  if v_local::time >= time '23:00' or v_local::time < time '08:00' then
    return;
  end if;

  -- An account whose devices are all gone (signed out, invalid tokens) gets nothing.
  update public.push_outbox o
     set status = 'skipped', reason = 'no_device', finished_at = v_now
   where o.status = 'pending' and o.not_before <= v_now
     and not exists (select 1 from public.push_devices x where x.user_id = o.user_id and x.disabled_at is null);

  -- Rows whose devices are all on a platform push-send cannot reach now (its credentials are
  -- missing) wait in the queue until they expire.
  for r in
    select o.*
      from public.push_outbox o
     where o.status = 'pending' and o.not_before <= v_now and o.expires_at > v_now
       and exists (select 1 from public.push_devices x
                    where x.user_id = o.user_id and x.disabled_at is null and x.platform = any (v_platforms))
     -- 0206: the league season notice goes right after the invites. It exists once per account.
     -- 0223: then the membership notice (once per paid period), then the rest.
     -- 0260: the trial warning before all of them: one per trial, its day cannot move, and the
     -- checkout promised it ("we remind you 2 days before"). An account never has both notices:
     -- a running trial keeps its Asaas subscription, which takes it out of the membership notice.
     order by case when o.kind = 'trial_ending' then 0
                   when o.kind in ('friend_request', 'league_invite') then 1
                   when o.kind = 'league_season_end' then 2
                   when o.kind = 'membership_expiring' then 3
                   else 4 end, o.not_before, o.id
     limit v_limit
     for update of o
  loop
    v_reason := null;
    v_payload := null;
    v_devices := null;

    if not public.push_wants(r.user_id, public.push_category(r.kind)) then
      v_reason := 'preference_off';
    elsif r.kind = 'friend_request' then
      v_from := case when coalesce(r.params ->> 'from', '') ~ '^[0-9a-f-]{36}$' then (r.params ->> 'from')::uuid end;
      select jsonb_build_object('name', nullif(btrim(pr.display_name), ''))
        into v_payload
        from public.friendships f
        left join public.profiles pr on pr.id = v_from
       where f.user_a_id = least(r.user_id, v_from)
         and f.user_b_id = greatest(r.user_id, v_from)
         and f.status = 'pending'
         and f.requested_by = v_from
         and not exists (select 1 from public.user_blocks b
                          where (b.blocker_id = r.user_id and b.blocked_id = v_from)
                             or (b.blocker_id = v_from and b.blocked_id = r.user_id));
      if v_payload is null then v_reason := 'stale'; end if;
    elsif r.kind = 'league_invite' then
      select jsonb_build_object('name', nullif(btrim(pr.display_name), ''), 'league', l.name, 'leagueKey', l.key)
        into v_payload
        from public.league_invites i
        join public.multiplayer_leagues l on l.id = i.league_id
        left join public.profiles pr on pr.id = l.owner_id
       where i.id = case when coalesce(r.params ->> 'invite', '') ~ '^[0-9a-f-]{36}$' then (r.params ->> 'invite')::uuid end
         and i.recipient_id = r.user_id
         and i.dismissed_at is null
         and i.created_at > v_now - interval '30 days'
         and l.closed_at is null
         and not exists (select 1 from public.multiplayer_league_members m
                          where m.league_id = l.id and m.user_id = r.user_id)
         and not exists (select 1 from public.user_blocks b
                          where (b.blocker_id = r.user_id and b.blocked_id = l.owner_id)
                             or (b.blocker_id = l.owner_id and b.blocked_id = r.user_id));
      if v_payload is null then v_reason := 'stale'; end if;
    elsif r.kind in ('weekend_start', 'weekend_last_call') then
      select jsonb_build_object('event', e.id, 'endsAt', e.ends_at)
        into v_payload
        from public.weekend_league_events e
       where e.id = r.params ->> 'event'
         and e.enabled and e.settled_at is null and e.starts_at <= v_now and e.ends_at > v_now
         -- "The league started" is for whoever has not entered it yet.
         and (r.kind = 'weekend_last_call'
              or not exists (select 1 from public.weekend_league_entries en
                              where en.event_id = e.id and en.user_id = r.user_id));
      if v_payload is null then v_reason := 'stale'; end if;
    elsif r.kind = 'daily_ready' then
      if r.params ->> 'day' = (v_now at time zone 'America/Sao_Paulo')::date::text
         and not exists (select 1 from public.daily_challenge_scores s
                          where s.user_id = r.user_id
                            and s.challenge_date = (v_now at time zone 'America/Sao_Paulo')::date) then
        v_payload := '{}'::jsonb;
      else
        v_reason := 'stale';
      end if;
    -- 0206: sent only while the season has not turned and the account is still in a league. The
    -- role is the one of now (multiplayer_league_notice_role, as the enqueue).
    elsif r.kind = 'league_season_end' then
      select jsonb_build_object('role', audience.role)
        into v_payload
        from (select public.multiplayer_league_notice_role(r.user_id) as role) audience
       where audience.role is not null
         and v_now < public.multiplayer_league_patron_rule_starts_at();
      if v_payload is null then v_reason := 'stale'; end if;
    -- 0223: sent only while the account is still in the audience for the same paid period. A
    -- renewal moves paid_until out of the window and a recurring rail takes the account out.
    elsif r.kind = 'membership_expiring' then
      v_until := public.push_membership_expiring_until(r.user_id, v_now);
      if v_until is not null and to_char(v_until at time zone 'UTC', 'YYYY-MM-DD') = r.params ->> 'until' then
        v_payload := '{}'::jsonb;
      else
        v_reason := 'stale';
      end if;
    -- 0260: sent only while the same trial still runs and its first charge is at most 2 days
    -- ahead (membership_trial_reminders_due, as the enqueue): a cancelled or paid trial gets nothing.
    elsif r.kind = 'trial_ending' then
      select jsonb_build_object('firstCharge', r.params ->> 'firstCharge')
        into v_payload
        from public.membership_trial_reminders_due(v_now) due
       where due.user_id = r.user_id
         and to_char(due.first_charge_at at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') = r.params ->> 'firstCharge'
       limit 1;
      if v_payload is null then v_reason := 'stale'; end if;
    end if;

    if v_reason is null then
      select jsonb_agg(jsonb_build_object('id', d.id, 'platform', d.platform, 'token', d.token, 'locale', d.locale)
                       order by d.last_seen_at desc)
        into v_devices
        from (select x.id, x.platform, x.token, x.locale, x.last_seen_at
                from public.push_devices x
               where x.user_id = r.user_id and x.disabled_at is null and x.platform = any (v_platforms)
               order by x.last_seen_at desc
               limit 5) d;
      if v_devices is null then v_reason := 'no_device'; end if;
    end if;

    -- One friend request push per account per day. Rows are claimed one at a time, so of several
    -- due in the same run only the first goes out. A skipped row counts against no cap.
    if v_reason is null and r.kind = 'friend_request' and exists (
      select 1 from public.push_outbox s
       where s.user_id = r.user_id and s.kind = 'friend_request'
         and s.status in ('sending', 'sent') and s.claimed_at >= v_day_start
    ) then
      v_reason := 'friend_daily_cap';
    end if;

    if v_reason is null and (
      select count(*) from public.push_outbox s
       where s.user_id = r.user_id and s.status in ('sending', 'sent') and s.claimed_at >= v_day_start
    ) >= 2 then
      v_reason := 'daily_cap';
    end if;

    if v_reason is not null then
      update public.push_outbox
         set status = 'skipped', reason = v_reason, finished_at = v_now
       where id = r.id;
      continue;
    end if;

    -- The friend request push speaks for every request waiting for an answer now: this one and
    -- the ones that got no push of their own.
    if r.kind = 'friend_request' then
      v_payload := v_payload || jsonb_build_object('count', (
        select count(*)
          from public.friendships f
         where (f.user_a_id = r.user_id or f.user_b_id = r.user_id)
           and f.status = 'pending'
           and f.requested_by in (f.user_a_id, f.user_b_id)
           and f.requested_by <> r.user_id
           and not exists (select 1 from public.user_blocks b
                            where (b.blocker_id = r.user_id and b.blocked_id = f.requested_by)
                               or (b.blocker_id = f.requested_by and b.blocked_id = r.user_id))
      ));
    end if;

    update public.push_outbox
       set status = 'sending', claimed_at = v_now, attempts = attempts + 1
     where id = r.id;
    outbox_id := r.id;
    kind := r.kind;
    payload := v_payload;
    devices := v_devices;
    return next;
  end loop;
end;
$$;

revoke all on function public.push_claim_batch(integer, text[], timestamptz) from public, anon, authenticated;
grant execute on function public.push_claim_batch(integer, text[], timestamptz) to service_role;
