-- Live multiplayer rooms. Clients read snapshots/realtime directly, but writes go through the
-- multiplayer-room Edge Function (service role) so private room links can work for guests without
-- exposing arbitrary table writes to the anon key.

create table if not exists public.multiplayer_rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  visibility text not null check (visibility in ('public', 'private')),
  competition text not null check (competition in ('worldcup', 'brasileirao')),
  league text not null,
  mode text not null,
  capacity integer not null,
  status text not null default 'lobby' check (status in ('lobby', 'drafting', 'ready', 'live', 'finished')),
  seed integer not null,
  host_player_id uuid,
  current_round integer not null default 0 check (current_round >= 0),
  live_state jsonb,
  settings jsonb not null default '{}'::jsonb,
  started_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (competition = 'worldcup' and capacity in (8, 16, 48) and league = 'selecoes' and mode = 'worldcup') or
    (competition = 'brasileirao' and capacity in (4, 10, 20) and league = 'brasileirao' and mode = 'roundRobin')
  )
);

create table if not exists public.multiplayer_players (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.multiplayer_rooms(id) on delete cascade,
  slot_number integer not null,
  display_name text not null,
  guest_token_hash text not null,
  draft_status text not null default 'joined' check (draft_status in ('joined', 'drafting', 'confirmed', 'left')),
  picks_count integer not null default 0 check (picks_count between 0 and 11),
  average integer,
  xi jsonb,
  confirmed_at timestamptz,
  joined_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (room_id, slot_number),
  unique (room_id, guest_token_hash)
);

do $$
begin
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_host_player_fk
    foreign key (host_player_id) references public.multiplayer_players(id)
    on delete set null;
exception
  when duplicate_object then null;
end $$;

create index if not exists multiplayer_rooms_public_idx
  on public.multiplayer_rooms (visibility, status, created_at desc);
create index if not exists multiplayer_players_room_idx
  on public.multiplayer_players (room_id, slot_number);

alter table public.multiplayer_rooms enable row level security;
alter table public.multiplayer_players enable row level security;

create policy "multiplayer rooms readable" on public.multiplayer_rooms
  for select using (true);

create policy "multiplayer players readable" on public.multiplayer_players
  for select using (true);

do $$
begin
  alter publication supabase_realtime add table public.multiplayer_rooms;
exception
  when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.multiplayer_players;
exception
  when duplicate_object then null;
end $$;
