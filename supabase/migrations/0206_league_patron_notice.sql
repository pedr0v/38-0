-- The notice of the Patrono league rule (0205): an account notice in the game and one push, for
-- every account that is in a league today (card t_2a68db95).
--
-- Season 6 ends on 2026-11-29 (Brasília). From season 7 (2026-11-30T03:00:00Z) a league scores
-- only while its owner is a Patrono, and only a Patrono creates one. The accounts are told before:
--
-- 1. public.multiplayer_league_notice_role: the one place that says who is told and as what.
--    An account that owns a league (open or closed) is an 'owner'; any other account in a league
--    is a 'member'. The notices, the push and the re-check of the push read it.
-- 2. public.account_notices (0183): 'league-patron-owner-2026-11' for the owners and
--    'league-patron-member-2026-11' for the other members. One notice per account: an owner gets
--    only the owner key. The text lives in src/accountNotices.ts.
-- 3. The push kind 'league_season_end', under the "invites" switch (the category of
--    'league_invite'). public.push_enqueue_league_season_end() queues one row per account of the
--    audience (dedupe key league_season_end:2026-11:<user id>), valid until the rule starts, and
--    this migration calls it once. As every push of 0187, only an account with an active device
--    and the category on gets a row; the service role may call it again before 2026-11-30 for the
--    devices registered since (the dedupe key keeps it at one push per account).
--    push_claim_batch asks again before the send: an account that left every league, or a claim
--    after the season turned, gets nothing (the row is skipped as 'stale').
-- 4. The rules of 0187 hold: nothing between 23:00 and 08:00 in Brasília, at most 2 pushes per
--    account per Brasília day. In a claim run the invites go first, then this push.
--
-- Rollout: deploy push-send (which knows the new kind) BEFORE this migration. An older push-send
-- marks the rows it cannot read as failed and their dedupe keys are spent.
--
-- This file controls no transaction and can be applied again: the second application writes
-- nothing (supabase/tests/patron-leagues.sql applies it twice on fixtures).
-- push_category and push_claim_batch are redefined from their latest bodies; every changed spot
-- has a "-- 0206:" comment.

-- ---------------------------------------------------------------------------
-- 1. The audience.

create or replace function public.multiplayer_league_notice_role(p_user uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when exists (
      select 1 from public.multiplayer_leagues leagues where leagues.owner_id = p_user
    ) then 'owner'
    when exists (
      select 1 from public.multiplayer_league_members league_members where league_members.user_id = p_user
    ) then 'member'
  end;
$$;

revoke all on function public.multiplayer_league_notice_role(uuid) from public, anon, authenticated;
grant execute on function public.multiplayer_league_notice_role(uuid) to service_role;

-- Every account of the audience, once, with its role.
create or replace function public.multiplayer_league_notice_audience()
returns table (user_id uuid, role text)
language sql
stable
set search_path = ''
as $$
  select accounts.user_id, public.multiplayer_league_notice_role(accounts.user_id)
  from (
    select league_members.user_id from public.multiplayer_league_members league_members
    union
    select leagues.owner_id from public.multiplayer_leagues leagues
  ) accounts;
$$;

revoke all on function public.multiplayer_league_notice_audience() from public, anon, authenticated;
grant execute on function public.multiplayer_league_notice_audience() to service_role;

-- ---------------------------------------------------------------------------
-- 2. The account notices. Driven by the tables, so the local db:verify (no league) inserts
--    nothing. An account that already has one of the two keys gets no other.

do $$
declare
  v_owners integer;
  v_members integer;
begin
  insert into public.account_notices (user_id, notice_key)
  select audience.user_id, 'league-patron-owner-2026-11'
  from public.multiplayer_league_notice_audience() audience
  where audience.role = 'owner'
    and not exists (
      select 1 from public.account_notices notices
      where notices.user_id = audience.user_id
        and notices.notice_key in ('league-patron-owner-2026-11', 'league-patron-member-2026-11')
    )
  on conflict do nothing;
  get diagnostics v_owners = row_count;

  insert into public.account_notices (user_id, notice_key)
  select audience.user_id, 'league-patron-member-2026-11'
  from public.multiplayer_league_notice_audience() audience
  where audience.role = 'member'
    and not exists (
      select 1 from public.account_notices notices
      where notices.user_id = audience.user_id
        and notices.notice_key in ('league-patron-owner-2026-11', 'league-patron-member-2026-11')
    )
  on conflict do nothing;
  get diagnostics v_members = row_count;

  raise notice 'league-patron-owner-2026-11: % accounts got the notice. league-patron-member-2026-11: % accounts got the notice.',
    v_owners, v_members;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. The push kind and its category.

alter table public.push_outbox drop constraint if exists push_outbox_kind_check;
alter table public.push_outbox
  add constraint push_outbox_kind_check
    check (kind in ('friend_request', 'league_invite', 'weekend_start', 'weekend_last_call', 'daily_ready', 'league_season_end'));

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
  end;
$$;

revoke all on function public.push_category(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. The claim, plus: a league_season_end row goes out only while the season has not turned and
--    the account is still in a league, and comes after the invites in a run.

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
     order by case when o.kind in ('friend_request', 'league_invite') then 0
                   when o.kind = 'league_season_end' then 1
                   else 2 end, o.not_before, o.id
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

-- ---------------------------------------------------------------------------
-- 5. The enqueue: one push per account of the audience, from now until the rule starts.
--    push_enqueue keeps its rules (an active device, the category on, one row per dedupe key) and
--    refuses a row whose time is over, so nothing is queued once the season turned. Returns the
--    number of rows added.

create or replace function public.push_enqueue_league_season_end(p_now timestamptz default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := coalesce(p_now, clock_timestamp());
  v_until timestamptz := public.multiplayer_league_patron_rule_starts_at();
  v_count integer := 0;
  a record;
begin
  for a in
    select audience.user_id, audience.role
    from public.multiplayer_league_notice_audience() audience
    where audience.role is not null
    order by audience.user_id
  loop
    if public.push_enqueue(
      a.user_id,
      'league_season_end',
      'league_season_end:2026-11:' || a.user_id,
      jsonb_build_object('role', a.role),
      v_now,
      v_until
    ) then
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;

revoke all on function public.push_enqueue_league_season_end(timestamptz) from public, anon, authenticated;
grant execute on function public.push_enqueue_league_season_end(timestamptz) to service_role;

do $$
declare
  v_queued integer;
begin
  v_queued := public.push_enqueue_league_season_end();
  raise notice 'league_season_end: % pushes queued.', v_queued;
end;
$$;
