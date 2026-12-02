-- Multiplayer Phase 3 (issue #1, "Rooms, directory and limits"; 4/7): the room limits of one account
-- across both runtimes, the legacy rooms (multiplayer_rooms) and the Durable Object rooms of the
-- directory (multiplayer_room_directory, 0246). Required before MP_ROOM_RUNTIME goes to do-percent:
-- without it an account could host one room in each runtime, or sit in two joined rooms of each.
--
-- public.mp_room_live_rooms(p_user_id, p_code): one row, one statement.
--
--   hosts_directory_room
--                  the account hosts a directory room that is not finished and is younger than the
--                  lifetime of a room (6 h, ROOM_LIFETIME_MS of mpCore/room.ts) where it holds a seat
--                  (an active member row) or that was created in the last 2 minutes (the creator's
--                  seat reaches the directory through the room's outbox a moment after the create).
--                  The directory branch of hosts_active_room (0249). Read by the legacy
--                  assertCanCreateRoom (multiplayer-room/index.ts), which refuses `create-limit-active`
--                  as it does for a legacy room. The create route of mp-api already counts the legacy
--                  rooms (0249).
--   directory_joined
--                  the directory rooms, other than the room of p_code, where the account holds an
--                  active member row and that it does not host, not finished and younger than 6 h.
--                  The legacy assertCanJoinRoom adds them to its own count of joined rooms.
--   legacy_joined  the legacy rooms where the account holds a seat (not a CPU, not left) and that it did
--                  not create (a null creator counts, as `!== userId` does), not finished and updated in
--                  the last 6 hours: assertCanJoinRoom (multiplayer-room/index.ts) with its default
--                  ABANDONED_ROOM_MS (index.ts:429; the Edge Function lets the
--                  MULTIPLAYER_ABANDONED_ROOM_MS variable change it, an override would have to be
--                  repeated here, as in 0249). Read by the ticket route of mp-api.
--
-- The ticket route refuses `join-limit-active` when legacy_joined + directory_joined >= 2 and the
-- room of p_code (its RoomDO) says the account holds no seat in it; the legacy join refuses when
-- its own count plus directory_joined >= 2 (the limit of today: at most 2 rooms joined, a hosted
-- room aside). Whether the account sits in the room of the code is not read here: the member rows
-- reach the directory through the room's outbox, late when the sink is slow or down, and a row can
-- still be active a moment after a `leave` or be missing a moment after a seat. Only the room knows
-- (workers/mp-api/src/rooms.ts asks it, and only at the limit). A seat given up (`leave`) is a new
-- join, as the legacy rejoin after `left` is. Soft limits, as today and as decision 12 of
-- docs/multiplayer-refactor-plan.md says: they read before the room acts, and two joins at the
-- same moment may both pass.
--
-- SECURITY DEFINER with an empty search_path: it reads multiplayer_players and multiplayer_rooms,
-- which the Worker roles may not read, and the directory, which mp_api_reader may not read. It
-- returns counts and booleans of the account asked, never a room id, a code or another account. It
-- writes nothing. Executable by service_role (the Edge Function) and mp_api_reader (the ticket
-- route) only. One new function: no table, grant on a table, policy or lock on a live table, no
-- backfill. The reads go by the partial index (auth_user_id, room_id) of multiplayer_players (0036),
-- the primary key of multiplayer_rooms, the active-member index of multiplayer_room_members (0246)
-- and the unique (host_user_id, client_request_id) and code indexes of the directory.
create function public.mp_room_live_rooms(p_user_id uuid, p_code text)
returns table (
  hosts_directory_room boolean,
  directory_joined integer,
  legacy_joined integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    exists (
      select 1
      from public.multiplayer_room_directory directory
      where directory.host_user_id = p_user_id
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
    (
      select count(*)::integer
      from public.multiplayer_room_members member
      join public.multiplayer_room_directory directory on directory.room_id = member.room_id
      where member.user_id = p_user_id
        and member.active
        and directory.host_user_id is distinct from p_user_id
        and directory.code is distinct from p_code
        and directory.status <> 'finished'
        and directory.created_at >= now() - interval '6 hours'
    ),
    (
      select count(distinct player.room_id)::integer
      from public.multiplayer_players player
      join public.multiplayer_rooms room on room.id = player.room_id
      where player.auth_user_id = p_user_id
        and player.is_cpu = false
        and player.draft_status <> 'left'
        and room.creator_auth_user_id is distinct from p_user_id
        and room.status <> 'finished'
        and room.updated_at >= now() - interval '6 hours'
    );
$$;
revoke all on function public.mp_room_live_rooms(uuid, text) from public, anon, authenticated;
grant execute on function public.mp_room_live_rooms(uuid, text) to service_role, mp_api_reader;
