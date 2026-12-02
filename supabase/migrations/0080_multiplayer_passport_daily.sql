-- Multiplayer Season + Passport + Arena of the Day.
-- File-only rollout: migration -> multiplayer-room -> front end.

alter table public.multiplayer_results
  add column if not exists daily_challenge_key text,
  add column if not exists daily_attempt smallint,
  add column if not exists stars boolean not null default false,
  add column if not exists encyclopedia boolean not null default false;

alter table public.multiplayer_results
  drop constraint if exists multiplayer_results_daily_attempt_check;
alter table public.multiplayer_results
  add constraint multiplayer_results_daily_attempt_check check (
    (daily_challenge_key is null and daily_attempt is null)
    or (
      daily_challenge_key ~ '^multi-daily:[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and daily_attempt between 1 and 2
    )
  ) not valid;
alter table public.multiplayer_results
  validate constraint multiplayer_results_daily_attempt_check;

create index if not exists multiplayer_results_daily_ranking_idx
  on public.multiplayer_results (daily_challenge_key, server_verified, created_at desc)
  where daily_challenge_key is not null;

create table if not exists public.multiplayer_daily_attempts (
  id uuid primary key default gen_random_uuid(),
  challenge_key text not null,
  challenge_date date not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- Rooms are ephemeral and pruned shortly after finishing. Keep their UUID as durable audit
  -- evidence without a foreign key, otherwise room cleanup would erase the consumed attempt.
  room_id uuid not null,
  attempt_number smallint not null check (attempt_number between 1 and 2),
  consumed_at timestamptz not null default now(),
  constraint multiplayer_daily_attempts_key_check
    check (challenge_key = 'multi-daily:' || challenge_date::text),
  unique (challenge_key, user_id, attempt_number),
  unique (challenge_key, user_id, room_id)
);

create index if not exists multiplayer_daily_attempts_room_idx
  on public.multiplayer_daily_attempts (room_id, user_id);

alter table public.multiplayer_daily_attempts enable row level security;
revoke all on table public.multiplayer_daily_attempts from anon, authenticated;

-- The exact campaign formula remains SQL-only. New ranking RPCs reuse this private helper;
-- the browser receives final scores and progress, never the constants or formula shape.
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
    public.multiplayer_result_points(greatest(coalesce(p_human_rank, 1), 1))::numeric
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

create or replace function public.reserve_multiplayer_daily_attempt(
  p_challenge_key text,
  p_challenge_date date,
  p_room_id uuid,
  p_user_id uuid
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing integer;
  v_next integer;
begin
  if p_challenge_key <> 'multi-daily:' || p_challenge_date::text then
    raise exception 'invalid-multiplayer-daily-key';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_challenge_key || ':' || p_user_id::text, 0));

  select attempt_number into v_existing
  from public.multiplayer_daily_attempts
  where challenge_key = p_challenge_key
    and user_id = p_user_id
    and room_id = p_room_id;
  if v_existing is not null then return v_existing; end if;

  select coalesce(max(attempt_number), 0) + 1 into v_next
  from public.multiplayer_daily_attempts
  where challenge_key = p_challenge_key and user_id = p_user_id;

  if v_next > 2 then return null; end if;

  insert into public.multiplayer_daily_attempts (
    challenge_key, challenge_date, user_id, room_id, attempt_number
  ) values (
    p_challenge_key, p_challenge_date, p_user_id, p_room_id, v_next
  );
  return v_next;
