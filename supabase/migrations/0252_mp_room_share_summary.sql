-- Multiplayer Phase 3 (issue #1, "Rooms, directory and limits"; 5/7, the share preview): the link
-- preview of a room invite (/s/<code>, functions/_share-document.ts) also describes a Durable Object
-- room, read from the directory (multiplayer_room_directory and multiplayer_room_members, 0246).
-- Without it the invite of such a room shows the generic preview, while the screens open the room.
--
-- public.room_share_summary(p_code) keeps its answer for a legacy room exactly as 0125 wrote it: the
-- legacy room is read first and, when it exists, it is the whole answer. Only a code with no legacy
-- room is looked up in the directory (codes are unique across both: the create route never takes a
-- legacy code). The answer for a directory room has the same five keys:
--
--   competition, capacity  of the directory row; a row without them (a room_status that came before
--                  the create route wrote the room; none in production) answers null, as an unknown
--                  code does.
--   status         of the directory row, or 'finished' once the room is older than the lifetime of a
--                  room (6 h, ROOM_LIFETIME_MS of mpCore/room.ts), the rule of the lobby lists (0251):
--                  a room whose finish has not reached the directory (the sink down) is not shown as
--                  waiting for players for ever.
--   online_humans  the active member rows of the room: the seats it holds now, as its outbox wrote
--                  them. A Durable Object room keeps no presence in Postgres, and a seat that stays
--                  quiet leaves the lobby on its own, so its seats are its people (0251, human_count).
--                  0 once the status above is 'finished': nobody plays in a finished room, and a seat
--                  whose leave never reached the directory is not shown as a player (a legacy room
--                  gets there through its presence window).
--   host_name      the stored profile name of the host, only while the host holds an active seat in
--                  the room (the legacy preview reads the host's seat and has no host after the host
--                  left), whitespace collapsed and cut to 24 characters as the room's ticket carries it
--                  (ticketDisplayName, workers/mp-api/src/roomTicketClaims.ts). Whitespace is the set
--                  of JavaScript's \s, written out (tab, line feed, vertical tab, form feed, carriage
--                  return, space, U+00A0, U+1680, U+2000-U+200A, U+2028, U+2029, U+202F, U+205F,
--                  U+3000, U+FEFF), not Postgres's \s, whose set follows the locale (under en_US.UTF-8
--                  it leaves U+FEFF and takes U+001C-U+001F and U+0085): a name with a
--                  no-break or a thin space is cut where the ticket cuts it (tests/share-links.test.ts
--                  compares the two sets). The ticket also drops a
--                  profane name; there is no SQL twin of that list, so the reader of this answer drops
--                  it (src/roomShareMeta.ts, parseRoomShareSummary), for both runtimes.
--
-- No id, code, request id, e-mail or role leaves the function, as before. A private room is described
-- by its code, as a legacy one is: the code is the invite. Still SECURITY DEFINER with an empty
-- search_path (anon reads no table of the directory), stable, and executable by anon and authenticated
-- as 0125 granted it. It writes nothing. The two lookups are by unique keys (code of each table) and
-- by the primary key of the members (room_id, user_id), so a preview costs a few index reads. The
-- directory is written only by the effect sink of the Durable Object rooms, which is not on in
-- production: until it is, the new branch finds nothing and the answer is 0125's.

create or replace function public.room_share_summary(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with params as (
    select
      left(upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')), 8) as code,
      now() as now_at
  ),
  room as (
    select room.id, room.competition, room.capacity, room.status, room.host_player_id
    from public.multiplayer_rooms room
    cross join params
    where char_length(params.code) >= 4
      and room.code = params.code
    limit 1
  ),
  legacy_summary as (
    select jsonb_build_object(
      'competition', room.competition,
      'capacity', room.capacity,
      'status', room.status,
      'online_humans', coalesce(humans.online_humans, 0),
      'host_name', host.display_name
    ) as summary
    from room
    cross join params
    left join lateral (
      select count(*) filter (
        where case
          when presence.updated_at >= player.last_seen_at then presence.last_seen_at
          else player.last_seen_at
        end >= params.now_at - case
          when room.status = 'lobby' then interval '90 seconds'
          else interval '3 minutes'
        end
      )::integer as online_humans
      from public.multiplayer_players player
      left join public.multiplayer_presence presence on presence.player_id = player.id
      where player.room_id = room.id
        and player.is_cpu = false
        and player.draft_status <> 'left'
    ) humans on true
    left join lateral (
      select player.display_name
      from public.multiplayer_players player
      where player.id = room.host_player_id
        and player.room_id = room.id
        and player.is_cpu = false
        and player.draft_status <> 'left'
      limit 1
    ) host on true
  ),
  directory_room as (
    select directory.room_id, directory.competition, directory.capacity, directory.status,
      directory.host_user_id, directory.created_at
    from public.multiplayer_room_directory directory
    cross join params
    where char_length(params.code) >= 4
      and directory.code = params.code
      and directory.competition is not null
      and directory.capacity is not null
      and not exists (select 1 from room)
    limit 1
  ),
  directory_summary as (
    select jsonb_build_object(
      'competition', directory.competition,
      'capacity', directory.capacity,
      'status', state.status,
      'online_humans', case when state.status = 'finished' then 0 else seats.human_count end,
      'host_name', host.display_name
    ) as summary
    from directory_room directory
    cross join params
    cross join lateral (
      select case
        when directory.created_at < params.now_at - interval '6 hours' then 'finished'
        else directory.status
      end as status
    ) state
    cross join lateral (
      select count(*)::integer as human_count
      from public.multiplayer_room_members member
      where member.room_id = directory.room_id and member.active
    ) seats
    left join lateral (
      select nullif(btrim(left(btrim(regexp_replace(
        profile.display_name,
        '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+',
        ' ',
        'g'
      )), 24)), '') as display_name
      from public.profiles profile
      where profile.id = directory.host_user_id
        and exists (
          select 1 from public.multiplayer_room_members member
          where member.room_id = directory.room_id
            and member.user_id = directory.host_user_id
            and member.active
        )
    ) host on true
  )
  select coalesce(
    (select summary from legacy_summary),
    (select summary from directory_summary)
  );
$$;
revoke all on function public.room_share_summary(text) from public, anon, authenticated;
grant execute on function public.room_share_summary(text) to anon, authenticated;
