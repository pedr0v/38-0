-- Keep the write budget in the existing action transaction.
-- The budget uses the authenticated user ID. It never uses an IP address.

create unlogged table public.multiplayer_user_budget (
  user_id uuid primary key,
  bucket_started_at timestamptz not null,
  request_count integer not null,
  client_reported_request_count integer,
  client_reported_at timestamptz
);

revoke all on table public.multiplayer_user_budget from public, anon, authenticated;
grant all on table public.multiplayer_user_budget to service_role;

create or replace function public.consume_multiplayer_user_budget(
  p_user_id uuid,
  p_now timestamptz,
  p_limit integer
)
returns table (request_count integer, over boolean)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or p_now is null or p_limit is null or p_limit < 1 then
    raise exception 'invalid-user-budget' using errcode = '22023';
  end if;

  insert into public.multiplayer_user_budget as budget (
    user_id,
    bucket_started_at,
    request_count
  ) values (
    p_user_id,
    p_now,
    1
  )
  on conflict (user_id) do update
  set bucket_started_at = case
        when budget.bucket_started_at <= excluded.bucket_started_at - interval '1 minute'
          or budget.bucket_started_at > excluded.bucket_started_at
          then excluded.bucket_started_at
        else budget.bucket_started_at
      end,
      request_count = case
        when budget.bucket_started_at <= excluded.bucket_started_at - interval '1 minute'
          or budget.bucket_started_at > excluded.bucket_started_at
          then 1
        else budget.request_count + 1
      end,
      client_reported_request_count = case
        when budget.bucket_started_at <= excluded.bucket_started_at - interval '1 minute'
          or budget.bucket_started_at > excluded.bucket_started_at
          then null
        else budget.client_reported_request_count
      end,
      client_reported_at = case
        when budget.bucket_started_at <= excluded.bucket_started_at - interval '1 minute'
          or budget.bucket_started_at > excluded.bucket_started_at
          then null
        else budget.client_reported_at
      end
  returning budget.request_count into request_count;

  over := request_count > p_limit;
  return next;
end;
$$;

revoke all on function public.consume_multiplayer_user_budget(uuid, timestamptz, integer)
  from public, anon, authenticated;
grant execute on function public.consume_multiplayer_user_budget(uuid, timestamptz, integer)
  to service_role;

do $$
begin
  if to_regprocedure(
       'public.record_multiplayer_draft_progress(uuid,uuid,text,integer,jsonb,integer)'
     ) is not null
     and to_regprocedure(
       'public.record_multiplayer_draft_progress_unbudgeted(uuid,uuid,text,integer,jsonb,integer)'
     ) is null then
    alter function public.record_multiplayer_draft_progress(
      uuid, uuid, text, integer, jsonb, integer
    ) rename to record_multiplayer_draft_progress_unbudgeted;
  end if;
end;
$$;

revoke all on function public.record_multiplayer_draft_progress_unbudgeted(
  uuid, uuid, text, integer, jsonb, integer
) from public, anon, authenticated, service_role;

