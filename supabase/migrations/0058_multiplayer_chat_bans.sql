-- Game-wide chat moderation state. The multiplayer Edge Function uses the service role key;
-- clients get no table policies or grants.

create table if not exists public.multiplayer_chat_bans (
  auth_user_id uuid primary key,
  banned_until timestamptz,
  reason text,
  created_at timestamptz not null default now(),
  created_by text not null
);

alter table public.multiplayer_chat_bans enable row level security;

revoke all on table public.multiplayer_chat_bans from anon, authenticated;
grant all on table public.multiplayer_chat_bans to service_role;
