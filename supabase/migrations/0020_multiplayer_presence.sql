-- Multiplayer heartbeats live outside multiplayer_players so presence updates do
-- not fan out through the room realtime subscription.

create table if not exists public.multiplayer_presence (
  player_id uuid primary key references public.multiplayer_players(id) on delete cascade,
  room_id uuid not null references public.multiplayer_rooms(id) on delete cascade,
  last_seen_at timestamptz not null default now(),
  idle boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.multiplayer_presence (player_id, room_id, last_seen_at, idle, updated_at)
select id, room_id, last_seen_at, false, last_seen_at
from public.multiplayer_players
on conflict (player_id) do nothing;

create index if not exists multiplayer_presence_room_seen_idx
  on public.multiplayer_presence (room_id, last_seen_at desc);

alter table public.multiplayer_presence enable row level security;
