-- A lifetime purchase ends the recurring rail the account pays on.
--
-- Until now the lifetime plans were not in the list of plans that replace the rails (0178), so an
-- account that bought the lifetime membership while a card subscription or a Pix Automático
-- mandate was running kept being charged every month for access it already owned for good.
--
-- The Pix claim (`claim_woovi_checkout_attempt`, 0184) asks this function whether to record the
-- account's running rails on the checkout attempt (`context.replaces`), and the payment code
-- (`_shared/membershipRails.ts`) pauses the card subscription and cancels the mandate it finds
-- there, after the grant. TypeScript mirrors the list in `BR_RAIL_REPLACING_PLAN_KEYS`.
--
-- The claim records every running rail. Which of them the lifetime Membro purchase leaves running
-- is decided at the payment, per rail: one that bills Patrono keeps charging and the account stays
-- a Patron (`brPlanKeepsRail`). The lifetime Patrono ends them all.
--
-- Replayable: it only redefines the function, with the grants it already had.
create or replace function public.membership_plan_replaces_rails(p_plan text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_plan in (
    'black-2026-member-annual-card', 'black-2026-member-annual-pix',
    'black-2026-patron-annual-card', 'black-2026-patron-annual-pix',
    'black-2026-patron-upgrade-card',
    'patron-card-annual', 'patron-pix-annual',
    'lifetime-member', 'lifetime-patron'
  ), false);
$$;

revoke all on function public.membership_plan_replaces_rails(text) from public, anon, authenticated;
grant execute on function public.membership_plan_replaces_rails(text) to service_role;
