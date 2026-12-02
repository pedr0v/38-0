-- Stores the Stripe customer id so we can open the billing portal (manage / cancel) for a member.
-- Set by the Stripe webhook. Run in the Supabase SQL editor.
alter table public.profiles add column if not exists stripe_customer_id text;
