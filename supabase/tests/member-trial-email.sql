\set ON_ERROR_STOP on
-- The free trial warning by email (`trial-ending-v1`, 0260). It is a billing notice, so the rules of
-- the account notices hold (0192): no control group, a school address gets it, and the claim does not
-- stop at a member (an account in its trial is a member). Its send key carries the first charge, so
-- each trial gets one email. Runs as postgres inside one rolled-back transaction.
begin;

select set_config('request.jwt.claims', '{"role":"service_role"}', true);

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'Member trial email check failed: %', p_name;
  end if;
end;
$$;

-- The 1-in-10 rule of the control group by itself (as in smoke.sql), so the test can pick the send
-- keys a control group would have swallowed.
create function pg_temp.holdout_bucket(p_user_id uuid, p_campaign text) returns boolean
language sql immutable as $$
  select ('x' || substr(md5(p_user_id::text || ':' || p_campaign), 1, 8))::bit(32)::bigint % 10 = 0;
$$;

do $$
declare
  v_trial uuid := '00000000-0000-4000-8000-000000217001';
  v_school uuid := '00000000-0000-4000-8000-000000217002';
  v_unconfirmed uuid := '00000000-0000-4000-8000-000000217003';
  v_free uuid := '00000000-0000-4000-8000-000000217004';
  v_everyone uuid[];
  v_key text;
  v_school_key text;
  v_sales_key text;
  v_claimed uuid;
  n integer;
  v_held integer;
