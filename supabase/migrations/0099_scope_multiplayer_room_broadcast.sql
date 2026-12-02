-- Room timestamps support ordering, timers, and write guards, but they do not change room state.
-- Scope update invalidations to snapshot fields so timestamp-only writes do not wake every client.

drop trigger if exists broadcast_multiplayer_room_invalidation on public.multiplayer_rooms;
create trigger broadcast_multiplayer_room_invalidation
  after insert or delete on public.multiplayer_rooms
  for each row execute function public.broadcast_multiplayer_invalidation();

drop trigger if exists broadcast_multiplayer_room_update_invalidation on public.multiplayer_rooms;
-- The UPDATE OF filter skips timestamp-only writes before PostgreSQL evaluates WHEN.
-- The WHEN clause compares values. Migration 0051 included updated_at, so its guard filtered nothing.
create trigger broadcast_multiplayer_room_update_invalidation
  after update of visibility, competition, league, mode, capacity, status, seed,
    engine_version, host_player_id, current_round, live_state, settings, started_at
  on public.multiplayer_rooms
  for each row
  when (
    old.visibility is distinct from new.visibility
    or old.competition is distinct from new.competition
    or old.league is distinct from new.league
    or old.mode is distinct from new.mode
    or old.capacity is distinct from new.capacity
    or old.status is distinct from new.status
    or old.seed is distinct from new.seed
    or old.engine_version is distinct from new.engine_version
    or old.host_player_id is distinct from new.host_player_id
    or old.current_round is distinct from new.current_round
    or old.live_state is distinct from new.live_state
    or old.settings is distinct from new.settings
    or old.started_at is distinct from new.started_at
  )
  execute function public.broadcast_multiplayer_invalidation();
