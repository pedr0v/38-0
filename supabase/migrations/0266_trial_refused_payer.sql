-- An account whose card trial was refused because its payer (CPF/CNPJ or card) already had a trial
-- is no longer offered the trial (0259, docs/member-trial.md). The refusal leaves no row in
-- membership_trials, only the `trial:<subscription>` row TRIAL_REFUSED in billing_attempts, whose
-- `error` starts with the reason; without this rule membership_promo_status() kept answering
-- `eligible` and the pages kept promising "7 days free" to that account.
--
-- Copied from 0259; only the check of the refused payer is new. It reads billing_attempts by
-- user_id (billing_attempts_user_updated_idx).

create or replace function public.membership_trial_ineligibility(p public.profiles, p_user_id uuid)
returns text
language plpgsql
stable
set search_path = ''
as $$
begin
  if not public.membership_trial_window_open() then
    return 'billing-trial-closed';
  end if;
  if p_user_id is null or not exists (
    select 1 from public.membership_trial_arms arm
    where arm.user_id = p_user_id and arm.variant = 'trial'
  ) then
    return 'billing-trial-not-offered';
  end if;
  if exists (select 1 from public.membership_trials trial where trial.user_id = p_user_id) then
    return 'billing-trial-used';
  end if;
  if exists (
    select 1 from public.billing_attempts attempt
    where attempt.user_id = p_user_id
      and attempt.provider = 'asaas'
      and attempt.event_type = 'TRIAL_REFUSED'
      and split_part(coalesce(attempt.error, ''), ' | ', 1) = 'billing-trial-payer-used'
  ) then
    return 'billing-trial-payer-used';
  end if;
  if p.id is not null and public.membership_was_member(p) then
    return 'billing-trial-not-new';
  end if;
  if p.id is not null and public.membership_store_subscription_renews(p) then
    return 'billing-store-subscription-active';
  end if;
  return null;
end;
$$;

revoke execute on function public.membership_trial_ineligibility(public.profiles, uuid) from public, anon, authenticated;
grant execute on function public.membership_trial_ineligibility(public.profiles, uuid) to service_role;
