-- Freeze the pre-Passport points leaderboard. The active leaderboard is now the seasonal
-- Season; this archive stays immutable and matches the placement medals awarded in 0081.

create table if not exists public.multiplayer_classic_ranking_snapshot (
  user_id uuid primary key references auth.users(id) on delete cascade,
  rank bigint not null check (rank > 0),
  display_name text not null,
  is_member boolean not null,
  total_points bigint not null,
  titles bigint not null,
  rooms_played bigint not null,
  season_key text not null default 'pre-passport-v3',
  frozen_at timestamptz not null default '2026-08-06T18:29:39Z'::timestamptz
);

create index if not exists multiplayer_classic_ranking_snapshot_rank_idx
  on public.multiplayer_classic_ranking_snapshot (rank);

alter table public.multiplayer_classic_ranking_snapshot enable row level security;
revoke all on table public.multiplayer_classic_ranking_snapshot from anon, authenticated;

-- Reproduce the old GERAL board exactly, with one addition only: ignore results persisted after
-- the public rework instant. This is the sole source of truth for Classic Era medals.
with ranked_results as (
  select results.*,
    rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank
  from public.multiplayer_results results
  where results.engine_version >= 2
    and results.human_count is not null
),
eligible as (
  select results.*,
    date_trunc('week', results.created_at at time zone 'America/Sao_Paulo') as scoring_week,
    case
      when results.created_at >= '2026-07-31T23:00:00Z'::timestamptz then
        public.multiplayer_v4_result_score(
          results.human_rank, results.human_count, results.final_rank,
          results.wins, results.draws, results.losses, results.gf, results.ga,
          results.camp_pts, results.camp_max_pts,
          results.top_scorer, results.top_assister, results.best_squad
        )
      else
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
  where results.created_at < '2026-08-06T18:29:39Z'::timestamptz
    and results.server_verified is true
    and results.human_count >= 4
),
tiered as (
  select eligible.*,
    row_number() over (
      partition by eligible.user_id, eligible.scoring_week
      order by eligible.raw_points desc, eligible.created_at asc, eligible.id asc
    ) as weekly_slot
  from eligible
),
legacy_scoped as (
  select results.*
  from public.multiplayer_results results
  where results.created_at < '2026-08-06T18:29:39Z'::timestamptz
    and results.server_verified is true
    and results.engine_version >= 2
    and results.human_count is null
),
post_cutoff_totals as (
  select tiered.user_id,
    floor(sum(
      tiered.raw_points
        * power(0.5::numeric, floor((tiered.weekly_slot - 1)::numeric / 10::numeric))
    ))::bigint as total_points
  from tiered
  group by tiered.user_id
),
legacy_totals as (
  select legacy_scoped.user_id,
    least(sum(legacy_scoped.points)::bigint, 50::bigint) as total_points
  from legacy_scoped
  group by legacy_scoped.user_id
),
activity as (
  select tiered.user_id, tiered.display_name, tiered.is_member, tiered.final_rank,
    tiered.created_at, tiered.id, tiered.human_count
  from tiered
  union all
  select legacy_scoped.user_id, legacy_scoped.display_name, legacy_scoped.is_member,
    legacy_scoped.final_rank, legacy_scoped.created_at, legacy_scoped.id,
    legacy_scoped.human_count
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
  )::bigint as rank,
  totals.user_id, latest_profile.display_name, latest_profile.is_member,
  totals.total_points, totals.titles, totals.rooms_played
  from totals join latest_profile using (user_id)
)
insert into public.multiplayer_classic_ranking_snapshot (
  user_id, rank, display_name, is_member, total_points, titles, rooms_played
)
select user_id, rank, display_name, is_member, total_points, titles, rooms_played
from ranked
on conflict (user_id) do update set
  rank = excluded.rank,
  display_name = excluded.display_name,
  is_member = excluded.is_member,
  total_points = excluded.total_points,
  titles = excluded.titles,
  rooms_played = excluded.rooms_played;

