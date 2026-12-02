-- Push notifications for the store apps (app 1.0.2, card t_a06ac7a3).
--
-- 1. public.push_devices: the push token of each device that opted in (APNs on iOS, FCM on
--    Android). Browser roles get nothing on the table: they cannot read a token, and they write
--    only through push_device_register / push_device_unregister, which stamp auth.uid(), and
--    push_device_release, which removes the row of a token the caller holds (a sign-out that did
--    not reach the server). One token = one account: registering moves the token to the caller.
-- 2. public.push_preferences: one switch per category. Missing row = the defaults: invites and
--    the Weekend League on, the daily duel off (opt-in).
-- 3. public.push_outbox: what to send. Triggers enqueue invites (friend requests, league invites),
--    push_enqueue_scheduled enqueues the Weekend League (Friday opening, Sunday last call, only for
--    accounts that played an edition) and the daily duel. Only accounts with an active device and
--    the category on get a row.
-- 4. The Edge Function push-send (service role, pg_cron every minute) enqueues the scheduled
--    pushes, claims a batch with push_claim_batch, sends through APNs/FCM and reports with
--    push_finish. The claim enforces the rules: nothing between 23:00 and 08:00 in Brasília (the row
--    waits until 08:00 while it is still valid), at most 2 pushes per account per Brasília day, of
--    which at most 1 about friend requests (it speaks for every pending request), the invite still
--    pending, the edition still open. push_finish turns a token that APNs/FCM reject as invalid
--    into disabled_at.
--
-- Fail-open: the enqueue triggers swallow their own errors (a warning in the log), so a push can
-- never block a friend request or a league invite.

begin;

-- ---------------------------------------------------------------------------
-- 1. Devices.

create table public.push_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  platform text not null check (platform in ('ios', 'android')),
  token text not null,
  locale text not null default 'pt' check (locale in ('pt', 'en', 'es')),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  disabled_at timestamptz,
  disabled_reason text check (disabled_reason is null or char_length(disabled_reason) <= 120),
  constraint push_devices_token_key unique (token),
  constraint push_devices_token_shape check (char_length(token) between 32 and 4096 and token ~ '^[A-Za-z0-9_:.-]+$')
);

create index push_devices_user_active_idx on public.push_devices (user_id, last_seen_at desc)
  where disabled_at is null;

comment on table public.push_devices is
  'Push tokens of the store apps (0187). Server-only: the client writes its own row through push_device_register and never reads the table.';

alter table public.push_devices enable row level security;
revoke all on public.push_devices from public, anon, authenticated;
grant select, insert, update, delete on public.push_devices to service_role;

-- ---------------------------------------------------------------------------
-- 2. Preferences.

create table public.push_preferences (
  user_id uuid primary key references auth.users (id) on delete cascade,
  invites boolean not null default true,
  weekend boolean not null default true,
  daily boolean not null default false,
  updated_at timestamptz not null default now()
);

comment on table public.push_preferences is
  'Push categories per account (0187). No row = invites and weekend on, daily off.';

alter table public.push_preferences enable row level security;
revoke all on public.push_preferences from public, anon, authenticated;
grant select, insert, update, delete on public.push_preferences to service_role;

-- ---------------------------------------------------------------------------
-- 3. Outbox.

create table public.push_outbox (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('friend_request', 'league_invite', 'weekend_start', 'weekend_last_call', 'daily_ready')),
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 200),
  params jsonb not null default '{}'::jsonb check (jsonb_typeof(params) = 'object'),
  created_at timestamptz not null default now(),
  not_before timestamptz not null default now(),
  expires_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'skipped', 'failed')),
  reason text check (reason is null or char_length(reason) <= 120),
  attempts smallint not null default 0,
  claimed_at timestamptz,
  finished_at timestamptz,
  devices_sent smallint not null default 0,
  devices_failed smallint not null default 0,
  constraint push_outbox_dedupe_key unique (dedupe_key),
  check (not_before < expires_at)
);

