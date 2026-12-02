-- One row for each payment: the view public.billing_payments (t_8359e8e2).
--
-- A payment leaves several approved rows in billing_attempts. A Pix of the Woovi left three: its claim
-- (attempt:<correlationID>), its payment (payment:<charge>) and the status reads recorded while the QR
-- was pending (event:..., no payment id and no amount), which the paid checkout also approved. An Asaas
-- card payment leaves its checkout row and its payment row. A count of approved rows read every Pix of
-- November as two payments (the two rows with an amount), and the week of 14/09 (22 charges) as ~3x that.
-- No player was charged twice: in production every paid Woovi checkout has one charge and one grant.
--
-- 1. public.billing_payments: one row per (user, provider, payment). The rules are the ones of
--    growth_weekly_report (0123), which mirror the admin dashboard (_shared/adminPayments.ts):
--    - an approved row with a user, except subscription/customer/refund/dispute rows and events, and
--      except the Woovi claim and status rows (attempt:, event:), whose payment is its payment: row;
--    - one row per payment id; a row without one is its own payment, unless a row with a payment id has
--      the same checkout (a checkout row is then an alias of that payment);
--    - new: among the rows of one payment id, the payment's own row (payment:, charge:, installment:)
--      dates it. Until 15/09 the Asaas webhook rewrote checkout:<session> with the id of every renewal
--      and kept the purchase date, so the earliest row dated a renewal on the purchase day. The admin
--      dashboard also prefers the payment's own date.
--    security_invoker, and readable only by service_role: billing_attempts holds e-mails and provider
--    ids. The two security definer functions below read it as their owner.
-- 2. growth_weekly_report() (copied from 0123; only the payment CTEs change) reads the view.
-- 3. membership_subscription_status() (copied from 0186; only the payments list changes) lists the last
--    5 payments from the view: "Últimos pagamentos" on /assinatura showed a Woovi Pix twice.
-- The code side (wooviBilling.ts) stops approving the status rows of a paid checkout: they close as
-- ignored. Rows written before it stay approved; the view and both functions already leave them out.
-- This file is idempotent. You can run it again on the dashboard without side effects.

begin;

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
  -- The payment's own row dates it (see 1. above), then the earliest row.
  (evidence.attempt_key ~ '^(payment|charge|installment):') desc,
  evidence.created_at;

comment on view public.billing_payments is
  'One row per payment (0191): the only definition of a payment for metrics. Service role only.';

