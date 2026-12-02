\set ON_ERROR_STOP on
-- "Jogar agora" entries (0209). The table is the Edge Function's alone: clients can neither read nor
-- write it. The measurement the migration describes (room size, rooms that count, wait in the queue)
-- runs on it joined with multiplayer_results.
begin;

do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.multiplayer_quick_play_entries'::regclass) then
    raise exception 'db:verify assertion failed: quick play entries without row level security';
  end if;
  if exists (
    select 1
    from unnest(array['anon', 'authenticated']) as r(role),
      unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as p(privilege)
    where has_table_privilege(r.role, 'public.multiplayer_quick_play_entries', p.privilege)
  ) then
    raise exception 'db:verify assertion failed: quick play entries reachable by a client role';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'multiplayer_quick_play_entries') then
    raise exception 'db:verify assertion failed: quick play entries carry a policy';
  end if;
  if not (
    has_table_privilege('service_role', 'public.multiplayer_quick_play_entries', 'SELECT')
    and has_table_privilege('service_role', 'public.multiplayer_quick_play_entries', 'INSERT')
    and has_table_privilege('service_role', 'public.multiplayer_quick_play_entries', 'UPDATE')
  ) then
    raise exception 'db:verify assertion failed: the edge function cannot write quick play entries';
  end if;
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000020801', 'quick-0208-a@example.invalid'),
  ('00000000-0000-4000-8000-000000020802', 'quick-0208-b@example.invalid'),
  ('00000000-0000-4000-8000-000000020803', 'quick-0208-c@example.invalid'),
  ('00000000-0000-4000-8000-000000020804', 'quick-0208-d@example.invalid'),
  ('00000000-0000-4000-8000-000000020805', 'quick-0208-e@example.invalid');

-- Room 1 started with four humans (it counts); room 2 never started.
insert into public.multiplayer_quick_play_entries (room_id, user_id, competition, is_patron, opened_room, entered_at) values
  ('00000000-0000-4000-8000-0000000208a1', '00000000-0000-4000-8000-000000020801', 'brasileirao', false, true, '2026-11-30 12:00:00+00'),
  ('00000000-0000-4000-8000-0000000208a1', '00000000-0000-4000-8000-000000020802', 'brasileirao', false, false, '2026-11-30 12:00:20+00'),
  ('00000000-0000-4000-8000-0000000208a1', '00000000-0000-4000-8000-000000020803', 'brasileirao', true, false, '2026-11-30 12:00:40+00'),
  ('00000000-0000-4000-8000-0000000208a1', '00000000-0000-4000-8000-000000020804', 'brasileirao', false, false, '2026-11-30 12:00:50+00'),
  ('00000000-0000-4000-8000-0000000208a2', '00000000-0000-4000-8000-000000020805', 'worldcup', false, true, '2026-11-30 12:30:00+00');

insert into public.multiplayer_results (room_id, room_code, competition, user_id, display_name, final_rank, human_count, season_started_at)
select '00000000-0000-4000-8000-0000000208a1', 'Q0208', 'brasileirao', user_id, 'Quick ' || right(user_id::text, 1), row_number() over (order by user_id), 4, '2026-11-30 12:01:00+00'
from public.multiplayer_quick_play_entries
where room_id = '00000000-0000-4000-8000-0000000208a1';

-- A resumed seat keeps its first entered_at (the Edge Function's upsert ignores duplicates).
insert into public.multiplayer_quick_play_entries (room_id, user_id, competition, entered_at)
values ('00000000-0000-4000-8000-0000000208a1', '00000000-0000-4000-8000-000000020801', 'brasileirao', '2026-11-30 12:05:00+00')
on conflict (room_id, user_id) do nothing;

do $$
declare
  m record;
begin
  -- The measurement of the migration comment, over the queue's rooms.
  select
    count(*) as rooms,
    count(*) filter (where r.human_count is not null) as started,
    avg(r.human_count) filter (where r.human_count is not null) as avg_humans,
    count(*) filter (where r.human_count >= 4) as counting,
    (select avg(extract(epoch from (res.season_started_at - e.entered_at)))
       from public.multiplayer_quick_play_entries e
       join public.multiplayer_results res on res.room_id = e.room_id and res.user_id = e.user_id
       where e.room_id::text like '00000000-0000-4000-8000-0000000208%') as avg_wait_sec
  into m
  from (
    select room_id from public.multiplayer_quick_play_entries
    where room_id::text like '00000000-0000-4000-8000-0000000208%'
    group by room_id
  ) q
  left join lateral (
    select max(human_count) as human_count from public.multiplayer_results where room_id = q.room_id
  ) r on true;

  if m.rooms <> 2 or m.started <> 1 or m.avg_humans <> 4 or m.counting <> 1 then
    raise exception 'db:verify assertion failed: quick play room measurement (rooms %, started %, humans %, counting %)', m.rooms, m.started, m.avg_humans, m.counting;
  end if;
  -- Waits 60, 40, 20 and 10 seconds.
  if m.avg_wait_sec <> 32.5 then
    raise exception 'db:verify assertion failed: quick play wait measurement (%)', m.avg_wait_sec;
  end if;
end;
$$;

rollback;
