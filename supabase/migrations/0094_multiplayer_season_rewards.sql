-- Close Passport seasons safely, preserve their standings, and award permanent placement frames.
-- Results belong to the season in which the room draft started, so a room may finish across the
-- midnight boundary without moving the players into the next season.

alter table public.multiplayer_results
  add column if not exists season_started_at timestamptz;

create index if not exists multiplayer_results_season_started_idx
  on public.multiplayer_results (season_started_at, server_verified, created_at desc)
  where season_started_at is not null;

create or replace function public.multiplayer_season_window_at(p_at timestamptz)
returns table (
  season_start timestamptz,
  season_end timestamptz,
  season_key text,
  season_number integer
)
language sql
immutable
set search_path = public
as $$
  with anchors as (
    select
      '2026-08-06T18:29:39Z'::timestamptz as legacy_start,
      '2026-08-22T03:00:00Z'::timestamptz as midnight_anchor,
      coalesce($1, '2026-08-06T18:29:39Z'::timestamptz) as requested_at
  ), resolved as (
    select anchors.*,
      case
        when anchors.requested_at < anchors.midnight_anchor then anchors.legacy_start
        else anchors.midnight_anchor
          + floor(
              extract(epoch from (anchors.requested_at - anchors.midnight_anchor))
                / extract(epoch from interval '15 days')
            )::integer * interval '15 days'
      end as resolved_start,
      case
        when anchors.requested_at < anchors.midnight_anchor then 1
        else 2 + floor(
          extract(epoch from (anchors.requested_at - anchors.midnight_anchor))
            / extract(epoch from interval '15 days')
        )::integer
      end as resolved_number
    from anchors
  )
  select resolved.resolved_start,
    case
      when resolved.resolved_number = 1 then resolved.midnight_anchor
      else resolved.resolved_start + interval '15 days'
    end,
    to_char(resolved.resolved_start at time zone 'America/Sao_Paulo', 'YYYY-MM-DD'),
    resolved.resolved_number
  from resolved;
$$;

revoke execute on function public.multiplayer_season_window_at(timestamptz)
  from public, anon, authenticated;
grant execute on function public.multiplayer_season_window_at(timestamptz)
  to anon, authenticated, service_role;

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
  select window_at.season_start, window_at.season_end, window_at.season_key
  from public.multiplayer_season_window_at(now()) window_at;
$$;

revoke execute on function public.multiplayer_current_season_window() from public;
grant execute on function public.multiplayer_current_season_window() to anon, authenticated;

create or replace function public.multiplayer_previous_season_window()
returns table (
  season_start timestamptz,
  season_end timestamptz,
  season_key text,
  season_number integer
)
language sql
stable
set search_path = public
as $$
  with current_window as (
    select * from public.multiplayer_season_window_at(now())
  )
  select previous_window.*
  from current_window
  cross join lateral public.multiplayer_season_window_at(
    current_window.season_start - interval '1 microsecond'
  ) previous_window
  where current_window.season_number > 1;
$$;

revoke all on function public.multiplayer_previous_season_window()
  from public, anon, authenticated;

