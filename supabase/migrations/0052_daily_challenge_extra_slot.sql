-- Add a second, independently-scoped Daily Challenge slot. Main identities remain `date:pool`;
-- the extra slot is identified only by the canonical `date:pool:x` suffix.

begin;

-- Keep the current one-day future slack from 0047 as defense in depth, but evaluate it against
-- each slot's own rollover clock. The Edge Function enforces the tighter playable window.
create or replace function public.validate_daily_challenge_score_anticheat()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  submitted_at timestamptz := now();
  submitted_main_utc_date date := ((submitted_at - interval '3 hours') at time zone 'utc')::date;
  submitted_extra_utc_date date := ((submitted_at - interval '15 hours') at time zone 'utc')::date;
  games_played integer;
  max_games integer := 84;
  is_service_role boolean := coalesce(auth.role() = 'service_role', false);
  is_extra_slot boolean;
begin
  if tg_op = 'UPDATE' then
    new.id = old.id;
    new.user_id = old.user_id;
    new.challenge_key = old.challenge_key;
    new.challenge_date = old.challenge_date;
    new.pool = old.pool;
    new.daily_number = old.daily_number;
    new.league = old.league;
    new.mode = old.mode;
    new.created_at = old.created_at;
  end if;

  is_extra_slot := new.challenge_key = (new.challenge_date::text || ':' || new.pool || ':x');

  if tg_op = 'INSERT' then
    if new.challenge_key <> (new.challenge_date::text || ':' || new.pool)
       and not is_extra_slot then
      raise exception 'invalid daily challenge score: challenge_key is not canonical'
        using errcode = '22000';
    end if;

    if new.daily_number <> (new.challenge_date - date '2026-06-16') + 1 then
      raise exception 'invalid daily challenge score: daily_number does not match challenge_date'
        using errcode = '22000';
    end if;
  end if;

  if (is_extra_slot or new.challenge_date >= date '2026-07-17')
     and (new.duel_side is null or new.duel_side not in ('A', 'B')) then
    raise exception 'invalid daily challenge score: duel_side is required after Daily Duel cutover'
      using errcode = '22000';
  end if;
  if not is_extra_slot and new.challenge_date < date '2026-07-17' and new.duel_side is not null then
    raise exception 'invalid daily challenge score: legacy challenges cannot have duel_side'
      using errcode = '22000';
  end if;

  if not is_service_role then
    new.verified = null;
    new.verify_note = null;
  end if;

  if new.verify_note is not null and char_length(new.verify_note) > 160 then
    raise exception 'invalid daily challenge score: verify_note is too long'
      using errcode = '22000';
  end if;

  if new.wins < 0 or new.draws < 0 or new.losses < 0 then
    raise exception 'invalid daily challenge score: wins, draws, and losses must be non-negative'
      using errcode = '22000';
  end if;

  if new.points <> (3 * new.wins + new.draws) then
    raise exception 'invalid daily challenge score: points must equal 3*wins + draws'
      using errcode = '22000';
  end if;

  if tg_op = 'INSERT' then
    -- Mirror 0047's tolerance exactly, shifted to the extra slot's 15:00 UTC clock. The +1 day
    -- remains intentional trigger slack; normal extra submissions are gated to the exact current
    -- extra date by daily-challenge-submit before this write boundary.
    if is_extra_slot then
      if new.challenge_date > submitted_extra_utc_date + 1 then
        raise exception 'invalid daily challenge score: challenge_date cannot be in the future'
          using errcode = '22000';
      end if;

      if new.challenge_date < submitted_extra_utc_date - 2 then
        raise exception 'invalid daily challenge score: challenge_date is older than 2 days'
          using errcode = '22000';
      end if;
    else
      -- Main-slot behavior is the current 0047 guard verbatim.
      if new.challenge_date > submitted_main_utc_date + 1 then
        raise exception 'invalid daily challenge score: challenge_date cannot be in the future'
          using errcode = '22000';
      end if;

      if new.challenge_date < submitted_main_utc_date - 2 then
        raise exception 'invalid daily challenge score: challenge_date is older than 2 days'
          using errcode = '22000';
      end if;
    end if;
  end if;

  games_played = new.wins + new.draws + new.losses;
  if games_played > max_games then
    raise exception 'invalid daily challenge score: campaign has too many games (% > %)', games_played, max_games
      using errcode = '22000';
  end if;

  return new;
end;
$$;

-- PostgreSQL treats an added argument as a new function identity. Drop the old identity inside
-- this transaction so PostgREST sees one unambiguous RPC; the replacement's final defaulted
-- argument keeps the currently deployed Edge Function's old payload valid.
drop function if exists public.submit_daily_challenge_score(
  uuid, date, text, integer, text, text, text, integer, integer, integer, integer,
  integer, integer, boolean, boolean, jsonb, integer, text, text, boolean, text
);

