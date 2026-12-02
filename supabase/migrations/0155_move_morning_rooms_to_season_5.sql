-- On 2026-10-18 the Season 4 closure ran at 00:00 in Brasília, and players started Season 5.
-- At 12:38:20 UTC migration 0154 gave Season 4 one more day. The rooms that started between
-- 00:00 and that moment move to Season 5: their season start becomes 2026-10-19 00:00 in Brasília.
-- The season ranking reads coalesce(season_started_at, created_at), so the points count in
-- Season 5 and no player loses them.
--
-- Two kinds of rooms stay in Season 4:
--   - Daily Arena rooms (daily_challenge_key). The Arena day reads the same column.
--   - Weekend League rooms (weekend_event_id). The edition ranking reads the same column.
--
-- multiplayer_result_season_moves keeps the original value of each moved result.
begin;

create table public.multiplayer_result_season_moves (
  result_id uuid primary key references public.multiplayer_results(id) on delete cascade,
  original_season_started_at timestamptz,
  moved_season_started_at timestamptz not null,
  moved_at timestamptz not null default now()
);
alter table public.multiplayer_result_season_moves enable row level security;
revoke all on public.multiplayer_result_season_moves from public, anon, authenticated;
grant all on public.multiplayer_result_season_moves to service_role;

with moved as (
  select results.id, results.season_started_at
  from public.multiplayer_results results
  where coalesce(results.season_started_at, results.created_at) >= '2026-10-18T03:00:00Z'
    and coalesce(results.season_started_at, results.created_at) < '2026-10-18T12:38:20.185558Z'
    and results.daily_challenge_key is null
    and results.weekend_event_id is null
)
insert into public.multiplayer_result_season_moves (result_id, original_season_started_at, moved_season_started_at)
select moved.id, moved.season_started_at, '2026-10-19T03:00:00Z'
from moved
on conflict (result_id) do nothing;

update public.multiplayer_results results
set season_started_at = moves.moved_season_started_at
from public.multiplayer_result_season_moves moves
where moves.result_id = results.id;

select public.refresh_multiplayer_profile_season_cache();

commit;
