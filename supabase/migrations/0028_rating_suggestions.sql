-- Member-submitted rating suggestions for the Banco de Elencos.
-- Normal clients can insert and read only their own rows. The service role can read/review all rows
-- from private admin surfaces, and the browser admin dashboard uses the narrow pending RPC below.

create table if not exists public.rating_suggestions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  pool text not null check (char_length(btrim(pool)) between 1 and 80),
  team text not null check (char_length(btrim(team)) between 1 and 120),
  player text not null check (char_length(btrim(player)) between 1 and 120),
  suggested_overall integer not null check (suggested_overall between 1 and 99),
  reason text not null check (char_length(btrim(reason)) between 3 and 500),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);

create index if not exists rating_suggestions_user_created_idx
  on public.rating_suggestions (user_id, created_at desc);

create index if not exists rating_suggestions_pending_idx
  on public.rating_suggestions (status, created_at asc)
  where status = 'pending';

alter table public.rating_suggestions enable row level security;

create policy "rating suggestions insert own" on public.rating_suggestions
  for insert to authenticated
  with check (auth.uid() = user_id);

create policy "rating suggestions select own" on public.rating_suggestions
  for select to authenticated
  using (auth.uid() = user_id);

revoke all on public.rating_suggestions from anon;
grant select, insert on public.rating_suggestions to authenticated;
grant select, update, delete on public.rating_suggestions to service_role;

create or replace function public.pending_rating_suggestions()
returns table (
  id uuid,
  user_id uuid,
  pool text,
  team text,
  player text,
  suggested_overall integer,
  reason text,
  status text,
  created_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  select
    rating_suggestions.id,
    rating_suggestions.user_id,
    rating_suggestions.pool,
    rating_suggestions.team,
    rating_suggestions.player,
    rating_suggestions.suggested_overall,
    rating_suggestions.reason,
    rating_suggestions.status,
    rating_suggestions.created_at
  from public.rating_suggestions
  where rating_suggestions.status = 'pending'
    and lower(coalesce(auth.jwt() ->> 'email', '')) = 'admin@example.invalid'
  order by rating_suggestions.created_at asc
  limit 200;
$$;

revoke execute on function public.pending_rating_suggestions() from public;
grant execute on function public.pending_rating_suggestions() to authenticated;