create or replace function public.submit_daily_challenge_score(
  p_user_id uuid,
  p_challenge_date date,
  p_pool text,
  p_daily_number integer,
  p_league text,
  p_mode text,
  p_duel_side text,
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
  p_verify_note text default null,
  p_challenge_key text default null
)
returns setof public.daily_challenge_scores
language plpgsql
security definer
set search_path = public
as $$
declare
  v_main_key text := p_challenge_date::text || ':' || p_pool;
  v_key text := coalesce(nullif(btrim(p_challenge_key), ''), v_main_key);
  v_is_extra_slot boolean := right(v_key, 2) = ':x';
  v_quota_scope text := case
    when v_is_extra_slot then p_challenge_date::text || ':x'
    when p_challenge_date >= date '2026-07-17' then p_challenge_date::text
    else v_key
  end;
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
  v_scope_submission_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or p_trace is null or p_engine_version is null or p_engine_version <= 0
     or p_verified is false
     or v_key is null or v_key not in (v_main_key, v_main_key || ':x')
     or v_submission_id is null
     or v_submission_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or v_replay_fingerprint is null or v_replay_fingerprint !~ '^[0-9a-f]{64}$'
     or (
       (v_is_extra_slot or p_challenge_date >= date '2026-07-17')
       and (
         p_duel_side is null or p_duel_side not in ('A', 'B')
         or p_trace->>'u' is distinct from p_duel_side
       )
     )
     or (
       not v_is_extra_slot and p_challenge_date < date '2026-07-17'
       and (p_duel_side is not null or p_trace ? 'u')
     ) then
    raise exception 'invalid daily challenge submission' using errcode = '22000';
  end if;

  -- The established post-cutover main lock key stays byte-identical. Extra uses its suffix in the
  -- lock key, so an in-flight main attempt cannot serialize or consume the extra-slot allowance.
  perform pg_advisory_xact_lock(hashtext(p_user_id::text), hashtext(v_quota_scope));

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

  insert into public.daily_challenge_submission_quota (user_id, challenge_key)
  values (p_user_id, v_key)
  on conflict (user_id, challenge_key) do nothing;
  select * into v_quota
  from public.daily_challenge_submission_quota
  where user_id = p_user_id and challenge_key = v_key
  for update;

  select item->>'fingerprint' into v_existing_fingerprint
  from public.daily_challenge_submission_quota quota,
    lateral jsonb_array_elements(quota.submissions) item
  where quota.user_id = p_user_id
    and (
      (v_is_extra_slot
        and split_part(quota.challenge_key, ':', 1) = p_challenge_date::text
        and right(quota.challenge_key, 2) = ':x')
      or (not v_is_extra_slot and p_challenge_date < date '2026-07-17'
        and quota.challenge_key = v_key)
      or (not v_is_extra_slot and p_challenge_date >= date '2026-07-17'
        and split_part(quota.challenge_key, ':', 1) = p_challenge_date::text
        and right(quota.challenge_key, 2) <> ':x')
    )
    and item->>'id' = v_submission_id
  limit 1;
  if v_existing_fingerprint is not null and v_existing_fingerprint <> v_replay_fingerprint then
    raise exception 'daily challenge submission id reused with different replay' using errcode = '22000';
  end if;
  v_duplicate_submission := v_existing_fingerprint is not null
    and v_existing_fingerprint = v_replay_fingerprint;

  select coalesce(sum(jsonb_array_length(quota.submissions)), 0)::integer
  into v_scope_submission_count
  from public.daily_challenge_submission_quota quota
  where quota.user_id = p_user_id
    and (
      (v_is_extra_slot
        and split_part(quota.challenge_key, ':', 1) = p_challenge_date::text
        and right(quota.challenge_key, 2) = ':x')
      or (not v_is_extra_slot and p_challenge_date < date '2026-07-17'
        and quota.challenge_key = v_key)
      or (not v_is_extra_slot and p_challenge_date >= date '2026-07-17'
        and split_part(quota.challenge_key, ':', 1) = p_challenge_date::text
        and right(quota.challenge_key, 2) <> ':x')
    );

  v_submission_limit := case when v_member then 2 else 1 end;
  if not v_duplicate_submission
     and v_scope_submission_count >= v_submission_limit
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
        display_name = v_name, is_member = v_member, duel_side = p_duel_side,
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
    challenge_date, challenge_key, pool, daily_number, league, mode, duel_side, user_id,
    display_name, points, wins, draws, losses, goal_difference, final_position,
    won_title, is_perfect, is_member, verified, verify_note
  ) values (
    p_challenge_date, v_key, p_pool, p_daily_number, p_league, p_mode, p_duel_side, p_user_id,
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
    duel_side = excluded.duel_side,
    verified = excluded.verified,
    verify_note = excluded.verify_note,
    updated_at = now()
  returning * into v_saved;

  return next v_saved;
end;
$$;

revoke execute on function public.submit_daily_challenge_score(
  uuid, date, text, integer, text, text, text, integer, integer, integer, integer,
  integer, integer, boolean, boolean, jsonb, integer, text, text, boolean, text, text
) from public, anon, authenticated;
grant execute on function public.submit_daily_challenge_score(
  uuid, date, text, integer, text, text, text, integer, integer, integer, integer,
  integer, integer, boolean, boolean, jsonb, integer, text, text, boolean, text, text
) to service_role;

-- An added defaulted argument is a new PostgreSQL function identity, so remove the original inside
-- the same transaction before creating the sole replacement. A one-argument PostgREST payload
-- resolves because p_slot has a default and p_day_index remains the only required parameter.
drop function if exists public.daily_duel_result(integer);

create or replace function public.daily_duel_result(
  p_day_index integer,
  p_slot text default 'main'
)
returns table (
  side text,
  players bigint,
  total_wins bigint,
  avg_points numeric,
  win_share numeric,
  top_display_name text,
  top_points integer,
  top_side text
)
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select date '1970-01-01' + p_day_index as challenge_date,
      case
        when lower(coalesce(nullif(btrim(p_slot), ''), 'main')) = 'main' then 'main'
        when lower(coalesce(nullif(btrim(p_slot), ''), 'main')) in ('extra', 'x') then 'x'
        else null
      end as slot
  ),
  side_values as (
    select * from (values ('A'::text, 1), ('B'::text, 2)) as value(side, ordinal)
  ),
  raw_scoped as (
    select scores.*
    from public.daily_challenge_scores scores
    cross join params
    where scores.challenge_date = params.challenge_date
      and scores.challenge_date >= date '2026-07-17'
      and scores.duel_side in ('A', 'B')
      and scores.verified is distinct from false
      and (
        (params.slot = 'main'
          and scores.challenge_key = (scores.challenge_date::text || ':' || scores.pool))
        or (params.slot = 'x'
          and scores.challenge_key = (scores.challenge_date::text || ':' || scores.pool || ':x'))
      )
      and scores.daily_number = (scores.challenge_date - date '2026-06-16') + 1
  ),
  -- One global Daily per slot means one result per user. DISTINCT ON remains the same defensive
  -- guard against pool drift, now applied independently inside the selected slot.
  scoped as (
    select distinct on (raw_scoped.user_id) raw_scoped.*
    from raw_scoped
    order by raw_scoped.user_id,
      public.daily_challenge_score_rank_value(
        raw_scoped.points, raw_scoped.goal_difference, raw_scoped.wins,
        raw_scoped.won_title, raw_scoped.is_perfect, raw_scoped.final_position,
        raw_scoped.losses, raw_scoped.draws
      ) desc,
      raw_scoped.created_at asc
  ),
  aggregates as (
    select scoped.duel_side as side,
      count(*)::bigint as players,
      sum(scoped.wins)::bigint as total_wins,
      round(avg(scoped.points)::numeric, 2) as avg_points
    from scoped
    group by scoped.duel_side
  ),
  win_total as (
    select coalesce(sum(aggregates.total_wins), 0)::numeric as total_wins
    from aggregates
  ),
  top_performer as (
    select scoped.display_name, scoped.points, scoped.duel_side
    from scoped
    order by public.daily_challenge_score_rank_value(
      scoped.points, scoped.goal_difference, scoped.wins, scoped.won_title,
      scoped.is_perfect, scoped.final_position, scoped.losses, scoped.draws
    ) desc,
    scoped.created_at asc,
    scoped.display_name asc,
    scoped.user_id asc
    limit 1
  )
  select sides.side,
    coalesce(aggregates.players, 0)::bigint as players,
    coalesce(aggregates.total_wins, 0)::bigint as total_wins,
    coalesce(aggregates.avg_points, 0::numeric) as avg_points,
    case when win_total.total_wins > 0
      then round(coalesce(aggregates.total_wins, 0)::numeric / win_total.total_wins, 4)
      else 0::numeric
    end as win_share,
    top_performer.display_name as top_display_name,
    top_performer.points as top_points,
    top_performer.duel_side as top_side
  from side_values sides
  left join aggregates on aggregates.side = sides.side
  cross join win_total
  left join top_performer on true
  order by sides.ordinal;
$$;

revoke execute on function public.daily_duel_result(integer, text) from public, anon, authenticated;
grant execute on function public.daily_duel_result(integer, text) to anon, authenticated;

-- No daily_challenge_attempts_used replacement is needed: 0048 already looks up the caller's
-- exact p_challenge_key, so `date:pool` and `date:pool:x` naturally return independent counts.

-- No pool CHECK change is needed: slot identity lives only in challenge_key, while extra rows reuse
-- an existing pool value. The current daily_challenge_scores.pool constraint remains untouched.

commit;