create or replace function public.multiplayer_season_ranking_rows_for_window(
  p_season_start timestamptz,
  p_season_end timestamptz,
  p_season_key text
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
stable
security definer
set search_path = public
as $$
  with params as (
    select $1 as season_start, $2 as season_end, $3 as season_key
  ), ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank,
      results.competition as family
    from public.multiplayer_results results cross join params
    where coalesce(results.season_started_at, results.created_at) >= params.season_start
      and coalesce(results.season_started_at, results.created_at) < params.season_end
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ), scored as (
    select ranked_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points
    from ranked_results
  ), grouped_families as (
    select scored.user_id, scored.family,
      array_agg(scored.raw_points order by scored.raw_points desc, scored.created_at asc, scored.id asc) as scores,
      array_agg(scored.stars order by scored.raw_points desc, scored.created_at asc, scored.id asc) as stars_flags,
      array_agg(scored.encyclopedia order by scored.raw_points desc, scored.created_at asc, scored.id asc) as encyclopedia_flags,
      count(*)::bigint as rooms_played,
      count(*) filter (where scored.final_rank = 1)::bigint as titles
    from scored
    group by scored.user_id, scored.family
  ), family_totals as (
    select grouped_families.user_id, grouped_families.family,
      floor(decay.contribution_points)::bigint as family_points,
      grouped_families.rooms_played,
      grouped_families.titles,
      decay.normal_completed
        and decay.encyclopedia_completed
        and decay.stars_completed as mastered
    from grouped_families
    cross join lateral public.multiplayer_decay_portfolio(
      grouped_families.scores,
      grouped_families.stars_flags,
      grouped_families.encyclopedia_flags
    ) decay
  ), portfolio as (
    select family_totals.user_id,
      count(*)::bigint as families_played,
      count(*) filter (where mastered) = 10 as passport_complete,
      floor(
        sum(family_points)::numeric
        * case when count(*) filter (where mastered) = 10 then 1.10::numeric else 1::numeric end
      )::bigint as total_points,
      sum(family_totals.rooms_played)::bigint as rooms_played,
      sum(family_totals.titles)::bigint as titles
    from family_totals
    group by family_totals.user_id
  ), latest_profile as (
    select distinct on (scored.user_id)
      scored.user_id, scored.display_name, scored.is_member
    from scored
    order by scored.user_id, scored.created_at desc, scored.id desc
  )
  select row_number() over (
      order by portfolio.total_points desc,
        portfolio.passport_complete desc,
        portfolio.families_played desc,
        portfolio.titles desc,
        portfolio.rooms_played asc,
        latest_profile.display_name asc,
        portfolio.user_id asc
    ) as rank,
    portfolio.user_id,
    latest_profile.display_name,
    latest_profile.is_member,
    portfolio.total_points,
    portfolio.titles,
    portfolio.rooms_played,
    portfolio.families_played,
    portfolio.passport_complete,
    params.season_key,
    params.season_end as season_ends_at
  from portfolio
  join latest_profile on latest_profile.user_id = portfolio.user_id
  cross join params;
$$;

revoke all on function public.multiplayer_season_ranking_rows_for_window(
  timestamptz, timestamptz, text
) from public, anon, authenticated;

create or replace function public.multiplayer_season_ranking_rows()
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
as $$
  select ranking.*
  from public.multiplayer_current_season_window() season_window
  cross join lateral public.multiplayer_season_ranking_rows_for_window(
    season_window.season_start,
    season_window.season_end,
    season_window.season_key
  ) ranking;
$$;

revoke all on function public.multiplayer_season_ranking_rows() from public, anon, authenticated;

