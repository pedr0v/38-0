-- A closed checkout remains approved after a refund. Only its payment can prove revenue.
create or replace view public.billing_payments
with (security_invoker = true)
as
with payment_records as not materialized (
  select attempt.provider, attempt.user_id, attempt.attempt_key,
    nullif(btrim(attempt.payment_id), '') as payment_id,
    nullif(btrim(attempt.checkout_id), '') as checkout_id,
    nullif(btrim(attempt.subscription_id), '') as subscription_id,
    attempt.plan, attempt.amount, attempt.currency, attempt.created_at
  from public.billing_attempts attempt
  where lower(attempt.status) = 'approved'
    and attempt.user_id is not null
    and attempt.event_type is distinct from 'CHECKOUT_PAYMENT_ALIAS'
    and attempt.attempt_key !~ '^(subscription|customer|refund|dispute):'
    and coalesce(attempt.event_type, '') !~ '^(customer\.subscription\.|refund\.|charge\.dispute\.)'
    and not (attempt.provider = 'woovi' and attempt.attempt_key ~ '^(attempt|event):')
)
select distinct on (
  evidence.user_id, evidence.provider, coalesce('payment:' || evidence.payment_id, evidence.attempt_key)
)
  evidence.provider,
  evidence.user_id,
  coalesce('payment:' || evidence.payment_id, evidence.attempt_key) as payment_key,
  evidence.payment_id,
  evidence.checkout_id,
  evidence.subscription_id,
  evidence.plan,
  evidence.amount,
  evidence.currency,
  evidence.created_at as paid_at,
  evidence.attempt_key as source_attempt_key
from payment_records evidence
-- A checkout row without a payment id is an alias when a row with a payment id has the same checkout.
where not exists (
  select 1
  from payment_records paid_checkout
  where evidence.payment_id is null
    and paid_checkout.payment_id is not null
    and paid_checkout.provider = evidence.provider
    and paid_checkout.user_id = evidence.user_id
    and paid_checkout.checkout_id = evidence.checkout_id
)
order by
  evidence.user_id,
  evidence.provider,
  coalesce('payment:' || evidence.payment_id, evidence.attempt_key),
  -- The payment's own row dates it, then the earliest row.
  (evidence.attempt_key ~ '^(payment|charge|installment):') desc,
  evidence.created_at;
