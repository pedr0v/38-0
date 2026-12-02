-- Public player frames, fortnight seasons, cumulative Arena scoring, and launch-medal repair.

alter table public.multiplayer_medal_loadouts
  add column if not exists frame_key text not null default 'medal';

alter table public.multiplayer_medal_loadouts
  alter column award_id drop not null;

alter table public.multiplayer_medal_loadouts
  drop constraint if exists multiplayer_medal_loadouts_frame_key_check;
alter table public.multiplayer_medal_loadouts
  add constraint multiplayer_medal_loadouts_frame_key_check
  check (
    (frame_key = 'medal' and award_id is not null)
    or (frame_key = 'member' and award_id is null)
  ) not valid;
alter table public.multiplayer_medal_loadouts
  validate constraint multiplayer_medal_loadouts_frame_key_check;

create or replace function public.multiplayer_my_medals()
returns table (
  id uuid,
  medal_key text,
  season_key text,
  final_rank integer,
  awarded_at timestamptz,
  equipped boolean
)
language sql
security definer
set search_path = public
as $$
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
$$;

revoke execute on function public.multiplayer_my_medals() from public;
grant execute on function public.multiplayer_my_medals() to authenticated;

create or replace function public.multiplayer_equip_medal(p_award_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then return false; end if;
  if not exists (
    select 1 from public.multiplayer_medal_awards
    where id = p_award_id and user_id = auth.uid()
  ) then
    return false;
  end if;

  insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key, updated_at)
  values (auth.uid(), p_award_id, 'medal', now())
  on conflict (user_id) do update
    set award_id = excluded.award_id,
        frame_key = excluded.frame_key,
        updated_at = excluded.updated_at;
  return true;
end;
$$;

revoke execute on function public.multiplayer_equip_medal(uuid) from public;
grant execute on function public.multiplayer_equip_medal(uuid) to authenticated;

create or replace function public.multiplayer_equip_member_frame()
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  active_member boolean;
begin
  if auth.uid() is null then return false; end if;
  select profiles.paid is true
    and (profiles.paid_until is null or profiles.paid_until > now())
  into active_member
  from public.profiles
  where profiles.id = auth.uid();
  if coalesce(active_member, false) is false then return false; end if;

  insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key, updated_at)
  values (auth.uid(), null, 'member', now())
  on conflict (user_id) do update
    set award_id = null,
        frame_key = 'member',
        updated_at = excluded.updated_at;
  return true;
end;
$$;

revoke execute on function public.multiplayer_equip_member_frame() from public;
grant execute on function public.multiplayer_equip_member_frame() to authenticated;

-- Keep one stable award id per player, preferring the equipped id if old data ever contains more
-- than one tier. Then derive the tier only from the immutable Classic Era snapshot.
with ordered_awards as (
  select awards.id,
    row_number() over (
      partition by awards.user_id
      order by (loadouts.award_id = awards.id) desc nulls last,
        awards.awarded_at asc, awards.id asc
    ) as keep_order
  from public.multiplayer_medal_awards awards
  left join public.multiplayer_medal_loadouts loadouts on loadouts.user_id = awards.user_id
  where awards.season_key = 'pre-passport-v3'
)
delete from public.multiplayer_medal_awards awards
using ordered_awards ordered
where awards.id = ordered.id and ordered.keep_order > 1;

delete from public.multiplayer_medal_awards awards
where awards.season_key = 'pre-passport-v3'
  and not exists (
    select 1 from public.multiplayer_classic_ranking_snapshot snapshot
    where snapshot.user_id = awards.user_id
  );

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

insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key)
select awards.user_id, awards.id, 'medal'
from public.multiplayer_medal_awards awards
where awards.season_key = 'pre-passport-v3'
on conflict (user_id) do nothing;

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
  with anchor as (
    select '2026-08-06T18:29:39Z'::timestamptz as anchor_at
  ), current_cycle as (
    select anchor.anchor_at,
      greatest(
        0::numeric,
        floor(extract(epoch from (now() - anchor.anchor_at)) / extract(epoch from interval '15 days'))
      )::integer as cycle_number
    from anchor
  ), season_window as (
    select current_cycle.anchor_at + current_cycle.cycle_number * interval '15 days' as season_start
    from current_cycle
  )
  select season_window.season_start,
    season_window.season_start + interval '15 days' as season_end,
    to_char(season_window.season_start at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as season_key
  from season_window;
$$;

revoke execute on function public.multiplayer_current_season_window() from public;
grant execute on function public.multiplayer_current_season_window() to anon, authenticated;

create or replace function public.multiplayer_result_category(
  p_stars boolean,
  p_encyclopedia boolean
)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_stars is true then 'stars'
    when p_encyclopedia is true then 'encyclopedia'
    else 'normal'
  end;
$$;

revoke all on function public.multiplayer_result_category(boolean, boolean) from public, anon, authenticated;

-- A valid four-human room always gives a small participation floor. Podium weights remain 4x to
-- 20x larger before performance multipliers and bonuses.
create or replace function public.multiplayer_v4_result_score(
  p_human_rank integer,
  p_human_count integer,
  p_final_rank integer,
  p_wins integer,
  p_draws integer,
  p_losses integer,
  p_gf integer,
  p_ga integer,
  p_camp_pts integer,
  p_camp_max_pts integer,
  p_top_scorer boolean,
  p_top_assister boolean,
  p_best_squad boolean
)
returns numeric
language sql
immutable
set search_path = public
as $$
  select
    greatest(
      public.multiplayer_result_points(greatest(coalesce(p_human_rank, 1), 1))::numeric,
      0.25::numeric
    )
      * 30::numeric
      * factors.human_factor
      * factors.quality_multiplier
      * case
          when factors.aproveitamento = 1::numeric and p_final_rank = 1 then 1.20::numeric
          when coalesce(p_losses, 0) = 0
            and coalesce(p_wins, 0) + coalesce(p_draws, 0) + coalesce(p_losses, 0) > 0
            then 1.05::numeric
          else 1::numeric
        end
      + case when p_top_scorer is true then 4::numeric * factors.human_factor else 0::numeric end
      + case when p_top_assister is true then 3::numeric * factors.human_factor else 0::numeric end
      + case when p_best_squad is true then 2::numeric * factors.human_factor else 0::numeric end
  from lateral (
    select
      least(coalesce(p_human_count, 0) - 1, 19)::numeric / 19::numeric
        + 0.5::numeric * greatest(coalesce(p_human_count, 0) - 20, 0)::numeric / 28::numeric as human_factor,
      case
        when p_camp_pts is null
          or p_camp_max_pts is null
          or p_camp_max_pts <= 0
          or p_wins is null
          or p_draws is null
          or p_losses is null
          or p_gf is null
          or p_ga is null
          or p_wins + p_draws + p_losses <= 0
          then 1::numeric
        else 0.85::numeric
          + 0.25::numeric * least(greatest(
              p_camp_pts::numeric / nullif(p_camp_max_pts, 0),
              0::numeric
            ), 1::numeric)
          + 0.03::numeric * least(greatest(
              (p_gf - p_ga)::numeric / nullif(p_wins + p_draws + p_losses, 0),
              -1.5::numeric
            ), 1.5::numeric) / 1.5::numeric
      end as quality_multiplier,
      case
        when p_camp_pts is null or p_camp_max_pts is null or p_camp_max_pts <= 0 then null::numeric
        else least(greatest(
          p_camp_pts::numeric / nullif(p_camp_max_pts, 0),
          0::numeric
        ), 1::numeric)
      end as aproveitamento
  ) factors;
$$;

revoke all on function public.multiplayer_v4_result_score(
  integer, integer, integer, integer, integer, integer, integer, integer,
  integer, integer, boolean, boolean, boolean
) from public, anon, authenticated;

alter table public.multiplayer_results
  drop constraint if exists multiplayer_results_daily_attempt_check;
alter table public.multiplayer_results
  add constraint multiplayer_results_daily_attempt_check check (
    (daily_challenge_key is null and daily_attempt is null)
    or (
      daily_challenge_key ~ '^multi-daily:[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and daily_attempt between 1 and 3
    )
  ) not valid;
alter table public.multiplayer_results
  validate constraint multiplayer_results_daily_attempt_check;

alter table public.multiplayer_daily_attempts
  drop constraint if exists multiplayer_daily_attempts_attempt_number_check;
alter table public.multiplayer_daily_attempts
  add constraint multiplayer_daily_attempts_attempt_number_check
  check (attempt_number between 1 and 3) not valid;
alter table public.multiplayer_daily_attempts
  validate constraint multiplayer_daily_attempts_attempt_number_check;

create or replace function public.reserve_multiplayer_daily_attempt(
  p_challenge_key text,
  p_challenge_date date,
  p_room_id uuid,
  p_user_id uuid,
  p_attempt_limit integer
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  existing_attempt integer;
  next_attempt integer;
  attempt_limit integer := case when p_attempt_limit = 3 then 3 else 2 end;
begin
  if p_challenge_key <> 'multi-daily:' || p_challenge_date::text then
    raise exception 'invalid-multiplayer-daily-key';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_challenge_key || ':' || p_user_id::text, 0));

  select attempt_number into existing_attempt
  from public.multiplayer_daily_attempts
  where challenge_key = p_challenge_key
    and user_id = p_user_id
    and room_id = p_room_id;
  if existing_attempt is not null then return existing_attempt; end if;

  select coalesce(max(attempt_number), 0) + 1 into next_attempt
  from public.multiplayer_daily_attempts
  where challenge_key = p_challenge_key and user_id = p_user_id;

  if next_attempt > attempt_limit then return null; end if;

  insert into public.multiplayer_daily_attempts (
    challenge_key, challenge_date, user_id, room_id, attempt_number
  ) values (
    p_challenge_key, p_challenge_date, p_user_id, p_room_id, next_attempt
  );
  return next_attempt;
