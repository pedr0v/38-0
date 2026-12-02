-- Keep public multiplayer room lists cheap under traffic. The Edge Function lists public rooms by
-- visibility/status and newest activity, then joins players for presence filtering.

create index if not exists multiplayer_rooms_public_status_updated_idx
  on public.multiplayer_rooms (visibility, status, updated_at desc);

create index if not exists multiplayer_players_room_presence_idx
  on public.multiplayer_players (room_id, draft_status, is_cpu, last_seen_at desc);