revoke all on public.billing_payments from public, anon, authenticated;
grant select on public.billing_payments to service_role;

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
  -- One row for each payment: public.billing_payments (0191) is the only definition of what a payment
  -- is. Its rules mirror isPaymentRecord and adminPaymentIdentity of the admin dashboard
  -- (supabase/functions/_shared/adminPayments.ts); tests/growth-weekly.test.ts guards the mirror.
  payments as materialized (
    select payment.plan, payment.amount, payment.currency, payment.paid_at as created_at
    from public.billing_payments payment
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

create or replace function public.membership_subscription_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_rail text;
  v_active boolean;
  v_canceled boolean;
  v_pending text;
  v_payments jsonb;
  v_gifts jsonb;
begin
  if auth.uid() is null then
    raise exception 'not-authenticated' using errcode = '42501';
  end if;
  select * into v_profile from public.profiles where id = auth.uid();
  if not found then
    return jsonb_build_object(
      'tier', 'free', 'rail', 'none', 'lifetimeMember', false, 'lifetimePatron', false,
      'subscriptionActive', false, 'subscriptionCanceled', false,
      'savedMemberDays', 0, 'payments', '[]'::jsonb, 'gifts', '[]'::jsonb
    );
  end if;

  v_rail := public.membership_subscription_rail(v_profile);
  v_canceled := case
    when v_rail = 'woovi-pix-recurring' then v_profile.woovi_canceled is true
    when v_rail = 'asaas-card' then coalesce(v_profile.asaas_canceled, v_profile.abacatepay_canceled) is true
    -- 0186: a Stripe subscription set to end with the period it already paid for. It reads canceled only
    -- with a known end (renews_at, or a paid_until of another rail), sent as paidUntil below: every
    -- Minha assinatura dates a canceled renewal, and one built before 0186 prints "Vence em null"
    -- without a date. Until stripe-webhook writes renews_at, the renewal reads as it did before 0186.
    when v_rail = 'stripe-card' then v_profile.stripe_canceled is true
      and coalesce(v_profile.paid_until, v_profile.renews_at) is not null
    else false
  end;
  v_active := v_rail in ('stripe-card', 'asaas-card', 'woovi-pix-recurring', 'native')
    and v_canceled is not true;

  -- A scheduled change wins; a mandate the player has not authorized yet still counts as pending.
  v_pending := case
    when v_profile.pending_plan_change = 'member' then 'downgrade-member'
    when v_profile.pending_plan_change = 'patron' then 'upgrade-patron'
    when v_profile.pending_subscription_id is not null then 'upgrade-patron'
    else null
  end;

  select coalesce(jsonb_agg(row order by row->>'createdAt' desc), '[]'::jsonb) into v_payments
  from (
    -- 0191: one row for each payment (public.billing_payments). Reading billing_attempts listed one Pix
    -- of the Woovi twice (its claim and its payment) and an Asaas card payment twice (its checkout and
    -- its payment). Every billing_payments row is approved.
    select jsonb_build_object(
      'plan', payment.plan,
      'amount', payment.amount,
      'status', 'approved',
      'createdAt', payment.paid_at
    ) as row
    from public.billing_payments payment
    where payment.user_id = auth.uid()
      and payment.amount is not null
    order by payment.paid_at desc
    limit 5
  ) recent;

  -- Camel case here so the page maps the payload straight onto its own types.
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', gift.id,
    'payerName', gift.payer_name,
    'tier', gift.tier,
    'days', gift.days,
    'message', gift.message,
    'createdAt', gift.created_at,
    'seenAt', gift.seen_at
  )), '[]'::jsonb) into v_gifts
  from public.membership_my_gifts() gift;

  return jsonb_build_object(
    'tier', public.membership_tier(v_profile),
    'rail', v_rail,
    'lifetimeMember', v_profile.paid_until = public.membership_lifetime_until(),
    'lifetimePatron', v_profile.patron_until = public.membership_lifetime_until(),
    'renewsAt', v_profile.renews_at,
    -- 0186: a canceled Stripe renewal also sends its end here, never null (see v_canceled). A Stripe
    -- member has no paid_until, and every client built before 0186 dates a canceled renewal by
    -- patronUntil ?? paidUntil, so it would print "Vence em null". Stripe ends it at renews_at. A
    -- paid_until left by another rail goes first: it keeps the account paid past that date
    -- (grant_billing_entitlement).
    'paidUntil', case
      when v_rail = 'stripe-card' and v_canceled then coalesce(v_profile.paid_until, v_profile.renews_at)
      else v_profile.paid_until
    end,
    'patronUntil', v_profile.patron_until,
    'memberSince', v_profile.member_since,
    'subscriptionActive', v_active,
    'subscriptionCanceled', v_canceled,
    'currentPlanKey', public.membership_current_plan_key(v_profile),
    'savedMemberDays', public.membership_saved_member_days(v_profile),
    'pendingChange', case when v_pending is null then null else jsonb_build_object(
      'kind', v_pending,
      'effectiveAt', coalesce(v_profile.pending_plan_change_at, v_profile.patron_until, v_profile.paid_until)
    ) end,
    'payments', v_payments,
    'gifts', v_gifts
  );
end;
$$;

revoke execute on function public.membership_subscription_status() from public, anon;
grant execute on function public.membership_subscription_status() to authenticated, service_role;

commit;
