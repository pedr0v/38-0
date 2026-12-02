-- Asaas does NOT copy a checkout's externalReference onto the resulting payment, so the webhook can't
-- map the payment to a user by it (it arrives null). Instead we store the checkout id here when the
-- checkout is created (asaas-checkout); the payment carries it back as `checkoutSession`, so the
-- webhook maps user → payment through it. Run in the Supabase SQL editor.
alter table public.profiles add column if not exists asaas_checkout_id text;
