-- Private leagues become a Patrono benefit (owner decision of 2026-11-19, card t_2a68db95).
--
-- Nothing is deleted: every league, member and invite stays.
--
-- The rule starts with season 7, on 2026-11-30 at 00:00 in Brasília (2026-11-30T03:00:00Z,
-- public.multiplayer_league_patron_rule_starts_at()). It turns on by the date, with no deploy at
-- midnight.
--   Until that instant (0128): an active member creates, renames and reopens a league, and every
--   league scores.
--   From that instant: only an active Patrono creates, renames and reopens. A league scores in a
--   season only while its owner is a Patrono. Otherwise it is frozen: it stays visible with its
--   members, and the season shows no points. It scores again when the owner is a Patrono again.
--   Joining, leaving, closing, kicking and the invites do not change, also in a frozen league.
--
-- Also in this migration:
-- 1. A league holds 100 members (it was 30).
-- 2. The league table reads the points of the season from public.multiplayer_season_standings
--    (0166, written by the settlement) and no longer computes the season of every player on each
--    call. It gains the goals of each member.
-- 3. At each season close the final table and the champion of every league are stored
--    (public.multiplayer_league_seasons, public.multiplayer_league_season_rows), starting with
--    season 6, which closes on 2026-11-30 under the old rule: every league counts in it. A season
--    gives a trophy when 3 or more members scored in it.
--
-- The answers of multiplayer_league_standings, multiplayer_my_leagues, multiplayer_league_create
-- and multiplayer_league_public gain columns, which changes their return type: PostgreSQL asks for
-- a drop and a create, so the grants are stated again. Names, arguments, the old columns and their
-- order stay as they were, and the new columns come last: a bundle from before this migration reads
-- the columns it knows by name.
--
-- Functions redefined from their bodies in 0117 and 0128; every changed spot has a "-- 0205:"
-- comment or is new text around the old one.

begin;

-- ---------------------------------------------------------------------------
-- 1. Limits. `src/multiplayerLeagues.ts` mirrors these numbers.

create or replace function public.multiplayer_league_limits()
returns table (
  open_leagues_per_owner integer,
  members_per_league integer,
  leagues_per_member integer,
  name_min_length integer,
  name_max_length integer
)
language sql
immutable
as $$
  select 3, 100, 10, 3, 32;
$$;

revoke execute on function public.multiplayer_league_limits() from public, anon, authenticated;
grant execute on function public.multiplayer_league_limits() to service_role;

-- ---------------------------------------------------------------------------
-- 2. The rule and its date.

-- The start of season 7. STABLE and not IMMUTABLE on purpose: the SQL tests replace it inside a
-- rolled-back transaction to run both sides of the date.
create function public.multiplayer_league_patron_rule_starts_at()
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select timestamptz '2026-11-30T03:00:00Z';
$$;

revoke all on function public.multiplayer_league_patron_rule_starts_at() from public, anon, authenticated;
grant execute on function public.multiplayer_league_patron_rule_starts_at() to service_role;

