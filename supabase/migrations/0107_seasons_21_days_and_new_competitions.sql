-- Preserve S1 and S2. Use 21-day windows from S3.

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
      '2026-09-06T03:00:00Z'::timestamptz as s3_anchor,
      coalesce($1, '2026-08-06T18:29:39Z'::timestamptz) as requested_at
  ), resolved as (
    select anchors.*,
      case
        when anchors.requested_at < anchors.midnight_anchor then anchors.legacy_start
        when anchors.requested_at >= anchors.s3_anchor then anchors.s3_anchor
          + floor(
              extract(epoch from (anchors.requested_at - anchors.s3_anchor))
                / extract(epoch from interval '21 days')
            )::integer * interval '21 days'
        else anchors.midnight_anchor
          + floor(
              extract(epoch from (anchors.requested_at - anchors.midnight_anchor))
                / extract(epoch from interval '15 days')
            )::integer * interval '15 days'
      end as resolved_start,
      case
        when anchors.requested_at < anchors.midnight_anchor then 1
        when anchors.requested_at >= anchors.s3_anchor then 3 + floor(
          extract(epoch from (anchors.requested_at - anchors.s3_anchor))
            / extract(epoch from interval '21 days')
        )::integer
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
      when resolved.resolved_number = 2 then resolved.resolved_start + interval '15 days'
      else resolved.resolved_start + interval '21 days'
    end,
    to_char(resolved.resolved_start at time zone 'America/Sao_Paulo', 'YYYY-MM-DD'),
    resolved.resolved_number
  from resolved;
$$;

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

create or replace function public.multiplayer_arena_season_number(challenge_date date)
returns integer
language sql
immutable
strict
set search_path = public
as $$
  select season_window.season_number
  from public.multiplayer_season_window_at(
    $1::timestamp at time zone 'America/Sao_Paulo'
  ) season_window;
$$;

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
      count(*) filter (where mastered) = 12 as passport_complete,
      floor(
        sum(family_points)::numeric
        * case when count(*) filter (where mastered) = 12 then 1.10::numeric else 1::numeric end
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
      ('english'), ('champions'), ('libertadores'), ('euro'), ('copaamerica'), ('clubworldcup')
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
    when 'euro' then 10
    when 'copaamerica' then 11
    when 'clubworldcup' then 12
    end;
$$;

create or replace function public.award_multiplayer_season_rewards_with_global_lock()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  settlement_cutoff timestamptz := now() - interval '1 hour';
  current_start timestamptz;
  current_end timestamptz;
  current_key text;
  current_number integer;
  ranked_count integer;
  inserted_count integer;
  awarded_count integer := 0;
begin
  select season_window.season_start, season_window.season_end, season_window.season_number
  into current_start, current_end, current_number
  from public.multiplayer_season_window_at(null) season_window;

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

    select season_window.season_start, season_window.season_end, season_window.season_number
    into current_start, current_end, current_number
    from public.multiplayer_season_window_at(current_end) season_window;
  end loop;

  return awarded_count;
end;
$$;

create or replace function public.award_multiplayer_season_rewards()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settlement_cutoff timestamptz := now() - interval '1 hour';
  v_start timestamptz;
  v_end timestamptz;
  v_key text;
begin
  select season_window.season_start, season_window.season_end
  into v_start, v_end
  from public.multiplayer_season_window_at(null) season_window;

  while v_end <= v_settlement_cutoff loop
    v_key := to_char(v_start at time zone 'America/Sao_Paulo', 'YYYY-MM-DD');
    if not exists (
      select 1
      from public.multiplayer_season_closures closure
      where closure.season_key = v_key
    ) then
      if not public.multiplayer_has_unsettled_rooms(v_start, v_end, null) then
        return public.award_multiplayer_season_rewards_with_global_lock();
      end if;
    end if;
    select season_window.season_start, season_window.season_end
    into v_start, v_end
    from public.multiplayer_season_window_at(v_end) season_window;
  end loop;
  return 0;
end;
$$;

create or replace function public.award_multiplayer_arena_season_rewards_with_global_lock()
returns integer
language plpgsql
security definer
set search_path = ''
set statement_timeout = '0'
as $$
declare
  settlement_cutoff timestamptz := now() - interval '1 hour';
  current_start timestamptz;
  current_end timestamptz;
  current_key text;
  current_number integer;
  ranked_count integer;
  inserted_count integer;
  awarded_count integer := 0;
  safe_to_close boolean;
begin
  select season_window.season_start, season_window.season_end, season_window.season_number
  into current_start, current_end, current_number
  from public.multiplayer_season_window_at(null) season_window;

  perform pg_advisory_xact_lock(
    hashtextextended('award_multiplayer_arena_season_rewards', 0)
  );

  while current_end <= settlement_cutoff loop
    current_key := 'arena-season-' || current_number::text;

    if not exists (
      select 1
      from public.multiplayer_arena_season_closures closures
      where closures.season_key = current_key
    ) then
      safe_to_close := exists (
        select 1
        from public.multiplayer_season_closures passport_closures
        where passport_closures.season_number = current_number
          and passport_closures.season_start = current_start
          and passport_closures.season_end = current_end
      ) or not public.multiplayer_has_unsettled_rooms(
        current_start,
        current_end,
        null
      );

      if safe_to_close then
        insert into public.multiplayer_arena_season_closures (
          season_key, season_number, season_start, season_end, ranked_players
        ) values (
          current_key, current_number, current_start, current_end, 0
        );

        insert into public.multiplayer_arena_season_ranking_snapshots (
          season_key, season_number, season_start, season_end, rank, user_id,
          display_name, is_member, total_points, stars, attempts_used
        )
        select current_key, current_number, current_start, current_end,
          ranking.rank, ranking.user_id, ranking.display_name, ranking.is_member,
          ranking.total_points, ranking.stars, ranking.attempts_used
        from public.multiplayer_arena_ranking_rows_for_window(
          current_start,
          current_end
        ) ranking;

        get diagnostics ranked_count = row_count;
        update public.multiplayer_arena_season_closures closures
        set ranked_players = ranked_count
        where closures.season_key = current_key;
      end if;
    end if;

    if exists (
      select 1
      from public.multiplayer_arena_season_closures closures
      where closures.season_key = current_key
    ) then
      insert into public.multiplayer_medal_awards (
        user_id, medal_key, season_key, final_rank, awarded_at
      )
      select snapshots.user_id,
        public.multiplayer_arena_season_reward_medal_key(
          current_number,
          snapshots.rank::integer
        ),
        current_key,
        snapshots.rank::integer,
        current_end + interval '1 hour'
      from public.multiplayer_arena_season_ranking_snapshots snapshots
      where snapshots.season_key = current_key
        and snapshots.rank <= 10
      on conflict do nothing;

      get diagnostics inserted_count = row_count;
      awarded_count := awarded_count + inserted_count;

      insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key)
      select awards.user_id, awards.id, 'medal'
      from public.multiplayer_medal_awards awards
      join public.multiplayer_arena_season_ranking_snapshots snapshots
        on snapshots.season_key = awards.season_key
        and snapshots.user_id = awards.user_id
        and snapshots.rank = awards.final_rank
      where snapshots.season_key = current_key
        and snapshots.rank <= 10
        and awards.medal_key = public.multiplayer_arena_season_reward_medal_key(
          current_number,
          snapshots.rank::integer
        )
      on conflict (user_id) do nothing;
    end if;

    select season_window.season_start, season_window.season_end, season_window.season_number
    into current_start, current_end, current_number
    from public.multiplayer_season_window_at(current_end) season_window;
  end loop;

  return awarded_count;
end;
$$;

create or replace function public.award_multiplayer_arena_season_rewards()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settlement_cutoff timestamptz := now() - interval '1 hour';
  v_start timestamptz;
  v_end timestamptz;
  v_number integer;
  v_key text;
begin
  select season_window.season_start, season_window.season_end, season_window.season_number
  into v_start, v_end, v_number
  from public.multiplayer_season_window_at(null) season_window;

  while v_end <= v_settlement_cutoff loop
    v_key := 'arena-season-' || v_number::text;
    if not exists (
      select 1
      from public.multiplayer_arena_season_closures closure
      where closure.season_key = v_key
    ) then
      if exists (
        select 1
        from public.multiplayer_season_closures passport_closure
        where passport_closure.season_number = v_number
          and passport_closure.season_start = v_start
          and passport_closure.season_end = v_end
      ) or not public.multiplayer_has_unsettled_rooms(v_start, v_end, null) then
        return public.award_multiplayer_arena_season_rewards_with_global_lock();
      end if;
    elsif exists (
      select 1
      from public.multiplayer_arena_season_ranking_snapshots snapshot
      where snapshot.season_key = v_key
        and snapshot.rank <= 10
        and not exists (
          select 1
          from public.multiplayer_medal_awards award
          where award.user_id = snapshot.user_id
            and award.medal_key = public.multiplayer_arena_season_reward_medal_key(
              v_number,
              snapshot.rank::integer
            )
            and award.season_key = v_key
        )
    ) then
      return public.award_multiplayer_arena_season_rewards_with_global_lock();
    end if;
    select season_window.season_start, season_window.season_end, season_window.season_number
    into v_start, v_end, v_number
    from public.multiplayer_season_window_at(v_end) season_window;
  end loop;
  return 0;
end;
$$;

do $$
begin
  -- Validate the wider constraints before the name swap.
  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_competition_check_v2;
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_competition_check_v2 check (
      competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup')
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
      (competition = 'euro' and capacity = 24 and league = 'euro' and mode = 'euro') or
      (competition = 'copaamerica' and capacity = 16 and league = 'copaamerica' and mode = 'copaamerica') or
      (competition = 'clubworldcup' and capacity = 32 and league = 'clubworldcup' and mode = 'clubworldcup')
    ) not valid;
  alter table public.multiplayer_rooms
    validate constraint multiplayer_rooms_check_v2;

  alter table public.multiplayer_results
    drop constraint if exists multiplayer_results_competition_check_v2;
  alter table public.multiplayer_results
    add constraint multiplayer_results_competition_check_v2 check (
      competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup')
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

-- Keep ranking capacities aligned with both new competitions.

create or replace function public.multiplayer_overall_ranking(
  period text default 'all',
  limit_n integer default 20,
  caller uuid default null,
  offset_n integer default 0
)
returns table (
  rank bigint,
  user_id uuid,
  user_key text,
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
        -- v3 scores the player's finish among the humans who joined.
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
                          when 'copaamerica' then 16
                          when 'clubworldcup' then 32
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
      -- Floor the sum once to keep fractional room credit deterministic.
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
    totals.user_id, profile.user_key, latest_profile.display_name, latest_profile.is_member,
    totals.total_points, totals.titles, totals.rooms_played
    from totals join latest_profile on latest_profile.user_id = totals.user_id
    join public.profiles profile on profile.id = totals.user_id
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
  user_key text,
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
          'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro',
          'copaamerica', 'clubworldcup'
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
        -- v3 scores the player's finish among the humans who joined.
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
                          when 'copaamerica' then 16
                          when 'clubworldcup' then 32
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
      -- Floor the sum once to keep fractional room credit deterministic.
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
    totals.user_id, profile.user_key, latest_profile.display_name, latest_profile.is_member,
    totals.total_points as total, totals.rooms_played
    from totals join latest_profile on latest_profile.user_id = totals.user_id
    join public.profiles profile on profile.id = totals.user_id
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
        -- v3 scores the player's finish among the humans who joined.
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
                          when 'copaamerica' then 16
                          when 'clubworldcup' then 32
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
      -- Floor the sum once to keep fractional room credit deterministic.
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
