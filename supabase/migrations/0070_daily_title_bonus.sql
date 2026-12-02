-- Daily Challenge title bonus, forward-only.
-- From the 2026-08-01 challenge on, winning the campaign adds +50 points and an
-- unbeaten title (zero losses) adds +100 instead. Earlier challenges are untouched:
-- the bonus is computed in the ranking from won_title/losses, never stored.

create or replace function public.daily_challenge_overall_ranking(
  period text default 'all',
  limit_n integer default 20,
  caller uuid default null,
  offset_n integer default 0
)
returns table (
  rank bigint,
  user_id uuid,
  display_name text,
  is_member boolean,
  total_points bigint,
  goal_difference bigint,
  wins bigint,
  challenges_played bigint,
  titles bigint
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case
        when coalesce($1, 'all') in ('all', 'classic', 'month', 'week', 'day')
          then coalesce($1, 'all')
        else 'all'
      end as period_name,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value,
      date '2026-07-17' as era_start_sp,
      -- Title bonus era: winning the daily campaign pays +50, unbeaten +100 (not stacked).
      -- Forward-only from the August challenges; July scores keep their raw points.
      date '2026-08-01' as title_bonus_start_sp,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      -- PostgreSQL date_trunc('week', ...) starts on Monday, matching ISO weeks.
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  scoped as (
    select scores.*
    from public.daily_challenge_scores scores
    cross join params
    where (params.period_name = 'all' and scores.challenge_date >= params.era_start_sp)
       or (params.period_name = 'classic' and scores.challenge_date < params.era_start_sp)
       or (params.period_name = 'day' and scores.challenge_date = params.today_sp)
       or (
         params.period_name = 'week'
         and scores.challenge_date >= params.week_start_sp
         and scores.challenge_date < params.week_start_sp + 7
       )
       or (
         params.period_name = 'month'
         and scores.challenge_date >= params.month_start_sp
         and scores.challenge_date < (params.month_start_sp + interval '1 month')::date
       )
  ),
  totals as (
    select
      scoped.user_id,
      (sum(scoped.points) + sum(
        case
          when scoped.challenge_date >= (select params2.title_bonus_start_sp from params params2) and scoped.won_title
            then case when scoped.losses = 0 then 100 else 50 end
          else 0
        end
      ))::bigint as total_points,
      sum(scoped.goal_difference)::bigint as goal_difference,
      sum(scoped.wins)::bigint as wins,
      count(*)::bigint as challenges_played,
      count(*) filter (where scoped.won_title)::bigint as titles,
      bool_or(scoped.is_member)::boolean as is_member
    from scoped
    group by scoped.user_id
  ),
  latest_profile as (
    select distinct on (scoped.user_id)
      scoped.user_id,
      scoped.display_name
    from scoped
    order by
      scoped.user_id,
      scoped.challenge_date desc,
      coalesce(scoped.updated_at, scoped.created_at) desc,
      scoped.created_at desc,
      scoped.challenge_key desc
  ),
  ranked as (
    select
      row_number() over (
        order by
          totals.total_points desc,
          totals.goal_difference desc,
          totals.wins desc,
          totals.titles desc,
          totals.challenges_played asc,
          latest_profile.display_name asc,
          totals.user_id asc
      ) as rank,
      totals.user_id,
      latest_profile.display_name,
      totals.is_member,
      totals.total_points,
      totals.goal_difference,
      totals.wins,
      totals.challenges_played,
      totals.titles
    from totals
    join latest_profile on latest_profile.user_id = totals.user_id
  ),
  page_rows as (
    select ranked.*
    from ranked
    order by ranked.rank
    limit (select params.limit_value from params)
    offset (select params.offset_value from params)
  ),
  caller_row as (
    select ranked.*
    from ranked
    cross join params
    where params.caller_id is not null
      and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select *
  from page_rows
  union all
  select *
  from caller_row
  order by rank;
$$;

revoke execute on function public.daily_challenge_overall_ranking(text, integer, uuid, integer) from public;
grant execute on function public.daily_challenge_overall_ranking(text, integer, uuid, integer) to anon, authenticated;
