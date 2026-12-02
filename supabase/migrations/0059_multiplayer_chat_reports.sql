-- Durable multiplayer chat abuse evidence. Reports are written and read only by Edge Functions
-- with the service role, so the captured message and context cannot be forged by clients.

create table if not exists public.multiplayer_chat_reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  reporter_auth_user_id uuid not null,
  reporter_name text,
  room_id uuid not null,
  room_code text,
  message_id uuid not null,
  author_auth_user_id uuid,
  author_player_id text,
  author_name text not null,
  body text not null,
  message_created_at timestamptz,
  context jsonb,
  status text not null default 'open' check (status in ('open', 'resolved')),
  resolved_at timestamptz,
  unique (reporter_auth_user_id, message_id)
);

create index if not exists multiplayer_chat_reports_reporter_created_idx
  on public.multiplayer_chat_reports (reporter_auth_user_id, created_at desc);

create index if not exists multiplayer_chat_reports_status_created_idx
  on public.multiplayer_chat_reports (status, created_at desc);

alter table public.multiplayer_chat_reports enable row level security;

revoke all on table public.multiplayer_chat_reports from anon, authenticated;
grant all on table public.multiplayer_chat_reports to service_role;
