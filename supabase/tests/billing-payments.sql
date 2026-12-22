\set ON_ERROR_STOP on
-- One row for each payment (0191, t_8359e8e2). public.billing_payments turns the audit rows of every
-- rail into one row per payment: the Woovi claim and status rows of a paid Pix, the Asaas checkout row of
-- a card payment and its payment row, a Stripe checkout and its subscription row. growth_weekly_report()
-- counts it, and membership_subscription_status() lists the player's last payments from it.
-- Runs as postgres inside one rolled-back transaction.
begin;

do $$ begin perform set_config('request.jwt.claims', '{"role":"service_role"}', true); end $$;

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'db:verify assertion failed: %', p_name using errcode = 'P0001';
  end if;
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000b0001', 'payments-pix@example.invalid'),
  ('00000000-0000-4000-8000-0000000b0002', 'payments-card@example.invalid'),
  ('00000000-0000-4000-8000-0000000b0003', 'payments-other@example.invalid');

do $$
declare
  v_pix uuid := '00000000-0000-4000-8000-0000000b0001';
  v_card uuid := '00000000-0000-4000-8000-0000000b0002';
  v_other uuid := '00000000-0000-4000-8000-0000000b0003';
  -- The last complete week of the report, and the one before it.
  v_week date := date_trunc('week', now() at time zone 'America/Sao_Paulo')::date - 7;
  v_start timestamptz := (date_trunc('week', now() at time zone 'America/Sao_Paulo')::date - 7)::timestamp
    at time zone 'America/Sao_Paulo';
  v_before record;
  v_before_old record;
  v_after record;
  v_after_old record;
  v_rows integer;
  v_status jsonb;
  v_denied boolean;