create or replace function public.multiplayer_passport_status()
returns table (
  family text,
  best_points bigint,
  second_points bigint,
  third_points bigint,
  contribution_points bigint,
  rooms_played bigint,
  titles bigint,
  normal_completed boolean,
  encyclopedia_completed boolean,
  stars_completed boolean,
  completed boolean,
  mastered boolean,
  season_key text,
  season_ends_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select auth.uid() as user_id,
      season_window.season_start,
      season_window.season_end,
      season_window.season_key
    from public.multiplayer_current_season_window() season_window
  ), families(family) as (
    values
      ('worldcup'), ('worldcup2026'),
      ('brasileirao'), ('brasileirao2026'), ('brasileirao_knockout'), ('copadobrasil'),
      ('english'), ('champions'), ('libertadores'), ('euro')
  ), room_ranked_results as (
    select results.*,
      rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank,
      results.competition as family
    from public.multiplayer_results results cross join params
    where coalesce(results.season_started_at, results.created_at) >= params.season_start
      and coalesce(results.season_started_at, results.created_at) < params.season_end
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ), own_scored as (
    select room_ranked_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points
    from room_ranked_results cross join params
    where params.user_id is not null
      and room_ranked_results.user_id = params.user_id
  ), grouped_families as (
    select own_scored.family,
      array_agg(own_scored.raw_points order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as scores,
      array_agg(own_scored.stars order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as stars_flags,
      array_agg(own_scored.encyclopedia order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as encyclopedia_flags,
      count(*)::bigint as rooms_played,
      count(*) filter (where own_scored.final_rank = 1)::bigint as titles
    from own_scored
    group by own_scored.family
  ), totals as (
    select grouped_families.family,
      floor(coalesce(grouped_families.scores[1], 0::numeric))::bigint as best_points,
      floor(coalesce(grouped_families.scores[2], 0::numeric))::bigint as second_points,
      floor(coalesce(grouped_families.scores[3], 0::numeric))::bigint as third_points,
      floor(decay.contribution_points)::bigint as contribution_points,
      grouped_families.rooms_played,
      grouped_families.titles,
      decay.normal_completed,
      decay.encyclopedia_completed,
      decay.stars_completed
    from grouped_families
    cross join lateral public.multiplayer_decay_portfolio(
      grouped_families.scores,
      grouped_families.stars_flags,
      grouped_families.encyclopedia_flags
    ) decay
  )
  select families.family,
    coalesce(totals.best_points, 0)::bigint,
    coalesce(totals.second_points, 0)::bigint,
    coalesce(totals.third_points, 0)::bigint,
    coalesce(totals.contribution_points, 0)::bigint,
    coalesce(totals.rooms_played, 0)::bigint,
    coalesce(totals.titles, 0)::bigint,
    coalesce(totals.normal_completed, false),
    coalesce(totals.encyclopedia_completed, false),
    coalesce(totals.stars_completed, false),
    coalesce(totals.rooms_played, 0) >= 1,
    coalesce(totals.normal_completed, false)
      and coalesce(totals.encyclopedia_completed, false)
      and coalesce(totals.stars_completed, false),
    params.season_key,
    params.season_end
  from families cross join params
  left join totals using (family)
  where params.user_id is not null
  order by case families.family
    when 'worldcup' then 1
    when 'worldcup2026' then 2
    when 'brasileirao' then 3
    when 'brasileirao2026' then 4
    when 'brasileirao_knockout' then 5
    when 'copadobrasil' then 6
    when 'english' then 7
    when 'champions' then 8
    when 'libertadores' then 9
    else 10 end;
$$;

revoke execute on function public.multiplayer_passport_status() from public;
grant execute on function public.multiplayer_passport_status() to authenticated;

create or replace function public.multiplayer_daily_ranking(
  challenge_key text,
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
  stars integer,
  attempts_used bigint
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case when coalesce($1, '') ~ '^multi-daily:[0-9]{4}-[0-9]{2}-[0-9]{2}$' then $1 else null end as challenge_key,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value,
      season_window.season_start,
      season_window.season_end
    from public.multiplayer_current_season_window() season_window
  ), ranked_results as (
    select results.*,
      rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank
    from public.multiplayer_results results cross join params
    where params.challenge_key is not null
      and coalesce(results.season_started_at, results.created_at) >= params.season_start
      and coalesce(results.season_started_at, results.created_at) < params.season_end
      and results.daily_challenge_key is not null
      and results.daily_attempt between 1 and 3
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ), scored as (
    select ranked_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points,
      1
        + case when human_rank <= ceil(human_count::numeric / 2::numeric) then 1 else 0 end
        + case when human_rank = 1 then 1 else 0 end as result_stars
    from ranked_results
  ), daily_best as (
    select distinct on (scored.user_id, scored.daily_challenge_key)
      scored.user_id, scored.daily_challenge_key, scored.display_name, scored.is_member,
      scored.raw_points, scored.result_stars, scored.created_at, scored.id
    from scored
    order by scored.user_id, scored.daily_challenge_key,
      scored.raw_points desc, scored.result_stars desc, scored.created_at asc, scored.id asc
  ), totals as (
    select daily_best.user_id,
      floor(sum(daily_best.raw_points))::bigint as total_points,
      sum(daily_best.result_stars)::integer as stars
    from daily_best
    group by daily_best.user_id
  ), latest_profile as (
    select distinct on (daily_best.user_id)
      daily_best.user_id, daily_best.display_name, daily_best.is_member
    from daily_best
    order by daily_best.user_id, daily_best.created_at desc, daily_best.id desc
  ), attempts as (
    select multiplayer_daily_attempts.user_id, count(*)::bigint as attempts_used
    from public.multiplayer_daily_attempts cross join params
    where multiplayer_daily_attempts.consumed_at >= params.season_start
      and multiplayer_daily_attempts.consumed_at < params.season_end
    group by multiplayer_daily_attempts.user_id
  ), ranked as (
    select row_number() over (
      order by totals.total_points desc, totals.stars desc,
        coalesce(attempts.attempts_used, 0) asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, latest_profile.display_name, latest_profile.is_member,
    totals.total_points, totals.stars,
    coalesce(attempts.attempts_used, 0)::bigint as attempts_used
    from totals
    join latest_profile using (user_id)
    left join attempts using (user_id)
  ), page_rows as (
    select ranked.* from ranked order by ranked.rank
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
  select * from page_rows union all select * from caller_row order by rank;
$$;

revoke execute on function public.multiplayer_daily_ranking(text, integer, uuid, integer) from public;
grant execute on function public.multiplayer_daily_ranking(text, integer, uuid, integer)
  to anon, authenticated;

create or replace function public.multiplayer_ranking_totals_for_users_at(
  user_ids uuid[],
  season_at timestamptz
)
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
  ), season_window as (
    select * from public.multiplayer_season_window_at($2)
  ), season_rows as (
    select ranking.*
    from season_window
    cross join lateral public.multiplayer_season_ranking_rows_for_window(
      season_window.season_start,
      season_window.season_end,
      season_window.season_key
    ) ranking
  )
  select requested.user_id,
    coalesce(season_rows.total_points, 0)::bigint as total_points
  from requested
  left join season_rows on season_rows.user_id = requested.user_id;
$$;

revoke all on function public.multiplayer_ranking_totals_for_users_at(uuid[], timestamptz)
  from public, anon, authenticated;
grant execute on function public.multiplayer_ranking_totals_for_users_at(uuid[], timestamptz)
  to service_role;

create table if not exists public.multiplayer_season_closures (
  season_key text primary key,
  season_number integer not null unique check (season_number > 0),
  season_start timestamptz not null,
  season_end timestamptz not null,
  ranked_players integer not null check (ranked_players >= 0),
  closed_at timestamptz not null default now(),
  check (season_end > season_start)
);

create table if not exists public.multiplayer_season_ranking_snapshots (
  season_key text not null references public.multiplayer_season_closures(season_key) on delete cascade,
  season_number integer not null check (season_number > 0),
  season_start timestamptz not null,
  season_end timestamptz not null,
  rank bigint not null check (rank > 0),
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null,
  is_member boolean not null,
  total_points bigint not null,
  titles bigint not null,
  rooms_played bigint not null,
  families_played bigint not null,
  passport_complete boolean not null,
  primary key (season_key, user_id),
  unique (season_key, rank)
);

create index if not exists multiplayer_season_snapshots_latest_idx
  on public.multiplayer_season_ranking_snapshots (season_end desc, rank asc);

alter table public.multiplayer_season_closures enable row level security;
alter table public.multiplayer_season_ranking_snapshots enable row level security;
revoke all on table public.multiplayer_season_closures from anon, authenticated;
revoke all on table public.multiplayer_season_ranking_snapshots from anon, authenticated;

create or replace function public.multiplayer_has_unsettled_rooms(
  p_window_start timestamptz,
  p_window_end timestamptz,
  p_daily_challenge_key text default null
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.multiplayer_rooms rooms
    where rooms.started_at >= $1
      and rooms.started_at < $2
      and ($3 is null or rooms.settings #>> '{dailyChallenge,key}' = $3)
      and (
        rooms.status in ('drafting', 'ready', 'live')
        or (rooms.status = 'finished' and rooms.updated_at > now() - interval '10 minutes')
      )
  );
$$;

revoke all on function public.multiplayer_has_unsettled_rooms(
  timestamptz, timestamptz, text
) from public, anon, authenticated;

create or replace function public.award_multiplayer_season_rewards()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  settlement_cutoff timestamptz := now() - interval '1 hour';
  current_start timestamptz := '2026-08-06T18:29:39Z'::timestamptz;
  current_end timestamptz := '2026-08-22T03:00:00Z'::timestamptz;
  current_key text;
  current_number integer := 1;
  ranked_count integer;
  inserted_count integer;
  awarded_count integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('award_multiplayer_season_rewards', 0));

  while current_end <= settlement_cutoff loop
    current_key := to_char(current_start at time zone 'America/Sao_Paulo', 'YYYY-MM-DD');

    if not exists (
      select 1 from public.multiplayer_season_closures closures
      where closures.season_key = current_key
    ) and not public.multiplayer_has_unsettled_rooms(
      current_start, current_end, null
    ) then
      select count(*)::integer into ranked_count
      from public.multiplayer_season_ranking_rows_for_window(
        current_start, current_end, current_key
      );

      insert into public.multiplayer_season_closures (
        season_key, season_number, season_start, season_end, ranked_players
      ) values (
        current_key, current_number, current_start, current_end, ranked_count
      );

      insert into public.multiplayer_season_ranking_snapshots (
        season_key, season_number, season_start, season_end, rank, user_id,
        display_name, is_member, total_points, titles, rooms_played,
        families_played, passport_complete
      )
      select current_key, current_number, current_start, current_end,
        ranking.rank, ranking.user_id, ranking.display_name, ranking.is_member,
        ranking.total_points, ranking.titles, ranking.rooms_played,
        ranking.families_played, ranking.passport_complete
      from public.multiplayer_season_ranking_rows_for_window(
        current_start, current_end, current_key
      ) ranking;

      insert into public.multiplayer_medal_awards (
        user_id, medal_key, season_key, final_rank, awarded_at
      )
      select snapshots.user_id,
        'passport_s' || current_number::text || '_' || case
          when snapshots.rank = 1 then 'champion'
          when snapshots.rank = 2 then 'runner_up'
          when snapshots.rank = 3 then 'third_place'
          when snapshots.rank <= 10 then 'top_10'
          when snapshots.rank <= 100 then 'top_100'
          else 'participant'
        end,
        'passport-season-' || current_number::text,
        snapshots.rank::integer,
        current_end + interval '1 hour'
      from public.multiplayer_season_ranking_snapshots snapshots
      where snapshots.season_key = current_key
      on conflict do nothing;

      get diagnostics inserted_count = row_count;
      awarded_count := awarded_count + inserted_count;

      insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key)
      select awards.user_id, awards.id, 'medal'
      from public.multiplayer_medal_awards awards
      where awards.season_key = 'passport-season-' || current_number::text
      on conflict (user_id) do nothing;
    end if;

    current_start := current_end;
    current_end := current_end + interval '15 days';
    current_number := current_number + 1;
  end loop;

  return awarded_count;
end;
$$;

revoke all on function public.award_multiplayer_season_rewards()
  from public, anon, authenticated;
grant execute on function public.award_multiplayer_season_rewards() to service_role;

select cron.schedule(
  'award-multiplayer-season-rewards',
  '5 * * * *',
  $cron$select public.award_multiplayer_season_rewards();$cron$
);

create or replace function public.multiplayer_previous_season_ranking(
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
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.award_multiplayer_season_rewards();

  return query
  with params as (
    select greatest(1, least(coalesce($1, 20), 100))::bigint as limit_value,
      $2::uuid as caller_id,
      greatest(0, least(coalesce($3, 0), 980))::bigint as offset_value
  ), previous_window as (
    select * from public.multiplayer_previous_season_window()
  ), archived as (
    select snapshots.rank, snapshots.user_id, snapshots.display_name,
      snapshots.is_member, snapshots.total_points, snapshots.titles,
      snapshots.rooms_played, snapshots.families_played,
      snapshots.passport_complete, snapshots.season_key,
      snapshots.season_end as season_ends_at
    from public.multiplayer_season_ranking_snapshots snapshots
    join previous_window using (season_key)
  ), live_fallback as (
    select ranking.*
    from previous_window
    cross join lateral public.multiplayer_season_ranking_rows_for_window(
      previous_window.season_start,
      previous_window.season_end,
      previous_window.season_key
    ) ranking
    where not exists (select 1 from archived)
  ), ranked as (
    select * from archived
    union all
    select * from live_fallback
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
end;
$$;

revoke execute on function public.multiplayer_previous_season_ranking(integer, uuid, integer)
  from public;
grant execute on function public.multiplayer_previous_season_ranking(integer, uuid, integer)
  to anon, authenticated;

create or replace function public.multiplayer_arena_season_number(challenge_date date)
returns integer
language sql
immutable
strict
set search_path = public
as $$
  select case
    when $1 < date '2026-08-22' then 1
    else 2 + (($1 - date '2026-08-22') / 15)
  end;
$$;

revoke all on function public.multiplayer_arena_season_number(date)
  from public, anon, authenticated;

create or replace function public.award_multiplayer_daily_arena_champions(
  p_through_date date default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  launch_date constant date := date '2026-08-06';
  latest_closed_date date := (now() at time zone 'America/Sao_Paulo')::date - 1;
  cutoff_date date;
  awarded_count integer := 0;
begin
  cutoff_date := least(coalesce(p_through_date, latest_closed_date), latest_closed_date);
  if cutoff_date < launch_date then return 0; end if;

  perform pg_advisory_xact_lock(
    hashtextextended('award_multiplayer_daily_arena_champions', 0)
  );

  with closed_arenas as (
    select arena_day::date as challenge_date,
      public.multiplayer_arena_season_number(arena_day::date) as season_number,
      (arena_day::date - launch_date) + 1 as arena_number,
      'multi-daily:' || arena_day::date::text as challenge_key
    from generate_series(launch_date, cutoff_date, interval '1 day') arena_day
  ), unawarded_arenas as (
    select closed_arenas.*
    from closed_arenas
    where not exists (
      select 1
      from public.multiplayer_medal_awards awards
      where awards.medal_key = 'arena_champion_s' || closed_arenas.season_number::text
          || '_a' || closed_arenas.arena_number::text
        and awards.season_key = 'arena-season-' || closed_arenas.season_number::text
    )
      and not public.multiplayer_has_unsettled_rooms(
        closed_arenas.challenge_date::timestamp at time zone 'America/Sao_Paulo',
        (closed_arenas.challenge_date + 1)::timestamp at time zone 'America/Sao_Paulo',
        closed_arenas.challenge_key
      )
  ), room_ranked_results as (
    select results.*,
      unawarded_arenas.season_number,
      unawarded_arenas.arena_number,
      unawarded_arenas.challenge_date,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank
    from public.multiplayer_results results
    join unawarded_arenas
      on unawarded_arenas.challenge_key = results.daily_challenge_key
    where coalesce(results.season_started_at, results.created_at) >= (
        unawarded_arenas.challenge_date::timestamp at time zone 'America/Sao_Paulo'
      )
      and coalesce(results.season_started_at, results.created_at) < (
        (unawarded_arenas.challenge_date + 1)::timestamp at time zone 'America/Sao_Paulo'
      )
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
      and results.daily_attempt between 1 and 3
  ), reserved_results as (
    select room_ranked_results.*
    from room_ranked_results
    join public.multiplayer_daily_attempts reserved_attempt
      on reserved_attempt.user_id = room_ranked_results.user_id
      and reserved_attempt.room_id = room_ranked_results.room_id
      and reserved_attempt.challenge_key = room_ranked_results.daily_challenge_key
      and reserved_attempt.attempt_number = room_ranked_results.daily_attempt
  ), scored as (
    select reserved_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points,
      1
        + case when human_rank <= ceil(human_count::numeric / 2::numeric) then 1 else 0 end
        + case when human_rank = 1 then 1 else 0 end as result_stars
    from reserved_results
  ), daily_best as (
    select distinct on (scored.user_id, scored.daily_challenge_key)
      scored.*
    from scored
    order by scored.user_id, scored.daily_challenge_key,
      scored.raw_points desc, scored.result_stars desc,
      scored.created_at asc, scored.id asc
  ), attempts as (
    select daily_attempts.user_id, daily_attempts.challenge_key,
      count(*)::bigint as attempts_used
    from public.multiplayer_daily_attempts daily_attempts
    join unawarded_arenas
      on unawarded_arenas.challenge_date = daily_attempts.challenge_date
      and unawarded_arenas.challenge_key = daily_attempts.challenge_key
    group by daily_attempts.user_id, daily_attempts.challenge_key
  ), ranked as (
    select daily_best.*,
      coalesce(attempts.attempts_used, 0)::bigint as attempts_used,
      row_number() over (
        partition by daily_best.daily_challenge_key
        order by floor(daily_best.raw_points) desc,
          daily_best.result_stars desc,
          coalesce(attempts.attempts_used, 0) asc,
          daily_best.display_name asc,
          daily_best.user_id asc
      ) as daily_rank
    from daily_best
    left join attempts
      on attempts.user_id = daily_best.user_id
      and attempts.challenge_key = daily_best.daily_challenge_key
  )
  insert into public.multiplayer_medal_awards (
    user_id, medal_key, season_key, final_rank, awarded_at
  )
  select ranked.user_id,
    'arena_champion_s' || ranked.season_number::text || '_a' || ranked.arena_number::text,
    'arena-season-' || ranked.season_number::text,
    1,
    (ranked.challenge_date + 1)::timestamp at time zone 'America/Sao_Paulo'
  from ranked
  where ranked.daily_rank = 1
  on conflict do nothing;

  get diagnostics awarded_count = row_count;
  return awarded_count;
end;
$$;

revoke execute on function public.award_multiplayer_daily_arena_champions(date)
  from public, anon, authenticated;
grant execute on function public.award_multiplayer_daily_arena_champions(date)
  to service_role;

-- Retry every hour because an Arena room can cross midnight. The active-room guard prevents an
-- early award, and the request-time fallbacks keep this job as a reliable final retry.
select cron.schedule(
  'award-multiplayer-daily-arena-champions',
  '10 * * * *',
  $cron$select public.award_multiplayer_daily_arena_champions();$cron$
);

create or replace function public.multiplayer_my_medals()
returns table (
  id uuid,
  medal_key text,
  season_key text,
  final_rank integer,
  awarded_at timestamptz,
  equipped boolean
)
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.award_multiplayer_daily_arena_champions();
  perform public.award_multiplayer_season_rewards();

  return query
  select awards.id,
    awards.medal_key,
    awards.season_key,
    awards.final_rank,
    awards.awarded_at,
    loadouts.frame_key = 'medal' and loadouts.award_id = awards.id as equipped
  from public.multiplayer_medal_awards awards
  left join public.multiplayer_medal_loadouts loadouts
    on loadouts.user_id = awards.user_id
  where auth.uid() is not null
    and awards.user_id = auth.uid()
  order by (loadouts.frame_key = 'medal' and loadouts.award_id = awards.id) desc,
    awards.awarded_at desc,
    awards.final_rank asc nulls last,
    awards.id;
end;
$$;

revoke execute on function public.multiplayer_my_medals() from public;
grant execute on function public.multiplayer_my_medals() to authenticated;

-- No season is closed at migration time. This is intentionally a no-op now and validates the
-- function before the midnight rollover; the hourly job settles rewards after the one-hour grace.
select public.award_multiplayer_season_rewards();
