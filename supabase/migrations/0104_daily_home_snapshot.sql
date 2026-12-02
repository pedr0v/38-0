begin;

-- Return all Daily Home data with one RPC.
create or replace function public.daily_home_snapshot(
  p_user uuid,
  p_day_key text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_day date;
  v_snapshot jsonb;
begin
  if p_day_key is null or p_day_key !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'invalid-day-key' using errcode = '22000';
  end if;
  if coalesce(auth.role() = 'service_role', false) is not true
     and p_user is distinct from auth.uid() then
    raise exception 'user-mismatch' using errcode = '42501';
  end if;
  v_day := p_day_key::date;

  with params as materialized (
    select
      v_day as main_date,
      v_day - 1 as yesterday_date,
      ((now() - interval '15 hours') at time zone 'utc')::date as extra_date
  ), agenda_rows as materialized (
    select agenda.*
    from params
    cross join lateral public.daily_agenda_for(params.main_date) agenda
    where agenda.slot = 'main'
    union all
    select agenda.*
    from params
    cross join lateral public.daily_agenda_for(params.extra_date) agenda
    where agenda.slot = 'extra'
    union all
    select agenda.*
    from params
    cross join lateral public.daily_agenda_for(params.yesterday_date) agenda
    where agenda.slot = 'main'
  ), slot_keys as materialized (
    select
      max(agenda.challenge_date::text || ':' || agenda.pool)
        filter (where agenda.slot = 'main' and agenda.challenge_date = params.main_date) as main_key,
      max(agenda.challenge_date::text || ':' || agenda.pool || ':x')
        filter (where agenda.slot = 'extra' and agenda.challenge_date = params.extra_date) as extra_key,
      max(agenda.day_index)
        filter (where agenda.slot = 'main' and agenda.challenge_date = params.main_date) as main_day_index,
      max(agenda.day_index)
        filter (where agenda.slot = 'extra' and agenda.challenge_date = params.extra_date) as extra_day_index,
      max(agenda.day_index)
        filter (where agenda.slot = 'main' and agenda.challenge_date = params.yesterday_date) as yesterday_day_index
    from agenda_rows agenda
    cross join params
  ), ranked_scores as materialized (
    select scores.*,
      row_number() over (
        partition by scores.challenge_key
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
      ) as absolute_rank
    from public.daily_challenge_scores scores
    cross join slot_keys
    where scores.challenge_key in (slot_keys.main_key, slot_keys.extra_key)
      and scores.verified is distinct from false
  ), main_board as materialized (
    select coalesce(jsonb_agg(to_jsonb(ranked_scores) - 'absolute_rank' order by absolute_rank), '[]'::jsonb) as rows
    from ranked_scores cross join slot_keys
    where ranked_scores.challenge_key = slot_keys.main_key and ranked_scores.absolute_rank <= 10
  ), extra_board as materialized (
    select coalesce(jsonb_agg(to_jsonb(ranked_scores) - 'absolute_rank' order by absolute_rank), '[]'::jsonb) as rows
    from ranked_scores cross join slot_keys
    where ranked_scores.challenge_key = slot_keys.extra_key and ranked_scores.absolute_rank <= 10
  ), own_main as materialized (
    select to_jsonb(ranked_scores) - 'absolute_rank' as row
    from ranked_scores cross join slot_keys
    where ranked_scores.challenge_key = slot_keys.main_key and ranked_scores.user_id = p_user
    limit 1
  ), own_extra as materialized (
    select to_jsonb(ranked_scores) - 'absolute_rank' as row
    from ranked_scores cross join slot_keys
    where ranked_scores.challenge_key = slot_keys.extra_key and ranked_scores.user_id = p_user
    limit 1
  ), classic_champion as materialized (
    select to_jsonb(champion) as row
    from public.daily_challenge_classic_champion() champion
    limit 1
  ), main_duel as materialized (
    select coalesce(jsonb_agg(to_jsonb(result)), '[]'::jsonb) as rows
    from slot_keys
    cross join lateral public.daily_duel_result(slot_keys.main_day_index, 'main') result
  ), extra_duel as materialized (
    select coalesce(jsonb_agg(to_jsonb(result)), '[]'::jsonb) as rows
    from slot_keys
    cross join lateral public.daily_duel_result(slot_keys.extra_day_index, 'extra') result
  ), yesterday_duel as materialized (
    select coalesce(jsonb_agg(to_jsonb(result)), '[]'::jsonb) as rows
    from slot_keys
    cross join lateral public.daily_duel_result(slot_keys.yesterday_day_index, 'main') result
  ), trophy as materialized (
    select to_jsonb(room) as row
    from public.trophy_room room
    where room.user_id = p_user
    limit 1
  )
  select jsonb_build_object(
    'day_key', v_day::text,
    'agenda', coalesce((select jsonb_agg(to_jsonb(agenda_rows)) from agenda_rows), '[]'::jsonb),
    'classic_champion', (select row from classic_champion),
    'duel_results', jsonb_build_object(
      'yesterday', (select rows from yesterday_duel),
      'main', (select rows from main_duel),
      'extra', (select rows from extra_duel)
    ),
    'slots', jsonb_build_object(
      'main', jsonb_build_object(
        'challenge_key', slot_keys.main_key,
        'attempts_used', case when slot_keys.main_key is null then null
          else public.daily_challenge_attempts_used(slot_keys.main_key) end,
        'board', jsonb_build_object(
          'rows', (select rows from main_board),
          'own_row', (select row from own_main)
        )
      ),
      'extra', jsonb_build_object(
        'challenge_key', slot_keys.extra_key,
        'attempts_used', case when slot_keys.extra_key is null then null
          else public.daily_challenge_attempts_used(slot_keys.extra_key) end,
        'board', jsonb_build_object(
          'rows', (select rows from extra_board),
          'own_row', (select row from own_extra)
        )
      )
    ),
    'trophy_room', (select row from trophy)
  ) into v_snapshot
  from slot_keys;

  return v_snapshot;
end;
$$;

revoke execute on function public.daily_home_snapshot(uuid, text) from public;
grant execute on function public.daily_home_snapshot(uuid, text) to anon, authenticated, service_role;

commit;