begin
  select * into v_before from public.growth_weekly_report(2) report where report.week_start = v_week;
  select * into v_before_old from public.growth_weekly_report(2) report where report.week_start = v_week - 7;

  insert into public.billing_attempts (
    provider, attempt_key, user_id, payment_id, checkout_id, subscription_id, plan, status, event_type,
    amount, currency, created_at, updated_at
  ) values
    -- A Woovi Pix as production records it: claim, status read approved by the old paid checkout, payment.
    ('woovi', 'attempt:' || v_pix || ':a1', v_pix, 'charge_pay_1', v_pix || ':a1', null, 'pix', 'approved', null,
      12, 'BRL', v_start + interval '1 day', v_start + interval '1 day 2 minutes'),
    ('woovi', 'event:WOOVI:CHARGE_STATUS:' || v_pix || ':a1', v_pix, null, v_pix || ':a1', null, 'pix', 'approved',
      'WOOVI:CHARGE_STATUS', null, null, v_start + interval '1 day 1 second', v_start + interval '1 day 2 minutes'),
    ('woovi', 'payment:charge_pay_1', v_pix, 'charge_pay_1', v_pix || ':a1', null, 'pix', 'approved',
      'OPENPIX:CHARGE_COMPLETED', 12, 'BRL', v_start + interval '1 day 1 minute', v_start + interval '1 day 2 minutes'),
    -- A second Pix of the same player, in the week before: a real second payment.
    ('woovi', 'attempt:' || v_pix || ':a0', v_pix, 'charge_pay_0', v_pix || ':a0', null, 'pix', 'approved', null,
      12, 'BRL', v_start - interval '6 days', v_start - interval '6 days'),
    ('woovi', 'payment:charge_pay_0', v_pix, 'charge_pay_0', v_pix || ':a0', null, 'pix', 'approved',
      'OPENPIX:CHARGE_COMPLETED', 12, 'BRL', v_start - interval '6 days', v_start - interval '6 days'),
    -- A claim that reads approved with no payment row: only the payment row proves a Woovi payment.
    ('woovi', 'attempt:' || v_pix || ':a3', v_pix, 'charge_unproven', v_pix || ':a3', null, 'pix', 'approved', null,
      12, 'BRL', v_start + interval '2 days', v_start + interval '2 days'),
    ('woovi', 'event:WOOVI:CHARGE_STATUS:' || v_pix || ':a3', v_pix, null, v_pix || ':a3', null, 'pix', 'approved',
      'WOOVI:CHARGE_STATUS', null, null, v_start + interval '2 days', v_start + interval '2 days'),
    -- A QR the player never paid.
    ('woovi', 'attempt:' || v_pix || ':a2', v_pix, 'charge_open', v_pix || ':a2', null, 'pix', 'started', null,
      12, 'BRL', v_start + interval '2 days', v_start + interval '2 days'),
    -- An Asaas card bought before 15/09: the webhook rewrote checkout:<session> with the id of the renewal
    -- and kept the purchase date. The purchase and the renewal each have their payment row.
    ('asaas', 'checkout:sess_card', v_card, 'pay_renewal', 'sess_card', 'sub_card', 'card', 'approved',
      'PAYMENT_CONFIRMED', 10, 'BRL', v_start - interval '5 days 2 hours', v_start + interval '2 days'),
    ('asaas', 'payment:pay_first', v_card, 'pay_first', 'sess_card', 'sub_card', 'card', 'approved',
      'PAYMENT_CONFIRMED', 10, 'BRL', v_start - interval '5 days', v_start - interval '5 days'),
    ('asaas', 'payment:pay_renewal', v_card, 'pay_renewal', 'sess_card', 'sub_card', 'card', 'approved',
      'PAYMENT_CONFIRMED', 10, 'BRL', v_start + interval '2 days', v_start + interval '2 days'),
    -- A checkout row with no payment id beside the payment row of the same checkout: one payment.
    ('asaas', 'checkout:sess_pix', v_card, null, 'sess_pix', null, 'pix', 'approved', 'CHECKOUT_PAID',
      12, 'BRL', v_start + interval '3 days', v_start + interval '3 days'),
    ('asaas', 'payment:pay_pix', v_card, 'pay_pix', 'sess_pix', null, 'pix', 'approved', 'PAYMENT_RECEIVED',
      12, 'BRL', v_start + interval '3 days', v_start + interval '3 days'),
    -- Not payments: a refund, a subscription row and a Stripe subscription event.
    ('asaas', 'refund:pay_pix', v_card, 'pay_pix', 'sess_pix', null, 'pix', 'approved', 'PAYMENT_REFUNDED',
      12, 'BRL', v_start + interval '4 days', v_start + interval '4 days'),
    ('stripe', 'subscription:sub_x', v_other, null, null, 'sub_x', 'card', 'approved',
      'customer.subscription.updated', null, 'USD', v_start + interval '2 days', v_start + interval '2 days'),
    -- A Stripe checkout with no payment id is its own payment.
    ('stripe', 'checkout:cs_x', v_other, null, 'cs_x', null, 'card', 'approved', 'checkout.session.completed',
      5, 'USD', v_start + interval '2 days', v_start + interval '2 days');

  -- 1. The view: one row per payment, dated by the payment's own row.
  select count(*) into v_rows from public.billing_payments where user_id = v_pix;
  perform pg_temp.assert_true(v_rows = 2,
    'a paid Woovi Pix is one payment: its claim and its status read are not payments');
  perform pg_temp.assert_true(
    (select paid_at = v_start + interval '1 day 1 minute' and amount = 12 and source_attempt_key = 'payment:charge_pay_1'
       and payment_key = 'payment:charge_pay_1'
     from public.billing_payments where user_id = v_pix and payment_id = 'charge_pay_1'),
    'a Woovi payment is dated and priced by its payment row');
  select count(*) into v_rows from public.billing_payments where user_id = v_card;
  perform pg_temp.assert_true(v_rows = 3,
    'an Asaas checkout row is an alias of its payment, never a payment of its own');
  perform pg_temp.assert_true(
    (select paid_at = v_start + interval '2 days' and source_attempt_key = 'payment:pay_renewal'
     from public.billing_payments where user_id = v_card and payment_id = 'pay_renewal'),
    'a renewal written over an old checkout row is dated by its own payment row, not the purchase');
  perform pg_temp.assert_true(
    (select paid_at = v_start - interval '5 days' from public.billing_payments
     where user_id = v_card and payment_id = 'pay_first'),
    'the first card payment keeps its own date');
  perform pg_temp.assert_true(
    (select count(*) = 1 and min(payment_key) = 'checkout:cs_x' from public.billing_payments where user_id = v_other),
    'a Stripe checkout is a payment and a subscription event is not');
  perform pg_temp.assert_true(
    not exists (select 1 from public.billing_payments
      where user_id in (v_pix, v_card, v_other) and source_attempt_key ~ '^(attempt|event|refund|subscription):'),
    'no claim, status, refund or subscription row stands for a payment');

  -- 2. The weekly report counts the same payments, each in the week it was paid.
  select * into v_after from public.growth_weekly_report(2) report where report.week_start = v_week;
  select * into v_after_old from public.growth_weekly_report(2) report where report.week_start = v_week - 7;
  perform pg_temp.assert_true(
    v_after.approved_payments - v_before.approved_payments = 4
      and v_after.approved_brl - v_before.approved_brl = 34
      and v_after_old.approved_payments - v_before_old.approved_payments = 2
      and v_after_old.approved_brl - v_before_old.approved_brl = 22,
    'the weekly report counts one row per payment, the renewal in its own week'
  );

  -- 3. The player's last payments on /assinatura: each payment once.
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_pix)::text, true);
  v_status := public.membership_subscription_status();
  perform pg_temp.assert_true(
    jsonb_array_length(v_status->'payments') = 2
      and (v_status->'payments'->0->>'createdAt')::timestamptz = v_start + interval '1 day 1 minute'
      and v_status->'payments'->0->>'status' = 'approved'
      and (v_status->'payments'->0->>'amount')::numeric = 12,
    'Minha assinatura lists a Woovi Pix once, newest first'
  );
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_card)::text, true);
  v_status := public.membership_subscription_status();
  perform pg_temp.assert_true(
    jsonb_array_length(v_status->'payments') = 3
      and v_status->'payments'->0->>'plan' = 'pix'
      and (v_status->'payments'->1->>'createdAt')::timestamptz = v_start + interval '2 days',
    'Minha assinatura lists an Asaas payment once, the renewal on its own date'
  );
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- A refund must not turn a closed checkout into a replacement payment.
  update public.billing_attempts set event_type = 'CHECKOUT_PAYMENT_ALIAS'
    where user_id = v_card and attempt_key = 'checkout:sess_pix';
  update public.billing_attempts set status = 'canceled', event_type = 'PAYMENT_REFUNDED'
    where user_id = v_card and attempt_key = 'payment:pay_pix';
  select * into v_after from public.growth_weekly_report(2) report where report.week_start = v_week;
  perform pg_temp.assert_true(
    v_after.approved_payments - v_before.approved_payments = 3
      and v_after.approved_brl - v_before.approved_brl = 22,
    'the weekly report removes exactly the refunded payment'
  );
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_card)::text, true);
  v_status := public.membership_subscription_status();
  perform pg_temp.assert_true(jsonb_array_length(v_status->'payments') = 2
    and v_status->'payments'->0->>'plan' = 'card', 'subscription history keeps both card payments after the Pix refund');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- 4. Only the service role reads the view: it holds every account's payments.
  perform pg_temp.assert_true(
    not has_table_privilege('anon', 'public.billing_payments', 'select')
      and not has_table_privilege('authenticated', 'public.billing_payments', 'select')
      and has_table_privilege('service_role', 'public.billing_payments', 'select')
      and not has_table_privilege('authenticated', 'public.billing_payments', 'insert,update,delete,truncate,references,trigger'),
    'billing_payments is readable by the service role only'
  );
  perform pg_temp.assert_true(
    (select coalesce(c.reloptions @> array['security_invoker=true'], false) from pg_class c
     where c.oid = 'public.billing_payments'::regclass),
    'billing_payments runs with the privileges of its caller'
  );
  v_denied := false;
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', v_pix)::text, true);
  begin
    set local role authenticated;
    perform count(*) from public.billing_payments;
  exception when insufficient_privilege then
    v_denied := true;
  end;
  reset role;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform pg_temp.assert_true(v_denied, 'a signed-in player cannot read the view');
end;
$$;

rollback;
\echo 'All billing payments assertions passed.'
