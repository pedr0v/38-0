-- Push notification "membership_expiring" for the store apps.
--
-- One push, 3 days before the member access of an account that paid a one-off PIX ends. The
-- audience is the one of the e-mail automation pix-renewal-v1 (pixRenewalCandidates in
-- supabase/functions/email-automation): paid, a paid_until ahead, no recurring rail (Asaas,
-- AbacatePay or Woovi subscription, store subscription) and the trace of a one-off payment; never
-- a lifetime clock. The window is paid_until within the next 3 days.
--
-- 1. public.push_preferences.account: a fourth category, "Minha assinatura", on by default.
--    push_preferences_get and push_preference_set answer it as a fourth column: a bundle from
--    before this migration reads the three it knows and keeps sending their names.
-- 2. public.push_outbox accepts the kind 'membership_expiring' (category 'account').
-- 3. push_membership_expiring_until: the one place that says whether an account is in the
--    audience now. push_enqueue_scheduled queues one row per account and paid period (dedupe key
--    membership_expiring:<paid_until as UTC date>:<user id>), and push_claim_batch asks again
--    before the send: an account that renewed or turned on a recurring rail gets nothing (the row
--    is skipped as 'stale').
-- 4. The rules of 0187 hold: nothing between 23:00 and 08:00 in Brasília, at most 2 pushes per
--    account per Brasília day (a row over the cap is skipped as 'daily_cap'), only accounts with a
--    device that turned alerts on. In a claim run invites still go first, then the end of the
--    league season (0206), then this push (it exists once per paid period), then the Weekend
--    League and the daily duel.
--
-- Functions redefined from their latest bodies (0187; push_category and push_claim_batch from 0206,
-- which added league_season_end); every changed spot has a "-- 0223:" comment.

begin;

-- ---------------------------------------------------------------------------
-- 1. The category and the kind.

alter table public.push_preferences add column account boolean not null default true;

comment on table public.push_preferences is
  'Push categories per account (0187, 0223). No row = invites, weekend and account on, daily off.';

alter table public.push_outbox
  drop constraint if exists push_outbox_kind_check,
  add constraint push_outbox_kind_check
    check (kind in ('friend_request', 'league_invite', 'weekend_start', 'weekend_last_call', 'daily_ready', 'league_season_end',
                    -- 0223:
                    'membership_expiring'));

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
  end;
$$;

revoke all on function public.push_category(text) from public, anon, authenticated;

-- Whether the account wants a category. No row = the defaults (daily is opt-in).
create or replace function public.push_wants(p_user uuid, p_category text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select case p_category
              when 'invites' then p.invites
              when 'weekend' then p.weekend
              when 'daily' then p.daily
              -- 0223:
              when 'account' then p.account
            end
       from public.push_preferences p
      where p.user_id = p_user),
    -- 0223: account is on by default.
    p_category in ('invites', 'weekend', 'account')
  );
$$;

revoke all on function public.push_wants(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The switches. The answer of both functions gains a column, which changes their return type:
--    PostgreSQL asks for a drop and a create, so the grants are stated again. Names, arguments and
--    the three columns a bundle from before this migration reads stay as they were.

drop function public.push_preferences_get();

create function public.push_preferences_get()
-- 0223: the answer gains "account".
returns table (invites boolean, weekend boolean, daily boolean, account boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select public.push_wants(auth.uid(), 'invites'),
         public.push_wants(auth.uid(), 'weekend'),
         public.push_wants(auth.uid(), 'daily'),
         -- 0223:
         public.push_wants(auth.uid(), 'account')
   where auth.uid() is not null;
$$;

revoke all on function public.push_preferences_get() from public, anon;
grant execute on function public.push_preferences_get() to authenticated;

drop function public.push_preference_set(text, boolean);

-- One switch at a time, so two devices changing different switches never undo each other.
create function public.push_preference_set(p_category text, p_enabled boolean)
-- 0223: the answer gains "account".
returns table (invites boolean, weekend boolean, daily boolean, account boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'push-sign-in-required' using errcode = '42501';
  end if;
  -- 0223: 'account' is a category too.
  if p_category is null or p_category not in ('invites', 'weekend', 'daily', 'account') or p_enabled is null then
    raise exception 'push-invalid-preference' using errcode = '22023';
  end if;
  -- 0223: the account column, on by default like invites and weekend.
  insert into public.push_preferences as p (user_id, invites, weekend, daily, account, updated_at)
  values (
    v_user,
    case when p_category = 'invites' then p_enabled else true end,
    case when p_category = 'weekend' then p_enabled else true end,
    case when p_category = 'daily' then p_enabled else false end,
    case when p_category = 'account' then p_enabled else true end,
    now()
  )
  on conflict (user_id) do update
     set invites = case when p_category = 'invites' then p_enabled else p.invites end,
         weekend = case when p_category = 'weekend' then p_enabled else p.weekend end,
         daily = case when p_category = 'daily' then p_enabled else p.daily end,
         account = case when p_category = 'account' then p_enabled else p.account end,
         updated_at = now();
  -- A category turned off drops what was already queued for it.
  if not p_enabled then
    update public.push_outbox o
       set status = 'skipped', reason = 'preference_off', finished_at = now()
     where o.user_id = v_user and o.status = 'pending' and public.push_category(o.kind) = p_category;
  end if;
  return query
    -- 0223: plus account.
    select p.invites, p.weekend, p.daily, p.account from public.push_preferences p where p.user_id = v_user;
end;
$$;

revoke all on function public.push_preference_set(text, boolean) from public, anon;
grant execute on function public.push_preference_set(text, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The audience. The end of the paid period when the member access of the account ends within
--    3 days of p_now and nothing renews it by itself; null for every other account. The same
--    filter as pixRenewalCandidates (email-automation), with a window of 3 days: change both or
--    neither. A Woovi mandate, also one that only starts when the paid period ends (0222) or that
--    the account canceled, keeps woovi_subscription_id and stays out, as in the e-mail.

create function public.push_membership_expiring_until(p_user uuid, p_now timestamptz)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select p.paid_until
    from public.profiles p
   where p.id = p_user
     and p.paid
     and p.paid_until > p_now
     and p.paid_until <= p_now + interval '3 days'
     and p.paid_until <> public.membership_lifetime_until()
     and p.asaas_subscription_id is null
     and p.abacatepay_subscription_id is null
     and p.woovi_subscription_id is null
     and p.native_store_platform is null
     and (p.asaas_customer_id is not null
          or p.asaas_checkout_id is not null
          or p.abacatepay_customer_id is not null
          or p.abacatepay_checkout_id is not null
          or p.woovi_customer_id is not null
          or p.woovi_charge_id is not null);
$$;

revoke all on function public.push_membership_expiring_until(uuid, timestamptz) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Scheduled pushes (0187 section 7), plus:
--    - membership_expiring: from the moment the member access of a one-off payer ends within
--      3 days until it ends, once per account and paid period.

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

-- ---------------------------------------------------------------------------
-- 5. The claim (0206 section 4), plus: a membership_expiring row goes out only while the account
--    is still in the audience for the paid period the row was queued for, and comes after the
--    invites and the end of the league season, before the Weekend League and the daily duel.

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
     order by case when o.kind in ('friend_request', 'league_invite') then 0
                   when o.kind = 'league_season_end' then 1
                   when o.kind = 'membership_expiring' then 2
                   else 3 end, o.not_before, o.id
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

commit;
