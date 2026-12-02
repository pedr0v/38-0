-- "Jogar agora" (single queue): one row per account that entered a quick-play room, so the rooms
-- the queue formed can be measured against the custom rooms. multiplayer_rooms loses a room minutes
-- after it ends and multiplayer_results does not say how a room was formed: this table is the link.
--
--   room size and rooms that count:  join multiplayer_results on room_id (human_count, >= 4 humans)
--   wait in the queue:               multiplayer_results.season_started_at (= the room's start)
--                                    minus entered_at
--   rooms that never started:        room_id without a multiplayer_results row
--
-- The multiplayer-room Edge Function writes it with the service role when an entrant takes or
-- resumes a seat (enter_quick); a resumed seat keeps its first entered_at. A failed write never stops
-- an entry. Nothing in the game reads it.
create table public.multiplayer_quick_play_entries (
  room_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  competition text not null,
  is_patron boolean not null default false,
  opened_room boolean not null default false,
  entered_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create index multiplayer_quick_play_entries_entered_idx
  on public.multiplayer_quick_play_entries (entered_at desc);

comment on table public.multiplayer_quick_play_entries is
  'Entries of the "Jogar agora" queue (0209), for measuring room size, rooms that count and the wait. Service role only.';

alter table public.multiplayer_quick_play_entries enable row level security;
revoke all on table public.multiplayer_quick_play_entries from public, anon, authenticated;
grant select, insert, update, delete on table public.multiplayer_quick_play_entries to service_role;
