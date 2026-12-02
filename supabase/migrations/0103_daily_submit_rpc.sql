begin;

-- PostgreSQL cannot replace a table return type. Drop the old read helper first.
drop function if exists public.daily_agenda_for(date);

create function public.daily_agenda_for(p_challenge_date date)
returns table (
  challenge_date date,
  slot text,
  day_index integer,
  daily_number integer,
  pool text,
  league text,
  mode text,
  formation_id text,
  style text,
  seed bigint,
  stars boolean,
  encyclopedia boolean,
  duel jsonb,
  etag text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    agenda.challenge_date,
    agenda.slot,
    agenda.day_index,
    agenda.daily_number,
    agenda.pool,
    agenda.league,
    agenda.mode,
    agenda.formation_id,
    agenda.style,
    agenda.seed,
    agenda.stars,
    agenda.encyclopedia,
    agenda.duel,
    agenda.etag
  from public.daily_agenda agenda
  where agenda.challenge_date = p_challenge_date
  order by agenda.slot;
$$;

revoke execute on function public.daily_agenda_for(date) from public;
grant execute on function public.daily_agenda_for(date) to anon, authenticated, service_role;

-- The seven-argument overload preserves the full request fingerprint.
create or replace function public.begin_daily_challenge_submission(
  p_user uuid,
  p_challenge_key text,
  p_client_submission_id text,
  p_engine_version integer,
  p_engine_fingerprint text,
  p_client_build_id text,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_completed jsonb;
  v_claimed boolean := false;
  v_agenda jsonb;
  v_date date;
  v_slot text;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;

  v_date := nullif(split_part(p_challenge_key, ':', 1), '')::date;
  v_slot := case when right(p_challenge_key, 2) = ':x' then 'extra' else 'main' end;

  select * into v_profile
  from public.profiles
  where id = p_user;
  if not found then
    raise exception 'profile-not-found' using errcode = 'P0002';
  end if;

  select to_jsonb(completed) into v_completed
  from public.completed_daily_challenge_submission(
    p_user,
    p_challenge_key,
    p_client_submission_id,
    p_request_fingerprint
  ) completed
  limit 1;

  if v_completed is null then
    v_claimed := public.claim_daily_challenge_replay(
      p_user,
      p_challenge_key,
      p_client_submission_id,
      p_request_fingerprint
    );
  end if;

  select to_jsonb(agenda) into v_agenda
  from public.daily_agenda_for(v_date) agenda
  where agenda.slot = v_slot
  limit 1;

  return jsonb_build_object(
    'completed', v_completed,
    'claimed', v_claimed,
    'agenda', v_agenda,
    'paid', public.is_member(v_profile),
    'paid_until', v_profile.paid_until,
    'server_engine_version', p_engine_version,
    'server_engine_fingerprint', p_engine_fingerprint,
    'server_build_id', p_client_build_id
  );
end;
$$;

revoke execute on function public.begin_daily_challenge_submission(
  uuid, text, text, integer, text, text, text
) from public, anon, authenticated;
grant execute on function public.begin_daily_challenge_submission(
  uuid, text, text, integer, text, text, text
) to service_role;

-- Keep the requested six-argument identity for service callers.
create or replace function public.begin_daily_challenge_submission(
  p_user uuid,
  p_challenge_key text,
  p_client_submission_id text,
  p_engine_version integer,
  p_engine_fingerprint text,
  p_client_build_id text
)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public.begin_daily_challenge_submission(
    p_user,
    p_challenge_key,
    p_client_submission_id,
    p_engine_version,
    p_engine_fingerprint,
    p_client_build_id,
    lower(p_engine_fingerprint)
  );
$$;

revoke execute on function public.begin_daily_challenge_submission(
  uuid, text, text, integer, text, text
) from public, anon, authenticated;
grant execute on function public.begin_daily_challenge_submission(
  uuid, text, text, integer, text, text
) to service_role;

-- Fetch every candidate, trace, profile, and agenda in one call.
create or replace function public.daily_verify_candidates(
  p_dates text[],
  p_limit integer,
  p_engine_version integer
)
returns setof jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;

  begin
    perform public.prune_daily_challenge_security_state(1000);
  exception when others then
    raise warning 'daily security-state prune failed: %', sqlerrm;
  end;

  return query
  with requested_dates as materialized (
    select value::date as challenge_date, ordinal::integer as date_ordinal
    from unnest(coalesce(p_dates, array[]::text[])) with ordinality input(value, ordinal)
    where value ~ '^\d{4}-\d{2}-\d{2}$'
  ), requested_pools as materialized (
    select value as pool, ordinal::integer as pool_ordinal
    from unnest(array['br', 'en', 'wc', 'lib', 'ch', 'euro', 'season']::text[])
      with ordinality input(value, ordinal)
  ), ranked as materialized (
    select scores.*,
      dates.date_ordinal,
      pools.pool_ordinal,
      row_number() over (
        partition by scores.challenge_date, scores.pool
        order by
          scores.points desc,
          scores.goal_difference desc,
          scores.wins desc,
          scores.won_title desc,
          scores.is_perfect desc,
          scores.final_position asc nulls last,
          scores.losses asc,
          scores.draws asc,
          scores.created_at asc
      ) as pool_rank
    from public.daily_challenge_scores scores
    join requested_dates dates using (challenge_date)
    join requested_pools pools using (pool)
    where scores.verified is null
      and (scores.verify_note is null or scores.verify_note <> 'missing-trace')
      and (
        scores.verify_note is null
        or scores.verify_note not like 'indeterminate:engine-version-%'
        or scores.verify_note = 'indeterminate:engine-version-' || p_engine_version::text
      )
      and (
        scores.verify_note is null
        or scores.verify_note not in (
          'indeterminate:engine-fingerprint',
          'indeterminate:agenda-etag'
        )
      )
  ), candidates as materialized (
    select ranked.*
    from ranked
    where ranked.pool_rank <= 20
    order by ranked.date_ordinal, ranked.pool_ordinal, ranked.pool_rank
    limit greatest(1, least(coalesce(p_limit, 240), 240))
  )
  select jsonb_build_object(
    'row', to_jsonb(candidates) - 'date_ordinal' - 'pool_ordinal' - 'pool_rank',
    'trace', case when traces.user_id is null then null else jsonb_build_object(
      'challenge_key', traces.challenge_key,
      'user_id', traces.user_id,
      'engine_version', traces.engine_version,
      'trace', traces.trace
    ) end,
    'profile', case when profiles.id is null then null else jsonb_build_object(
      'id', profiles.id,
      'paid', profiles.paid,
      'paid_until', profiles.paid_until,
      'renews_at', profiles.renews_at
    ) end,
    'agenda', case when agenda.challenge_date is null then null else to_jsonb(agenda) end
  )
  from candidates
  left join public.daily_challenge_traces traces
    on traces.challenge_key = candidates.challenge_key
    and traces.user_id = candidates.user_id
  left join public.profiles profiles on profiles.id = candidates.user_id
  left join public.daily_agenda agenda
    on agenda.challenge_date = candidates.challenge_date
    and agenda.slot = case when right(candidates.challenge_key, 2) = ':x' then 'extra' else 'main' end
  order by candidates.date_ordinal, candidates.pool_ordinal, candidates.pool_rank;
end;
$$;

revoke execute on function public.daily_verify_candidates(text[], integer, integer)
  from public, anon, authenticated;
grant execute on function public.daily_verify_candidates(text[], integer, integer) to service_role;

-- Apply all replay verdicts with one set-based update.
create or replace function public.daily_apply_verdicts(p_verdicts jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_verdicts is null or jsonb_typeof(p_verdicts) <> 'array' then
    raise exception 'verdicts-must-be-array' using errcode = '22000';
  end if;

  with verdicts as materialized (
    select
      value.challenge_key,
      value.user_id,
      value.verified,
      left(value.verify_note, 160) as verify_note
    from jsonb_to_recordset(p_verdicts) as value(
      challenge_key text,
      user_id uuid,
      verified boolean,
      verify_note text
    )
    where nullif(btrim(value.challenge_key), '') is not null
      and value.user_id is not null
      and (value.verified is not null or nullif(value.verify_note, '') is not null)
  )
  update public.daily_challenge_scores scores set
    verified = verdicts.verified,
    verify_note = verdicts.verify_note,
    updated_at = now()
  from verdicts
  where scores.challenge_key = verdicts.challenge_key
    and scores.user_id = verdicts.user_id
    and scores.verified is null;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function public.daily_apply_verdicts(jsonb) from public, anon, authenticated;
grant execute on function public.daily_apply_verdicts(jsonb) to service_role;

commit;
