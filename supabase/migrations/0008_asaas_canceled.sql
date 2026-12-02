-- Asaas cancel/reactivate without re-checkout: instead of DELETING the subscription on cancel (which
-- would force the member to re-enter their card to come back), we PAUSE it (PUT status INACTIVE) and
-- resume it (PUT status ACTIVE) — the saved card stays, no new payment. asaas_canceled tracks whether
-- the (still-existing) subscription is paused, so the UI shows "Cancelar" vs "Reativar".
-- Run in the Supabase SQL editor.
alter table public.profiles add column if not exists asaas_canceled boolean not null default false;
