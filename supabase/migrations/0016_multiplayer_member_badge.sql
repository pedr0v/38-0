-- Stores whether each human player was an active member when joining/reconnecting to a room.
-- This is presentation metadata for the multiplayer room; membership enforcement still reads profiles.
alter table public.multiplayer_players
  add column if not exists is_member boolean not null default false;