create or replace function public.record_multiplayer_draft_progress(
  p_room_id uuid,
  p_player_id uuid,
  p_token_hash text,
  p_picks_count integer,
  p_draft_ops jsonb,
  p_expected_engine_version integer,
  p_user_id uuid,
  p_now timestamptz,
  p_budget_limit integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_over boolean;
begin
  select budget.over into v_over
  from public.consume_multiplayer_user_budget(p_user_id, p_now, p_budget_limit) budget;
  if v_over then
    raise exception 'rate-limit' using errcode = 'P0001';
  end if;

  return public.record_multiplayer_draft_progress_unbudgeted(
    p_room_id,
    p_player_id,
    p_token_hash,
    p_picks_count,
    p_draft_ops,
    p_expected_engine_version
  );
end;
$$;

revoke all on function public.record_multiplayer_draft_progress(
  uuid, uuid, text, integer, jsonb, integer, uuid, timestamptz, integer
) from public, anon, authenticated;
grant execute on function public.record_multiplayer_draft_progress(
  uuid, uuid, text, integer, jsonb, integer, uuid, timestamptz, integer
) to service_role;

do $$
begin
  if to_regprocedure(
       'public.multiplayer_chat_send(uuid,uuid,text,text,text,timestamp with time zone)'
     ) is not null
     and to_regprocedure(
       'public.multiplayer_chat_send_unbudgeted(uuid,uuid,text,text,text,timestamp with time zone)'
     ) is null then
    alter function public.multiplayer_chat_send(
      uuid, uuid, text, text, text, timestamptz
    ) rename to multiplayer_chat_send_unbudgeted;
  end if;
end;
$$;

revoke all on function public.multiplayer_chat_send_unbudgeted(
  uuid, uuid, text, text, text, timestamptz
) from public, anon, authenticated, service_role;

create or replace function public.multiplayer_chat_send(
  p_room_id uuid,
  p_player_id uuid,
  p_token_hash text,
  p_body text,
  p_client_message_id text,
  p_now timestamptz,
  p_user_id uuid,
  p_budget_limit integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_over boolean;
begin
  select budget.over into v_over
  from public.consume_multiplayer_user_budget(p_user_id, p_now, p_budget_limit) budget;
  if v_over then
    raise exception 'rate-limit' using errcode = 'P0001';
  end if;

  return public.multiplayer_chat_send_unbudgeted(
    p_room_id,
    p_player_id,
    p_token_hash,
    p_body,
    p_client_message_id,
    p_now
  );
end;
$$;

revoke all on function public.multiplayer_chat_send(
  uuid, uuid, text, text, text, timestamptz, uuid, integer
) from public, anon, authenticated;
grant execute on function public.multiplayer_chat_send(
  uuid, uuid, text, text, text, timestamptz, uuid, integer
) to service_role;

do $$
begin
  if to_regprocedure(
       'public.multiplayer_presence_beat(uuid,uuid,text,boolean,integer,timestamp with time zone)'
     ) is not null
     and to_regprocedure(
       'public.multiplayer_presence_beat_unbudgeted(uuid,uuid,text,boolean,integer,timestamp with time zone)'
     ) is null then
    alter function public.multiplayer_presence_beat(
      uuid, uuid, text, boolean, integer, timestamptz
    ) rename to multiplayer_presence_beat_unbudgeted;
  end if;
end;
$$;

revoke all on function public.multiplayer_presence_beat_unbudgeted(
  uuid, uuid, text, boolean, integer, timestamptz
) from public, anon, authenticated, service_role;

create or replace function public.multiplayer_presence_beat(
  p_room_id uuid,
  p_player_id uuid,
  p_token_hash text,
  p_idle boolean,
  p_idle_for_ms integer,
  p_now timestamptz,
  p_user_id uuid,
  p_client_request_count integer,
  p_budget_limit integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_over boolean;
  v_result jsonb;
begin
  select budget.over into v_over
  from public.consume_multiplayer_user_budget(p_user_id, p_now, p_budget_limit) budget;
  if v_over then
    raise exception 'rate-limit' using errcode = 'P0001';
  end if;

  -- The client can spoof this value. Store it for diagnosis only.
  -- This value must never control access or consume the write budget.
  update public.multiplayer_user_budget budget
  set client_reported_request_count = greatest(
        0,
        least(coalesce(p_client_request_count, 0), 1000000)
      ),
      client_reported_at = p_now
  where budget.user_id = p_user_id;

  v_result := public.multiplayer_presence_beat_unbudgeted(
    p_room_id,
    p_player_id,
    p_token_hash,
    p_idle,
    p_idle_for_ms,
    p_now
  );
  return v_result;
end;
$$;

revoke all on function public.multiplayer_presence_beat(
  uuid, uuid, text, boolean, integer, timestamptz, uuid, integer, integer
) from public, anon, authenticated;
grant execute on function public.multiplayer_presence_beat(
  uuid, uuid, text, boolean, integer, timestamptz, uuid, integer, integer
) to service_role;
