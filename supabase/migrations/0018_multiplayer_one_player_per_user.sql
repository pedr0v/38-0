-- Prevent one account from occupying multiple human seats in the same multiplayer room.

alter table public.multiplayer_players
  add column if not exists auth_user_id uuid references auth.users(id) on delete set null;

alter table public.multiplayer_rooms
  add column if not exists creator_auth_user_id uuid references auth.users(id) on delete set null,
  add column if not exists client_request_id text;

alter table public.multiplayer_chat_messages
  add column if not exists client_message_id text;

create unique index if not exists multiplayer_players_one_active_user_per_room_idx
  on public.multiplayer_players (room_id, auth_user_id)
  where auth_user_id is not null and is_cpu = false and draft_status <> 'left';

create unique index if not exists multiplayer_rooms_client_request_idx
  on public.multiplayer_rooms (creator_auth_user_id, client_request_id)
  where creator_auth_user_id is not null and client_request_id is not null;

create unique index if not exists multiplayer_chat_messages_client_message_idx
  on public.multiplayer_chat_messages (room_id, client_message_id)
  where client_message_id is not null;