-- 0080 opened the first season at local midnight. The actual public cutover is the launch
-- commit time, so rooms played earlier on launch day belong to the archived Classic Era.
do $migration$
declare
  old_cutover constant text := '2026-08-06T03:00:00Z';
  launch_cutover constant text := '2026-08-06T18:29:39Z';
  function_name text;
  definition text;
begin
  foreach function_name in array array[
    'public.multiplayer_season_ranking(integer,uuid,integer)',
    'public.multiplayer_passport_status()'
  ] loop
    select pg_get_functiondef(function_name::regprocedure) into definition;
    if position(old_cutover in definition) > 0 then
      execute replace(definition, old_cutover, launch_cutover);
    elsif position(launch_cutover in definition) = 0 then
      raise exception 'unexpected multiplayer season cutover in %', function_name;
    end if;
  end loop;
end
$migration$;

-- Keep the launch medals aligned with the frozen table. Existing award ids are updated in
-- place so an already-equipped frame remains equipped; newly eligible players receive one.
update public.multiplayer_medal_awards awards
set medal_key = case
      when snapshot.rank = 1 then 'v3_champion'
      when snapshot.rank = 2 then 'v3_runner_up'
      when snapshot.rank = 3 then 'v3_third_place'
      when snapshot.rank = 4 then 'v3_fourth_place'
      when snapshot.rank = 5 then 'v3_fifth_place'
      when snapshot.rank <= 10 then 'v3_top_10'
      when snapshot.rank <= 100 then 'v3_top_100'
      else 'v3_participant'
    end,
    final_rank = snapshot.rank::integer
from public.multiplayer_classic_ranking_snapshot snapshot
where awards.user_id = snapshot.user_id
  and awards.season_key = 'pre-passport-v3';

insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank)
select snapshot.user_id,
  case
    when snapshot.rank = 1 then 'v3_champion'
    when snapshot.rank = 2 then 'v3_runner_up'
    when snapshot.rank = 3 then 'v3_third_place'
    when snapshot.rank = 4 then 'v3_fourth_place'
    when snapshot.rank = 5 then 'v3_fifth_place'
    when snapshot.rank <= 10 then 'v3_top_10'
    when snapshot.rank <= 100 then 'v3_top_100'
    else 'v3_participant'
  end,
  'pre-passport-v3',
  snapshot.rank::integer
from public.multiplayer_classic_ranking_snapshot snapshot
where not exists (
  select 1 from public.multiplayer_medal_awards awards
  where awards.user_id = snapshot.user_id
    and awards.season_key = 'pre-passport-v3'
);

insert into public.multiplayer_medal_loadouts (user_id, award_id)
select awards.user_id, awards.id
from public.multiplayer_medal_awards awards
where awards.season_key = 'pre-passport-v3'
on conflict (user_id) do nothing;

create or replace function public.multiplayer_classic_ranking(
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
      greatest(1, least(coalesce($1, 20), 100))::bigint as limit_value,
      $2::uuid as caller_id,
      greatest(0, least(coalesce($3, 0), 980))::bigint as offset_value
  ),
  page_rows as (
    select snapshot.rank, snapshot.user_id, snapshot.display_name, snapshot.is_member,
      snapshot.total_points, snapshot.titles, snapshot.rooms_played
    from public.multiplayer_classic_ranking_snapshot snapshot cross join params
    order by snapshot.rank
    limit (select params.limit_value from params)
    offset (select params.offset_value from params)
  ),
  caller_row as (
    select snapshot.rank, snapshot.user_id, snapshot.display_name, snapshot.is_member,
      snapshot.total_points, snapshot.titles, snapshot.rooms_played
    from public.multiplayer_classic_ranking_snapshot snapshot cross join params
    where params.caller_id is not null
      and snapshot.user_id = params.caller_id
      and (
        snapshot.rank <= params.offset_value
        or snapshot.rank > params.offset_value + params.limit_value
      )
  )
  select * from page_rows union all select * from caller_row order by rank;
$$;

revoke execute on function public.multiplayer_classic_ranking(integer, uuid, integer) from public;
grant execute on function public.multiplayer_classic_ranking(integer, uuid, integer) to anon, authenticated;
