-- Multiplayer Phase 3 (issue #1, "Rooms, directory and limits"; 4/7, create route): what mp-api
-- reads before it creates a Durable Object room (workers/mp-api/src/roomCreate.ts,
-- `POST /v1/rooms`).
--
-- public.mp_room_create_claims(p_user_id, p_client_request_id, p_engine_version): one row, one
-- statement, for the account of a verified JWT. The route then inserts the directory row as
-- mp_api_writer (grants of 0246 and 0247: nothing new on any table) and creates the room.
--
--   display_name .. auth_version
--                  the claims of a room ticket, from mp_room_ticket_claims (0245): the route signs
--                  the creator's ticket with them, and the creator's seat takes the same name and
--                  roles a ticket would give.
--   is_patron      membershipOf (_shared/membership.ts:143-151): an active membership (is_member)
--                  and a patron_until ahead of now. The launch lock of a season
--                  (_shared/multiplayerCreateLock.ts) reads it.
--   engine_starts_at_ms
--                  public.engine_version_starts_at(p_engine_version) (0202) in epoch milliseconds,
--                  as text (postgres.js gives a bigint as a string); null when the calendar has no
--                  start for it. The Edge Functions read the same function (engineSchedule.ts), so a
--                  room of either runtime created at the same moment plays the same version.
--   hosts_active_room
--                  assertCanCreateRoom (multiplayer-room/index.ts:1493-1513), across both runtimes:
--                  the account created a legacy room that is not finished, was updated in the last
--                  6 hours (ABANDONED_ROOM_MS, index.ts:429; the Edge Function lets the
--                  MULTIPLAYER_ABANDONED_ROOM_MS variable change it, an override would have to be
--                  repeated here) and where it still holds a seat; or it
--                  hosts a directory room that is not finished and is younger than the lifetime of a
--                  room (6 h, ROOM_LIFETIME_MS of mpCore/room.ts) where it holds a seat, or that was
--                  created in the last 2 minutes (the creator's seat reaches the directory through
--                  the room's outbox a moment after the create). The room of this same request is
--                  not counted: a retry gets it back. A soft limit, as today: it reads before the
--                  route acts (issue #1).
--   existing_*     the directory room this account already created with this client request id
--                  (unique (host_user_id, client_request_id), 0246), or nulls: a client retry of the
--                  create gets the same room, whatever its status (as requestRoom, index.ts:1479-1491).
--
-- SECURITY DEFINER with an empty search_path: it reads profiles, auth.users (through 0245),
-- multiplayer_players and multiplayer_rooms, which mp_api_writer may not read. It writes nothing.
-- Executable by service_role and mp_api_writer only.
create function public.mp_room_create_claims(
  p_user_id uuid,
  p_client_request_id text,
  p_engine_version integer
)
returns table (
  display_name text,
  is_member boolean,
  is_patron boolean,
  is_admin boolean,
  is_moderator boolean,
  chat_banned boolean,
  chat_ban_until_ms text,
  auth_version bigint,
  engine_starts_at_ms text,
  hosts_active_room boolean,
  existing_room_id uuid,
  existing_code text,
  existing_visibility text,
  existing_competition text,
  existing_capacity integer,
  existing_status text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    claims.display_name,
    claims.is_member,
    claims.is_member
      and profile.patron_until is not null
      and profile.patron_until > now(),
    claims.is_admin,
    claims.is_moderator,
    claims.chat_banned,
    claims.chat_ban_until_ms,
    claims.auth_version,
    case
      when starts.at is null or not isfinite(starts.at) then null
      else floor(extract(epoch from starts.at) * 1000)::bigint::text
    end,
    exists (
      select 1
      from public.multiplayer_players player
      join public.multiplayer_rooms room on room.id = player.room_id
      where player.auth_user_id = p_user_id
        and player.is_cpu = false
        and player.draft_status <> 'left'
        and room.creator_auth_user_id = p_user_id
        and room.status <> 'finished'
        and room.updated_at >= now() - interval '6 hours'
    ) or exists (
      select 1
      from public.multiplayer_room_directory directory
      where directory.host_user_id = p_user_id
        and directory.client_request_id is distinct from p_client_request_id
        and directory.status <> 'finished'
        and directory.created_at >= now() - interval '6 hours'
        and (
          directory.created_at >= now() - interval '2 minutes'
          or exists (
            select 1
            from public.multiplayer_room_members member
            where member.room_id = directory.room_id
              and member.user_id = p_user_id
              and member.active
          )
        )
    ),
    existing.room_id,
    existing.code,
    existing.visibility,
    existing.competition,
    existing.capacity,
    existing.status
  from public.mp_room_ticket_claims(p_user_id) claims
  left join public.profiles profile on profile.id = p_user_id
  left join lateral (select public.engine_version_starts_at(p_engine_version) as at) starts on true
  left join public.multiplayer_room_directory existing
    on existing.host_user_id = p_user_id
   and existing.client_request_id = p_client_request_id;
$$;
revoke all on function public.mp_room_create_claims(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.mp_room_create_claims(uuid, text, integer) to service_role, mp_api_writer;
