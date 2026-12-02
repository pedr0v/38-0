-- Asaas billing for the BR domain. Stripe processed BR charges as international, which Brazilian
-- banks decline heavily (generic_decline / "highest risk"); Asaas is a domestic PSP with PIX.
-- Membership becomes time-boxed via paid_until: a card subscription renews it monthly, a one-time
-- PIX grants ~30 days. asaas_customer_id / asaas_subscription_id let us cancel.
-- Run in the Supabase SQL editor.
alter table public.profiles add column if not exists asaas_customer_id text;
alter table public.profiles add column if not exists asaas_subscription_id text;
alter table public.profiles add column if not exists paid_until timestamptz;
