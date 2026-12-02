-- Daily Challenge fail-open verification.
--
-- Anticheat is fail-open by product rule: a legitimate result must never be blocked by a technical
-- verification failure (missing replay pool, stale client engine version, replay exception). The
-- daily-challenge-submit Edge Function now commits those outcomes with verified = null and a
-- verify_note audit marker; they rank immediately (the leaderboard reads verified null-or-true) and
-- the observer-mode leaderboard-verify cron settles them once replay becomes possible. Only an
-- explicit p_verified = false stays rejected here; proven replay mismatches never reach this RPC.
--
-- This redefinition of public.submit_daily_challenge_score is identical to migration 0036 except
-- for the p_verified guard: `p_verified is not true` (verified-only) -> `p_verified is false`.

create or replace function public.submit_daily_challenge_score(
  p_user_id uuid,
  p_challenge_date date,
  p_pool text,
  p_daily_number integer,
  p_league text,
  p_mode text,
  p_points integer,
  p_wins integer,
  p_draws integer,
  p_losses integer,
  p_goal_difference integer,
  p_final_position integer,
  p_won_title boolean,
  p_is_perfect boolean,
  p_trace jsonb,
  p_engine_version integer,
  p_submission_id text,
  p_request_fingerprint text,
  p_verified boolean,
  p_verify_note text default null
)
returns setof public.daily_challenge_scores
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := p_challenge_date::text || ':' || p_pool;
  v_profile public.profiles%rowtype;
  v_current public.daily_challenge_scores%rowtype;
  v_saved public.daily_challenge_scores%rowtype;
  v_quota public.daily_challenge_submission_quota%rowtype;
  v_current_exists boolean := false;
  v_name text;
  v_member boolean;
  v_submission_id text := lower(btrim(p_submission_id));
  v_replay_fingerprint text := lower(btrim(p_request_fingerprint));
  v_existing_fingerprint text;
  v_duplicate_submission boolean;
  v_exact_legacy_repair boolean;
  v_submission_limit integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or p_trace is null or p_engine_version is null or p_engine_version <= 0
     or p_verified is false
     or v_submission_id is null
     or v_submission_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or v_replay_fingerprint is null or v_replay_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid daily challenge submission' using errcode = '22000';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_user_id::text), hashtext(v_key));

  if not exists (
    select 1 from public.daily_challenge_score_submission_log
    where user_id = p_user_id and challenge_key = v_key
      and submission_id = v_submission_id
      and request_fingerprint = v_replay_fingerprint
  ) then
    raise exception 'daily challenge replay claim required' using errcode = '42501';
  end if;

  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then raise exception 'profile-not-found' using errcode = 'P0002'; end if;
  v_name := coalesce(nullif(btrim(v_profile.display_name), ''), 'Player');
  v_member := v_profile.paid is true and (
    v_profile.paid_until is null or v_profile.paid_until > now()
  );

  select * into v_current
  from public.daily_challenge_scores
  where challenge_key = v_key and user_id = p_user_id
  for update;
  v_current_exists := found;

  v_exact_legacy_repair := v_current_exists and v_current.verified is null
    and p_points = v_current.points
    and p_wins = v_current.wins
    and p_draws = v_current.draws
    and p_losses = v_current.losses
    and p_goal_difference = v_current.goal_difference
    and p_final_position is not distinct from v_current.final_position
    and p_won_title = v_current.won_title
    and p_is_perfect = v_current.is_perfect;

  -- One primary-key row lock per completed submission. A browser-generated UUID is created once per
  -- completed campaign and reused only for network retries, so identical gameplay traces still count
  -- as separate attempts without trusting trace.a. Free accounts get one completion and currently
  -- entitled accounts get two; one extra ID is reserved solely for an exact legacy NULL repair.
  insert into public.daily_challenge_submission_quota (user_id, challenge_key)
  values (p_user_id, v_key)
  on conflict (user_id, challenge_key) do nothing;
  select * into v_quota
  from public.daily_challenge_submission_quota
  where user_id = p_user_id and challenge_key = v_key
  for update;
  select item->>'fingerprint' into v_existing_fingerprint
  from jsonb_array_elements(v_quota.submissions) item
  where item->>'id' = v_submission_id
  limit 1;
  if v_existing_fingerprint is not null and v_existing_fingerprint <> v_replay_fingerprint then
    raise exception 'daily challenge submission id reused with different replay' using errcode = '22000';
  end if;
  v_duplicate_submission := v_existing_fingerprint is not null
    and v_existing_fingerprint = v_replay_fingerprint;
  v_submission_limit := case when v_member then 2 else 1 end;
  if not v_duplicate_submission
     and jsonb_array_length(v_quota.submissions) >= v_submission_limit
     and not v_exact_legacy_repair then
    raise exception 'daily challenge submission quota exceeded' using errcode = 'P0001';
  end if;
  if not v_duplicate_submission then
    update public.daily_challenge_submission_quota set
      submissions = submissions || jsonb_build_array(jsonb_build_object(
        'id', v_submission_id, 'fingerprint', v_replay_fingerprint
      )),
      updated_at = now()
    where user_id = p_user_id and challenge_key = v_key;
  end if;

  -- A rejected keep-best row must not block a later valid replay with lower stats. Delete the
  -- rejected score under the same advisory/row lock, then insert the newly verified result.
  if v_current_exists and v_current.verified is false then
    delete from public.daily_challenge_scores where id = v_current.id;
    v_current_exists := false;
  end if;

  if v_current_exists and public.daily_challenge_score_rank_value(
    p_points, p_goal_difference, p_wins, p_won_title, p_is_perfect,
    p_final_position, p_losses, p_draws
  ) <= public.daily_challenge_score_rank_value(
    v_current.points, v_current.goal_difference, v_current.wins,
    v_current.won_title, v_current.is_perfect, v_current.final_position,
    v_current.losses, v_current.draws
  ) then
    -- A legacy row may predate trace storage. An exact resubmission is allowed to attach its replay
    -- evidence and verification result without changing the score; a genuinely worse attempt never
    -- replaces the trace belonging to the stored best score.
    if p_points = v_current.points
       and p_wins = v_current.wins
       and p_draws = v_current.draws
       and p_losses = v_current.losses
       and p_goal_difference = v_current.goal_difference
       and p_final_position is not distinct from v_current.final_position
       and p_won_title = v_current.won_title
       and p_is_perfect = v_current.is_perfect then
      insert into public.daily_challenge_traces (
        user_id, challenge_key, engine_version, trace, created_at
      ) values (
        p_user_id, v_key, p_engine_version, p_trace, now()
      ) on conflict (user_id, challenge_key) do update set
        engine_version = excluded.engine_version,
        trace = excluded.trace,
        created_at = excluded.created_at;
      update public.daily_challenge_scores set
        display_name = v_name, is_member = v_member,
        verified = p_verified, verify_note = left(p_verify_note, 160), updated_at = now()
      where id = v_current.id returning * into v_current;
    end if;
    return next v_current;
    return;
  end if;

  insert into public.daily_challenge_traces (
    user_id, challenge_key, engine_version, trace, created_at
  ) values (
    p_user_id, v_key, p_engine_version, p_trace, now()
  )
  on conflict (user_id, challenge_key) do update set
    engine_version = excluded.engine_version,
    trace = excluded.trace,
    created_at = excluded.created_at;

  insert into public.daily_challenge_scores (
    challenge_date, challenge_key, pool, daily_number, league, mode, user_id,
    display_name, points, wins, draws, losses, goal_difference, final_position,
    won_title, is_perfect, is_member, verified, verify_note
  ) values (
    p_challenge_date, v_key, p_pool, p_daily_number, p_league, p_mode, p_user_id,
    v_name, p_points, p_wins, p_draws, p_losses, p_goal_difference, p_final_position,
    p_won_title, p_is_perfect, v_member, p_verified, left(p_verify_note, 160)
  )
  on conflict (challenge_key, user_id) do update set
    display_name = excluded.display_name,
    points = excluded.points,
    wins = excluded.wins,
    draws = excluded.draws,
    losses = excluded.losses,
    goal_difference = excluded.goal_difference,
    final_position = excluded.final_position,
    won_title = excluded.won_title,
    is_perfect = excluded.is_perfect,
    is_member = excluded.is_member,
    verified = excluded.verified,
    verify_note = excluded.verify_note,
    updated_at = now()
  returning * into v_saved;

  return next v_saved;
end;
$$;

revoke execute on function public.submit_daily_challenge_score(
  uuid, date, text, integer, text, text, integer, integer, integer, integer,
  integer, integer, boolean, boolean, jsonb, integer, text, text, boolean, text
) from public, anon, authenticated;
grant execute on function public.submit_daily_challenge_score(
  uuid, date, text, integer, text, text, integer, integer, integer, integer,
  integer, integer, boolean, boolean, jsonb, integer, text, text, boolean, text
) to service_role;
