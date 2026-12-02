-- Multiplayer Phase 3 (issue #1, 4/7): what mp-api reads about an account before it signs a room
-- ticket (POST /v1/rooms/<code>/ticket, workers/mp-api/src/rooms.ts), and the authorization version
-- a room checks to revoke roles and bans within a ticket's life (mpCore/roomTicket.ts, "Revocation").
--
-- 1. public.mp_room_auth_versions: one counter per account, raised in the same transaction as every
--    change of the account's moderator role or chat ban (triggers below).
-- 2. public.mp_room_auth_state(uuid[]): version, admin, moderator and chat ban of a batch of accounts,
--    for the room's periodic check (RoomAccountAuth, mpCore/roomTicket.ts).
-- 3. public.mp_room_ticket_claims(uuid): the claims of one ticket, built on (2) plus the profile.
--
-- Every function reads tables the reader role may not read (0243: profiles and auth.users hold
-- e-mails and billing state): SECURITY DEFINER with an empty search_path, executable by
-- service_role and mp_api_reader only.

-- The authorization version of an account. No row = version 0 (never changed since 0245). No
-- foreign key: multiplayer_chat_bans.auth_user_id has none (0058), and the trigger insert must never
-- fail the write of a ban. A row may outlive its account; it holds a counter and nothing else.
create table public.mp_room_auth_versions (
  user_id uuid primary key,
  version bigint not null default 0 check (version >= 0),
  updated_at timestamptz not null default now()
);

alter table public.mp_room_auth_versions enable row level security;
-- No policy: only the definer functions below and service_role touch it. Since 0171 a new table
-- keeps arwd for anon/authenticated unless revoked.
revoke all on table public.mp_room_auth_versions from public, anon, authenticated;
grant all on table public.mp_room_auth_versions to service_role;

-- Raises the version of every account a row of multiplayer_chat_moderators or multiplayer_chat_bans
-- names, before and after the change (an UPDATE that moves a row to another account raises both;
-- the same account once). Runs inside the statement that changed the role or the ban, so a reader
-- never sees the new version with the old roles or the old version with the new ones: whatever
-- reads both in one statement (the functions below) reads a consistent pair.
--
-- What is not versioned, on purpose:
--   admin       the fixed admin e-mail (isAdminEmail, _shared/admin.ts), not a row: there is
--               nothing to revoke until a role table exists.
--   membership  not a revocation: a ticket that says member for the rest of its hour costs nothing.
--   ban expiry  a timed ban that runs out needs no new version: the ticket and the room carry its
--               `until` and stop applying it on their own. Deleting the expired row (0237,
--               multiplayer_chat_send_unbudgeted) still raises the version, like any delete.
create function public.mp_room_bump_auth_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if tg_op = 'INSERT' then
    v_ids := array[new.auth_user_id];
  elsif tg_op = 'DELETE' then
    v_ids := array[old.auth_user_id];
  else
    v_ids := array[old.auth_user_id, new.auth_user_id];
  end if;

  -- Sorted, so two transactions raising the same pair of accounts lock them in one order.
  insert into public.mp_room_auth_versions (user_id, version, updated_at)
  select account.id, 1, now()
  from (select distinct id from unnest(v_ids) as ids(id) where id is not null) account
  order by account.id
  on conflict (user_id) do update
    set version = public.mp_room_auth_versions.version + 1,
        updated_at = now();
  return null;
end;
$$;
revoke all on function public.mp_room_bump_auth_version() from public, anon, authenticated;

create trigger mp_room_auth_version_moderators
after insert or update or delete on public.multiplayer_chat_moderators
for each row execute function public.mp_room_bump_auth_version();

create trigger mp_room_auth_version_chat_bans
after insert or update or delete on public.multiplayer_chat_bans
for each row execute function public.mp_room_bump_auth_version();

-- The authorization state of a batch of accounts (the room's periodic check through mp-api,
-- RoomAccountAuth in mpCore/roomTicket.ts). One row per distinct non-null id of the array, also for
-- an id with no row anywhere (version 0, no role, no ban); no row for a null. The rules of the
-- columns are the ones mp_room_ticket_claims documents below (it reads them from here). More than
-- 1024 ids is refused: the Worker sends at most ROOM_AUTH_STATE_MAX (roomTicketClaims.ts) per call.
create function public.mp_room_auth_state(p_user_ids uuid[])
returns table (
  user_id uuid,
  auth_version bigint,
  is_admin boolean,
  is_moderator boolean,
  chat_banned boolean,
  chat_ban_until_ms text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if coalesce(cardinality(p_user_ids), 0) > 1024 then
    raise exception 'mp_room_auth_state: at most 1024 accounts per call, got %', cardinality(p_user_ids)
      using errcode = '22023';
  end if;

  -- One statement: the version and the roles and ban it goes with come from one snapshot.
  return query
  select
    caller.id,
    coalesce(stored.version, 0)::bigint,
    coalesce(lower(btrim(auth_user.email)) = 'admin@example.invalid', false),
    exists (
      select 1 from public.multiplayer_chat_moderators moderator
      where moderator.auth_user_id = caller.id
    ),
    ban.auth_user_id is not null,
    case
      when ban.banned_until is null or not isfinite(ban.banned_until) then null
      else ceil(extract(epoch from ban.banned_until) * 1000)::bigint::text
    end
  from (select distinct ids.id from unnest(p_user_ids) as ids(id) where ids.id is not null) caller
  left join public.mp_room_auth_versions stored on stored.user_id = caller.id
  left join auth.users auth_user on auth_user.id = caller.id
  left join public.multiplayer_chat_bans ban
    on ban.auth_user_id = caller.id
   and (ban.banned_until is null or ban.banned_until > now());
end;
$$;
revoke all on function public.mp_room_auth_state(uuid[]) from public, anon, authenticated;
grant execute on function public.mp_room_auth_state(uuid[]) to service_role, mp_api_reader;

-- The claims of a room ticket. A room ticket carries the account's display name, membership, admin
-- and moderator roles, its chat ban and its authorization version
-- (supabase/functions/_shared/mpCore/roomTicket.ts). The Durable Object room trusts those claims for
-- the life of the ticket, unless a higher version of the account reaches it, so they must be decided
-- the way the legacy Edge Function (multiplayer-room) decides them when a seat joins or a chat line
-- is sent. One call, one row, for the account of a verified JWT (none for a null id):
--
--   display_name   profiles.display_name as stored. The Worker cleans it as cleanDisplayName does
--                  (_shared/multiplayerResultRows.ts:64-67: whitespace collapsed, 24 characters,
--                  a profane name is no name), multiplayerIdentity
--                  (multiplayer-room/index.ts:1671-1685) reads the same column. The profanity list is
--                  TypeScript only, so the cleaning stays in the Worker.
--   is_member      membershipOf (_shared/membership.ts:143-146): `paid` and a paid_until that is null
--                  (no end) or ahead of now. No profile row: not a member.
--   is_admin       isAdminUser (multiplayer-room/index.ts:844-846) -> isAdminEmail
--                  (_shared/admin.ts:1-9): the account's e-mail, trimmed and lower-cased, equals the
--                  admin e-mail. There is no role table yet (issue #1, "Auth", wants a role claim);
--                  until one exists this mirrors DEFAULT_ADMIN_EMAIL. The Edge Function lets the
--                  ADMIN_EMAIL secret override it; an override would have to be repeated here.
--   is_moderator   a row in multiplayer_chat_moderators (0161:19, chatModeratorIds in
--                  _shared/chatModerators.ts:42-52). Independent of is_admin: the room ranks admin
--                  above moderator itself (mpCore/room.ts), as chatModerationRole does (:61).
--   chat_banned    the ban multiplayer_chat_send_unbudgeted enforces (0237:107-117): a row in
--                  multiplayer_chat_bans whose banned_until is null (permanent) or ahead of now.
--   chat_ban_until_ms  banned_until in epoch milliseconds (text: postgres.js gives a bigint as a
--                  string), rounded up so a ticket never ends a ban early. Null with
--                  chat_banned = true is a permanent ban; an 'infinity' timestamp counts as one.
--   auth_version   mp_room_auth_versions.version, 0 with no row: raised by every change of a
--                  moderator row or a ban row of the account (trigger above), never by admin,
--                  membership or the end of a timed ban. The room refuses a ticket below the
--                  highest version it saw for the account and closes the sockets of an older one.
--
-- The version and the roles and ban come from mp_room_auth_state (one rule for both readers) in
-- the same statement as the profile, so a ticket never pairs a version with other roles.
create function public.mp_room_ticket_claims(p_user_id uuid)
returns table (
  display_name text,
  is_member boolean,
  is_admin boolean,
  is_moderator boolean,
  chat_banned boolean,
  chat_ban_until_ms text,
  auth_version bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    profile.display_name,
    coalesce(profile.paid, false) and (profile.paid_until is null or profile.paid_until > now()),
    state.is_admin,
    state.is_moderator,
    state.chat_banned,
    state.chat_ban_until_ms,
    state.auth_version
  from public.mp_room_auth_state(array[p_user_id]) state
  left join public.profiles profile on profile.id = state.user_id;
$$;
revoke all on function public.mp_room_ticket_claims(uuid) from public, anon, authenticated;
grant execute on function public.mp_room_ticket_claims(uuid) to service_role, mp_api_reader;
