-- Admin billing audit trail. This records checkout attempts plus provider webhook outcomes so the
-- private dashboard can answer "who became a member" and "who tried but did not finish".
create table if not exists public.billing_attempts (
  provider text not null,
  attempt_key text not null,
  user_id uuid references auth.users(id) on delete set null,
  email text,
  checkout_id text,
  payment_id text,
  customer_id text,
  subscription_id text,
  plan text,
  status text not null default 'started',
  provider_status text,
  event_id text,
  event_type text,
  amount numeric,
  currency text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (provider, attempt_key)
);

create index if not exists billing_attempts_user_updated_idx
  on public.billing_attempts (user_id, updated_at desc);
create index if not exists billing_attempts_status_updated_idx
  on public.billing_attempts (status, updated_at desc);
create index if not exists billing_attempts_checkout_idx
  on public.billing_attempts (checkout_id);
create index if not exists billing_attempts_event_idx
  on public.billing_attempts (event_id);

alter table public.billing_attempts enable row level security;