create index push_outbox_pending_idx on public.push_outbox (not_before, id) where status = 'pending';
create index push_outbox_user_claimed_idx on public.push_outbox (user_id, claimed_at)
  where status in ('sending', 'sent');
create index push_outbox_created_idx on public.push_outbox (created_at);

comment on table public.push_outbox is
  'Pushes to send (0187). Written by triggers and push_enqueue_scheduled, claimed by push-send through push_claim_batch.';

alter table public.push_outbox enable row level security;
revoke all on public.push_outbox from public, anon, authenticated;
grant select, insert, update, delete on public.push_outbox to service_role;
revoke all on sequence public.push_outbox_id_seq from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Shared rules.

-- The category of a kind: what the switch in the app is called.
create function public.push_category(p_kind text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_kind
    when 'friend_request' then 'invites'
    when 'league_invite' then 'invites'
    when 'weekend_start' then 'weekend'
    when 'weekend_last_call' then 'weekend'
    when 'daily_ready' then 'daily'
  end;
$$;

revoke all on function public.push_category(text) from public, anon, authenticated;

-- Whether the account wants a category. No row = the defaults (daily is opt-in).
create function public.push_wants(p_user uuid, p_category text)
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
            end
       from public.push_preferences p
      where p.user_id = p_user),
    p_category in ('invites', 'weekend')
  );
$$;

revoke all on function public.push_wants(uuid, text) from public, anon, authenticated;

