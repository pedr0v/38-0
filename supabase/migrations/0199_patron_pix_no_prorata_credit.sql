-- The pro-rata credit ends for the one-off Patrono PIX.
--
-- Owner's decision (18/11/2026): the Membro -> Patrono upgrade is no longer sold. Whoever wants
-- Patrono subscribes to a Patrono plan and pays its price. Until now a member who bought
-- `patron-pix` (R$36, 30 days) was charged R$36 minus the member days still on the clock (12/30 a
-- day), and `membership_upgrade_quote()` showed that lower price. The screens now print R$36 for
-- everyone, so the server charges R$36.
--
-- One function owns the arithmetic (`membership_upgrade_credit`, 0115) and it is the only thing
-- redefined here: the credit is now computed for `patron-upgrade-pix` alone. Everything else keeps
-- its 0115 body. Its two readers follow without being touched:
--   * `claim_woovi_checkout_attempt` (0184) writes the amount, `credit_brl`, `credit_days` and
--     `upgrade_from` this function returns: a new `patron-pix` (or `patron-pix-lifetime-member`)
--     claim is the catalog amount with credit 0 / 0 / null, like every plain plan;
--   * `membership_upgrade_quote()` (0115) still answers old website tabs and app bundles, now with
--     `creditDays` 0 and `creditBrl` 0 for a member without a recurring rail (those screens print a
--     discount only when `creditBrl` > 0) and `chargedBrl` equal to `amountBrl`.
--
-- What stays exactly as it was ("the server keeps accepting whoever already has it"):
--   * `patron-upgrade-pix`: same catalog row, same credit (10/30 a day, floor R$5), same claim,
--     same quote for a member with a recurring rail, same processing. No screen sells it;
--   * `membership_upgrade_plans()` is NOT narrowed. It lists the plans whose charged amount lives on
--     the attempt row (mirror: `BR_UPGRADE_PLAN_KEYS` in `_shared/brPlans.ts`), which is what lets
--     a charge claimed at a pro-rata price before this migration settle at that price: the claim
--     retry returns the row as it was written (0184), woovi-status / woovi-reconcile /
--     `processWooviPayment` expect the attempt's amount, and `repair_woovi_discounted_checkouts()`
--     (0132) still reaches those rows. Narrowing the list would also make the claim start checking
--     the caller's amount for `patron-pix` (`billing-plan-amount-mismatch`);
--   * the Black Friday plans: none of them ever took this credit.
--
-- Replayable: it only redefines the function, with the grants it already had.
create or replace function public.membership_upgrade_credit(p profiles, p_plan text)
returns table (credit_days integer, credit_brl numeric, charged_brl numeric)
language plpgsql
stable
set search_path = public
as $$
declare
  v_amount numeric;
  v_basis numeric;
  v_floor numeric;
  v_days integer;
  v_credit numeric;
begin
  select catalog.amount into v_amount
  from public.membership_plan_catalog() catalog
  where catalog.plan = p_plan;
  if not found then
    return;
  end if;

  -- Only the upgrade charge of a member who pays every month still takes a credit (0199). Every
  -- other plan, the one-off Patrono PIX included, is charged its catalog amount.
  if p_plan is distinct from 'patron-upgrade-pix' then
    return query select 0, 0::numeric, v_amount;
    return;
  end if;

  -- A recurring member paid R$10 for the running month.
  v_basis := 10;
  v_floor := 5;

  if p.paid_until is null
     or p.paid_until = public.membership_lifetime_until()
     or p.paid_until <= now()
     or public.is_member(p) is not true then
    v_days := 0;
  else
    v_days := least(ceil(extract(epoch from (p.paid_until - now())) / 86400)::integer, 33);
  end if;

  -- Round the credit DOWN to cents. Divide by 30 LAST: a pre-divided daily rate truncates in
  -- numeric (10/30 = 0.333...) and would quietly credit R$4.99 instead of R$5.00 for 15 days.
  v_credit := floor(v_days * v_basis * 100 / 30) / 100;
  return query select v_days, v_credit, greatest(v_amount - v_credit, v_floor);
end;
$$;

revoke execute on function public.membership_upgrade_credit(profiles, text) from public, anon, authenticated;
grant execute on function public.membership_upgrade_credit(profiles, text) to service_role;
