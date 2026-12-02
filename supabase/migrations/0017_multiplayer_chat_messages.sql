-- Persistent multiplayer room chat. Writes go through the multiplayer-room Edge Function so
-- messages are tied to a valid room/player token, while clients can read and receive realtime rows.
create table if not exists public.multiplayer_chat_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.multiplayer_rooms(id) on delete cascade,
  player_id uuid not null references public.multiplayer_players(id) on delete cascade,
  display_name text not null,
  is_member boolean not null default false,
  body text not null check (char_length(body) between 1 and 180),
  created_at timestamptz not null default now()
);

create index if not exists multiplayer_chat_messages_room_created_idx
  on public.multiplayer_chat_messages (room_id, created_at desc);

alter table public.multiplayer_chat_messages enable row level security;

create policy "multiplayer chat readable" on public.multiplayer_chat_messages
  for select using (true);

do $$
begin
  alter publication supabase_realtime add table public.multiplayer_chat_messages;
exception
  when duplicate_object then null;
end $$;
