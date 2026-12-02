-- Generic email automation state. Edge Functions use the service role key; clients get no table
-- policies and no grants.

create table if not exists public.email_sends (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  campaign text not null,
  sent_at timestamptz not null default now(),
  unique (user_id, campaign)
);

create table if not exists public.email_suppressions (
  user_id uuid not null references auth.users(id) on delete cascade,
  reason text not null,
  created_at timestamptz not null default now(),
  unique (user_id)
);

create index if not exists email_sends_campaign_sent_idx
  on public.email_sends (campaign, sent_at desc);

create index if not exists email_suppressions_created_idx
  on public.email_suppressions (created_at desc);

alter table public.email_sends enable row level security;
alter table public.email_suppressions enable row level security;

revoke all on table public.email_sends from anon, authenticated;
revoke all on table public.email_suppressions from anon, authenticated;

grant all on table public.email_sends to service_role;
grant all on table public.email_suppressions to service_role;
