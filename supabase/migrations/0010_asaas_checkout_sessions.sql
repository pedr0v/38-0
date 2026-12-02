-- Keep every Asaas Checkout we create. A profile has only the latest checkout id for backwards
-- compatibility, but users can open multiple hosted checkouts and pay an older one; this table lets
-- webhooks and reconcile map any still-valid checkoutSession back to the user.
create table if not exists public.asaas_checkout_sessions (
  checkout_id text primary key,
  user_id uuid not null,
  created_at timestamptz not null default now()
);

create index if not exists asaas_checkout_sessions_user_created_idx
  on public.asaas_checkout_sessions (user_id, created_at desc);

alter table public.asaas_checkout_sessions enable row level security;
