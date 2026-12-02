-- Adds the subscription renewal date to profiles. The Stripe webhook fills it from the
-- subscription's current_period_end; the account modal shows "renews on <date>". Run in the
-- Supabase SQL editor.
alter table public.profiles add column if not exists renews_at timestamptz;
