-- The payment already cleared the reminder. A late checkout update must keep reminders for later purchases.
create or replace trigger queue_email_candidate_from_billing_attempt
  after insert or update of user_id, provider, attempt_key, status, created_at on public.billing_attempts
  for each row
  when (new.provider is distinct from 'asaas' or new.status is distinct from 'approved'
    or new.event_type is distinct from 'CHECKOUT_PAYMENT_ALIAS' or new.attempt_key not like 'checkout:%')
  execute function public.queue_email_candidate_from_billing_attempt();
