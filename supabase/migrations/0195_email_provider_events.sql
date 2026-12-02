-- Provider delivery events and the broadcast funnel (email review of 18/11/2026, card t_55a90eb9).
-- No email is sent by this migration. Apply it before the Edge Functions of the same PR.
--
--   1. email_sends keeps what the provider says happened after it accepted the email: delivered,
--      bounced (with the bounce type) and marked as spam. The resend-webhook function writes them.
--   2. A definitive bounce, a spam complaint and a send the provider refused because the address is
--      on its own suppression list put the account in email_suppressions, which both engines skip.
--   3. A broadcast stores the provider id of each email, like an automation does.
--   4. email_funnel_report shows broadcasts next to the automations, with the delivery numbers.
begin;

-- ---------------------------------------------------------------------------
-- 1. What the provider reported for a send. All null until its webhook arrives.

alter table public.email_sends
  add column if not exists delivered_at timestamptz,
  add column if not exists bounced_at timestamptz,
  add column if not exists bounce_type text,
  add column if not exists bounce_subtype text,
  add column if not exists complained_at timestamptz;

-- The webhook finds a send by the provider id.
create index if not exists email_sends_provider_message_idx
  on public.email_sends (provider_message_id)
  where provider_message_id is not null;

-- ---------------------------------------------------------------------------
-- 2. One provider event. The Edge Function verifies the signature of the webhook and calls this
--    with the service role; nothing here trusts a browser.
--
--    The send is found by the `send_id` tag the engines put on each email (the email_sends row id),
--    and by the provider id when the tag is missing. The tag has no race: a `delivered` event can
--    arrive before the engine has stored the provider id.
--
--    An event of an email no engine sent (the login code goes through the same provider) has no
--    send row. A definitive one still suppresses the account that owns the address.
--
--    Every write is idempotent: the provider sends an event again when an answer is lost.

