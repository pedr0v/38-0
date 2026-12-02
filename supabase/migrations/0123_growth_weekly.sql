-- Weekly growth loop panel. docs/painel-do-loop.md explains each column.
--
-- growth_weekly_report(p_weeks) returns one row for each of the last p_weeks complete weeks, most
-- recent first. A week starts on Monday 00:00 America/Sao_Paulo (ISO week) and ends seven days
-- later (exclusive). The current week is not complete, so the report does not show it.
--
-- One definition for each rule:
--   - The weeks CTE is the only place that defines the week windows. Each metric joins to it.
--   - public.is_member() (0102) decides whether a profile is a member now.
--   - The payment_records and payments CTEs mirror isPaymentRecord and adminPaymentIdentity in
--     supabase/functions/_shared/adminPayments.ts. tests/growth-weekly.test.ts guards the mirror.
--
-- The discord-growth-weekly Edge Function posts the report to Discord. The cron job at the end of
-- this file calls it every Monday at 12:00 UTC (09:00 America/Sao_Paulo).

begin;

create or replace function public.growth_weekly_report(p_weeks integer default 8)
returns table (
  week_start date,
  new_accounts bigint,
  new_members bigint,
  approved_payments bigint,
  approved_brl numeric,
  approved_by_plan jsonb,
  cta_users bigint,
  cta_by_source jsonb,
  multiplayer_humans bigint,
  multiplayer_rooms bigint,
  daily_submitters bigint,
  friendships_accepted bigint,
  gifts bigint,
  emails_sent bigint,
  emails_visited bigint,
  emails_converted bigint,
  pix_expired_no_renewal bigint,
  presence_7d bigint,
  share_links_created bigint,
  share_link_opens bigint,
  referral_accounts bigint,
  referral_members bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;

  return query
  with weeks as materialized (
    -- week_index 1 is the last complete week. starts_at and ends_at are the Sao Paulo midnights.
    select
      series.week_index,
      series.starts_on,
      series.starts_on::timestamp at time zone 'America/Sao_Paulo' as starts_at,
      (series.starts_on + 7)::timestamp at time zone 'America/Sao_Paulo' as ends_at
    from (
      select
        offsets.week_index,
        -- PostgreSQL date_trunc('week', ...) starts on Monday, matching ISO weeks.
        date_trunc('week', now() at time zone 'America/Sao_Paulo')::date - 7 * offsets.week_index as starts_on
      from generate_series(1, greatest(1, least(coalesce(p_weeks, 8), 52))) as offsets(week_index)
    ) series
  ),
  account_totals as (
    select weeks.week_index, count(*) as total
    from weeks
    join public.profiles profile
      on profile.created_at >= weeks.starts_at and profile.created_at < weeks.ends_at
    group by weeks.week_index
  ),
  -- member_since is set once, at the first paid transition (0087).
  member_totals as (
    select weeks.week_index, count(*) as total
    from weeks
    join public.profiles profile
      on profile.member_since >= weeks.starts_at and profile.member_since < weeks.ends_at
    group by weeks.week_index
  ),
  -- Providers write several audit rows for one payment: checkout, provider event and payment rows.
  -- These CTEs keep one row for each payment. The admin dashboard also finds missing user ids
  -- through provider ids and prefers the grant date, so its totals can be a little different.
  payment_records as materialized (
    select attempt.provider, attempt.user_id, attempt.attempt_key,
      nullif(btrim(attempt.payment_id), '') as payment_id,
      nullif(btrim(attempt.checkout_id), '') as checkout_id,
      attempt.plan, attempt.amount, attempt.currency, attempt.created_at
    from public.billing_attempts attempt
    where lower(attempt.status) = 'approved'
      and attempt.user_id is not null
      and attempt.attempt_key !~ '^(subscription|customer|refund|dispute):'
      and coalesce(attempt.event_type, '') !~ '^(customer\.subscription\.|refund\.|charge\.dispute\.)'
      and not (attempt.provider = 'woovi' and attempt.attempt_key ~ '^(attempt|event):')
  ),
  paid_checkouts as materialized (
    select distinct evidence.provider, evidence.user_id, evidence.checkout_id
    from payment_records evidence
    where evidence.payment_id is not null and evidence.checkout_id is not null
  ),
  payments as materialized (
    select distinct on (
      evidence.user_id, evidence.provider, coalesce('payment:' || evidence.payment_id, evidence.attempt_key)
    )
      evidence.plan, evidence.amount, evidence.currency, evidence.created_at
    from payment_records evidence
    -- A checkout row without a payment id is an alias when a payment row has the same checkout.
    where not exists (
      select 1
      from paid_checkouts paid_checkout
      where evidence.payment_id is null
        and paid_checkout.provider = evidence.provider
        and paid_checkout.user_id = evidence.user_id
        and paid_checkout.checkout_id = evidence.checkout_id
    )
    order by
      evidence.user_id,
      evidence.provider,
      coalesce('payment:' || evidence.payment_id, evidence.attempt_key),
      evidence.created_at
  ),
  week_payments as materialized (
    select weeks.week_index, payment.plan, payment.amount, payment.currency
    from weeks
    join payments payment
      on payment.created_at >= weeks.starts_at and payment.created_at < weeks.ends_at
  ),
  payment_totals as (
    select week_payments.week_index,
      count(*) as total,
      coalesce(sum(week_payments.amount) filter (where upper(week_payments.currency) = 'BRL'), 0) as brl
    from week_payments
    group by week_payments.week_index
  ),
  plan_totals as (
    select plan_counts.week_index, jsonb_object_agg(plan_counts.plan_key, plan_counts.total) as by_plan
    from (
      select week_payments.week_index,
        coalesce(nullif(btrim(week_payments.plan), ''), 'unknown') as plan_key,
        count(*) as total
      from week_payments
      group by 1, 2
    ) plan_counts
    group by plan_counts.week_index
  ),
  week_cta as materialized (
    select weeks.week_index, cta.user_id, cta.source
    from weeks
    join public.membership_cta_events cta
      on cta.created_at >= weeks.starts_at and cta.created_at < weeks.ends_at
  ),
  cta_totals as (
    select week_cta.week_index, count(distinct week_cta.user_id) as total
    from week_cta
    group by week_cta.week_index
  ),
  -- The 8 sources with the most distinct users. A tie goes to the source name, in order.
  cta_sources as (
    select ranked.week_index, jsonb_object_agg(ranked.source, ranked.users) as by_source
    from (
      select source_users.week_index, source_users.source, source_users.users,
        row_number() over (
          partition by source_users.week_index
          order by source_users.users desc, source_users.source
        ) as source_rank
      from (
        select week_cta.week_index, week_cta.source, count(distinct week_cta.user_id) as users
        from week_cta
        group by week_cta.week_index, week_cta.source
      ) source_users
    ) ranked
    where ranked.source_rank <= 8
    group by ranked.week_index
  ),
  -- A room counts when at least two people played it. Solo rooms with CPU seats do not count.
  multiplayer_totals as (
    select weeks.week_index,
      count(distinct result.user_id) as humans,
      count(distinct result.room_id) filter (where result.human_count >= 2) as rooms
    from weeks
    join public.multiplayer_results result
      on result.created_at >= weeks.starts_at and result.created_at < weeks.ends_at
    group by weeks.week_index
  ),
  -- challenge_date is already a Sao Paulo date.
  daily_totals as (
    select weeks.week_index, count(distinct score.user_id) as total
    from weeks
    join public.daily_challenge_scores score
      on score.challenge_date >= weeks.starts_on and score.challenge_date < weeks.starts_on + 7
    group by weeks.week_index
  ),
  -- The table keeps no fixed accept time, so the request week (created_at) dates a friendship.
  friendship_totals as (
    select weeks.week_index, count(*) as total
    from weeks
    join public.friendships friendship
      on friendship.created_at >= weeks.starts_at and friendship.created_at < weeks.ends_at
    where friendship.status = 'accepted'
    group by weeks.week_index
  ),
  gift_totals as (
    select weeks.week_index, count(*) as total
    from weeks
    join public.membership_gifts gift
      on gift.created_at >= weeks.starts_at and gift.created_at < weeks.ends_at
    group by weeks.week_index
  ),
  -- Same cohort rule as email_funnel_report (0110): visits and conversions stay with the send week.
  email_totals as (
    select weeks.week_index,
      count(*) filter (where send.status = 'sent') as sent,
      count(*) filter (where send.status = 'sent' and send.visited_at is not null) as visited,
      count(*) filter (where send.status = 'sent' and send.converted_at is not null) as converted
    from weeks
    join public.email_sends send
      on send.sent_at >= weeks.starts_at and send.sent_at < weeks.ends_at
    group by weeks.week_index
  ),
  -- profiles.paid stays true after a one-off PIX period ends, so public.is_member() decides.
  -- A renewal moves paid_until forward, out of the week. An old week can lose a count when a
  -- lapsed member comes back.
  expired_totals as (
    select weeks.week_index, count(*) as total
    from weeks
    join public.profiles profile
      on profile.paid_until >= weeks.starts_at and profile.paid_until < weeks.ends_at
    where not public.is_member(profile)
    group by weeks.week_index
  ),
  -- last_seen_at keeps only the latest visit, so presence exists only as a snapshot of now.
  presence as (
    select count(*) as users_7d
    from public.user_presence seen
    where seen.last_seen_at >= now() - interval '7 days'
  )
  select
    weeks.starts_on,
    coalesce(account_totals.total, 0),
    coalesce(member_totals.total, 0),
    coalesce(payment_totals.total, 0),
    coalesce(payment_totals.brl, 0),
    coalesce(plan_totals.by_plan, '{}'::jsonb),
    coalesce(cta_totals.total, 0),
    coalesce(cta_sources.by_source, '{}'::jsonb),
    coalesce(multiplayer_totals.humans, 0),
    coalesce(multiplayer_totals.rooms, 0),
    coalesce(daily_totals.total, 0),
    coalesce(friendship_totals.total, 0),
    coalesce(gift_totals.total, 0),
    coalesce(email_totals.sent, 0),
    coalesce(email_totals.visited, 0),
    coalesce(email_totals.converted, 0),
    coalesce(expired_totals.total, 0),
    case when weeks.week_index = 1 then presence.users_7d end,
    -- TODO L1/L5: share_links (L1) and referrals (L5) do not exist yet. These columns stay 0.
    0::bigint,
    0::bigint,
    0::bigint,
    0::bigint
  from weeks
  cross join presence
  left join account_totals on account_totals.week_index = weeks.week_index
  left join member_totals on member_totals.week_index = weeks.week_index
  left join payment_totals on payment_totals.week_index = weeks.week_index
  left join plan_totals on plan_totals.week_index = weeks.week_index
  left join cta_totals on cta_totals.week_index = weeks.week_index
  left join cta_sources on cta_sources.week_index = weeks.week_index
  left join multiplayer_totals on multiplayer_totals.week_index = weeks.week_index
  left join daily_totals on daily_totals.week_index = weeks.week_index
  left join friendship_totals on friendship_totals.week_index = weeks.week_index
  left join gift_totals on gift_totals.week_index = weeks.week_index
  left join email_totals on email_totals.week_index = weeks.week_index
  left join expired_totals on expired_totals.week_index = weeks.week_index
  order by weeks.week_index;
end;
$$;

revoke all on function public.growth_weekly_report(integer) from public, anon, authenticated;
grant execute on function public.growth_weekly_report(integer) to service_role;

-- The weekly job copies the command of the email-automation-hourly job and changes only the
-- function name at the end of the URL. The copy keeps the project URL, the gateway bearer and the
-- x-cron-secret header in the database, so no secret goes into git. The result is null when the
-- source command does not have the expected shape.
create or replace function public.discord_growth_weekly_cron_command(p_source_command text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_source_command like '%net.http_post%'
      and p_source_command ilike '%x-cron-secret%'
      and p_source_command like '%/email-automation''%'
    then replace(p_source_command, '/email-automation''', '/discord-growth-weekly''')
  end;
$$;

revoke all on function public.discord_growth_weekly_cron_command(text) from public, anon, authenticated;

-- Every Monday at 12:00 UTC (09:00 America/Sao_Paulo). pg_net can deliver a request more than
-- once, so the function looks for the growth-weekly:<week_start> marker before it posts.
-- Without the source job, this block schedules nothing and raises a notice.
-- A re-run replaces the job instead of duplicating it.
do $$
declare
  v_command text;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed. discord-growth-weekly is not scheduled.';
    return;
  end if;

  select public.discord_growth_weekly_cron_command(job.command)
  into v_command
  from cron.job job
  where job.jobname = 'email-automation-hourly'
  order by job.jobid desc
  limit 1;

  if v_command is null then
    raise notice 'The email-automation-hourly job is missing or has an unexpected command. discord-growth-weekly is not scheduled.';
    return;
  end if;

  if exists (select 1 from cron.job where jobname = 'discord-growth-weekly') then
    perform cron.unschedule('discord-growth-weekly');
  end if;
  perform cron.schedule('discord-growth-weekly', '0 12 * * 1', v_command);
end;
$$;

commit;
