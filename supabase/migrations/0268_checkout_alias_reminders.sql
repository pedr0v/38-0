create or replace function public.queue_email_candidate_from_billing_attempt()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare v_status text := lower(coalesce(new.status, ''));
begin
  if new.user_id is null or new.provider not in ('asaas', 'abacatepay', 'stripe', 'woovi') then return new; end if;
  if v_status = 'approved' then
    -- Only the first approval clears reminders. A later delivery can follow a new checkout.
    if new.provider = 'asaas' then
      if new.attempt_key like 'checkout:%' and new.event_type = 'CHECKOUT_PAYMENT_ALIAS' then return new; end if;
      if tg_op = 'UPDATE' and new.attempt_key like 'payment:%' and old.status = 'approved'
        and old.user_id = new.user_id and old.provider = new.provider and old.attempt_key = new.attempt_key
      then return new; end if;
    end if;
    delete from public.email_automation_candidate_state
    where user_id = new.user_id and campaign = 'checkout-abandoned-v1';
  elsif v_status = 'ignored' then
    delete from public.email_automation_candidate_state
    where user_id = new.user_id and campaign = 'checkout-abandoned-v1'
      and attempt_key = new.attempt_key;
  else
    perform public.upsert_email_automation_candidate(
      new.user_id,
      'checkout-abandoned-v1',
      new.provider,
      case when new.provider = 'stripe' then 'en' else 'pt' end,
      new.created_at,
      new.attempt_key,
      'billing_attempts',
      null
    );
  end if;
  return new;
end;
$$;

revoke execute on function public.queue_email_candidate_from_billing_attempt()
  from public, anon, authenticated;
