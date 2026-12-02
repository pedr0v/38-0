-- Keep the current ranking responsive after the season-window abstraction.
-- The explicit window lets PostgreSQL retain the established ranking plan.

create or replace function public.multiplayer_current_season_window()
returns table (
  season_start timestamptz,
  season_end timestamptz,
  season_key text
)
language sql
stable
set search_path = public
as $$
  with anchors as (
    select
      '2026-08-06T18:29:39Z'::timestamptz as legacy_start,
      '2026-08-22T03:00:00Z'::timestamptz as midnight_anchor
  ), season_window as (
    select anchors.legacy_start,
      anchors.midnight_anchor,
      case
        when now() < anchors.midnight_anchor then anchors.legacy_start
        else anchors.midnight_anchor
          + floor(
              extract(epoch from (now() - anchors.midnight_anchor))
                / extract(epoch from interval '15 days')
            )::integer * interval '15 days'
      end as season_start
    from anchors
  )
  select season_window.season_start,
    case
      when season_window.season_start = season_window.legacy_start
        then season_window.midnight_anchor
      else season_window.season_start + interval '15 days'
    end as season_end,
    to_char(
      season_window.season_start at time zone 'America/Sao_Paulo',
      'YYYY-MM-DD'
    ) as season_key
  from season_window;
$$;

revoke execute on function public.multiplayer_current_season_window() from public;
grant execute on function public.multiplayer_current_season_window() to anon, authenticated;

create or replace function public.multiplayer_season_ranking(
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
  rooms_played bigint,
  families_played bigint,
  passport_complete boolean,
  season_key text,
  season_ends_at timestamptz
)
language sql
security definer
set search_path = public
set statement_timeout = '15s'
as $$
  with params as (
    select greatest(1, least(coalesce($1, 20), 100))::bigint as limit_value,
      $2::uuid as caller_id,
      greatest(0, least(coalesce($3, 0), 980))::bigint as offset_value
  ), ranked as materialized (
    select ranking.*
    from public.multiplayer_season_ranking_rows() ranking
  ), page_rows as (
    select ranked.* from ranked
    order by ranked.rank
    limit (select limit_value from params)
    offset (select offset_value from params)
  ), caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null
      and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select combined.*
  from (
    select page_rows.* from page_rows
    union all
    select caller_row.* from caller_row
  ) combined
  order by combined.rank;
$$;

revoke execute on function public.multiplayer_season_ranking(integer, uuid, integer)
  from public;
grant execute on function public.multiplayer_season_ranking(integer, uuid, integer)
  to anon, authenticated;

alter function public.multiplayer_previous_season_ranking(integer, uuid, integer)
  set statement_timeout = '15s';
alter function public.award_multiplayer_season_rewards()
  set statement_timeout = '0';
