-- 38-0 cloud schema: optional accounts that sync the trophy room across devices and hold the
-- "paid" entitlement (every re-roll unlocked, no ad gate). Run this in the Supabase SQL editor,
-- or via `supabase db push` if you use the CLI.

-- ── profiles: one row per auth user, holds the paid flag ──
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  paid boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- A user can read and create their own profile, but may NOT flip `paid` themselves — only the
-- Stripe webhook (service role, which bypasses RLS) does. So there is deliberately no UPDATE policy.
create policy "profiles read own" on public.profiles
  for select using (auth.uid() = id);
create policy "profiles insert own" on public.profiles
  for insert with check (auth.uid() = id);

-- ── trophy_room: one row per user, the synced trophy room (records + career aggregate) ──
create table if not exists public.trophy_room (
  user_id uuid primary key references auth.users(id) on delete cascade,
  records jsonb not null default '[]'::jsonb,
  career jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.trophy_room enable row level security;

create policy "trophy_room read own" on public.trophy_room
  for select using (auth.uid() = user_id);
create policy "trophy_room insert own" on public.trophy_room
  for insert with check (auth.uid() = user_id);
create policy "trophy_room update own" on public.trophy_room
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