create or replace function public.record_email_provider_event(
  p_event text,
  p_message_id text,
  p_send_id uuid default null,
  p_recipient text default null,
  p_occurred_at timestamptz default null,
  p_bounce_type text default null,
  p_bounce_subtype text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_send public.email_sends%rowtype;
  v_matched_by text;
  v_user_id uuid;
  v_message_id text := nullif(left(btrim(p_message_id), 200), '');
  v_recipient text := nullif(lower(btrim(p_recipient)), '');
  v_bounce_type text := nullif(left(lower(btrim(p_bounce_type)), 40), '');
  v_bounce_subtype text := nullif(left(lower(btrim(p_bounce_subtype)), 80), '');
  -- An event cannot have happened after it was received.
  v_at timestamptz := least(coalesce(p_occurred_at, now()), now());
  v_definitive boolean;
  v_reason text;
  v_rows integer := 0;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_event is null or p_event not in ('delivered', 'bounced', 'complained', 'suppressed') then
    raise exception 'invalid-email-provider-event' using errcode = '22000';
  end if;

  -- A bounce the provider calls temporary says nothing final about the address.
  v_definitive := p_event in ('complained', 'suppressed')
    or (p_event = 'bounced' and coalesce(v_bounce_type = 'permanent', false));

  if p_send_id is not null then
    select * into v_send from public.email_sends send where send.id = p_send_id for update;
    if found then v_matched_by := 'send-id'; end if;
  end if;
  if v_send.id is null and v_message_id is not null then
    select * into v_send from public.email_sends send
    where send.provider_message_id = v_message_id
    order by send.sent_at desc, send.id
    limit 1
    for update;
    if found then v_matched_by := 'message-id'; end if;
  end if;

  if v_send.id is not null then
    v_user_id := v_send.user_id;
    update public.email_sends send set
      provider_message_id = coalesce(send.provider_message_id, v_message_id),
      delivered_at = case when p_event = 'delivered'
        then coalesce(send.delivered_at, v_at) else send.delivered_at end,
      bounced_at = case when p_event in ('bounced', 'suppressed')
        then coalesce(send.bounced_at, v_at) else send.bounced_at end,
      -- The first definitive answer stays; a temporary bounce never replaces it.
      bounce_type = case
        when p_event not in ('bounced', 'suppressed') then send.bounce_type
        when send.bounce_type in ('permanent', 'suppressed') then send.bounce_type
        else coalesce(case when p_event = 'suppressed' then 'suppressed' else v_bounce_type end, send.bounce_type)
      end,
      bounce_subtype = case
        when p_event not in ('bounced', 'suppressed') then send.bounce_subtype
        when send.bounce_type in ('permanent', 'suppressed') then send.bounce_subtype
        else coalesce(v_bounce_subtype, send.bounce_subtype)
      end,
      complained_at = case when p_event = 'complained'
        then coalesce(send.complained_at, v_at) else send.complained_at end
    where send.id = v_send.id;
  elsif v_definitive and v_recipient is not null and length(v_recipient) <= 320 then
    -- Auth keeps the address in lower case and unique among the accounts that sign in by email.
    select auth_user.id into v_user_id
    from auth.users auth_user
    where auth_user.email = v_recipient and auth_user.is_sso_user is false
    limit 1;
    if found then v_matched_by := 'address'; end if;
  end if;

  if v_definitive and v_user_id is not null then
    v_reason := case p_event
        when 'complained' then 'complaint'
        when 'suppressed' then 'provider-suppressed'
        else 'bounce'
      end
      || case when v_send.id is not null
        then ':' || left(split_part(v_send.campaign, ':', 1), 120) else '' end;
    -- An earlier reason stays: an unsubscribe is what the reader asked for.
    insert into public.email_suppressions (user_id, reason)
    values (v_user_id, v_reason)
    on conflict (user_id) do nothing;
    get diagnostics v_rows = row_count;
  end if;

  return jsonb_build_object(
    'matched', v_send.id is not null,
    'matched_by', v_matched_by,
    'definitive', v_definitive,
    'suppressed', v_rows > 0
  );
end;
$$;

revoke all on function public.record_email_provider_event(text, text, uuid, text, timestamptz, text, text)
  from public, anon, authenticated;
grant execute on function public.record_email_provider_event(text, text, uuid, text, timestamptz, text, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 3. The end of one broadcast batch: every claimed recipient becomes `sent` with the provider id of
--    its own email. The provider answers the batch with one id per email, in the order sent, so the
--    two arrays are parallel. A null id still completes the send.

create or replace function public.complete_email_broadcast_batch(
  p_campaign text,
  p_user_ids uuid[],
  p_provider_message_ids text[],
  p_sent_at timestamptz default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if nullif(btrim(p_campaign), '') is null then
    raise exception 'invalid-email-broadcast-campaign' using errcode = '22000';
  end if;
  if coalesce(cardinality(p_user_ids), 0) = 0 then return 0; end if;
  if cardinality(p_user_ids) > 500
     or coalesce(cardinality(p_provider_message_ids), -1) <> cardinality(p_user_ids) then
    raise exception 'invalid-email-broadcast-batch' using errcode = '22000';
  end if;

  update public.email_sends send set
    status = 'sent',
    sent_at = coalesce(p_sent_at, now()),
    claimed_at = null,
    last_error = null,
    provider_message_id = coalesce(nullif(left(btrim(batch.message_id), 200), ''), send.provider_message_id)
  from unnest(p_user_ids, p_provider_message_ids) as batch(user_id, message_id)
  where send.campaign = p_campaign
    and send.user_id = batch.user_id
    and send.status = 'pending';
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

revoke all on function public.complete_email_broadcast_batch(text, uuid[], text[], timestamptz)
  from public, anon, authenticated;
grant execute on function public.complete_email_broadcast_batch(text, uuid[], text[], timestamptz)
  to service_role;

-- ---------------------------------------------------------------------------
-- 4. The funnel report. Copy of the 0110 body plus:
--    - `kind`: a campaign registered by the broadcast engine is a broadcast, the rest an automation.
--      Broadcast sends carry funnel_version 'v2' from this PR on, so they enter the report;
--    - `delivered`, `bounced` and `complained`, from the provider events.
--    The columns changed, so the function is created again.

drop function if exists public.email_funnel_report(timestamptz, timestamptz);

create function public.email_funnel_report(p_from timestamptz, p_to timestamptz)
returns table(campaign text, variant text, kind text, accepted bigint, failed bigint, pending bigint,
  delivered bigint, bounced bigint, complained bigint,
  visited bigint, checkouts bigint, new_members bigint, renewals bigint,
  mature_accepted bigint, mature_new_members bigint)
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to <= p_from then
    raise exception 'invalid cohort range' using errcode = '22000';
  end if;
  return query select split_part(s.campaign, ':', 1), coalesce(s.variant, 'main'),
    case when exists (select 1 from public.email_broadcast_campaigns b where b.campaign = s.campaign)
      then 'broadcast' else 'automation' end,
    count(*) filter(where s.status = 'sent'), count(*) filter(where s.status = 'failed'),
    count(*) filter(where s.status = 'pending'),
    count(*) filter(where s.delivered_at is not null),
    count(*) filter(where s.bounced_at is not null),
    count(*) filter(where s.complained_at is not null),
    count(*) filter(where s.visited_at is not null),
    count(*) filter(where s.checkout_started_at is not null),
    count(*) filter(where s.converted_at is not null and s.checkout_was_member is false),
    count(*) filter(where s.converted_at is not null and s.checkout_was_member is true),
    count(*) filter(where s.status = 'sent' and s.sent_at <= now() - interval '7 days'),
    count(*) filter(where s.converted_at is not null and s.checkout_was_member is false and s.sent_at <= now() - interval '7 days')
  from public.email_sends s where s.funnel_version = 'v2' and s.sent_at >= p_from and s.sent_at < p_to
  group by 1, 2, 3 order by 1, 2, 3;
end; $$;

revoke all on function public.email_funnel_report(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.email_funnel_report(timestamptz, timestamptz) to service_role;

commit;
