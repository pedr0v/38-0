-- Supabase security advisor hardening.
-- Recreate helper functions with a fixed search_path and remove browser RPC access
-- to pending rating suggestions now served through the admin-members Edge Function.

create or replace function public.daily_challenge_score_rank_value(
  p_points integer,
  p_goal_difference integer,
  p_wins integer,
  p_won_title boolean,
  p_is_perfect boolean,
  p_final_position integer,
  p_losses integer,
  p_draws integer
) returns integer[]
language sql
immutable
set search_path = public
as $$
  select array[
    p_points,
    p_goal_difference,
    p_wins,
    case when p_won_title then 1 else 0 end,
    case when p_is_perfect then 1 else 0 end,
    case when p_final_position is null then 0 else 1000 - p_final_position end,
    -p_losses,
    -p_draws
  ];
$$;

create or replace function public.keep_best_daily_challenge_score()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.daily_challenge_score_rank_value(
    new.points,
    new.goal_difference,
    new.wins,
    new.won_title,
    new.is_perfect,
    new.final_position,
    new.losses,
    new.draws
  ) <= public.daily_challenge_score_rank_value(
    old.points,
    old.goal_difference,
    old.wins,
    old.won_title,
    old.is_perfect,
    old.final_position,
    old.losses,
    old.draws
  ) then
    return old;
  end if;

  new.id = old.id;
  new.user_id = old.user_id;
  new.challenge_key = old.challenge_key;
  new.challenge_date = old.challenge_date;
  new.pool = old.pool;
  new.daily_number = old.daily_number;
  new.league = old.league;
  new.mode = old.mode;
  new.created_at = old.created_at;
  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.multiplayer_result_points(final_rank_value integer)
returns integer
language sql
immutable
strict
set search_path = public
as $$
  select case
    when final_rank_value = 1 then 5
    when final_rank_value = 2 then 3
    when final_rank_value between 3 and 4 then 1
    else 0
  end
$$;

create or replace function public.pending_rating_suggestions()
returns table (
  id uuid,
  user_id uuid,
  pool text,
  team text,
  player text,
  suggested_overall integer,
  reason text,
  status text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if lower(coalesce(auth.jwt() ->> 'email', '')) <> 'admin@example.invalid' then
    raise exception 'admin access required' using errcode = '42501';
  end if;

  return query
  select
    rating_suggestions.id,
    rating_suggestions.user_id,
    rating_suggestions.pool,
    rating_suggestions.team,
    rating_suggestions.player,
    rating_suggestions.suggested_overall,
    rating_suggestions.reason,
    rating_suggestions.status,
    rating_suggestions.created_at
  from public.rating_suggestions
  where rating_suggestions.status = 'pending'
  order by rating_suggestions.created_at asc
  limit 200;
end;
$$;

comment on function public.pending_rating_suggestions()
  is 'Deprecated for browser use; admin-members returns pending rating suggestions after server-side admin JWT validation.';

revoke execute on function public.pending_rating_suggestions() from public;
revoke execute on function public.pending_rating_suggestions() from anon;
revoke execute on function public.pending_rating_suggestions() from authenticated;