-- Who creates, renames and reopens a league now: an active member before the rule starts, an
-- active Patrono from then on. An account without a profile never does.
create function public.multiplayer_league_owner_can_manage(p_owner uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce((
    select case
      when now() < public.multiplayer_league_patron_rule_starts_at() then public.is_member(profiles)
      else public.is_patron(profiles)
    end
    from public.profiles profiles
    where profiles.id = p_owner
  ), false);
$$;

revoke all on function public.multiplayer_league_owner_can_manage(uuid) from public, anon, authenticated;
grant execute on function public.multiplayer_league_owner_can_manage(uuid) to service_role;

-- Whether the league of this owner scores in the season that starts at p_season_start. A season
-- from before the rule always counts. From the rule on, the owner must be a Patrono now.
create function public.multiplayer_league_season_counts(p_owner uuid, p_season_start timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select case
    when p_season_start < public.multiplayer_league_patron_rule_starts_at() then true
    else coalesce((
      select public.is_patron(profiles)
      from public.profiles profiles
      where profiles.id = p_owner
    ), false)
  end;
$$;

revoke all on function public.multiplayer_league_season_counts(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.multiplayer_league_season_counts(uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 3. The closed seasons of each league. Browser roles get nothing: every read goes through an RPC.

create table public.multiplayer_league_seasons (
  league_id uuid not null references public.multiplayer_leagues(id) on delete cascade,
  season_key text not null,
  season_number integer not null,
  season_start timestamptz not null,
  season_end timestamptz not null,
  -- false: the owner was not a Patrono at the close, so the season has no table and no champion.
  counted boolean not null,
  ranked_members integer not null,
  scoring_members integer not null,
  champion_user_id uuid references auth.users(id) on delete set null,
  trophy boolean not null default false,
  closed_at timestamptz not null default now(),
  primary key (league_id, season_key)
);

comment on table public.multiplayer_league_seasons is
  'One row per league and closed season (0205), written by close_multiplayer_league_seasons. counted = the league scored in that season.';

alter table public.multiplayer_league_seasons enable row level security;
revoke all on table public.multiplayer_league_seasons from public, anon, authenticated;
grant all on table public.multiplayer_league_seasons to service_role;

create table public.multiplayer_league_season_rows (
  league_id uuid not null,
  season_key text not null,
  rank integer not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  total_points bigint not null,
  rooms_played bigint not null,
  titles bigint not null,
  families_played bigint not null,
  goals bigint not null,
  wins_in_league bigint not null,
  primary key (league_id, season_key, user_id),
  foreign key (league_id, season_key)
    references public.multiplayer_league_seasons (league_id, season_key) on delete cascade
);

create index multiplayer_league_season_rows_user_idx
  on public.multiplayer_league_season_rows (user_id);

comment on table public.multiplayer_league_season_rows is
  'The final table of a league in a closed season that counted (0205): the members of that moment, in rank order.';

alter table public.multiplayer_league_season_rows enable row level security;
revoke all on table public.multiplayer_league_season_rows from public, anon, authenticated;
grant all on table public.multiplayer_league_season_rows to service_role;

-- ---------------------------------------------------------------------------
-- 4. Private helpers of the table: the state of a season, its goals and its duels. The league
--    page, "my leagues" and the close read the same three, so they never disagree.

-- The season a screen asks for ('current' or 'previous'), per league: its window, whether its
-- final table is stored, and whether it counts. A stored season answers what the close decided;
-- any other asks the rule now. No row when there is no such season (no 'previous' in season 1).
create function public._multiplayer_league_season_state(
  p_league_ids uuid[],
  p_season text default 'current'
)
returns table (
  league_id uuid,
  season_start timestamptz,
  season_end timestamptz,
  season_key text,
  is_stored boolean,
  counted boolean
)
language sql
stable
set search_path = ''
as $$
  with season_window as (
    select current_window.season_start, current_window.season_end, current_window.season_key,
      false as is_previous
    from public.multiplayer_current_season_window() current_window
    where lower(btrim(coalesce(p_season, 'current'))) is distinct from 'previous'
    union all
    select previous_window.season_start, previous_window.season_end, previous_window.season_key,
      true as is_previous
    from public.multiplayer_previous_season_window() previous_window
    where lower(btrim(coalesce(p_season, 'current'))) = 'previous'
  )
  select leagues.id,
    season_window.season_start,
    season_window.season_end,
    season_window.season_key,
    stored.league_id is not null as is_stored,
    case
      when stored.league_id is not null then stored.counted
      else public.multiplayer_league_season_counts(leagues.owner_id, season_window.season_start)
    end as counted
  from public.multiplayer_leagues leagues
  cross join season_window
  left join public.multiplayer_league_seasons stored
    on season_window.is_previous
    and stored.league_id = leagues.id
    and stored.season_key = season_window.season_key
  where leagues.id = any (coalesce(p_league_ids, array[]::uuid[]));
$$;

revoke all on function public._multiplayer_league_season_state(uuid[], text) from public, anon, authenticated;

-- Goals of each account in the rooms of a season. The filters are the ones of the season ranking
-- (multiplayer_season_portfolio_rows_for_users), and the read goes by user through
-- multiplayer_results_user_season_eligible_idx (0151). An account without a room has no row.
create function public._multiplayer_league_season_goals(
  p_user_ids uuid[],
  p_season_start timestamptz,
  p_season_end timestamptz
)
returns table (user_id uuid, goals bigint)
language sql
stable
set search_path = ''
as $$
  select results.user_id, coalesce(sum(results.gf), 0)::bigint as goals
  from public.multiplayer_results results
  where results.user_id = any (coalesce(p_user_ids, array[]::uuid[]))
    and coalesce(results.season_started_at, results.created_at) >= p_season_start
    and coalesce(results.season_started_at, results.created_at) < p_season_end
    and results.server_verified is true
    and results.engine_version >= 2
    and results.human_count >= 4
  group by results.user_id;
$$;

revoke all on function public._multiplayer_league_season_goals(uuid[], timestamptz, timestamptz)
  from public, anon, authenticated;

-- The matches of a season between two of these accounts, one row per match (0117 counted them
-- inside multiplayer_league_standings).
create function public._multiplayer_league_season_duels(
  p_user_ids uuid[],
  p_season_start timestamptz,
  p_season_end timestamptz
)
returns table (winner_user_id uuid)
language sql
stable
set search_path = ''
as $$
  select matches.winner_user_id
  from public.multiplayer_head_to_head_matches matches
  where matches.played_at >= p_season_start
    and matches.played_at < p_season_end
    and matches.user_a_id = any (coalesce(p_user_ids, array[]::uuid[]))
    and matches.user_b_id = any (coalesce(p_user_ids, array[]::uuid[]));
$$;

revoke all on function public._multiplayer_league_season_duels(uuid[], timestamptz, timestamptz)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. The private ranker of both screens (0117). It gains "goals", so it is dropped and created.
--    - A closed season with a stored final table that counted: the stored rows, as they were.
--    - Any other season: the members of today. Points, rooms, titles and families come from
--      multiplayer_season_standings for the season in progress, and from the season ranking
--      snapshot for a closed one (while a season that ended has no snapshot yet, its standings
--      rows still answer). A member without a row has zeros.
--    - A season that does not count: every member with zeros, in user_key order.

drop function public._multiplayer_league_member_ranks(uuid[], text);

create function public._multiplayer_league_member_ranks(
  p_league_ids uuid[],
  p_season text default 'current'
)
returns table (
  league_id uuid,
  user_id uuid,
  rank bigint,
  total_points bigint,
  rooms_played bigint,
  titles bigint,
  families_played bigint,
  goals bigint
)
language sql
stable
security definer
set search_path = public
set statement_timeout = '15s'
as $$
  with states as materialized (
    select season_state.league_id, season_state.season_start, season_state.season_end,
      season_state.season_key, season_state.is_stored, season_state.counted
    from public._multiplayer_league_season_state($1, $2) season_state
  ), season_window as materialized (
    -- Every league asks for the same season, so there is one window.
    select distinct states.season_start, states.season_end, states.season_key
    from states
  ), members as (
    select states.league_id, league_members.user_id, states.counted
    from states
    join public.multiplayer_league_members league_members on league_members.league_id = states.league_id
    where not (states.is_stored and states.counted)
  ), scoring as materialized (
    select coalesce(array_agg(distinct members.user_id), array[]::uuid[]) as user_ids
    from members
    where members.counted
  ), season_rows as (
    select standings.user_id,
      standings.total_points::bigint as total_points,
      standings.rooms_played::bigint as rooms_played,
      standings.titles::bigint as titles,
      standings.families_played::bigint as families_played
    from season_window
    join public.multiplayer_season_standings standings
      on standings.season_key = season_window.season_key::date
    where standings.user_id = any ((select scoring.user_ids from scoring)::uuid[])
      and not exists (
        select 1 from public.multiplayer_season_closures closures
        where closures.season_key = season_window.season_key
      )
    union all
    select snapshots.user_id,
      snapshots.total_points,
      snapshots.rooms_played,
      snapshots.titles,
      snapshots.families_played
    from season_window
    join public.multiplayer_season_ranking_snapshots snapshots
      on snapshots.season_key = season_window.season_key
    where snapshots.user_id = any ((select scoring.user_ids from scoring)::uuid[])
  ), season_goals as (
    select goals.user_id, goals.goals
    from season_window
    cross join lateral public._multiplayer_league_season_goals(
      (select scoring.user_ids from scoring),
      season_window.season_start,
      season_window.season_end
    ) goals
  )
  select final_rows.league_id,
    final_rows.user_id,
    final_rows.rank::bigint as rank,
    final_rows.total_points,
    final_rows.rooms_played,
    final_rows.titles,
    final_rows.families_played,
    final_rows.goals
  from states
  join public.multiplayer_league_season_rows final_rows
    on final_rows.league_id = states.league_id
    and final_rows.season_key = states.season_key
  where states.is_stored and states.counted
  union all
  select members.league_id,
    members.user_id,
    row_number() over (
      partition by members.league_id
      order by coalesce(season_rows.total_points, 0) desc,
        coalesce(season_rows.families_played, 0) desc,
        coalesce(season_rows.titles, 0) desc,
        coalesce(season_rows.rooms_played, 0) asc,
        profiles.user_key asc
    )::bigint as rank,
    coalesce(season_rows.total_points, 0)::bigint as total_points,
    coalesce(season_rows.rooms_played, 0)::bigint as rooms_played,
    coalesce(season_rows.titles, 0)::bigint as titles,
    coalesce(season_rows.families_played, 0)::bigint as families_played,
    coalesce(season_goals.goals, 0)::bigint as goals
  from members
  join public.profiles profiles on profiles.id = members.user_id
  left join season_rows on members.counted and season_rows.user_id = members.user_id
  left join season_goals on members.counted and season_goals.user_id = members.user_id;
$$;

revoke all on function public._multiplayer_league_member_ranks(uuid[], text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Read RPCs. No column exposes a uuid.

drop function public.multiplayer_league_create(text);
drop function public.multiplayer_my_leagues();

create function public.multiplayer_my_leagues()
returns table (
  key text,
  name text,
  role text,
  member_count bigint,
  owner_display_name text,
  is_open boolean,
  created_at timestamptz,
  my_rank bigint,
  is_frozen boolean,
  member_limit integer
)
language sql
stable
security definer
set search_path = public
set statement_timeout = '15s'
as $$
  with mine as (
    select leagues.id, leagues.key, leagues.name, leagues.owner_id,
      leagues.created_at, leagues.closed_at, league_members.role
    from public.multiplayer_league_members league_members
    join public.multiplayer_leagues leagues on leagues.id = league_members.league_id
    where auth.uid() is not null and league_members.user_id = auth.uid()
  ), states as materialized (
    -- 0205: a league that does not count in the season in progress is frozen.
    select season_state.league_id, season_state.counted
    from public._multiplayer_league_season_state(
      (select coalesce(array_agg(mine.id), array[]::uuid[]) from mine),
      'current'
    ) season_state
  ), ranks as (
    -- 0205: a frozen league has no table, so the caller has no rank in it.
    select member_ranks.league_id, member_ranks.rank
    from public._multiplayer_league_member_ranks(
      (select coalesce(array_agg(states.league_id), array[]::uuid[]) from states where states.counted),
      'current'
    ) member_ranks
    where member_ranks.user_id = auth.uid()
  )
  select mine.key,
    mine.name,
    mine.role,
    (
      select count(*) from public.multiplayer_league_members counted
      where counted.league_id = mine.id
    )::bigint as member_count,
    owner_profile.display_name as owner_display_name,
    mine.closed_at is null as is_open,
    mine.created_at,
    ranks.rank as my_rank,
    -- A closed league is listed as closed, not as frozen too: the mark is for an open league.
    (mine.closed_at is null and not coalesce(states.counted, false)) as is_frozen,
    (select limits.members_per_league from public.multiplayer_league_limits() limits) as member_limit
  from mine
  left join public.profiles owner_profile on owner_profile.id = mine.owner_id
  left join states on states.league_id = mine.id
  left join ranks on ranks.league_id = mine.id
  order by (mine.closed_at is not null), mine.created_at asc;
$$;

revoke execute on function public.multiplayer_my_leagues() from public, anon;
grant execute on function public.multiplayer_my_leagues() to authenticated;

drop function public.multiplayer_league_public(text);

create function public.multiplayer_league_public(p_key text)
returns table (
  key text,
  name text,
  owner_display_name text,
  owner_user_key text,
  member_count bigint,
  created_at timestamptz,
  is_open boolean,
  viewer_role text,
  member_limit integer,
  owner_is_patron boolean,
  is_frozen boolean,
  season_number integer,
  season_ends_at timestamptz,
  champions jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  select leagues.key,
    leagues.name,
    owner_profile.display_name as owner_display_name,
    owner_profile.user_key as owner_user_key,
    (
      select count(*) from public.multiplayer_league_members counted
      where counted.league_id = leagues.id
    )::bigint as member_count,
    leagues.created_at,
    leagues.closed_at is null as is_open,
    (
      select viewer.role from public.multiplayer_league_members viewer
      where viewer.league_id = leagues.id and viewer.user_id = auth.uid()
    ) as viewer_role,
    (select limits.members_per_league from public.multiplayer_league_limits() limits) as member_limit,
    coalesce(public.is_patron(owner_profile), false) as owner_is_patron,
    not coalesce(season_state.counted, false) as is_frozen,
    season_window.season_number,
    season_window.season_end as season_ends_at,
    -- The champions of the closed seasons, newest first. A closed league keeps its history for
    -- its own members only, as its standings do.
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'season_number', recent.season_number,
          'season_key', recent.season_key,
          'display_name', recent.display_name,
          'user_key', recent.user_key,
          'total_points', recent.total_points,
          'trophy', recent.trophy
        )
        order by recent.season_number desc
      )
      from (
        select seasons.season_number, seasons.season_key, champion_profile.display_name,
          champion_profile.user_key, champion_row.total_points, seasons.trophy
        from public.multiplayer_league_seasons seasons
        join public.profiles champion_profile on champion_profile.id = seasons.champion_user_id
        left join public.multiplayer_league_season_rows champion_row
          on champion_row.league_id = seasons.league_id
          and champion_row.season_key = seasons.season_key
          and champion_row.user_id = seasons.champion_user_id
        where seasons.league_id = leagues.id
          and (
            leagues.closed_at is null
            or exists (
              select 1 from public.multiplayer_league_members viewer
              where viewer.league_id = leagues.id and viewer.user_id = auth.uid()
            )
          )
        order by seasons.season_number desc
        limit 12
      ) recent
    ), '[]'::jsonb) as champions
  from public.multiplayer_leagues leagues
  cross join public.multiplayer_season_window_at(now()) season_window
  left join lateral public._multiplayer_league_season_state(array[leagues.id], 'current') season_state on true
  left join public.profiles owner_profile on owner_profile.id = leagues.owner_id
  where leagues.key = public.multiplayer_league_normalize_key(p_key)
  limit 1;
$$;

revoke execute on function public.multiplayer_league_public(text) from public;
grant execute on function public.multiplayer_league_public(text) to anon, authenticated;

drop function public.multiplayer_league_standings(text, text);

create function public.multiplayer_league_standings(
  p_key text,
  p_season text default 'current'
)
returns table (
  rank bigint,
  user_key text,
  display_name text,
  is_member boolean,
  is_patron boolean,
  equipped_frame_key text,
  total_points bigint,
  rooms_played bigint,
  titles bigint,
  families_played bigint,
  is_owner boolean,
  is_me boolean,
  wins_in_league bigint,
  games_between bigint,
  goals bigint
)
language plpgsql
stable
security definer
set search_path = public
set statement_timeout = '15s'
as $$
declare
  v_caller uuid := auth.uid();
  v_key text := public.multiplayer_league_normalize_key(p_key);
  v_league public.multiplayer_leagues;
  v_state record;
begin
  if v_caller is null then
    raise exception 'multiplayer-league-auth-required' using errcode = '42501';
  end if;
  select * into v_league from public.multiplayer_leagues leagues where leagues.key = v_key;
  if not found then
    raise exception 'multiplayer-league-not-found' using errcode = 'P0002';
  end if;
  -- A closed league keeps its history for its own members only.
  if v_league.closed_at is not null and not exists (
    select 1 from public.multiplayer_league_members league_members
    where league_members.league_id = v_league.id and league_members.user_id = v_caller
  ) then
    raise exception 'multiplayer-league-closed' using errcode = '42501';
  end if;

  -- 0205: the window of the season, whether its final table is stored and whether it counts.
  select season_state.season_start, season_state.season_end, season_state.season_key,
    season_state.is_stored, season_state.counted
  into v_state
  from public._multiplayer_league_season_state(array[v_league.id], p_season) season_state;

  return query
  with members as (
    select league_members.user_id, league_members.role
    from public.multiplayer_league_members league_members
    where league_members.league_id = v_league.id
  ), ranks as (
    -- The stored final table of a closed season lists who was in it then; every other table
    -- lists the members of today.
    select member_ranks.user_id,
      member_ranks.rank,
      member_ranks.total_points,
      member_ranks.rooms_played,
      member_ranks.titles,
      member_ranks.families_played,
      member_ranks.goals
    from public._multiplayer_league_member_ranks(array[v_league.id], p_season) member_ranks
  ), duels as (
    -- A season that does not count has no duels.
    select season_duels.winner_user_id
    from public._multiplayer_league_season_duels(
      array(select ranks.user_id from ranks),
      v_state.season_start,
      v_state.season_end
    ) season_duels
    where v_state.counted
  ), duel_wins as (
    select final_rows.user_id, final_rows.wins_in_league
    from public.multiplayer_league_season_rows final_rows
    where v_state.is_stored
      and final_rows.league_id = v_league.id
      and final_rows.season_key = v_state.season_key
    union all
    select duels.winner_user_id as user_id, count(*)::bigint as wins_in_league
    from duels
    where not v_state.is_stored and duels.winner_user_id is not null
    group by duels.winner_user_id
  )
  select ranks.rank,
    profiles.user_key,
    profiles.display_name,
    public.is_member(profiles) as is_member,
    public.is_patron(profiles) as is_patron,
    case
      when loadouts.frame_key = 'patron' and public.is_patron(profiles) then loadouts.patron_frame_key
      when loadouts.frame_key = 'patron' and equipped_award.medal_key is not null then equipped_award.medal_key
      when loadouts.frame_key = 'patron' and public.is_member(profiles) then 'member'
      when loadouts.frame_key = 'member' then 'member'
      when loadouts.frame_key = 'medal' then equipped_award.medal_key
      else null
    end as equipped_frame_key,
    ranks.total_points,
    ranks.rooms_played,
    ranks.titles,
    ranks.families_played,
    coalesce(members.role = 'owner', false) as is_owner,
    (profiles.id = v_caller) as is_me,
    coalesce(duel_wins.wins_in_league, 0)::bigint as wins_in_league,
    (select count(*)::bigint from duels) as games_between,
    ranks.goals
  from ranks
  join public.profiles profiles on profiles.id = ranks.user_id
  left join members on members.user_id = ranks.user_id
  left join duel_wins on duel_wins.user_id = ranks.user_id
  left join public.multiplayer_medal_loadouts loadouts on loadouts.user_id = profiles.id
  left join public.multiplayer_medal_awards equipped_award
    on loadouts.frame_key in ('medal', 'patron')
    and equipped_award.id = loadouts.award_id
    and equipped_award.user_id = profiles.id
  order by ranks.rank;
end;
$$;

revoke execute on function public.multiplayer_league_standings(text, text) from public, anon;
grant execute on function public.multiplayer_league_standings(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Write RPCs of the owner. Join, leave, close and kick keep their 0117 bodies.

create function public.multiplayer_league_create(p_name text)
returns table (
  key text,
  name text,
  role text,
  member_count bigint,
  owner_display_name text,
  is_open boolean,
  created_at timestamptz,
  my_rank bigint,
  is_frozen boolean,
  member_limit integer
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller uuid := auth.uid();
  v_name text := public.multiplayer_league_normalize_name(p_name);
  v_limits record;
  v_league_id uuid;
  v_key text;
begin
  if v_caller is null then
    raise exception 'multiplayer-league-auth-required' using errcode = '42501';
  end if;
  if v_name is null then
    raise exception 'multiplayer-league-invalid-name' using errcode = '22023';
  end if;
  -- 0205: an active member until the Patrono rule starts, an active Patrono from then on.
  if not public.multiplayer_league_owner_can_manage(v_caller) then
    raise exception using errcode = '42501', message = case
      when now() >= public.multiplayer_league_patron_rule_starts_at() then 'multiplayer-league-patron-only'
      else 'multiplayer-league-member-only'
    end;
  end if;

  select * into v_limits from public.multiplayer_league_limits();

  if (
    select count(*) from public.multiplayer_leagues leagues
    where leagues.owner_id = v_caller and leagues.closed_at is null
  ) >= v_limits.open_leagues_per_owner then
    raise exception 'multiplayer-league-owner-limit' using errcode = 'P0001';
  end if;
  if (
    select count(*) from public.multiplayer_league_members league_members
    where league_members.user_id = v_caller
  ) >= v_limits.leagues_per_member then
    raise exception 'multiplayer-league-member-limit' using errcode = 'P0001';
  end if;

  insert into public.multiplayer_leagues (key, name, owner_id)
  values (public.multiplayer_league_new_key(), v_name, v_caller)
  returning id, multiplayer_leagues.key into v_league_id, v_key;

  insert into public.multiplayer_league_members (league_id, user_id, role)
  values (v_league_id, v_caller, 'owner');

  return query select mine.* from public.multiplayer_my_leagues() mine where mine.key = v_key;
end;
$$;

revoke execute on function public.multiplayer_league_create(text) from public, anon;
grant execute on function public.multiplayer_league_create(text) to authenticated;

create or replace function public.multiplayer_league_rename(p_key text, p_name text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller uuid := auth.uid();
  v_key text := public.multiplayer_league_normalize_key(p_key);
  v_name text := public.multiplayer_league_normalize_name(p_name);
  v_league public.multiplayer_leagues;
begin
  if v_caller is null then
    raise exception 'multiplayer-league-auth-required' using errcode = '42501';
  end if;
  if v_name is null then
    raise exception 'multiplayer-league-invalid-name' using errcode = '22023';
  end if;
  select * into v_league from public.multiplayer_leagues leagues where leagues.key = v_key;
  if not found then
    raise exception 'multiplayer-league-not-found' using errcode = 'P0002';
  end if;
  if v_league.owner_id <> v_caller then
    raise exception 'multiplayer-league-owner-only' using errcode = '42501';
  end if;
  if v_league.closed_at is not null then
    raise exception 'multiplayer-league-closed' using errcode = '42501';
  end if;
  -- An owner whose plan expired keeps the league. Only the rename needs the active plan.
  -- 0205: an active member until the Patrono rule starts, an active Patrono from then on.
  if not public.multiplayer_league_owner_can_manage(v_caller) then
    raise exception using errcode = '42501', message = case
      when now() >= public.multiplayer_league_patron_rule_starts_at() then 'multiplayer-league-patron-only'
      else 'multiplayer-league-member-only'
    end;
  end if;

  update public.multiplayer_leagues
  set name = v_name, updated_at = now()
  where id = v_league.id;
  return true;
end;
$$;

revoke execute on function public.multiplayer_league_rename(text, text) from public, anon;
grant execute on function public.multiplayer_league_rename(text, text) to authenticated;

create or replace function public.multiplayer_league_reopen(p_key text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller uuid := auth.uid();
  v_key text := public.multiplayer_league_normalize_key(p_key);
  v_league public.multiplayer_leagues;
  v_limits record;
begin
  if v_caller is null then
    raise exception 'multiplayer-league-auth-required' using errcode = '42501';
  end if;
  select * into v_league from public.multiplayer_leagues leagues where leagues.key = v_key;
  if not found then
    raise exception 'multiplayer-league-not-found' using errcode = 'P0002';
  end if;
  if v_league.owner_id <> v_caller then
    raise exception 'multiplayer-league-owner-only' using errcode = '42501';
  end if;
  -- 0205: an active member until the Patrono rule starts, an active Patrono from then on.
  if not public.multiplayer_league_owner_can_manage(v_caller) then
    raise exception using errcode = '42501', message = case
      when now() >= public.multiplayer_league_patron_rule_starts_at() then 'multiplayer-league-patron-only'
      else 'multiplayer-league-member-only'
    end;
  end if;

  select * into v_limits from public.multiplayer_league_limits();
  if (
    select count(*) from public.multiplayer_leagues leagues
    where leagues.owner_id = v_caller and leagues.closed_at is null
  ) >= v_limits.open_leagues_per_owner then
    raise exception 'multiplayer-league-owner-limit' using errcode = 'P0001';
  end if;

  update public.multiplayer_leagues
  set closed_at = null, updated_at = now()
  where id = v_league.id;
  return true;
end;
$$;

revoke execute on function public.multiplayer_league_reopen(text) from public, anon;
grant execute on function public.multiplayer_league_reopen(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. The close. For every closed season from 6 on (multiplayer_season_closures, so the season
--    ranking snapshot already exists) and every league that lived in it (created before its end,
--    not closed before its start) and has no row yet:
--    - the league counted: the final table of the members who had joined before the end, with the
--      points of the snapshot (zeros for a member who did not play), the goals and the wins
--      between members, in the order of the league table. The champion is the first when it
--      scored. The season gives a trophy when 3 or more members scored;
--    - the league did not count: one row with counted = false, no table and no champion.
--    A second run writes nothing. Returns the number of league seasons written.

create function public.close_multiplayer_league_seasons()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_written integer := 0;
  v_counted boolean;
  v_ranked integer;
  v_scoring integer;
  v_champion uuid;
  s record;
begin
  perform pg_advisory_xact_lock(hashtextextended('close_multiplayer_league_seasons', 0));

  for s in
    select closures.season_key, closures.season_number, closures.season_start, closures.season_end,
      leagues.id as league_id, leagues.owner_id
    from public.multiplayer_season_closures closures
    join public.multiplayer_leagues leagues
      on leagues.created_at < closures.season_end
      and (leagues.closed_at is null or leagues.closed_at >= closures.season_start)
    where closures.season_number >= 6
      and not exists (
        select 1 from public.multiplayer_league_seasons done
        where done.league_id = leagues.id and done.season_key = closures.season_key
      )
    order by closures.season_number, leagues.created_at, leagues.id
  loop
    v_counted := public.multiplayer_league_season_counts(s.owner_id, s.season_start);
    v_ranked := 0;
    v_scoring := 0;
    v_champion := null;

    insert into public.multiplayer_league_seasons (
      league_id, season_key, season_number, season_start, season_end,
      counted, ranked_members, scoring_members
    ) values (
      s.league_id, s.season_key, s.season_number, s.season_start, s.season_end,
      v_counted, 0, 0
    );

    if v_counted then
      insert into public.multiplayer_league_season_rows (
        league_id, season_key, rank, user_id, total_points, rooms_played, titles,
        families_played, goals, wins_in_league
      )
      with members as (
        select league_members.user_id
        from public.multiplayer_league_members league_members
        where league_members.league_id = s.league_id
          and league_members.joined_at < s.season_end
      ), member_ids as materialized (
        select coalesce(array_agg(members.user_id), array[]::uuid[]) as user_ids from members
      ), duel_wins as (
        select duels.winner_user_id as user_id, count(*)::bigint as wins_in_league
        from public._multiplayer_league_season_duels(
          (select member_ids.user_ids from member_ids), s.season_start, s.season_end
        ) duels
        where duels.winner_user_id is not null
        group by duels.winner_user_id
      )
      select s.league_id,
        s.season_key,
        row_number() over (
          order by coalesce(snapshots.total_points, 0) desc,
            coalesce(snapshots.families_played, 0) desc,
            coalesce(snapshots.titles, 0) desc,
            coalesce(snapshots.rooms_played, 0) asc,
            profiles.user_key asc
        )::integer,
        members.user_id,
        coalesce(snapshots.total_points, 0),
        coalesce(snapshots.rooms_played, 0),
        coalesce(snapshots.titles, 0),
        coalesce(snapshots.families_played, 0),
        coalesce(season_goals.goals, 0),
        coalesce(duel_wins.wins_in_league, 0)
      from members
      join public.profiles profiles on profiles.id = members.user_id
      left join public.multiplayer_season_ranking_snapshots snapshots
        on snapshots.season_key = s.season_key and snapshots.user_id = members.user_id
      left join public._multiplayer_league_season_goals(
        (select member_ids.user_ids from member_ids), s.season_start, s.season_end
      ) season_goals on season_goals.user_id = members.user_id
      left join duel_wins on duel_wins.user_id = members.user_id;
      get diagnostics v_ranked = row_count;

      select count(*) filter (where final_rows.total_points > 0)::integer,
        (array_agg(final_rows.user_id) filter (where final_rows.rank = 1 and final_rows.total_points > 0))[1]
      into v_scoring, v_champion
      from public.multiplayer_league_season_rows final_rows
      where final_rows.league_id = s.league_id and final_rows.season_key = s.season_key;

      update public.multiplayer_league_seasons seasons
      set ranked_members = v_ranked,
        scoring_members = coalesce(v_scoring, 0),
        champion_user_id = v_champion,
        trophy = coalesce(v_scoring, 0) >= 3
      where seasons.league_id = s.league_id and seasons.season_key = s.season_key;
    end if;

    v_written := v_written + 1;
  end loop;

  return v_written;
end;
$$;

revoke all on function public.close_multiplayer_league_seasons() from public, anon, authenticated;
grant execute on function public.close_multiplayer_league_seasons() to service_role;

-- Hourly, at minute 25. The season close itself waits one hour after the season ends, so the
-- league tables of a season appear at most one hour after its ranking snapshot.
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed. close-multiplayer-league-seasons is not scheduled.';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'close-multiplayer-league-seasons') then
    perform cron.unschedule('close-multiplayer-league-seasons');
  end if;
  perform cron.schedule(
    'close-multiplayer-league-seasons',
    '25 * * * *',
    $cron$select public.close_multiplayer_league_seasons();$cron$
  );
end;
$$;

commit;
