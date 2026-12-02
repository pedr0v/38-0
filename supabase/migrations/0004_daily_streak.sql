-- Adds the Daily Challenge streak to the synced trophy room so it follows the user across devices.
-- Run in the Supabase SQL editor.
alter table public.trophy_room add column if not exists daily_streak jsonb;
