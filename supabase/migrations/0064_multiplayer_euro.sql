-- Multiplayer Euro competition and ranking capacity.

do $$
begin
  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_competition_check;
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_competition_check check (
      competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro')
    );

  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_check;
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_check check (
      (competition = 'worldcup' and capacity = 48 and league = 'selecoes' and mode = 'worldcup') or
      (competition = 'worldcup2026' and capacity = 48 and league = 'wc2026' and mode = 'worldcup') or
      (competition = 'brasileirao' and capacity = 20 and league = 'brasileirao' and mode = 'roundRobin') or
      (competition = 'brasileirao2026' and capacity = 20 and league = 'brasileirao2026' and mode = 'roundRobin') or
      (competition = 'english' and capacity = 20 and league = 'english' and mode = 'roundRobin') or
      (competition = 'champions' and capacity = 36 and league = 'champions' and mode = 'champions') or
      (competition = 'libertadores' and capacity = 32 and league = 'libertadores' and mode = 'libertadores') or
      (competition = 'euro' and capacity = 24 and league = 'euro' and mode = 'euro')
    );

  alter table public.multiplayer_results
    drop constraint if exists multiplayer_results_competition_check;
  alter table public.multiplayer_results
    add constraint multiplayer_results_competition_check check (
      competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro')
    );
end $$;

create or replace function public.multiplayer_overall_ranking(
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
  titles bigint,
  rooms_played bigint
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case when coalesce($1, 'all') in ('all', 'month', 'week', 'day') then coalesce($1, 'all') else 'all' end as period_name,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  post_cutoff_eligible as (
    select results.*,
      date_trunc('week', results.created_at at time zone 'America/Sao_Paulo') as scoring_week,
      -- Keep this capacity CASE in sync with ROOM_SIZES in supabase/functions/multiplayer-room/index.ts.
      public.multiplayer_result_points(results.final_rank)::numeric
        * 30::numeric
        * power(
            least(
              greatest(results.human_count - 1, 0)::numeric
                / greatest(
                    (case results.competition
                      when 'worldcup' then 48
                      when 'worldcup2026' then 48
                      when 'brasileirao' then 20
                      when 'brasileirao2026' then 20
                      when 'english' then 20
                      when 'champions' then 36
                      when 'libertadores' then 32
                      when 'euro' then 24
                      else 48
                    end) - 1,
                    1
                  )::numeric,
              1::numeric
            ),
            2::numeric
          ) as raw_points
    from public.multiplayer_results results
    where results.server_verified is true
      and results.engine_version >= 2
      and results.human_count is not null
      and results.human_count >= 4
  ),
  post_cutoff_tiered as (
    select post_cutoff_eligible.*,
      row_number() over (
        partition by post_cutoff_eligible.user_id, post_cutoff_eligible.scoring_week
        order by post_cutoff_eligible.raw_points desc,
          post_cutoff_eligible.created_at asc, post_cutoff_eligible.id asc
      ) as rn
    from post_cutoff_eligible
  ),
  post_cutoff_scoped as (
    select post_cutoff_tiered.*
    from post_cutoff_tiered cross join params
    where params.period_name = 'all'
      or (params.period_name = 'day'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
      or (params.period_name = 'week'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
      or (params.period_name = 'month'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
  ),
  legacy_scoped as (
    select results.*
    from public.multiplayer_results results cross join params
    where params.period_name = 'all'
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count is null
  ),
  post_cutoff_totals as (
    select post_cutoff_scoped.user_id,
      -- Floor once after the numeric sum so fractional room credit is deterministic and no
      -- per-room rounding can accumulate differently across equivalent result sets.
      floor(sum(
        post_cutoff_scoped.raw_points
        * power(0.5::numeric, floor((post_cutoff_scoped.rn - 1)::numeric / 10::numeric))
      ))::bigint as total_points
    from post_cutoff_scoped
    group by post_cutoff_scoped.user_id
  ),
  legacy_totals as (
    select legacy_scoped.user_id,
      least(sum(legacy_scoped.points)::bigint, 50::bigint) as total_points
    from legacy_scoped
    group by legacy_scoped.user_id
  ),
  activity as (
    select post_cutoff_scoped.user_id, post_cutoff_scoped.display_name,
      post_cutoff_scoped.is_member, post_cutoff_scoped.final_rank,
      post_cutoff_scoped.created_at, post_cutoff_scoped.id, post_cutoff_scoped.human_count
    from post_cutoff_scoped
    union all
    select legacy_scoped.user_id, legacy_scoped.display_name,
      legacy_scoped.is_member, legacy_scoped.final_rank,
      legacy_scoped.created_at, legacy_scoped.id, legacy_scoped.human_count
    from legacy_scoped
  ),
  totals as (
    select activity.user_id,
      (coalesce(post_cutoff_totals.total_points, 0)
        + coalesce(legacy_totals.total_points, 0))::bigint as total_points,
      count(*) filter (where activity.final_rank = 1
        and activity.human_count is not null)::bigint as titles,
      count(*) filter (where activity.human_count is not null)::bigint as rooms_played
    from activity
    left join post_cutoff_totals on post_cutoff_totals.user_id = activity.user_id
    left join legacy_totals on legacy_totals.user_id = activity.user_id
    group by activity.user_id, post_cutoff_totals.total_points, legacy_totals.total_points
  ),
  latest_profile as (
    select distinct on (activity.user_id)
      activity.user_id, activity.display_name, activity.is_member
    from activity
    order by activity.user_id, activity.created_at desc, activity.id desc
  ),
  ranked as (
    select row_number() over (
      order by totals.total_points desc, totals.titles desc, totals.rooms_played asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, latest_profile.display_name, latest_profile.is_member,
    totals.total_points, totals.titles, totals.rooms_played
    from totals join latest_profile on latest_profile.user_id = totals.user_id
  ),
  page_rows as (
    select ranked.*
    from ranked
    order by ranked.rank
    limit (select params.limit_value from params)
    offset (select params.offset_value from params)
  ),
  caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select * from page_rows union all select * from caller_row order by rank;
$$;

revoke execute on function public.multiplayer_overall_ranking(text, integer, uuid, integer) from public;
grant execute on function public.multiplayer_overall_ranking(text, integer, uuid, integer) to anon, authenticated;
