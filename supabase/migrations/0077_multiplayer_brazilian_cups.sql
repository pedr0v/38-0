-- Brasileirão Mata-Mata and Copa do Brasil multiplayer competitions.

do $$
begin
  -- Build and validate the wider checks under temporary names first. VALIDATE CONSTRAINT uses a
  -- lighter lock than validating during ADD CONSTRAINT, so live room/result writes can continue
  -- while PostgreSQL scans the existing rows. The final name swap is metadata-only.
  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_competition_check_v2;
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_competition_check_v2 check (
      competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro')
    ) not valid;
  alter table public.multiplayer_rooms
    validate constraint multiplayer_rooms_competition_check_v2;

  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_check_v2;
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_check_v2 check (
      (competition = 'worldcup' and capacity = 48 and league = 'selecoes' and mode = 'worldcup') or
      (competition = 'worldcup2026' and capacity = 48 and league = 'wc2026' and mode = 'worldcup') or
      (competition = 'brasileirao' and capacity = 20 and league = 'brasileirao' and mode = 'roundRobin') or
      (competition = 'brasileirao_knockout' and capacity = 26 and league = 'brasileirao' and mode = 'knockout2002') or
      (competition = 'copadobrasil' and capacity = 64 and league = 'brasileirao' and mode = 'copadobrasil') or
      (competition = 'brasileirao2026' and capacity = 20 and league = 'brasileirao2026' and mode = 'roundRobin') or
      (competition = 'english' and capacity = 20 and league = 'english' and mode = 'roundRobin') or
      (competition = 'champions' and capacity = 36 and league = 'champions' and mode = 'champions') or
      (competition = 'libertadores' and capacity = 32 and league = 'libertadores' and mode = 'libertadores') or
      (competition = 'euro' and capacity = 24 and league = 'euro' and mode = 'euro')
    ) not valid;
  alter table public.multiplayer_rooms
    validate constraint multiplayer_rooms_check_v2;

  alter table public.multiplayer_results
    drop constraint if exists multiplayer_results_competition_check_v2;
  alter table public.multiplayer_results
    add constraint multiplayer_results_competition_check_v2 check (
      competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro')
    ) not valid;
  alter table public.multiplayer_results
    validate constraint multiplayer_results_competition_check_v2;

  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_competition_check;
  alter table public.multiplayer_rooms
    rename constraint multiplayer_rooms_competition_check_v2 to multiplayer_rooms_competition_check;
  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_check;
  alter table public.multiplayer_rooms
    rename constraint multiplayer_rooms_check_v2 to multiplayer_rooms_check;
  alter table public.multiplayer_results
    drop constraint if exists multiplayer_results_competition_check;
  alter table public.multiplayer_results
    rename constraint multiplayer_results_competition_check_v2 to multiplayer_results_competition_check;
end $$;

-- One set-based source of truth for overall totals. The public paginated RPC below and the
-- service-role end-of-room snapshot both read this function, so a 64-player room still performs
-- one ranking calculation rather than one full calculation per player.
create or replace function public.multiplayer_overall_ranking_rows(
  period text default 'all'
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
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank
    from public.multiplayer_results results
    where results.engine_version >= 2
      and results.human_count is not null
  ),
  post_cutoff_eligible as (
    select results.*,
      date_trunc('week', results.created_at at time zone 'America/Sao_Paulo') as scoring_week,
      case
        -- v3 is forward-only. It values the player's finish among the humans who actually joined,
        -- so scarce humans are no longer punished differently just because the format has more CPUs.
        when results.created_at >= '2026-07-31T23:00:00Z'::timestamptz then
          public.multiplayer_result_points(results.human_rank)::numeric
            * 30::numeric
            * v3.human_factor
            * v3.quality_multiplier
            * case
                when v3.aproveitamento = 1::numeric and results.final_rank = 1 then 1.20::numeric
                when results.losses = 0
                  and coalesce(results.wins, 0) + coalesce(results.draws, 0) + coalesce(results.losses, 0) > 0
                  then 1.05::numeric
                else 1::numeric
              end
            + case when results.top_scorer is true then 4::numeric * v3.human_factor else 0::numeric end
            + case when results.top_assister is true then 3::numeric * v3.human_factor else 0::numeric end
            + case when results.best_squad is true then 2::numeric * v3.human_factor else 0::numeric end
        else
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
                          when 'brasileirao_knockout' then 26
                          when 'copadobrasil' then 64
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
              )
      end as raw_points
    from ranked_results results
    cross join lateral (
      select
        least(results.human_count - 1, 19)::numeric / 19::numeric
          + 0.5::numeric * greatest(results.human_count - 20, 0)::numeric / 28::numeric as human_factor,
        case
          when results.camp_pts is null
            or results.camp_max_pts is null
            or results.camp_max_pts <= 0
            or results.wins is null
            or results.draws is null
            or results.losses is null
            or results.gf is null
            or results.ga is null
            or results.wins + results.draws + results.losses <= 0
            then 1::numeric
          else 0.85::numeric
            + 0.25::numeric * least(greatest(
                results.camp_pts::numeric / nullif(results.camp_max_pts, 0),
                0::numeric
              ), 1::numeric)
            + 0.03::numeric * least(greatest(
                (results.gf - results.ga)::numeric
                  / nullif(results.wins + results.draws + results.losses, 0),
                -1.5::numeric
              ), 1.5::numeric) / 1.5::numeric
        end as quality_multiplier,
        case
          when results.camp_pts is null or results.camp_max_pts is null or results.camp_max_pts <= 0 then null::numeric
          else least(greatest(
            results.camp_pts::numeric / nullif(results.camp_max_pts, 0),
            0::numeric
          ), 1::numeric)
        end as aproveitamento
    ) v3
    where results.server_verified is true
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
  )
  select * from ranked order by rank;
