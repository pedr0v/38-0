-- StoreKit can replace an annual Membro subscription with a monthly Patrono one immediately.
-- The new period may expire sooner even though the transaction is newer. Keep the purchase date
-- so delayed notifications cannot restore the old product or erase the Patrono grant.
alter table public.profiles
  add column if not exists native_subscription_purchased_at timestamptz;

revoke update (native_subscription_purchased_at) on public.profiles from authenticated;