end;
$$;

revoke all on function public.reserve_multiplayer_daily_attempt(text, date, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.reserve_multiplayer_daily_attempt(text, date, uuid, uuid, integer) to service_role;

create or replace function public.reserve_multiplayer_daily_attempt(
  p_challenge_key text,
  p_challenge_date date,
  p_room_id uuid,
  p_user_id uuid
)
returns integer
language sql
security definer
set search_path = public
as $$
  select public.reserve_multiplayer_daily_attempt(
    p_challenge_key, p_challenge_date, p_room_id, p_user_id, 2
  );
$$;

revoke all on function public.reserve_multiplayer_daily_attempt(text, date, uuid, uuid) from public, anon, authenticated;
grant execute on function public.reserve_multiplayer_daily_attempt(text, date, uuid, uuid) to service_role;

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
as $$
  with params as (
    select
      greatest(1, least(coalesce($1, 20), 100))::bigint as limit_value,
      $2::uuid as caller_id,
      greatest(0, least(coalesce($3, 0), 980))::bigint as offset_value,
      season_window.season_start,
      season_window.season_end,
      season_window.season_key
    from public.multiplayer_current_season_window() season_window
  ),
  ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank,
      results.competition as family,
      public.multiplayer_result_category(results.stars, results.encyclopedia) as category
    from public.multiplayer_results results cross join params
    where results.created_at >= params.season_start
      and results.created_at < params.season_end
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ),
  scored as (
    select ranked_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points
    from ranked_results
  ),
  category_slots as (
    select scored.*,
      row_number() over (
        partition by scored.user_id, scored.family, scored.category
        order by scored.raw_points desc, scored.created_at asc, scored.id asc
      ) as category_slot
    from scored
  ),
  family_activity as (
    select scored.user_id, scored.family,
      count(*)::bigint as rooms_played,
      bool_or(scored.category = 'normal') as normal_completed,
      bool_or(scored.category = 'encyclopedia') as encyclopedia_completed,
      bool_or(scored.category = 'stars') as stars_completed
    from scored
    group by scored.user_id, scored.family
  ),
  family_totals as (
    select category_slots.user_id, category_slots.family,
      floor(sum(case
        when category_slot = 1 then raw_points
        when category_slot = 2 then raw_points * 0.40::numeric
        when category_slot = 3 then raw_points * 0.20::numeric
        else 0::numeric
      end))::bigint as family_points,
      family_activity.rooms_played,
      family_activity.rooms_played >= 3
        and family_activity.normal_completed
        and family_activity.encyclopedia_completed
        and family_activity.stars_completed as mastered
    from category_slots
    join family_activity using (user_id, family)
    where category_slot <= 3
    group by category_slots.user_id, category_slots.family,
      family_activity.rooms_played, family_activity.normal_completed,
      family_activity.encyclopedia_completed, family_activity.stars_completed
  ),
  portfolio as (
    select family_totals.user_id,
      count(*)::bigint as families_played,
      count(*) filter (where mastered) = 10 as passport_complete,
      floor(
        sum(family_points)::numeric
        * case when count(*) filter (where mastered) = 10 then 1.10::numeric else 1::numeric end
      )::bigint as total_points
    from family_totals
    group by family_totals.user_id
  ),
  activity as (
    select scored.user_id,
      count(*)::bigint as rooms_played,
      count(*) filter (where scored.final_rank = 1)::bigint as titles
    from scored
    group by scored.user_id
  ),
  latest_profile as (
    select distinct on (scored.user_id)
      scored.user_id, scored.display_name, scored.is_member
    from scored
    order by scored.user_id, scored.created_at desc, scored.id desc
  ),
  ranked as (
    select row_number() over (
      order by portfolio.total_points desc,
        portfolio.passport_complete desc,
        portfolio.families_played desc,
        activity.titles desc,
        activity.rooms_played asc,
        latest_profile.display_name asc,
        portfolio.user_id asc
    ) as rank,
    portfolio.user_id,
    latest_profile.display_name,
    latest_profile.is_member,
    portfolio.total_points,
    activity.titles,
    activity.rooms_played,
    portfolio.families_played,
    portfolio.passport_complete,
    params.season_key,
    params.season_end as season_ends_at
    from portfolio
    join activity on activity.user_id = portfolio.user_id
    join latest_profile on latest_profile.user_id = portfolio.user_id
    cross join params
  ),
  page_rows as (
    select ranked.* from ranked
    order by ranked.rank
    limit (select limit_value from params)
    offset (select offset_value from params)
  ),
  caller_row as (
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

revoke execute on function public.multiplayer_season_ranking(integer, uuid, integer) from public;
grant execute on function public.multiplayer_season_ranking(integer, uuid, integer) to anon, authenticated;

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
  ),
  families(family) as (
    values
      ('worldcup'), ('worldcup2026'),
      ('brasileirao'), ('brasileirao2026'), ('brasileirao_knockout'), ('copadobrasil'),
      ('english'), ('champions'), ('libertadores'), ('euro')
  ),
  ranked_results as (
    select results.*,
      rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank,
      results.competition as family,
      public.multiplayer_result_category(results.stars, results.encyclopedia) as category
    from public.multiplayer_results results cross join params
    where params.user_id is not null
      and results.user_id = params.user_id
      and results.created_at >= params.season_start
      and results.created_at < params.season_end
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ),
  scored as (
    select ranked_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points
    from ranked_results
  ),
  slotted as (
    select scored.*,
      row_number() over (
        partition by scored.family, scored.category
        order by scored.raw_points desc, scored.created_at asc, scored.id asc
      ) as category_slot
    from scored
  ),
  totals as (
    select slotted.family,
      max(slotted.raw_points) filter (where category_slot = 1) as best_points,
      max(slotted.raw_points) filter (where category_slot = 2) as second_points,
      max(slotted.raw_points) filter (where category_slot = 3) as third_points,
      floor(sum(case
        when category_slot = 1 then raw_points
        when category_slot = 2 then raw_points * 0.40::numeric
        when category_slot = 3 then raw_points * 0.20::numeric
        else 0::numeric
      end))::bigint as contribution_points,
      count(*)::bigint as rooms_played,
      count(*) filter (where slotted.final_rank = 1)::bigint as titles,
      bool_or(slotted.category = 'normal') as normal_completed,
      bool_or(slotted.category = 'encyclopedia') as encyclopedia_completed,
      bool_or(slotted.category = 'stars') as stars_completed
    from slotted
    group by slotted.family
  )
  select families.family,
    floor(coalesce(totals.best_points, 0))::bigint as best_points,
    floor(coalesce(totals.second_points, 0))::bigint as second_points,
    floor(coalesce(totals.third_points, 0))::bigint as third_points,
    coalesce(totals.contribution_points, 0)::bigint as contribution_points,
    coalesce(totals.rooms_played, 0)::bigint as rooms_played,
    coalesce(totals.titles, 0)::bigint as titles,
    coalesce(totals.normal_completed, false) as normal_completed,
    coalesce(totals.encyclopedia_completed, false) as encyclopedia_completed,
    coalesce(totals.stars_completed, false) as stars_completed,
    coalesce(totals.rooms_played, 0) >= 1 as completed,
    coalesce(totals.rooms_played, 0) >= 3
      and coalesce(totals.normal_completed, false)
      and coalesce(totals.encyclopedia_completed, false)
      and coalesce(totals.stars_completed, false) as mastered,
    params.season_key,
    params.season_end as season_ends_at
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