end;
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
      greatest(
        date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo',
        '2026-08-06T03:00:00Z'::timestamptz
      ) as season_start,
      (date_trunc('month', now() at time zone 'America/Sao_Paulo') + interval '1 month')
        at time zone 'America/Sao_Paulo' as season_end
  ),
  ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank,
      case
        when results.competition in ('worldcup', 'worldcup2026') then 'worldcup'
        when results.competition in ('brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil') then 'brasileirao'
        else results.competition
      end as family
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
  family_slots as (
    select scored.*,
      row_number() over (
        partition by scored.user_id, scored.family
        order by scored.raw_points desc, scored.created_at asc, scored.id asc
      ) as family_slot
    from scored
  ),
  family_activity as (
    select scored.user_id, scored.family,
      count(*)::bigint as rooms_played,
      bool_or(scored.stars is false and scored.encyclopedia is false) as normal_completed,
      bool_or(scored.encyclopedia is true) as encyclopedia_completed,
      bool_or(scored.stars is true) as stars_completed
    from scored
    group by scored.user_id, scored.family
  ),
  family_totals as (
    select family_slots.user_id, family_slots.family,
      sum(case
        when family_slot = 1 then raw_points
        when family_slot = 2 then raw_points * 0.40::numeric
        when family_slot = 3 then raw_points * 0.20::numeric
        else 0::numeric
      end) as family_points,
      family_activity.rooms_played,
      family_activity.rooms_played >= 3
        and family_activity.normal_completed
        and family_activity.encyclopedia_completed
        and family_activity.stars_completed as mastered
    from family_slots
    join family_activity using (user_id, family)
    where family_slot <= 3
    group by family_slots.user_id, family_slots.family,
      family_activity.rooms_played, family_activity.normal_completed,
      family_activity.encyclopedia_completed, family_activity.stars_completed
  ),
  ranked_families as (
    select family_totals.*,
      row_number() over (
        partition by family_totals.user_id
        order by family_totals.family_points desc, family_totals.family asc
      ) as family_rank
    from family_totals
  ),
  portfolio as (
    select ranked_families.user_id,
      count(*)::bigint as families_played,
      count(*) filter (where mastered) = 6 as passport_complete,
      floor(
        sum(case when family_rank <= 5 then family_points else 0::numeric end)
        * case when count(*) filter (where mastered) = 6 then 1.10::numeric else 1::numeric end
      )::bigint as total_points
    from ranked_families
    group by ranked_families.user_id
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
    to_char(params.season_start at time zone 'America/Sao_Paulo', 'YYYY-MM') as season_key,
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
    select
      auth.uid() as user_id,
      greatest(
        date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo',
        '2026-08-06T03:00:00Z'::timestamptz
      ) as season_start,
      (date_trunc('month', now() at time zone 'America/Sao_Paulo') + interval '1 month')
        at time zone 'America/Sao_Paulo' as season_end
  ),
  families(family) as (
    values ('worldcup'), ('brasileirao'), ('english'), ('champions'), ('libertadores'), ('euro')
  ),
  ranked_results as (
    select results.*,
      rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank,
      case
        when results.competition in ('worldcup', 'worldcup2026') then 'worldcup'
        when results.competition in ('brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil') then 'brasileirao'
        else results.competition
      end as family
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
        partition by scored.family
        order by scored.raw_points desc, scored.created_at asc, scored.id asc
      ) as family_slot
    from scored
  ),
  totals as (
    select slotted.family,
      max(slotted.raw_points) filter (where family_slot = 1) as best_points,
      max(slotted.raw_points) filter (where family_slot = 2) as second_points,
      max(slotted.raw_points) filter (where family_slot = 3) as third_points,
      count(*)::bigint as rooms_played,
      count(*) filter (where slotted.final_rank = 1)::bigint as titles,
      bool_or(slotted.stars is false and slotted.encyclopedia is false) as normal_completed,
      bool_or(slotted.encyclopedia is true) as encyclopedia_completed,
      bool_or(slotted.stars is true) as stars_completed
    from slotted
    group by slotted.family
  )
  select families.family,
    floor(coalesce(totals.best_points, 0))::bigint as best_points,
    floor(coalesce(totals.second_points, 0))::bigint as second_points,
    floor(coalesce(totals.third_points, 0))::bigint as third_points,
    floor(
      coalesce(totals.best_points, 0)
        + coalesce(totals.second_points, 0) * 0.40::numeric
        + coalesce(totals.third_points, 0) * 0.20::numeric
    )::bigint
      as contribution_points,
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
    to_char(params.season_start at time zone 'America/Sao_Paulo', 'YYYY-MM') as season_key,
    params.season_end as season_ends_at
  from families cross join params
  left join totals using (family)
  where params.user_id is not null
  order by case families.family
    when 'worldcup' then 1 when 'brasileirao' then 2 when 'english' then 3
    when 'champions' then 4 when 'libertadores' then 5 else 6 end;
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
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value
  ),
  ranked_results as (
    select results.*,
      rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank
    from public.multiplayer_results results cross join params
    where results.daily_challenge_key = params.challenge_key
      and results.daily_attempt between 1 and 2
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
  best as (
    select distinct on (scored.user_id)
      scored.user_id, scored.display_name, scored.is_member,
      floor(scored.raw_points)::bigint as total_points,
      scored.result_stars::integer as stars
    from scored
    order by scored.user_id, scored.raw_points desc, scored.created_at asc, scored.id asc
  ),
  attempts as (
    select multiplayer_daily_attempts.user_id, count(*)::bigint as attempts_used
    from public.multiplayer_daily_attempts cross join params
    where multiplayer_daily_attempts.challenge_key = params.challenge_key
    group by multiplayer_daily_attempts.user_id
  ),
  ranked as (
    select row_number() over (
      order by best.total_points desc, best.stars desc,
        coalesce(attempts.attempts_used, 0) asc, best.display_name asc, best.user_id asc
    ) as rank,
    best.user_id, best.display_name, best.is_member, best.total_points, best.stars,
    coalesce(attempts.attempts_used, 0)::bigint as attempts_used
    from best left join attempts using (user_id)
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
  own_row as (
    select ranking.total_points, ranking.stars, ranking.rank
    from public.multiplayer_daily_ranking($1, 1, (select user_id from me), 980) ranking
    join me on ranking.user_id = me.user_id
  )
  select attempts.attempts_used,
    coalesce(own_row.total_points, 0)::bigint as best_points,
    coalesce(own_row.stars, 0)::integer as best_stars,
    own_row.rank
  from attempts left join own_row on true
  where (select user_id from me) is not null;
$$;

revoke execute on function public.multiplayer_daily_status(text) from public;
grant execute on function public.multiplayer_daily_status(text) to authenticated;
