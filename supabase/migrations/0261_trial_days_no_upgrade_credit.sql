-- Free trial days are not paid days: they give no credit on the upgrade to Patrono.
--
-- The 7-day trial (0259, docs/member-trial.md) makes the account a member with no payment:
-- `profiles.paid_until` is the first charge plus 3 days while the trial runs, and the first charge
-- date once the player cancels it. `membership_upgrade_credit` (0115) read every day left on that
-- clock as a member day already paid for and took its price off the Patrono charge: an account in
-- its trial was quoted and charged R$32 instead of R$36 for `patron-pix`, and one that cancelled the
-- trial R$33.20, having paid nothing.
--
-- The rule: the stretch of the member clock that the trial gave ends at
-- `membership_trials.access_until` (`membership_trial_free_until`). The credit counts the clock from
-- there on, or from now when that moment is behind:
--   * trial running or cancelled, nothing else on the clock: the clock ends where the free stretch
--     ends, so the credit is 0 and the charge is the catalog amount;
--   * trial converted: the first charge added its period after the free stretch, and only that
--     period counts;
--   * time that another payment added past the free stretch (a one-off PIX after a cancelled trial)
--     counts as it always did;
--   * an account without a trial row: nothing changes.
-- A cancel does not move a clock that had already grown past the trial (`cancel_membership_trial`),
-- while it moves `access_until` back to the first charge date: in that one case the 3 days of grace
-- stay on the clock and count, until the first charge date plus 3 days.
--
-- One function owns the arithmetic and its two readers follow without being touched:
-- `claim_woovi_checkout_attempt` (0184) writes the amount, `credit_brl`, `credit_days` and
-- `upgrade_from` it returns, and `membership_upgrade_quote()` (0115) answers the screens.
--
-- The end of the pro-rata credit of the one-off Patrono PIX (0199), which credits
-- `patron-upgrade-pix` alone, changed the same function before this file. This migration keeps
-- whichever plan rule it finds (0115 or 0199) and only changes the days counted, so it applies after
-- 0199 without undoing it. A later migration that rebuilds the function must start from the body
-- below (0199's own body has no trial rule). Check after a rollout, before the trial window opens
-- (docs/member-trial.md):
--   select position('membership_trial_free_until' in
--     pg_get_functiondef('public.membership_upgrade_credit(public.profiles, text)'::regprocedure)) > 0;
--
-- Replayable: functions only, with the grants they already had.

-- The end of the free stretch of an account's member clock, or null without a trial.
create or replace function public.membership_trial_free_until(p_user_id uuid)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select trial.access_until from public.membership_trials trial where trial.user_id = p_user_id;
$$;

revoke execute on function public.membership_trial_free_until(uuid) from public, anon, authenticated;
grant execute on function public.membership_trial_free_until(uuid) to service_role;

do $migration$
declare
  v_current text := pg_get_functiondef('public.membership_upgrade_credit(public.profiles, text)'::regprocedure);
begin
  if position($marker$p_plan is distinct from 'patron-upgrade-pix'$marker$ in v_current) > 0 then
    -- The body of 0199 (only `patron-upgrade-pix` is credited) with the days counted past the trial.
    execute $body$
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
  v_from timestamptz;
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

  -- Days of a free trial were never paid for: the clock counts from the end of the trial's own
  -- stretch (docs/member-trial.md), or from now when that is behind.
  v_from := greatest(now(), coalesce(public.membership_trial_free_until(p.id), now()));
  if p.paid_until is null
     or p.paid_until = public.membership_lifetime_until()
     or p.paid_until <= v_from
     or public.is_member(p) is not true then
    v_days := 0;
  else
    v_days := least(ceil(extract(epoch from (p.paid_until - v_from)) / 86400)::integer, 33);
  end if;

  -- Round the credit DOWN to cents. Divide by 30 LAST: a pre-divided daily rate truncates in
  -- numeric (10/30 = 0.333...) and would quietly credit R$4.99 instead of R$5.00 for 15 days.
  v_credit := floor(v_days * v_basis * 100 / 30) / 100;
  return query select v_days, v_credit, greatest(v_amount - v_credit, v_floor);
end;
$$;
$body$;
  elsif position($marker$not (p_plan = any (public.membership_upgrade_plans()))$marker$ in v_current) > 0 then
    -- The body of 0115 with the days counted past the trial.
    execute $body$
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
  v_from timestamptz;
begin
  select catalog.amount into v_amount
  from public.membership_plan_catalog() catalog
  where catalog.plan = p_plan;
  if not found then
    return;
  end if;

  -- No credit outside the upgrade plans, and never for a lifetime purchase.
  if not (p_plan = any (public.membership_upgrade_plans())) then
    return query select 0, 0::numeric, v_amount;
    return;
  end if;

  -- A recurring member paid R$10 for the running month; a one-off member paid R$12 for 30 days.
  if p_plan = 'patron-upgrade-pix' then
    v_basis := 10;
    v_floor := 5;
  else
    v_basis := 12;
    v_floor := 12;
  end if;

  -- Days of a free trial were never paid for: the clock counts from the end of the trial's own
  -- stretch (docs/member-trial.md), or from now when that is behind.
  v_from := greatest(now(), coalesce(public.membership_trial_free_until(p.id), now()));
  if p.paid_until is null
     or p.paid_until = public.membership_lifetime_until()
     or p.paid_until <= v_from
     or public.is_member(p) is not true then
    v_days := 0;
  else
    v_days := least(ceil(extract(epoch from (p.paid_until - v_from)) / 86400)::integer, 33);
  end if;

  -- Round the credit DOWN to cents. Divide by 30 LAST: a pre-divided daily rate truncates in
  -- numeric (10/30 = 0.333...) and would quietly credit R$4.99 instead of R$5.00 for 15 days.
  v_credit := floor(v_days * v_basis * 100 / 30) / 100;
  return query select v_days, v_credit, greatest(v_amount - v_credit, v_floor);
end;
$$;
$body$;
  else
    -- A third body would be silently replaced by one of the two above: stop instead.
    raise exception 'membership_upgrade_credit has a plan rule this migration does not know: rebuild this migration on it';
  end if;
end;
$migration$;

revoke execute on function public.membership_upgrade_credit(profiles, text) from public, anon, authenticated;
grant execute on function public.membership_upgrade_credit(profiles, text) to service_role;