begin
  v_everyone := array[v_trial, v_school, v_unconfirmed, v_free];

  -- 1. The account notice rule names the trial warning, whatever its send key.
  perform pg_temp.assert_true(
    public.email_campaign_is_account_notice('trial-ending-v1')
      and public.email_campaign_is_account_notice('trial-ending-v1:0f3a')
      and public.email_campaign_is_account_notice('pix-renewal-v1:abc')
      and not public.email_campaign_is_account_notice('trial-ending-v2:0f3a')
      and not public.email_campaign_is_account_notice('trial-ending-v1x:0f3a')
      and not public.email_campaign_is_account_notice('welcome-d0-v1')
      and not public.email_campaign_is_account_notice('member-expired-v1:abc')
      and not public.email_campaign_is_account_notice(null),
    'the trial warning and the Pix renewal reminder are the account notices, nothing else');

  -- 2. No control group, on the keys the bucket rule alone would hold out.
  select 'trial-ending-v1:' || i into v_key from generate_series(1, 500) i
    where pg_temp.holdout_bucket(v_trial, 'trial-ending-v1:' || i) order by i limit 1;
  select 'trial-ending-v1:' || i into v_school_key from generate_series(1, 500) i
    where pg_temp.holdout_bucket(v_school, 'trial-ending-v1:' || i) order by i limit 1;
  select 'member-expired-v1:' || i into v_sales_key from generate_series(1, 500) i
    where pg_temp.holdout_bucket(v_trial, 'member-expired-v1:' || i) order by i limit 1;
  perform pg_temp.assert_true(
    v_key is not null and v_school_key is not null and v_sales_key is not null,
    'the fixtures found send keys in the 10% bucket');
  select count(*) filter (where pg_temp.holdout_bucket(u, 'trial-ending-v1:' || i)),
      count(*) filter (where public.email_automation_holdout(u, 'trial-ending-v1:' || i))
    into n, v_held
    from (select gen_random_uuid() as u, i from generate_series(1, 20000) i) keys;
  perform pg_temp.assert_true(
    n between 1700 and 2300 and v_held = 0,
    'no trial warning is held out, not even the 10% the bucket rule alone would take');
  perform pg_temp.assert_true(
    public.email_automation_holdout(v_trial, v_sales_key),
    'the same account still has a control group in a sales automation');

  -- 3. One day of cooldown after another email, as the Pix renewal reminder.
  perform pg_temp.assert_true(
    public.email_send_cooldown('trial-ending-v1:abc', 'welcome-d0-v1') = interval '1 day'
      and public.email_send_cooldown('pix-renewal-v1:abc', 'welcome-d0-v1') = interval '1 day'
      and public.email_send_cooldown('member-expired-v1:abc', 'trial-ending-v1:abc') = interval '7 days',
    'the trial warning waits 1 day after another email');

  -- Accounts: two in a trial (one on a school address), one unconfirmed in a trial, one free.
  insert into auth.users (id, email, created_at, email_confirmed_at) values
    (v_trial, 'trial-email@example.invalid', now() - interval '6 days', now() - interval '6 days'),
    (v_school, 'trial-email@escola.pr.gov.br', now() - interval '6 days', now() - interval '6 days'),
    (v_unconfirmed, 'trial-email-typo@example.invalid', now() - interval '6 days', null),
    (v_free, 'trial-email-free@example.invalid', now() - interval '6 days', now() - interval '6 days');
  insert into public.profiles (id, paid) select unnest(v_everyone), false
    on conflict (id) do update set paid = false, paid_until = null;
  update public.profiles set paid = true, paid_until = now() + interval '4 days', renews_at = now() + interval '1 day'
   where id in (v_trial, v_school, v_unconfirmed);
  insert into public.membership_trials (user_id, provider, plan, subscription_id, first_charge_at, access_until)
  select account, 'asaas', 'card', 'sub_trial_email_' || right(account::text, 1), now() + interval '1 day', now() + interval '4 days'
    from unnest(array[v_trial, v_school, v_unconfirmed]) account;
  perform pg_temp.assert_true(
    (select bool_and(public.is_member(p)) from public.profiles p where p.id in (v_trial, v_school)),
    'an account in its trial is a member');

  -- 4. The audience of 0259 holds the three trials (the address rules come after it).
  perform pg_temp.assert_true(
    (select array_agg(due.user_id order by due.user_id) = array[v_trial, v_school, v_unconfirmed]
       from public.membership_trial_reminders_due(now()) due where due.user_id = any (v_everyone)),
    'the reminder audience holds the running trials charged within 2 days');

  -- 5. The recipients: confirmed addresses, a school address included.
  perform pg_temp.assert_true(
    (select array_agg(r.user_id order by r.user_id) = array[v_trial, v_school]
       from public.email_automation_recipients(array[v_trial, v_school, v_unconfirmed], 'trial-ending-v1') r)
      and (select r.email = 'trial-email@example.invalid' and r.language = 'pt'
             from public.email_automation_recipients(array[v_trial], 'trial-ending-v1') r),
    'the trial warning goes to confirmed addresses, a school address included');
  begin
    perform count(*) from public.email_automation_recipients(v_everyone, 'trial-ending-v1:abc');
    perform pg_temp.assert_true(false, 'email recipients accepted a send key as a campaign');
  exception when sqlstate '22000' then
    perform pg_temp.assert_true(sqlerrm = 'invalid email campaign', 'email recipients refuse a send key');
  end;

  -- 6. The claim: a member in the bucket, a school address in the bucket, never held out.
  select id into v_claimed from public.claim_email_send(v_trial, v_key);
  perform pg_temp.assert_true(
    v_claimed is not null
      and (select count(*) = 1 and bool_and(id = v_claimed and status = 'pending' and campaign = v_key)
             from public.email_sends where user_id = v_trial),
    'the trial warning of a member in the 10% bucket is claimed, never held out');
  select id into v_claimed from public.claim_email_send(v_school, v_school_key);
  perform pg_temp.assert_true(
    v_claimed is not null and (select status = 'pending' from public.email_sends where id = v_claimed),
    'a school address gets the trial warning');
  perform pg_temp.assert_true(
    not exists (select 1 from public.claim_email_send(v_unconfirmed, v_key))
      and not exists (select 1 from public.email_sends where user_id = v_unconfirmed),
    'an unconfirmed address gets no trial warning');

  -- 7. One email per trial: once sent, the same key is never claimed again.
  perform public.complete_email_send(
    (select id from public.email_sends where user_id = v_trial and campaign = v_key), true, 'resend-trial', null);
  perform pg_temp.assert_true(
    (select status = 'sent' from public.email_sends where user_id = v_trial and campaign = v_key),
    'the trial warning is recorded as sent');
  perform pg_temp.assert_true(
    not exists (select 1 from public.claim_email_send(v_trial, v_key))
      and (select count(*) = 1 from public.email_sends where user_id = v_trial),
    'a sent trial warning is not claimed again');

  -- 8. A sales automation still stops at the same member.
  update public.email_sends set sent_at = now() - interval '30 days' where user_id = v_trial;
  select 'member-expired-v1:' || i into v_sales_key from generate_series(1, 500) i
    where not pg_temp.holdout_bucket(v_trial, 'member-expired-v1:' || i)
      and not pg_temp.holdout_bucket(v_free, 'member-expired-v1:' || i) order by i limit 1;
  perform pg_temp.assert_true(
    not exists (select 1 from public.claim_email_send(v_trial, v_sales_key))
      and (select count(*) = 1 from public.email_sends where user_id = v_trial),
    'a sales email is still refused to a member');
  select id into v_claimed from public.claim_email_send(v_free, v_sales_key);
  perform pg_temp.assert_true(v_claimed is not null, 'the same sales key is claimed for an account that is not a member');
end;
$$;

rollback;
\echo 'All member trial email assertions passed.'
