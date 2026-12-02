-- Friends and direct messages stay server-owned. Browser clients use Edge Functions for all
-- mutations and reads, while private Realtime broadcasts carry invalidation pings only.

-- ---------------------------------------------------------------------------
-- Profiles: stable public user keys shared with the moderation and ranking surfaces.

alter table public.profiles
  add column if not exists user_key text;

update public.profiles profile
set user_key = encode(
  extensions.digest(
    convert_to('38-0:moderation:' || profile.id::text, 'UTF8'),
    'sha256'
  ),
  'hex'
)
where profile.user_key is null;

create unique index if not exists profiles_user_key_unique_idx
  on public.profiles (user_key);

create or replace function public.set_profile_user_key()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.user_key is null then
    new.user_key := encode(
      extensions.digest(
        convert_to('38-0:moderation:' || new.id::text, 'UTF8'),
        'sha256'
      ),
      'hex'
    );
  end if;
  return new;
end;
$$;

revoke execute on function public.set_profile_user_key() from public, anon, authenticated;

drop trigger if exists set_profile_user_key_before_insert on public.profiles;
create trigger set_profile_user_key_before_insert
  before insert on public.profiles
  for each row execute function public.set_profile_user_key();

alter table public.profiles
  alter column user_key set not null;

-- ---------------------------------------------------------------------------
-- Service-role-only friendship, block and direct-message storage.

create table if not exists public.friendships (
  user_a_id uuid not null references auth.users(id) on delete cascade,
  user_b_id uuid not null references auth.users(id) on delete cascade,
  status text not null check (status in ('pending', 'accepted')),
  requested_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_a_id, user_b_id),
  check (user_a_id < user_b_id)
);

create index if not exists friendships_user_b_idx
  on public.friendships (user_b_id);

alter table public.friendships enable row level security;
revoke all on table public.friendships from anon, authenticated;
grant all on table public.friendships to service_role;

create table if not exists public.user_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

alter table public.user_blocks enable row level security;
revoke all on table public.user_blocks from anon, authenticated;
grant all on table public.user_blocks to service_role;

create table if not exists public.direct_messages (
  id bigint generated always as identity primary key,
  user_a_id uuid not null,
  user_b_id uuid not null,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 500),
  client_message_id text,
  created_at timestamptz not null default now(),
  check (user_a_id < user_b_id),
  check (sender_id = user_a_id or sender_id = user_b_id)
);

create unique index if not exists direct_messages_sender_client_message_idx
  on public.direct_messages (sender_id, client_message_id)
  where client_message_id is not null;

create index if not exists direct_messages_pair_id_idx
  on public.direct_messages (user_a_id, user_b_id, id desc);

alter table public.direct_messages enable row level security;
revoke all on table public.direct_messages from anon, authenticated;
grant all on table public.direct_messages to service_role;

create table if not exists public.dm_reads (
  user_id uuid not null references auth.users(id) on delete cascade,
  other_user_id uuid not null,
  last_read_message_id bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, other_user_id)
);

alter table public.dm_reads enable row level security;
revoke all on table public.dm_reads from anon, authenticated;
grant all on table public.dm_reads to service_role;

-- ---------------------------------------------------------------------------
-- Private DM invalidation broadcasts. Payloads contain no message or profile data.

create or replace function public.can_receive_dm_broadcast(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.profiles profile
    where profile.id = auth.uid()
      and p_topic = 'dm-user:' || profile.user_key
  );
$$;

revoke execute on function public.can_receive_dm_broadcast(text) from public, anon;
grant execute on function public.can_receive_dm_broadcast(text) to authenticated;

drop policy if exists "dm users receive private invalidations" on realtime.messages;
create policy "dm users receive private invalidations"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and public.can_receive_dm_broadcast(realtime.topic())
  );

create or replace function public.broadcast_dm_invalidation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_key text;
begin
  for v_user_key in
    select profile.user_key
    from (values
      (1, case when new.sender_id = new.user_a_id then new.user_b_id else new.user_a_id end),
      (2, new.sender_id)
    ) as recipients(send_order, user_id)
    join public.profiles profile on profile.id = recipients.user_id
    order by recipients.send_order
  loop
    begin
      perform realtime.send(
        jsonb_build_object('kind', 'dm'),
        'dm_changed',
        'dm-user:' || v_user_key,
        true
      );
    exception when others then
      raise warning 'dm invalidation broadcast failed for user key %: %', v_user_key, sqlerrm;
    end;
  end loop;
  return null;
end;
$$;

revoke execute on function public.broadcast_dm_invalidation() from public, anon, authenticated;

