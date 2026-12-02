create table if not exists public.user_presence (
  user_id uuid primary key references auth.users(id) on delete cascade,
  state text not null check (state in ('online', 'afk')),
  last_seen_at timestamptz not null default now()
);

alter table public.user_presence enable row level security;
revoke all on table public.user_presence from anon, authenticated;
grant all on table public.user_presence to service_role;
