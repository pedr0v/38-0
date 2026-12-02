-- Native app subscriptions. Apple/Google remain store-managed, but the local entitlement stays
-- server-authoritative through profiles.paid + paid_until, same as the existing provider webhooks.
alter table public.profiles add column if not exists native_store_platform text
  check (native_store_platform is null or native_store_platform in ('apple', 'google'));
alter table public.profiles add column if not exists native_store_account_id text;
alter table public.profiles add column if not exists native_subscription_product_id text;
alter table public.profiles add column if not exists native_subscription_status text;
alter table public.profiles add column if not exists native_subscription_renews boolean;
alter table public.profiles add column if not exists native_subscription_expires_at timestamptz;
alter table public.profiles add column if not exists apple_original_transaction_id text;
alter table public.profiles add column if not exists apple_transaction_id text;
alter table public.profiles add column if not exists google_purchase_token text;
alter table public.profiles add column if not exists google_order_id text;

create unique index if not exists profiles_apple_original_transaction_key
  on public.profiles (apple_original_transaction_id)
  where apple_original_transaction_id is not null;

create unique index if not exists profiles_google_purchase_token_key
  on public.profiles (google_purchase_token)
  where google_purchase_token is not null;

create unique index if not exists profiles_native_store_account_key
  on public.profiles (native_store_account_id)
  where native_store_account_id is not null;
