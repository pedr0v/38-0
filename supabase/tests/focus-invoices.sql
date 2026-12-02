begin;

-- These records exist only in the rollback transaction.
insert into public.billing_attempts
  (provider, attempt_key, payment_id, checkout_id, status, amount, currency, created_at, invoice_id, provider_status)
values
  ('woovi', 'payment:focus-fixture-paid', 'focus-fixture-paid', 'focus-fixture-checkout', 'approved', 10, 'BRL', '2026-09-30', null, 'COMPLETED'),
  ('woovi', 'attempt:focus-fixture-checkout', 'focus-fixture-paid', 'focus-fixture-checkout', 'approved', 10, 'BRL', '2026-09-30', null, 'COMPLETED'),
  ('woovi', 'payment:focus-fixture-refund', 'focus-fixture-refund', 'focus-fixture-refund-checkout', 'approved', 10, 'BRL', '2026-09-30', null, 'COMPLETED'),
  ('woovi', 'event:focus-fixture-refund', null, 'focus-fixture-refund-checkout', 'error', 10, 'BRL', '2026-09-30', null, 'REFUNDED'),
  ('woovi', 'payment:focus-fixture-external', 'focus-fixture-external', 'focus-fixture-external-checkout', 'approved', 10, 'BRL', '2026-09-30', 'previous-invoice', 'COMPLETED'),
  ('woovi', 'payment:focus-fixture-pending', 'focus-fixture-pending', 'focus-fixture-pending-checkout', 'started', 10, 'BRL', '2026-09-30', null, 'ACTIVE');

do $$
declare v_count integer;
begin
  if has_table_privilege('authenticated', 'public.focus_invoices', 'SELECT')
    or has_function_privilege('anon', 'public.enqueue_focus_invoices()', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.claim_focus_invoices(uuid,integer)', 'EXECUTE') then
    raise exception 'Public roles can access fiscal data';
  end if;
  if public.enqueue_focus_invoices() <> 0 then raise exception 'Disabled queue accepted payments'; end if;
  update public.focus_invoice_config set eligible_since = '2026-09-01', reviewed_at = now(),
    external_history_reviewed = true, enabled = true;
  perform public.enqueue_focus_invoices();
  select count(*) into v_count from public.focus_invoices where payment_id like 'focus-fixture-%';
  if v_count <> 1 then raise exception 'Queue must contain one eligible payment, got %', v_count; end if;
  perform public.enqueue_focus_invoices();
  select count(*) into v_count from public.focus_invoices where payment_id = 'focus-fixture-paid';
  if v_count <> 1 then raise exception 'Queue duplicated a payment'; end if;
  update public.focus_invoices set next_attempt_at = now() + interval '1 day' where payment_id not like 'focus-fixture-%';
  select count(*) into v_count from public.claim_focus_invoices('00000000-0000-0000-0000-000000000001', 5);
  if v_count <> 1 then raise exception 'First worker did not claim the invoice'; end if;
  select count(*) into v_count from public.claim_focus_invoices('00000000-0000-0000-0000-000000000002', 5);
  if v_count <> 0 then raise exception 'Second worker claimed an active lease'; end if;
  update public.focus_invoices set lease_until = now() - interval '1 second' where payment_id = 'focus-fixture-paid';
  select count(*) into v_count from public.claim_focus_invoices('00000000-0000-0000-0000-000000000002', 5);
  if v_count <> 1 then raise exception 'Expired lease could not be recovered'; end if;
  update public.focus_invoices set status = 'authorized', lease_until = null where payment_id = 'focus-fixture-paid';
  select count(*) into v_count from public.claim_focus_invoices('00000000-0000-0000-0000-000000000003', 5);
  if v_count <> 0 then raise exception 'Worker claimed an authorized invoice'; end if;
  update public.focus_invoice_config set environment = 'production';
  perform public.enqueue_focus_invoices();
  select count(*) into v_count from public.focus_invoices where payment_id = 'focus-fixture-paid';
  if v_count <> 2 then raise exception 'Homologation blocked a production invoice'; end if;
end;
$$;

rollback;
