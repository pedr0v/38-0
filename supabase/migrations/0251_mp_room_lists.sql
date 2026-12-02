-- Multiplayer Phase 3 (issue #1, "Rooms, directory and limits"; 4/7): the lists of the lobby read the
-- Durable Object rooms from the directory (multiplayer_room_directory and multiplayer_room_members,
-- 0246), so a player who reloads goes back to a room of a Durable Object from "Suas salas" or from
-- the open rooms, as from a legacy room. mp-api answers them (GET /v1/rooms/public and
-- GET /v1/rooms/mine, workers/mp-api/src/roomLists.ts); the client adds them to the legacy lists
-- while its switch `mp_room_do` is on (src/mpRoomLists.ts).
--
-- public.mp_room_public_rooms(): the public rooms the lobby lists, at most 20 in the lobby and 20 in
-- a game, the shape of list_public_multiplayer_rooms (0202) for a legacy room:
--
--   list_kind      'lobby' (status lobby) or 'active' (drafting, ready, live), as the legacy
--                  lobby_candidates and active_candidates: the newest 20 lobby rooms by creation,
--                  the 20 most recently updated games.
--   human_count    the active member rows of the room: the seats the room holds now, as its outbox
--                  wrote them (a seat that leaves, or that the lobby sweeps after its socket went
--                  quiet, turns its row inactive). The directory's own human_count is written only on
--                  a change of status, so it is the count of the last change, not of now. The legacy
--                  list counts online seats; a Durable Object room keeps no presence in Postgres, and
--                  a seat that stays quiet leaves the lobby on its own, so its seats are its people.
--                  A room with no seat is not listed (the legacy list hides one with nobody online).
--   created_ms, updated_ms  epoch milliseconds (text: postgres.js gives a bigint as a string).
--   host_name, host_is_member, host_is_admin
--                  mp_room_ticket_claims (0245) of the host, only while the host holds an active seat
--                  in the room (the legacy list reads the host's seat and has no host after the host
--                  left). The name is the stored profile name, as the room's ticket carries it: mp-api
--                  cleans it as the ticket does (ticketDisplayName). Nulls and falses without a host.
--
-- Only rooms younger than the lifetime of a room (6 h, ROOM_LIFETIME_MS of mpCore/room.ts) and not
-- finished: a room whose finish has not reached the directory yet (the sink down) leaves the list at
-- 6 h at the latest. The list never carries an account id, a request id or a private room.
--
-- public.mp_room_my_rooms(p_user_id): the rooms of "Suas salas" for one account, the shape of
-- listMyRooms (multiplayer-room/index.ts) for a legacy room: the directory rooms where the account
-- holds an active member row, not finished, younger than 6 h, with its seat id (the playerId of the
-- screen's session), its role (host when the account hosts the room) and the later of the room's and
-- the seat's update times. A seat taken a moment ago may be missing until the room's outbox delivers
-- it, and a seat given up may still show for that moment: the list is a way back, the room decides
-- (a join of a room where the account has no seat is a new join). At most 20 rows, newest first.
--
-- Both are SECURITY DEFINER with an empty search_path: they read the directory and the members,
-- which mp_api_reader may not read, and the profile, e-mail and roles of a host through
-- mp_room_ticket_claims. mp_room_my_rooms answers only the account it is asked about (mp-api asks it
-- for the account of a verified token). Executable by service_role and mp_api_reader only. They write
-- nothing. One index, partial on the public rooms that are not finished: the directory keeps every
-- room ever created (it is the room ledger), and the public list runs every few seconds. The table is
-- written only by the effect sink of the Durable Object rooms, which is not on in production, so the
-- index builds on an empty table and takes no lock anyone waits for.

create index multiplayer_room_directory_listed_idx
  on public.multiplayer_room_directory (status, created_at desc)
  where visibility = 'public' and status <> 'finished';

create function public.mp_room_public_rooms()
returns table (
  list_kind text,
  room_id text,
  code text,
  competition text,
  capacity integer,
  status text,
  human_count integer,
  created_ms text,
  updated_ms text,
  host_name text,
  host_is_member boolean,
  host_is_admin boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with candidates as (
    (
      select directory.*, 'lobby'::text as list_kind
      from public.multiplayer_room_directory directory
      where directory.visibility = 'public'
        and directory.status = 'lobby'
        and directory.created_at >= now() - interval '6 hours'
        and exists (
          select 1 from public.multiplayer_room_members member
          where member.room_id = directory.room_id and member.active
        )
      order by directory.created_at desc
      limit 20
    )
    union all
    (
      select directory.*, 'active'::text as list_kind
      from public.multiplayer_room_directory directory
      where directory.visibility = 'public'
        and directory.status in ('drafting', 'ready', 'live')
        and directory.created_at >= now() - interval '6 hours'
        and exists (
          select 1 from public.multiplayer_room_members member
          where member.room_id = directory.room_id and member.active
        )
      order by directory.updated_at desc
      limit 20
    )
  )
  select
    candidate.list_kind,
    candidate.room_id::text,
    candidate.code,
    candidate.competition,
    candidate.capacity,
    candidate.status,
    seats.human_count,
    floor(extract(epoch from candidate.created_at) * 1000)::bigint::text,
    floor(extract(epoch from candidate.updated_at) * 1000)::bigint::text,
    host.display_name,
    coalesce(host.is_member, false),
    coalesce(host.is_admin, false)
  from candidates candidate
  cross join lateral (
    select count(*)::integer as human_count
    from public.multiplayer_room_members member
    where member.room_id = candidate.room_id and member.active
  ) seats
  left join lateral (
    select claims.display_name, claims.is_member, claims.is_admin
    from public.mp_room_ticket_claims(candidate.host_user_id) claims
    where exists (
      select 1 from public.multiplayer_room_members member
      where member.room_id = candidate.room_id
        and member.user_id = candidate.host_user_id
        and member.active
    )
  ) host on true;
$$;
revoke all on function public.mp_room_public_rooms() from public, anon, authenticated;
grant execute on function public.mp_room_public_rooms() to service_role, mp_api_reader;

create function public.mp_room_my_rooms(p_user_id uuid)
returns table (
  code text,
  competition text,
  capacity integer,
  status text,
  is_host boolean,
  seat_id text,
  updated_ms text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    directory.code,
    directory.competition,
    directory.capacity,
    directory.status,
    directory.host_user_id is not distinct from p_user_id,
    member.seat_id,
    floor(extract(epoch from greatest(directory.updated_at, member.updated_at)) * 1000)::bigint::text
  from public.multiplayer_room_members member
  join public.multiplayer_room_directory directory on directory.room_id = member.room_id
  where member.user_id = p_user_id
    and member.active
    and directory.status <> 'finished'
    and directory.created_at >= now() - interval '6 hours'
  order by greatest(directory.updated_at, member.updated_at) desc
  limit 20;
$$;
revoke all on function public.mp_room_my_rooms(uuid) from public, anon, authenticated;
grant execute on function public.mp_room_my_rooms(uuid) to service_role, mp_api_reader;
