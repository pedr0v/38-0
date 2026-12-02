-- Adds the per-pool "Daily Challenge attempts used today" map to the synced trophy room, so the
-- number of attempts played follows the user across devices (not just the streak).
-- Run in the Supabase SQL editor.
alter table public.trophy_room add column if not exists daily_played jsonb;
