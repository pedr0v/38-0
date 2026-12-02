-- Persist tournament results before ephemeral multiplayer rooms are pruned.
-- Rank semantics:
--   1 = champion
--   2 = runner-up, or league runner-up
--   3-4 = semifinalists, or league third/fourth
--   5+ = earlier knockout eliminations, group/league finishes, or lower league places

create or replace function public.multiplayer_result_points(final_rank_value integer)
returns integer
language sql
immutable
strict
as $$
  select case
    when final_rank_value = 1 then 5
    when final_rank_value = 2 then 3
    when final_rank_value between 3 and 4 then 1
    else 0
  end
$$;

create table if not exists public.multiplayer_results (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null,
  room_code text not null,
  competition text not null check (competition in ('worldcup', 'brasileirao', 'champions')),
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null,
  is_member boolean not null default false,
  final_rank integer not null check (final_rank >= 1),
  points integer generated always as (public.multiplayer_result_points(final_rank)) stored,
  created_at timestamptz not null default now(),
  unique (room_id, user_id),
  check (char_length(room_code) between 1 and 16)
);

create index if not exists multiplayer_results_period_idx
  on public.multiplayer_results (created_at desc, points desc);
create index if not exists multiplayer_results_user_idx
  on public.multiplayer_results (user_id, created_at desc);

alter table public.multiplayer_results enable row level security;

drop policy if exists "multiplayer results readable" on public.multiplayer_results;
create policy "multiplayer results readable" on public.multiplayer_results
  for select using (true);

revoke all on table public.multiplayer_results from anon, authenticated;
grant select on table public.multiplayer_results to anon, authenticated;

create or replace function public.multiplayer_overall_ranking(
  period text default 'all',
  limit_n integer default 20,
  caller uuid default null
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
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  scoped as (
    select results.*
    from public.multiplayer_results results
    cross join params
    where params.period_name = 'all'
       or (params.period_name = 'day' and (results.created_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
       or (
         params.period_name = 'week'
         and (results.created_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
         and (results.created_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7
       )
       or (
         params.period_name = 'month'
         and (results.created_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
         and (results.created_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date
       )
  ),
  totals as (
    select
      scoped.user_id,
      sum(scoped.points)::bigint as total_points,
      count(*) filter (where scoped.final_rank = 1)::bigint as titles,
      count(*)::bigint as rooms_played
    from scoped
    group by scoped.user_id
  ),
  latest_profile as (
    select distinct on (scoped.user_id)
      scoped.user_id,
      scoped.display_name,
      scoped.is_member
    from scoped
    order by
      scoped.user_id,
      scoped.created_at desc,
      scoped.id desc
  ),
  ranked as (
    select
      row_number() over (
        order by
          totals.total_points desc,
          totals.titles desc,
          totals.rooms_played asc,
          latest_profile.display_name asc,
          totals.user_id asc
      ) as rank,
      totals.user_id,
      latest_profile.display_name,
      latest_profile.is_member,
      totals.total_points,
      totals.titles,
      totals.rooms_played
    from totals
    join latest_profile on latest_profile.user_id = totals.user_id
  ),
  top_rows as (
    select ranked.*
    from ranked
    cross join params
    where ranked.rank <= params.limit_value
  ),
  caller_row as (
    select ranked.*
    from ranked
    cross join params
    where params.caller_id is not null
      and ranked.user_id = params.caller_id
      and ranked.rank > params.limit_value
  )
  select *
  from top_rows
  union all
  select *
  from caller_row
  order by rank;
$$;

revoke execute on function public.multiplayer_overall_ranking(text, integer, uuid) from public;
grant execute on function public.multiplayer_overall_ranking(text, integer, uuid) to anon, authenticated;
