-- Multiplayer Phase 3 (issue #1; refactor plan 5/7): the queue that tells the Durable Object rooms
-- an account was deleted.
--
-- A legacy room ends when one of its accounts is deleted (prepare_account_deletion_internal, 0239,
-- from the BEFORE DELETE trigger of 0036 on auth.users). A Durable Object room keeps its own state
-- (names, chat lines, the account's id) in its storage, so the room itself must forget the account:
-- RoomDO.accountDeleted (workers/mp-rooms/src/index.ts, mpCore/room.ts deleteAccount). Postgres
-- cannot call a Worker, so the deletion writes a queue row per room and mp-api delivers it:
--
-- 1. mp_room_account_deletions (table): one row per (room, deleted account) still to deliver. No
--    foreign key to auth.users (the account is gone when the row exists); the room's directory row
--    owns it (on delete cascade). The row goes once the room took the deletion, so it holds the
--    account id for minutes, not for good.
-- 2. mp_room_queue_account_deletion (trigger, BEFORE DELETE on auth.users): queues every directory
--    room the account has a member row in (active or not: a room keeps the lines of an account that
--    left), hosts or subscribes to, read before the foreign key actions remove those links.
-- 3. mp_room_account_deletion_enqueue: what the effect sink of mp-api calls when a seat effect of the
--    room finds the account gone (the member row's foreign key refuses it, workers/mp-api/src/
--    roomEffects.ts `account-gone`): the room seated the account after its member rows were read, or
--    its seat_claimed still waited in the room's outbox (mp-api down) when the account went. It
--    queues the pair only when the directory row exists and no account with that id does, so it can
--    never make a room drop a live account.
-- 4. mp_room_account_deletion_claim / mp_room_account_deletion_done: what the cron of mp-api calls
--    (workers/mp-api/src/roomDeletions.ts). The claim takes up to 100 due rows (skip locked), pushes
--    each one's next attempt back (1 min, doubling, at most 1 h) and answers the room's code, which
--    names its Durable Object; done deletes the row once the room took it. A row is never dropped
--    for its attempts: the cron logs it instead.
-- 5. mp_room_account_exists: the periodic room authorization check asks (as mp_api_reader) about
--    accounts whose Supabase tokens can stay valid until `exp` after deletion.
-- 6. mp_room_account_subscribe: enrolls an account before a room persists its id without a seat
--    (e.g. an authenticated spectator reporting chat). This link survives disconnects and is removed
--    with either parent. A legacy room has no directory row and cannot be enrolled.
-- 7. mp_room_prepare_ticket: in one call, enrolls the account for a known directory candidate and
--    returns its canonical claims and live-room counts. A live account is pre-enrolled even if the
--    subsequent RoomDO join-limit check denies admission. An absent account takes precedence over
--    a missing room; either refusal returns no claims or counts.
--
-- Index: multiplayer_room_members had no index whose first column is user_id but the partial one of
-- the active rows (0246), and both the trigger and the 0246 cascade look rows up by account. Small
-- table (the rooms run behind a flag), so the index is built in the push's transaction.
--
-- Grants: the queue table is for service_role only; the subscriptions table is for the definers
-- only (both have RLS on, no policies). The trigger function runs for whoever deletes the account
-- (supabase_auth_admin) and is executable by nobody. enqueue, claim, done, subscribe and
-- prepare_ticket are executable by service_role and mp_api_writer; mp_room_account_exists by
-- service_role and mp_api_reader. Every function is SECURITY DEFINER with an empty search_path,
-- and none answers an account id but the one it was given or the ones of the queue it claims.
-- Logs: none here; mp-api logs counts and error classes, never an account or a room.

create index multiplayer_room_members_user_idx on public.multiplayer_room_members (user_id);

-- 1. The queue.
create table public.mp_room_account_deletions (
  room_id uuid not null references public.multiplayer_room_directory (room_id) on delete cascade,
  user_id uuid not null,
  queued_at timestamptz not null default now(),
  attempts integer not null default 0 check (attempts >= 0),
  next_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create index mp_room_account_deletions_next_idx on public.mp_room_account_deletions (next_at);

alter table public.mp_room_account_deletions enable row level security;
revoke all on table public.mp_room_account_deletions from public, anon, authenticated, mp_api_writer, mp_api_reader;
grant all on table public.mp_room_account_deletions to service_role;

-- Seatless account links are private and live only as long as both parents do.
create table public.mp_room_account_subscriptions (
  room_id uuid not null references public.multiplayer_room_directory (room_id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  primary key (room_id, user_id)
);

create index mp_room_account_subscriptions_user_idx on public.mp_room_account_subscriptions (user_id);

alter table public.mp_room_account_subscriptions enable row level security;
revoke all on table public.mp_room_account_subscriptions
  from public, anon, authenticated, mp_api_writer, mp_api_reader, service_role;

-- 2. At the deletion of the account, before the cascade.
create function public.mp_room_queue_account_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.mp_room_account_deletions (room_id, user_id)
  select rooms.room_id, old.id
  from (
    select member.room_id from public.multiplayer_room_members member where member.user_id = old.id
    union
    select directory.room_id from public.multiplayer_room_directory directory where directory.host_user_id = old.id
    union
    select subscription.room_id from public.mp_room_account_subscriptions subscription where subscription.user_id = old.id
  ) rooms
  on conflict (room_id, user_id) do nothing;
  return old;
end;
$$;

-- service_role too: 0171's defaults give it EXECUTE on every new function, and nobody calls this one.
revoke all on function public.mp_room_queue_account_deletion() from public, anon, authenticated, service_role;

drop trigger if exists mp_room_queue_account_deletion_before_auth_delete on auth.users;
create trigger mp_room_queue_account_deletion_before_auth_delete
  before delete on auth.users
  for each row execute function public.mp_room_queue_account_deletion();

-- 3. A seat effect found the account gone: queue the pair, if the account really is.
create function public.mp_room_account_deletion_enqueue(p_room_id uuid, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A null room finds no directory row below.
  if p_user_id is null then
    return false;
  end if;
  if exists (select 1 from auth.users account where account.id = p_user_id) then
    return false;
  end if;
  if not exists (select 1 from public.multiplayer_room_directory directory where directory.room_id = p_room_id) then
    return false;
  end if;
  -- A pair already queued (the trigger's, or an earlier answer) becomes due now.
  insert into public.mp_room_account_deletions as queued (room_id, user_id)
  values (p_room_id, p_user_id)
  on conflict (room_id, user_id) do update set next_at = least(queued.next_at, now());
  return true;
end;
$$;

revoke all on function public.mp_room_account_deletion_enqueue(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mp_room_account_deletion_enqueue(uuid, uuid) to service_role, mp_api_writer;

-- 4. The cron of mp-api: claim the due rows, then mark each delivered one done.
create function public.mp_room_account_deletion_claim(p_limit integer)
returns table (room_id uuid, code text, user_id uuid, attempts integer)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select queued.room_id, queued.user_id
    from public.mp_room_account_deletions queued
    where queued.next_at <= now()
    order by queued.next_at, queued.room_id, queued.user_id
    limit least(greatest(coalesce(p_limit, 0), 0), 100)
    for update skip locked
  ), claimed as (
    update public.mp_room_account_deletions queued set
      attempts = queued.attempts + 1,
      next_at = now() + least(interval '1 hour', interval '1 minute' * power(2, least(queued.attempts, 6)))
    from due
    where queued.room_id = due.room_id and queued.user_id = due.user_id
    returning queued.room_id, queued.user_id, queued.attempts
  )
  select claimed.room_id, directory.code, claimed.user_id, claimed.attempts
  from claimed
  join public.multiplayer_room_directory directory on directory.room_id = claimed.room_id
  order by claimed.room_id, claimed.user_id;
end;
$$;

revoke all on function public.mp_room_account_deletion_claim(integer) from public, anon, authenticated;
grant execute on function public.mp_room_account_deletion_claim(integer) to service_role, mp_api_writer;

create function public.mp_room_account_deletion_done(p_room_id uuid, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from public.mp_room_account_deletions queued
  where queued.room_id = p_room_id and queued.user_id = p_user_id;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

revoke all on function public.mp_room_account_deletion_done(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mp_room_account_deletion_done(uuid, uuid) to service_role, mp_api_writer;

-- 5. The periodic authorization check: is this account still there.
create function public.mp_room_account_exists(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from auth.users account where account.id = p_user_id);
$$;

revoke all on function public.mp_room_account_exists(uuid) from public, anon, authenticated;
grant execute on function public.mp_room_account_exists(uuid) to service_role, mp_api_reader;

-- 6. Record a room/account link before the room persists a seatless account's id.
create function public.mp_room_account_subscribe(p_room_id uuid, p_user_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Lock the account before the room and before inserting. At READ COMMITTED, if DELETE won
  -- the row lock, this waits and then finds no account. If we won, the BEFORE DELETE trigger's
  -- query sees the committed subscription after DELETE gets the lock, before the FK cascade.
  perform 1 from auth.users account where account.id = p_user_id for key share;
  if not found then
    return 'account-deleted';
  end if;

  -- Give the same typed refusal if a concurrent room removal wins, instead of an FK error.
  perform 1 from public.multiplayer_room_directory directory where directory.room_id = p_room_id for key share;
  if not found then
    return 'room-not-in-directory';
  end if;

  insert into public.mp_room_account_subscriptions (room_id, user_id)
  values (p_room_id, p_user_id)
  on conflict (room_id, user_id) do nothing;
  return 'subscribed';
end;
$$;

revoke all on function public.mp_room_account_subscribe(uuid, uuid) from public, anon, authenticated, mp_api_reader;
grant execute on function public.mp_room_account_subscribe(uuid, uuid) to service_role, mp_api_writer;

-- 7. Prepare a ticket without widening the writer's direct grants on the canonical reads.
create function public.mp_room_prepare_ticket(p_user_id uuid, p_code text)
returns table (
  outcome text,
  display_name text,
  is_member boolean,
  is_admin boolean,
  is_moderator boolean,
  chat_banned boolean,
  chat_ban_until_ms text,
  auth_version bigint,
  hosts_directory_room boolean,
  directory_joined integer,
  legacy_joined integer
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  -- Resolve by code without a lock. A missing code passes NULL so subscribe still checks and
  -- locks the account first, then locks the directory row if present, before enrolling.
  outcome := public.mp_room_account_subscribe((
    select directory.room_id from public.multiplayer_room_directory directory where directory.code = p_code
  ), p_user_id);

  if outcome <> 'subscribed' then
    return next; -- The claims and limit OUT columns remain NULL.
    return;
  end if;

  return query
  select outcome, claims.display_name, claims.is_member, claims.is_admin, claims.is_moderator,
    claims.chat_banned, claims.chat_ban_until_ms, claims.auth_version,
    live.hosts_directory_room, live.directory_joined, live.legacy_joined
  from public.mp_room_ticket_claims(p_user_id) claims
  cross join public.mp_room_live_rooms(p_user_id, p_code) live;
end;
$$;

revoke all on function public.mp_room_prepare_ticket(uuid, text) from public, anon, authenticated, mp_api_reader;
grant execute on function public.mp_room_prepare_ticket(uuid, text) to service_role, mp_api_writer;
