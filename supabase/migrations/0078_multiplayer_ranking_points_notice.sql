-- Let the multiplayer edge function snapshot a group of players' current
-- overall-ranking totals before and after it persists a room result. Reusing the
-- set-based ranking source keeps the notice on the exact same scoring, weekly decay
-- and flooring contract as the public leaderboard without recalculating it per user.

create or replace function public.multiplayer_ranking_totals_for_users(user_ids uuid[])
returns table (
  user_id uuid,
  total_points bigint
)
language sql
security definer
set search_path = public
as $$
  with requested as (
    select distinct requested_id as user_id
    from unnest((coalesce($1, '{}'::uuid[]))[1:100]) as requested_id
    where requested_id is not null
  )
  select
    requested.user_id,
    coalesce(current_total.total_points, 0)::bigint as total_points
  from requested
  left join public.multiplayer_overall_ranking_rows('all') as current_total
    on current_total.user_id = requested.user_id;
$$;

revoke all on function public.multiplayer_ranking_totals_for_users(uuid[]) from public;
grant execute on function public.multiplayer_ranking_totals_for_users(uuid[]) to service_role;