drop trigger if exists broadcast_dm_invalidation_after_insert on public.direct_messages;
create trigger broadcast_dm_invalidation_after_insert
  after insert on public.direct_messages
  for each row execute function public.broadcast_dm_invalidation();

-- ---------------------------------------------------------------------------
-- Ranking RPCs: expose the same stable user key without changing ranking logic.

-- Drop every function before changing its OUT-column list; PostgreSQL cannot replace a function
-- when its return type changes.
drop function if exists public.multiplayer_ranking_totals_for_users(uuid[]);
drop function if exists public.daily_challenge_classic_champion();
drop function if exists public.daily_challenge_overall_ranking(text, integer, uuid, integer);
drop function if exists public.multiplayer_overall_ranking(text, integer, uuid, integer);
drop function if exists public.multiplayer_goals_ranking(text, integer, uuid, integer);
drop function if exists public.multiplayer_assists_ranking(text, integer, uuid, integer);
drop function if exists public.multiplayer_competition_ranking(text, text, integer, uuid, integer);
drop function if exists public.multiplayer_head_to_head(text, text, integer);


-- Daily Challenge overall ranking (latest definition: 0070_daily_title_bonus.sql).
create or replace function public.daily_challenge_overall_ranking(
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
  goal_difference bigint,
  wins bigint,
  challenges_played bigint,
  titles bigint
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case
        when coalesce($1, 'all') in ('all', 'classic', 'month', 'week', 'day')
          then coalesce($1, 'all')
        else 'all'
      end as period_name,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value,
      date '2026-07-17' as era_start_sp,
      -- Title bonus era: winning the daily campaign pays +50, unbeaten +100 (not stacked).
      -- Forward-only from the August challenges; July scores keep their raw points.
      date '2026-08-01' as title_bonus_start_sp,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      -- PostgreSQL date_trunc('week', ...) starts on Monday, matching ISO weeks.
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  scoped as (
    select scores.*
    from public.daily_challenge_scores scores
    cross join params
    where (params.period_name = 'all' and scores.challenge_date >= params.era_start_sp)
       or (params.period_name = 'classic' and scores.challenge_date < params.era_start_sp)
       or (params.period_name = 'day' and scores.challenge_date = params.today_sp)
       or (
         params.period_name = 'week'
         and scores.challenge_date >= params.week_start_sp
         and scores.challenge_date < params.week_start_sp + 7
       )
       or (
         params.period_name = 'month'
         and scores.challenge_date >= params.month_start_sp
         and scores.challenge_date < (params.month_start_sp + interval '1 month')::date
       )
  ),
  totals as (
    select
      scoped.user_id,
      (sum(scoped.points) + sum(
        case
          when scoped.challenge_date >= (select params2.title_bonus_start_sp from params params2) and scoped.won_title
            then case when scoped.losses = 0 then 100 else 50 end
          else 0
        end
      ))::bigint as total_points,
      sum(scoped.goal_difference)::bigint as goal_difference,
      sum(scoped.wins)::bigint as wins,
      count(*)::bigint as challenges_played,
      count(*) filter (where scoped.won_title)::bigint as titles,
      bool_or(scoped.is_member)::boolean as is_member
    from scoped
    group by scoped.user_id
  ),
  latest_profile as (
    select distinct on (scoped.user_id)
      scoped.user_id,
      scoped.display_name
    from scoped
    order by
      scoped.user_id,
      scoped.challenge_date desc,
      coalesce(scoped.updated_at, scoped.created_at) desc,
      scoped.created_at desc,
      scoped.challenge_key desc
  ),
  ranked as (
    select
      row_number() over (
        order by
          totals.total_points desc,
          totals.goal_difference desc,
          totals.wins desc,
          totals.titles desc,
          totals.challenges_played asc,
          latest_profile.display_name asc,
          totals.user_id asc
      ) as rank,
      totals.user_id,
      profile.user_key,
      latest_profile.display_name,
      totals.is_member,
      totals.total_points,
      totals.goal_difference,
      totals.wins,
      totals.challenges_played,
      totals.titles
    from totals
    join latest_profile on latest_profile.user_id = totals.user_id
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
    select ranked.*
    from ranked
    cross join params
    where params.caller_id is not null
      and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select *
  from page_rows
  union all
  select *
  from caller_row
  order by rank;
$$;

revoke execute on function public.daily_challenge_overall_ranking(text, integer, uuid, integer) from public;
grant execute on function public.daily_challenge_overall_ranking(text, integer, uuid, integer) to anon, authenticated;

-- Daily Challenge classic champion (latest definition: 0046_daily_ranking_windows.sql).
create or replace function public.daily_challenge_classic_champion()
returns table (
  display_name text,
  user_key text,
  total_points bigint
)
language sql
security definer
set search_path = public
as $$
  select
    ranking.display_name,
    profile.user_key,
    ranking.total_points
  from public.daily_challenge_overall_ranking('classic', 1, null::uuid) ranking
  join public.profiles profile on profile.id = ranking.user_id
  order by ranking.rank
  limit 1;
$$;

revoke execute on function public.daily_challenge_classic_champion() from public;
grant execute on function public.daily_challenge_classic_champion() to anon, authenticated;


-- Multiplayer overall ranking (latest definition: 0077_multiplayer_brazilian_cups.sql).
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

revoke execute on function public.multiplayer_overall_ranking(text, integer, uuid, integer) from public;
grant execute on function public.multiplayer_overall_ranking(text, integer, uuid, integer) to anon, authenticated;


-- Multiplayer goals ranking (latest definition: 0069_multiplayer_leaderboards.sql).
create or replace function public.multiplayer_goals_ranking(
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
      case when coalesce($1, 'all') in ('all', 'month', 'week', 'day') then coalesce($1, 'all') else 'all' end as period_name,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  scoped as (
    select results.*
    from public.multiplayer_results results cross join params
    where results.gf is not null
      and results.server_verified is true
      and results.human_count >= 4
      and (
        params.period_name = 'all'
        or (params.period_name = 'day'
          and (results.created_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
        or (params.period_name = 'week'
          and (results.created_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
          and (results.created_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
        or (params.period_name = 'month'
          and (results.created_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
          and (results.created_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
      )
  ),
  totals as (
    select scoped.user_id,
      sum(scoped.gf)::bigint as total,
      count(*)::bigint as rooms_played
    from scoped
    group by scoped.user_id
  ),
  latest_profile as (
    select distinct on (scoped.user_id)
      scoped.user_id, scoped.display_name, scoped.is_member
    from scoped
    order by scoped.user_id, scoped.created_at desc, scoped.id desc
  ),
  ranked as (
    select row_number() over (
      order by totals.total desc, totals.rooms_played asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, profile.user_key, latest_profile.display_name, latest_profile.is_member,
    totals.total, totals.rooms_played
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

revoke execute on function public.multiplayer_goals_ranking(text, integer, uuid, integer) from public;
grant execute on function public.multiplayer_goals_ranking(text, integer, uuid, integer) to anon, authenticated;

-- Multiplayer assists ranking (latest definition: 0069_multiplayer_leaderboards.sql).
create or replace function public.multiplayer_assists_ranking(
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
      case when coalesce($1, 'all') in ('all', 'month', 'week', 'day') then coalesce($1, 'all') else 'all' end as period_name,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  scoped as (
    select results.*
    from public.multiplayer_results results cross join params
    where results.camp_assists is not null
      and results.server_verified is true
      and results.human_count >= 4
      and (
        params.period_name = 'all'
        or (params.period_name = 'day'
          and (results.created_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
        or (params.period_name = 'week'
          and (results.created_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
          and (results.created_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
        or (params.period_name = 'month'
          and (results.created_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
          and (results.created_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
      )
  ),
  totals as (
    select scoped.user_id,
      sum(scoped.camp_assists)::bigint as total,
      count(*)::bigint as rooms_played
    from scoped
    group by scoped.user_id
  ),
  latest_profile as (
    select distinct on (scoped.user_id)
      scoped.user_id, scoped.display_name, scoped.is_member
    from scoped
    order by scoped.user_id, scoped.created_at desc, scoped.id desc
  ),
  ranked as (
    select row_number() over (
      order by totals.total desc, totals.rooms_played asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, profile.user_key, latest_profile.display_name, latest_profile.is_member,
    totals.total, totals.rooms_played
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

revoke execute on function public.multiplayer_assists_ranking(text, integer, uuid, integer) from public;
grant execute on function public.multiplayer_assists_ranking(text, integer, uuid, integer) to anon, authenticated;


-- Multiplayer competition ranking (latest definition: 0077_multiplayer_brazilian_cups.sql).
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

revoke execute on function public.multiplayer_competition_ranking(text, text, integer, uuid, integer) from public;
grant execute on function public.multiplayer_competition_ranking(text, text, integer, uuid, integer) to anon, authenticated;


-- Multiplayer head-to-head ranking (latest definition: 0076_multiplayer_head_to_head.sql).
create or replace function public.multiplayer_head_to_head(
  period text default 'all',
  opponent_key text default null,
  limit_n integer default 100
)
returns table (
  opponent_key text,
  user_key text,
  display_name text,
  is_member boolean,
  encounters bigint,
  wins bigint,
  draws bigint,
  losses bigint,
  goals_for bigint,
  goals_against bigint,
  last_played_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select
      auth.uid() as caller_id,
      case when coalesce($1, 'all') in ('all', 'month', 'week', 'day')
        then coalesce($1, 'all') else 'all' end as period_name,
      nullif(btrim($2), '') as requested_opponent_key,
      greatest(1, least(coalesce($3, 100), 200))::bigint as limit_value,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  scoped as (
    select
      matches.id,
      matches.played_at,
      case when matches.user_a_id = params.caller_id then matches.user_b_id else matches.user_a_id end as opponent_user_id,
      case when matches.user_a_id = params.caller_id then matches.user_b_key else matches.user_a_key end as public_opponent_key,
      case when matches.user_a_id = params.caller_id then matches.user_b_display_name else matches.user_a_display_name end as opponent_display_name,
      case when matches.user_a_id = params.caller_id then matches.user_b_is_member else matches.user_a_is_member end as opponent_is_member,
      case when matches.user_a_id = params.caller_id then matches.user_a_goals else matches.user_b_goals end as caller_goals,
      case when matches.user_a_id = params.caller_id then matches.user_b_goals else matches.user_a_goals end as opponent_goals,
      case
        when matches.winner_user_id is null then 0
        when matches.winner_user_id = params.caller_id then 1
        else -1
      end as outcome
    from public.multiplayer_head_to_head_matches matches
    cross join params
    where params.caller_id is not null
      and params.caller_id in (matches.user_a_id, matches.user_b_id)
      and (
        params.requested_opponent_key is null
        or params.requested_opponent_key = case
          when matches.user_a_id = params.caller_id then matches.user_b_key else matches.user_a_key
        end
      )
      and (
        params.period_name = 'all'
        or (params.period_name = 'day'
          and (matches.played_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
        or (params.period_name = 'week'
          and (matches.played_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
          and (matches.played_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
        or (params.period_name = 'month'
          and (matches.played_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
          and (matches.played_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
      )
  ),
  totals as (
    select
      scoped.opponent_user_id,
      scoped.public_opponent_key,
      (array_agg(scoped.opponent_display_name order by scoped.played_at desc, scoped.id desc))[1] as display_name,
      (array_agg(scoped.opponent_is_member order by scoped.played_at desc, scoped.id desc))[1] as is_member,
      count(*)::bigint as encounters,
      count(*) filter (where scoped.outcome = 1)::bigint as wins,
      count(*) filter (where scoped.outcome = 0)::bigint as draws,
      count(*) filter (where scoped.outcome = -1)::bigint as losses,
      sum(scoped.caller_goals)::bigint as goals_for,
      sum(scoped.opponent_goals)::bigint as goals_against,
      max(scoped.played_at) as last_played_at
    from scoped
    group by scoped.opponent_user_id, scoped.public_opponent_key
  )
  select
    totals.public_opponent_key as opponent_key,
    profile.user_key,
    totals.display_name,
    totals.is_member,
    totals.encounters,
    totals.wins,
    totals.draws,
    totals.losses,
    totals.goals_for,
    totals.goals_against,
    totals.last_played_at
  from totals
  join public.profiles profile on profile.id = totals.opponent_user_id
  order by totals.encounters desc, totals.last_played_at desc,
    lower(totals.display_name) asc, totals.public_opponent_key asc
  limit (select params.limit_value from params);
$$;

revoke execute on function public.multiplayer_head_to_head(text, text, integer) from public, anon;
grant execute on function public.multiplayer_head_to_head(text, text, integer) to authenticated;


-- Multiplayer totals helper (latest definition: 0086_multiplayer_season_points_notice.sql).
create or replace function public.multiplayer_ranking_totals_for_users(user_ids uuid[])
returns table (
  user_id uuid,
  user_key text,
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
  select requested.user_id,
    profile.user_key,
    coalesce(current_total.total_points, 0)::bigint as total_points
  from requested
  join public.profiles profile on profile.id = requested.user_id
  left join public.multiplayer_season_ranking_rows() as current_total
    on current_total.user_id = requested.user_id;
$$;

revoke all on function public.multiplayer_ranking_totals_for_users(uuid[]) from public;
grant execute on function public.multiplayer_ranking_totals_for_users(uuid[]) to service_role;