-- Queues one push. Nothing for an account without an active device or with the category off, and
-- nothing twice for the same dedupe key. True when a row was added.
create function public.push_enqueue(
  p_user uuid,
  p_kind text,
  p_dedupe_key text,
  p_params jsonb,
  p_not_before timestamptz,
  p_expires_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_added integer;
begin
  if p_user is null or public.push_category(p_kind) is null or p_expires_at <= p_not_before then
    return false;
  end if;
  if not exists (select 1 from public.push_devices d where d.user_id = p_user and d.disabled_at is null) then
    return false;
  end if;
  if not public.push_wants(p_user, public.push_category(p_kind)) then
    return false;
  end if;
  insert into public.push_outbox (user_id, kind, dedupe_key, params, not_before, expires_at)
  values (p_user, p_kind, p_dedupe_key, coalesce(p_params, '{}'::jsonb), p_not_before, p_expires_at)
  on conflict (dedupe_key) do nothing;
  get diagnostics v_added = row_count;
  return v_added = 1;
end;
$$;

revoke all on function public.push_enqueue(uuid, text, text, jsonb, timestamptz, timestamptz) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. The client: register, unregister, release, read and set the switches. Every function works
--    on the caller's own rows (auth.uid()), and a guest session (anonymous sign-in) gets nothing;
--    push_device_release alone takes no session and removes the row of a token the caller holds.

create function public.push_device_register(p_platform text, p_token text, p_locale text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_token text := btrim(coalesce(p_token, ''));
  v_now timestamptz := clock_timestamp();
begin
  if v_user is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'push-sign-in-required' using errcode = '42501';
  end if;
  if p_platform is null or p_platform not in ('ios', 'android') then
    raise exception 'push-invalid-platform' using errcode = '22023';
  end if;
  if char_length(v_token) not between 32 and 4096 or v_token !~ '^[A-Za-z0-9_:.-]+$' then
    raise exception 'push-invalid-token' using errcode = '22023';
  end if;
  if p_locale is null or p_locale not in ('pt', 'en', 'es') then
    raise exception 'push-invalid-locale' using errcode = '22023';
  end if;

  -- One token = one account. A token belongs to one device, and a device to the account signed in
  -- on it now: a token that another account registered before moves to the caller (the other
  -- account signed out there, maybe offline, so its row was never removed).
  insert into public.push_devices as d (user_id, platform, token, locale, created_at, last_seen_at)
  values (v_user, p_platform, v_token, p_locale, v_now, v_now)
  on conflict (token) do update
     set user_id = excluded.user_id,
         platform = excluded.platform,
         locale = excluded.locale,
         created_at = case when d.user_id = excluded.user_id then d.created_at else excluded.created_at end,
         last_seen_at = excluded.last_seen_at,
         disabled_at = null,
         disabled_reason = null;

  -- Ten devices per account at most: the ones not seen for the longest go.
  delete from public.push_devices d
   where d.user_id = v_user
     and d.id not in (
       select k.id from public.push_devices k
        where k.user_id = v_user
        order by k.last_seen_at desc, k.created_at desc, k.id
        limit 10
     );
  return true;
end;
$$;

revoke all on function public.push_device_register(text, text, text) from public, anon;
grant execute on function public.push_device_register(text, text, text) to authenticated;

-- Sign-out (or the permission withdrawn in the phone's settings): the device stops receiving the
-- account's pushes. Only the caller's own token; true when a row went.
create function public.push_device_unregister(p_token text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_removed integer;
begin
  if auth.uid() is null or p_token is null then
    return false;
  end if;
  delete from public.push_devices where user_id = auth.uid() and token = btrim(p_token);
  get diagnostics v_removed = row_count;
  return v_removed > 0;
end;
$$;

revoke all on function public.push_device_unregister(text) from public, anon;
grant execute on function public.push_device_unregister(text) to authenticated;

-- A sign-out that did not reach the server (the phone was offline) leaves the token on the account
-- that signed out, and its session is gone. The app keeps the pair (token, account) and calls this
-- at the next launch, whoever is signed in by then, or nobody: hence no session, and anon.
-- Holding the token is the proof: only the device and the server know it, and no client function
-- reads one back. The account id alone removes nothing. The row goes only while it still belongs
-- to that account, so an account that registered the token since keeps its row. Returns nothing:
-- no answer about whether a token exists.
create function public.push_device_release(p_token text, p_user uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.push_devices where token = btrim(p_token) and user_id = p_user;
$$;

revoke all on function public.push_device_release(text, uuid) from public;
grant execute on function public.push_device_release(text, uuid) to anon, authenticated;

create function public.push_preferences_get()
returns table (invites boolean, weekend boolean, daily boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select public.push_wants(auth.uid(), 'invites'),
         public.push_wants(auth.uid(), 'weekend'),
         public.push_wants(auth.uid(), 'daily')
   where auth.uid() is not null;
$$;

revoke all on function public.push_preferences_get() from public, anon;
grant execute on function public.push_preferences_get() to authenticated;

-- One switch at a time, so two devices changing different switches never undo each other.
create function public.push_preference_set(p_category text, p_enabled boolean)
returns table (invites boolean, weekend boolean, daily boolean)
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
  if p_category is null or p_category not in ('invites', 'weekend', 'daily') or p_enabled is null then
    raise exception 'push-invalid-preference' using errcode = '22023';
  end if;
  insert into public.push_preferences as p (user_id, invites, weekend, daily, updated_at)
  values (
    v_user,
    case when p_category = 'invites' then p_enabled else true end,
    case when p_category = 'weekend' then p_enabled else true end,
    case when p_category = 'daily' then p_enabled else false end,
    now()
  )
  on conflict (user_id) do update
     set invites = case when p_category = 'invites' then p_enabled else p.invites end,
         weekend = case when p_category = 'weekend' then p_enabled else p.weekend end,
         daily = case when p_category = 'daily' then p_enabled else p.daily end,
         updated_at = now();
  -- A category turned off drops what was already queued for it.
  if not p_enabled then
    update public.push_outbox o
       set status = 'skipped', reason = 'preference_off', finished_at = now()
     where o.user_id = v_user and o.status = 'pending' and public.push_category(o.kind) = p_category;
  end if;
  return query
    select p.invites, p.weekend, p.daily from public.push_preferences p where p.user_id = v_user;
end;
$$;

revoke all on function public.push_preference_set(text, boolean) from public, anon;
grant execute on function public.push_preference_set(text, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Invites: a friend request and a league invite enqueue a push for the recipient. The claim
--    checks again that the request is still pending (or the invite still open) before sending.

create function public.push_enqueue_friend_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_recipient uuid;
begin
  begin
    if new.status = 'pending' and new.requested_by in (new.user_a_id, new.user_b_id) then
      v_recipient := case when new.requested_by = new.user_a_id then new.user_b_id else new.user_a_id end;
      -- One push per requester, recipient and Brasília day: a request withdrawn and sent again
      -- the same day does not ring twice.
      perform public.push_enqueue(
        v_recipient,
        'friend_request',
        'friend_request:' || new.requested_by || ':' || v_recipient || ':'
          || to_char(v_now at time zone 'America/Sao_Paulo', 'YYYY-MM-DD'),
        jsonb_build_object('from', new.requested_by),
        v_now,
        v_now + interval '24 hours'
      );
    end if;
  exception when others then
    raise warning 'push_enqueue_friend_request failed: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.push_enqueue_friend_request() from public, anon, authenticated;

create trigger friendships_push_enqueue
  after insert on public.friendships
  for each row execute function public.push_enqueue_friend_request();

create function public.push_enqueue_league_invite()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  begin
    perform public.push_enqueue(
      new.recipient_id,
      'league_invite',
      'league_invite:' || new.id,
      jsonb_build_object('invite', new.id),
      v_now,
      v_now + interval '24 hours'
    );
  exception when others then
    raise warning 'push_enqueue_league_invite failed: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.push_enqueue_league_invite() from public, anon, authenticated;

create trigger league_invites_push_enqueue
  after insert on public.league_invites
  for each row execute function public.push_enqueue_league_invite();

-- ---------------------------------------------------------------------------
-- 7. Scheduled pushes, enqueued by push-send on every run (idempotent: one row per dedupe key).
--    Times in Brasília:
--    - weekend_start: from 4 hours after the edition opens (Friday 12:00) until 14 hours after it
--      (Friday 22:00), for accounts that played an edition and did not enter this one yet;
--    - weekend_last_call: from 3 hours before the edition closes (Sunday 18:00) until 30 minutes
--      before (Sunday 20:30), for accounts that played an edition;
--    - daily_ready: from 10:00 to 22:00, for accounts that turned the daily duel on and have no
--      daily score today.
--    Also prunes outbox rows older than 45 days and devices disabled 90 days ago.

create function public.push_enqueue_scheduled(p_now timestamptz default null)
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
-- 8. The claim. One claimer at a time (a second concurrent call returns nothing), so the cap
--    counts every push an earlier claim already took. For each due row, in order (invites first):
--    the category still on, the push still relevant, an active device on a platform push-send can
--    reach, and fewer than 2 pushes for the account since 00:00 in Brasília. Friend requests get
--    one push per account per Brasília day: the first row due goes out and speaks for every
--    pending request ("count" in its payload), the others that day are skipped with
--    'friend_daily_cap', so requests from many accounts cannot use up the day's two pushes and
--    silence the Weekend League or a league invite. A row that fails a rule is skipped with the
--    reason; the others become 'sending' and come back with the text fields and the devices.
--    Between 23:00 and 08:00 nothing is claimed: due rows wait.

create function public.push_claim_batch(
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
     order by case when o.kind in ('friend_request', 'league_invite') then 0 else 1 end, o.not_before, o.id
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
-- 9. The report of a run: [{ "id": 12, "sent": 1, "failed": 0, "retry": false, "reason": null,
--    "invalid": [{ "device": "<uuid>", "reason": "Unregistered" }] }]. A row with a device reached
--    is 'sent'. A row whose devices all failed for a passing reason (provider 5xx/429, network)
--    goes back to the queue 5 minutes later, up to 3 attempts; otherwise it is 'failed' and does
--    not count against the cap. Every invalid token gets disabled_at.

create function public.push_finish(p_results jsonb, p_now timestamptz default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := coalesce(p_now, clock_timestamp());
  v_item jsonb;
  v_id bigint;
  v_sent integer;
  v_failed integer;
  v_attempts smallint;
  v_expires timestamptz;
  v_done integer := 0;
begin
  if p_results is null or jsonb_typeof(p_results) <> 'array' then
    raise exception 'push-finish-invalid' using errcode = '22023';
  end if;
  for v_item in select value from jsonb_array_elements(p_results) loop
    if jsonb_typeof(v_item) <> 'object' or coalesce(v_item ->> 'id', '') !~ '^[0-9]{1,18}$' then
      continue;
    end if;
    v_id := (v_item ->> 'id')::bigint;
    v_sent := case when coalesce(v_item ->> 'sent', '') ~ '^[0-9]{1,4}$' then (v_item ->> 'sent')::integer else 0 end;
    v_failed := case when coalesce(v_item ->> 'failed', '') ~ '^[0-9]{1,4}$' then (v_item ->> 'failed')::integer else 0 end;

    select o.attempts, o.expires_at into v_attempts, v_expires
      from public.push_outbox o
     where o.id = v_id and o.status = 'sending'
     for update;
    if found then
      if v_sent > 0 then
        update public.push_outbox
           set status = 'sent', reason = null, finished_at = v_now,
               devices_sent = least(v_sent, 32767), devices_failed = least(v_failed, 32767)
         where id = v_id;
      elsif (v_item ->> 'retry') = 'true' and v_attempts < 3 and v_now + interval '5 minutes' < v_expires then
        update public.push_outbox
           set status = 'pending', reason = left(coalesce(v_item ->> 'reason', 'retry'), 120),
               not_before = v_now + interval '5 minutes', claimed_at = null, finished_at = null,
               devices_sent = 0, devices_failed = least(v_failed, 32767)
         where id = v_id;
      else
        update public.push_outbox
           set status = 'failed', reason = left(coalesce(v_item ->> 'reason', 'not_delivered'), 120), finished_at = v_now,
               devices_sent = 0, devices_failed = least(v_failed, 32767)
         where id = v_id;
      end if;
      v_done := v_done + 1;
    end if;

    update public.push_devices d
       set disabled_at = v_now,
           disabled_reason = left(coalesce(x.value ->> 'reason', 'invalid'), 120)
      from jsonb_array_elements(case when jsonb_typeof(v_item -> 'invalid') = 'array' then v_item -> 'invalid' else '[]'::jsonb end) x
     where coalesce(x.value ->> 'device', '') ~ '^[0-9a-f-]{36}$'
       and d.id = (x.value ->> 'device')::uuid
       and d.disabled_at is null;
  end loop;
  return v_done;
end;
$$;

revoke all on function public.push_finish(jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.push_finish(jsonb, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 10. The schedule. Like discord-growth-weekly (0123), the job copies the command of the
--     email-automation-hourly job and changes only the function name at the end of the URL, so
--     the project URL, the gateway bearer and the x-cron-secret header stay in the database, out
--     of git. Every minute from 08:00 to 22:59 in Brasília (UTC-3, no daylight saving time):
--     11:00 to 01:59 UTC. Without the source job nothing is scheduled (a notice says so).

create function public.push_send_cron_command(p_source_command text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_source_command like '%net.http_post%'
      and p_source_command ilike '%x-cron-secret%'
      and p_source_command like '%/email-automation''%'
    then replace(p_source_command, '/email-automation''', '/push-send''')
  end;
$$;

revoke all on function public.push_send_cron_command(text) from public, anon, authenticated;

do $$
declare
  v_command text;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed. push-send is not scheduled.';
    return;
  end if;

  select public.push_send_cron_command(job.command)
    into v_command
    from cron.job job
   where job.jobname = 'email-automation-hourly'
   order by job.jobid desc
   limit 1;

  if v_command is null then
    raise notice 'The email-automation-hourly job is missing or has an unexpected command. push-send is not scheduled.';
    return;
  end if;

  if exists (select 1 from cron.job where jobname = 'push-send') then
    perform cron.unschedule('push-send');
  end if;
  perform cron.schedule('push-send', '* 0-1,11-23 * * *', v_command);
end;
$$;

commit;