-- Arena leaderboard: the best official attempt from each day accumulates through the current
-- 15-day season. The challenge key remains a required, validated argument for old clients.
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
  ),
  ranked_results as (
    select results.*,
      rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank
    from public.multiplayer_results results cross join params
    where params.challenge_key is not null
      and results.created_at >= params.season_start
      and results.created_at < params.season_end
      and results.daily_challenge_key is not null
      and results.daily_attempt between 1 and 3
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ),
  scored as (
    select ranked_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points,
      1
        + case when human_rank <= ceil(human_count::numeric / 2::numeric) then 1 else 0 end
        + case when human_rank = 1 then 1 else 0 end as result_stars
    from ranked_results
  ),
  daily_best as (
    select distinct on (scored.user_id, scored.daily_challenge_key)
      scored.user_id, scored.daily_challenge_key, scored.display_name, scored.is_member,
      scored.raw_points, scored.result_stars, scored.created_at, scored.id
    from scored
    order by scored.user_id, scored.daily_challenge_key,
      scored.raw_points desc, scored.result_stars desc, scored.created_at asc, scored.id asc
  ),
  totals as (
    select daily_best.user_id,
      floor(sum(daily_best.raw_points))::bigint as total_points,
      sum(daily_best.result_stars)::integer as stars
    from daily_best
    group by daily_best.user_id
  ),
  latest_profile as (
    select distinct on (daily_best.user_id)
      daily_best.user_id, daily_best.display_name, daily_best.is_member
    from daily_best
    order by daily_best.user_id, daily_best.created_at desc, daily_best.id desc
  ),
  attempts as (
    select multiplayer_daily_attempts.user_id, count(*)::bigint as attempts_used
    from public.multiplayer_daily_attempts cross join params
    where multiplayer_daily_attempts.consumed_at >= params.season_start
      and multiplayer_daily_attempts.consumed_at < params.season_end
    group by multiplayer_daily_attempts.user_id
  ),
  ranked as (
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
  ),
  page_rows as (
    select ranked.* from ranked order by ranked.rank
    limit (select limit_value from params)
    offset (select offset_value from params)
  ),
  caller_row as (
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
grant execute on function public.multiplayer_daily_ranking(text, integer, uuid, integer) to anon, authenticated;

create or replace function public.multiplayer_daily_status(challenge_key text)
returns table (
  attempts_used bigint,
  best_points bigint,
  best_stars integer,
  rank bigint
)
language sql
security definer
set search_path = public
as $$
  with me as (
    select auth.uid() as user_id
  ),
  attempts as (
    select count(*)::bigint as attempts_used
    from public.multiplayer_daily_attempts cross join me
    where me.user_id is not null
      and multiplayer_daily_attempts.user_id = me.user_id
      and multiplayer_daily_attempts.challenge_key = $1
  ),
  ranked_results as (
    select results.*,
      rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank
    from public.multiplayer_results results cross join me
    where me.user_id is not null
      and results.user_id = me.user_id
      and results.daily_challenge_key = $1
      and results.daily_attempt between 1 and 3
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ),
  scored as (
    select ranked_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points,
      1
        + case when human_rank <= ceil(human_count::numeric / 2::numeric) then 1 else 0 end
        + case when human_rank = 1 then 1 else 0 end as result_stars
    from ranked_results
  ),
  own_best as (
    select scored.raw_points, scored.result_stars
    from scored
    order by scored.raw_points desc, scored.result_stars desc, scored.created_at asc, scored.id asc
    limit 1
  ),
  own_season_row as (
    select ranking.rank
    from public.multiplayer_daily_ranking($1, 1, (select user_id from me), 980) ranking
    join me on ranking.user_id = me.user_id
  )
  select attempts.attempts_used,
    floor(coalesce(own_best.raw_points, 0))::bigint as best_points,
    coalesce(own_best.result_stars, 0)::integer as best_stars,
    own_season_row.rank
  from attempts
  left join own_best on true
  left join own_season_row on true
  where (select user_id from me) is not null;
$$;

revoke execute on function public.multiplayer_daily_status(text) from public;
grant execute on function public.multiplayer_daily_status(text) to authenticated;
