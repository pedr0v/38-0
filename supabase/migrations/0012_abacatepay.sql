-- AbacatePay billing experiment for the BR domain. Nullable so the existing Asaas/Stripe members keep
-- their current provider untouched; VITE_ABACATEPAY_ENABLED decides only new checkouts.
alter table public.profiles add column if not exists abacatepay_customer_id text;
alter table public.profiles add column if not exists abacatepay_subscription_id text;
alter table public.profiles add column if not exists abacatepay_checkout_id text;
alter table public.profiles add column if not exists abacatepay_canceled boolean not null default false;

create index if not exists profiles_abacatepay_customer_idx
  on public.profiles (abacatepay_customer_id)
  where abacatepay_customer_id is not null;

create index if not exists profiles_abacatepay_subscription_idx
  on public.profiles (abacatepay_subscription_id)
  where abacatepay_subscription_id is not null;

create index if not exists profiles_abacatepay_checkout_idx
  on public.profiles (abacatepay_checkout_id)
  where abacatepay_checkout_id is not null;
