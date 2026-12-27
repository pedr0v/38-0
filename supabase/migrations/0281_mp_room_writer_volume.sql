-- What the Durable Object rooms wrote in the last while, as counts (issue #1, Phase 3): the measure
-- behind the volume alert of mp-api's cron (workers/mp-api/src/roomWriterVolume.ts). mp_api_writer
-- (0246, 0247) can add rooms to the directory, results to those rooms and, through 0248, chat bans.
-- The alert compares how many it added with what MP_ROOM_RUNTIME should produce.
--
-- public.mp_room_writer_volume(p_window_seconds): one row, one statement, for the last
-- p_window_seconds (clamped to 1 s - 1 h; null is 1 h).
--
--   rooms                directory rows created in the window (a created_at ahead of the clock counts);
--   rooms_inserted_total rows ever inserted into the directory, from the statistics of Postgres. The
--                        writer picks created_at when it inserts a row, so a row dated in the past
--                        escapes `rooms`, and it does not escape this counter. The caller compares
--                        two readings. An insert rolled back counts too, and a crash or a reset of
--                        the statistics takes the counter back;
--   rooms_unreported     rooms of the window older than 10 minutes that their Durable Object never
--                        reported: no room_status (status_seq is still 0) and no seat. The room sends its
--                        creator's seat right after the create, and retries it 2 s, 10 s, 1 min and
--                        5 min later;
--   reported_seats       capacity of the rooms reported finished in the window: the most results
--                        those rooms can have (64 when the capacity is unknown);
--   results              results of the window in rooms of the directory (a legacy room is never in it);
--   moderations          rows of mp_room_chat_moderations in the window, whatever their outcome: with
--                        the rooms off nothing calls that function.
--
-- SECURITY DEFINER with an empty search_path: mp_api_reader may read none of these tables. It answers
-- counts only, never a room, a code or an account, and writes nothing. Executable by service_role
-- and mp_api_reader only: mp_api_writer, whose writes it counts, gets nothing.
--
-- One new function and one new index on the directory (small: it holds only the Durable Object
-- rooms). No table, policy, grant on a table or backfill.
create index multiplayer_room_directory_created_idx
  on public.multiplayer_room_directory (created_at);

create function public.mp_room_writer_volume(p_window_seconds integer)
returns table (
  rooms bigint,
  rooms_inserted_total bigint,
  rooms_unreported bigint,
  reported_seats bigint,
  results bigint,
  moderations bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with win as (
    select now() - make_interval(secs => least(greatest(coalesce(p_window_seconds, 3600), 1), 3600)) as since
  )
  select
    (select count(*) from public.multiplayer_room_directory d where d.created_at >= win.since),
    pg_catalog.pg_stat_get_tuples_inserted('public.multiplayer_room_directory'::regclass),
    (
      select count(*) from public.multiplayer_room_directory d
      where d.created_at >= win.since
        and d.created_at < now() - interval '10 minutes'
        and d.status_seq = 0
        and not exists (select 1 from public.multiplayer_room_members m where m.room_id = d.room_id)
    ),
    (
      -- A room lives 6 hours at most, so one that finished in the window was created in the last day.
      select coalesce(sum(coalesce(d.capacity, 64)), 0)::bigint from public.multiplayer_room_directory d
      where d.created_at >= now() - interval '1 day'
        and d.status = 'finished'
        and d.finished_at >= win.since
    ),
    (
      select count(*) from public.multiplayer_results r
      where r.created_at >= win.since
        and exists (select 1 from public.multiplayer_room_directory d where d.room_id = r.room_id)
    ),
    (select count(*) from public.mp_room_chat_moderations m where m.created_at >= win.since)
  from win
$$;

revoke all on function public.mp_room_writer_volume(integer) from public, anon, authenticated;
grant execute on function public.mp_room_writer_volume(integer) to service_role, mp_api_reader;
