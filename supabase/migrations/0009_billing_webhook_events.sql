-- Idempotency guard for provider webhooks. Asaas can send both checkout and payment events for
-- the same accepted checkout, and webhooks can be retried; each grant key should extend membership
-- at most once.
create table if not exists public.billing_webhook_events (
  provider text not null,
  grant_key text not null,
  event_id text,
  event_type text,
  user_id uuid,
  created_at timestamptz not null default now(),
  primary key (provider, grant_key)
);

alter table public.billing_webhook_events enable row level security;