$$;

revoke execute on function public.multiplayer_overall_ranking_rows(text) from public;
grant execute on function public.multiplayer_overall_ranking_rows(text) to service_role;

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
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value
  ),
  ranked as (
    select * from public.multiplayer_overall_ranking_rows($1)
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

create or replace function public.multiplayer_competition_ranking(
  competition text,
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
  total bigint,
  rooms_played bigint
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case
        when coalesce($1, '') in (
          'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout',
          'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro'
        ) then $1
        else null
      end as competition_name,
      case when coalesce($2, 'all') in ('all', 'month', 'week', 'day') then coalesce($2, 'all') else 'all' end as period_name,
      greatest(1, least(coalesce($3, 20), 100))::bigint as limit_value,
      $4::uuid as caller_id,
      greatest(0, least(coalesce($5, 0), 980))::bigint as offset_value,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank
    from public.multiplayer_results results cross join params
    where results.engine_version >= 2
      and results.human_count is not null
      and results.competition = params.competition_name
  ),
  post_cutoff_eligible as (
    select results.*,
      date_trunc('week', results.created_at at time zone 'America/Sao_Paulo') as scoring_week,
      case
        -- v3 is forward-only. It values the player's finish among the humans who actually joined,
        -- so scarce humans are no longer punished differently just because the format has more CPUs.
        when results.created_at >= '2026-07-31T23:00:00Z'::timestamptz then
          public.multiplayer_result_points(results.human_rank)::numeric
            * 30::numeric
            * v3.human_factor
            * v3.quality_multiplier
            * case
                when v3.aproveitamento = 1::numeric and results.final_rank = 1 then 1.20::numeric
                when results.losses = 0
                  and coalesce(results.wins, 0) + coalesce(results.draws, 0) + coalesce(results.losses, 0) > 0
                  then 1.05::numeric
                else 1::numeric
              end
            + case when results.top_scorer is true then 4::numeric * v3.human_factor else 0::numeric end
            + case when results.top_assister is true then 3::numeric * v3.human_factor else 0::numeric end
            + case when results.best_squad is true then 2::numeric * v3.human_factor else 0::numeric end
        else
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
                          when 'brasileirao_knockout' then 26
                          when 'copadobrasil' then 64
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
              )
      end as raw_points
    from ranked_results results
    cross join lateral (
      select
        least(results.human_count - 1, 19)::numeric / 19::numeric
          + 0.5::numeric * greatest(results.human_count - 20, 0)::numeric / 28::numeric as human_factor,
        case
          when results.camp_pts is null
            or results.camp_max_pts is null
            or results.camp_max_pts <= 0
            or results.wins is null
            or results.draws is null
            or results.losses is null
            or results.gf is null
            or results.ga is null
            or results.wins + results.draws + results.losses <= 0
            then 1::numeric
          else 0.85::numeric
            + 0.25::numeric * least(greatest(
                results.camp_pts::numeric / nullif(results.camp_max_pts, 0),
                0::numeric
              ), 1::numeric)
            + 0.03::numeric * least(greatest(
                (results.gf - results.ga)::numeric
                  / nullif(results.wins + results.draws + results.losses, 0),
                -1.5::numeric
              ), 1.5::numeric) / 1.5::numeric
        end as quality_multiplier,
        case
          when results.camp_pts is null or results.camp_max_pts is null or results.camp_max_pts <= 0 then null::numeric
          else least(greatest(
            results.camp_pts::numeric / nullif(results.camp_max_pts, 0),
            0::numeric
          ), 1::numeric)
        end as aproveitamento
    ) v3
    where results.server_verified is true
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
      and results.competition = params.competition_name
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
    totals.total_points as total, totals.rooms_played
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

revoke execute on function public.multiplayer_competition_ranking(text, text, integer, uuid, integer) from public;
grant execute on function public.multiplayer_competition_ranking(text, text, integer, uuid, integer) to anon, authenticated;
