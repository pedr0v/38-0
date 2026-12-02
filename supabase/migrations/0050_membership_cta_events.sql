-- Membership interest signals for service-role email automation. Authenticated clients can only
-- append their own CTA clicks; the table remains unreadable and immutable from the browser.

create table if not exists public.membership_cta_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null check (char_length(source) <= 64),
  created_at timestamptz not null default now()
);

create index if not exists membership_cta_events_user_created_idx
  on public.membership_cta_events (user_id, created_at desc);

create index if not exists membership_cta_events_created_idx
  on public.membership_cta_events (created_at);

alter table public.membership_cta_events enable row level security;

revoke all on table public.membership_cta_events from anon, authenticated;
revoke all on sequence public.membership_cta_events_id_seq from anon, authenticated;

grant insert on table public.membership_cta_events to authenticated;
grant usage on sequence public.membership_cta_events_id_seq to authenticated;
grant all on table public.membership_cta_events to service_role;
grant all on sequence public.membership_cta_events_id_seq to service_role;

create policy "membership cta events insert own" on public.membership_cta_events
  for insert to authenticated
  with check (auth.uid() = user_id);
