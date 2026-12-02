-- Ligas: private leagues that a Patrono creates and anyone joins by link.
-- The server owns every gate: the Patrono check, the limits and the standings.
-- The tables stay closed. Every read and every write goes through an RPC.
-- This file is idempotent. You can run it again on the dashboard without side effects.

begin;

-- ---------------------------------------------------------------------------
-- 1. Tables.

create table if not exists public.multiplayer_leagues (
  id uuid primary key default gen_random_uuid(),
  key text not null,
  name text not null,
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz
);

create unique index if not exists multiplayer_leagues_key_unique_idx
  on public.multiplayer_leagues (key);
create index if not exists multiplayer_leagues_owner_idx
  on public.multiplayer_leagues (owner_id);

-- The invite key drops 0, O, 1 and I. A player reads it out loud without a typo.
alter table public.multiplayer_leagues
  drop constraint if exists multiplayer_leagues_key_check;
alter table public.multiplayer_leagues
  add constraint multiplayer_leagues_key_check
  check (key ~ '^[A-HJ-NP-Z2-9]{8}$') not valid;
alter table public.multiplayer_leagues
  validate constraint multiplayer_leagues_key_check;

alter table public.multiplayer_leagues
  drop constraint if exists multiplayer_leagues_name_check;
alter table public.multiplayer_leagues
  add constraint multiplayer_leagues_name_check
  check (char_length(btrim(name)) between 3 and 32 and name !~ '[[:cntrl:]]') not valid;
alter table public.multiplayer_leagues
  validate constraint multiplayer_leagues_name_check;

alter table public.multiplayer_leagues enable row level security;
revoke all on table public.multiplayer_leagues from public, anon, authenticated;
grant all on table public.multiplayer_leagues to service_role;

create table if not exists public.multiplayer_league_members (
  league_id uuid not null references public.multiplayer_leagues(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member',
  joined_at timestamptz not null default now(),
  primary key (league_id, user_id)
);

create index if not exists multiplayer_league_members_user_idx
  on public.multiplayer_league_members (user_id);

alter table public.multiplayer_league_members
  drop constraint if exists multiplayer_league_members_role_check;
alter table public.multiplayer_league_members
  add constraint multiplayer_league_members_role_check
  check (role in ('owner', 'member')) not valid;
alter table public.multiplayer_league_members
  validate constraint multiplayer_league_members_role_check;

alter table public.multiplayer_league_members enable row level security;
revoke all on table public.multiplayer_league_members from public, anon, authenticated;
grant all on table public.multiplayer_league_members to service_role;

-- ---------------------------------------------------------------------------
-- 2. Limits. One SQL catalog. `src/multiplayerLeagues.ts` mirrors these numbers.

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
  select 3, 30, 10, 3, 32;
$$;

revoke execute on function public.multiplayer_league_limits() from public, anon, authenticated;
grant execute on function public.multiplayer_league_limits() to service_role;

create or replace function public.multiplayer_league_normalize_key(p_key text)
returns text
language sql
immutable
as $$
  select case
    when upper(btrim(coalesce($1, ''))) ~ '^[A-HJ-NP-Z2-9]{8}$' then upper(btrim($1))
    else null
  end;
$$;

revoke execute on function public.multiplayer_league_normalize_key(text) from public, anon, authenticated;
grant execute on function public.multiplayer_league_normalize_key(text) to service_role;

create or replace function public.multiplayer_league_normalize_name(p_name text)
returns text
language sql
immutable
as $$
  select case
    when char_length(btrim(coalesce($1, ''))) between 3 and 32
      and btrim($1) !~ '[[:cntrl:]]'
    then btrim($1)
    else null
  end;
$$;

revoke execute on function public.multiplayer_league_normalize_name(text) from public, anon, authenticated;
grant execute on function public.multiplayer_league_normalize_name(text) to service_role;

create or replace function public.multiplayer_league_new_key()
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_candidate text;
  v_attempt integer := 0;
begin
  loop
    v_attempt := v_attempt + 1;
    v_candidate := '';
    for v_position in 1..8 loop
      v_candidate := v_candidate
        || substr(v_alphabet, 1 + floor(random() * char_length(v_alphabet))::integer, 1);
    end loop;
    exit when not exists (
      select 1 from public.multiplayer_leagues leagues where leagues.key = v_candidate
    );
    if v_attempt >= 20 then
      raise exception 'multiplayer-league-key-unavailable' using errcode = 'P0001';
    end if;
  end loop;
  return v_candidate;
end;
$$;

revoke execute on function public.multiplayer_league_new_key() from public, anon, authenticated;
grant execute on function public.multiplayer_league_new_key() to service_role;

-- ---------------------------------------------------------------------------
-- 3. Standings. One private ranker feeds both the league page and "my leagues",
-- so a rank never differs between the two screens.

create or replace function public._multiplayer_league_member_ranks(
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
  families_played bigint
)
language sql
stable
security definer
set search_path = public
set statement_timeout = '15s'
as $$
  with requested as (
    select unnest(coalesce($1, array[]::uuid[])) as league_id
  ), season_choice as (
    select case
      when lower(btrim(coalesce($2, 'current'))) = 'previous' then 'previous'
      else 'current'
    end as choice
  ), members as (
    select league_members.league_id, league_members.user_id
    from public.multiplayer_league_members league_members
    join requested on requested.league_id = league_members.league_id
  ), season_window as (
    select current_window.season_start, current_window.season_end, current_window.season_key
    from public.multiplayer_current_season_window() current_window
    where (select choice from season_choice) = 'current'
    union all
    select previous_window.season_start, previous_window.season_end, previous_window.season_key
    from public.multiplayer_previous_season_window() previous_window
    where (select choice from season_choice) = 'previous'
  ), season_rows as (
    select ranking.user_id,
      ranking.total_points,
      ranking.rooms_played,
      ranking.titles,
      ranking.families_played
    from season_window
    cross join lateral public.multiplayer_season_ranking_rows_for_window(
      season_window.season_start,
      season_window.season_end,
      season_window.season_key
    ) ranking
    where ranking.user_id in (select members.user_id from members)
  )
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
    coalesce(season_rows.families_played, 0)::bigint as families_played
  from members
  join public.profiles profiles on profiles.id = members.user_id
  left join season_rows on season_rows.user_id = members.user_id;
$$;

revoke all on function public._multiplayer_league_member_ranks(uuid[], text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Write RPCs. Each one names the caller through auth.uid().

create or replace function public.multiplayer_league_create(p_name text)
returns table (
  key text,
  name text,
  role text,
  member_count bigint,
  owner_display_name text,
  is_open boolean,
  created_at timestamptz,
  my_rank bigint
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
  if not exists (
    select 1 from public.profiles profiles
    where profiles.id = v_caller and public.is_patron(profiles)
  ) then
    raise exception 'multiplayer-league-patron-only' using errcode = '42501';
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
  -- An expired Patrono keeps the league. Only the rename needs the active tier.
  if not exists (
    select 1 from public.profiles profiles
    where profiles.id = v_caller and public.is_patron(profiles)
  ) then
    raise exception 'multiplayer-league-patron-only' using errcode = '42501';
  end if;

  update public.multiplayer_leagues
  set name = v_name, updated_at = now()
  where id = v_league.id;
  return true;
end;
$$;

revoke execute on function public.multiplayer_league_rename(text, text) from public, anon;
grant execute on function public.multiplayer_league_rename(text, text) to authenticated;

create or replace function public.multiplayer_league_close(p_key text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller uuid := auth.uid();
  v_key text := public.multiplayer_league_normalize_key(p_key);
  v_league public.multiplayer_leagues;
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

  update public.multiplayer_leagues
  set closed_at = coalesce(closed_at, now()), updated_at = now()
  where id = v_league.id;
  return true;
end;
$$;

revoke execute on function public.multiplayer_league_close(text) from public, anon;
grant execute on function public.multiplayer_league_close(text) to authenticated;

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
  if not exists (
    select 1 from public.profiles profiles
    where profiles.id = v_caller and public.is_patron(profiles)
  ) then
    raise exception 'multiplayer-league-patron-only' using errcode = '42501';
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

create or replace function public.multiplayer_league_join(p_key text)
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
  if v_league.closed_at is not null then
    raise exception 'multiplayer-league-closed' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.multiplayer_league_members league_members
    where league_members.league_id = v_league.id and league_members.user_id = v_caller
  ) then
    return true;
  end if;

  select * into v_limits from public.multiplayer_league_limits();
  if (
    select count(*) from public.multiplayer_league_members league_members
    where league_members.league_id = v_league.id
  ) >= v_limits.members_per_league then
    raise exception 'multiplayer-league-full' using errcode = 'P0001';
  end if;
  if (
    select count(*) from public.multiplayer_league_members league_members
    where league_members.user_id = v_caller
  ) >= v_limits.leagues_per_member then
    raise exception 'multiplayer-league-member-limit' using errcode = 'P0001';
  end if;

  insert into public.multiplayer_league_members (league_id, user_id, role)
  values (v_league.id, v_caller, 'member')
  on conflict (league_id, user_id) do nothing;
  return true;
end;
$$;

revoke execute on function public.multiplayer_league_join(text) from public, anon;
grant execute on function public.multiplayer_league_join(text) to authenticated;

create or replace function public.multiplayer_league_leave(p_key text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller uuid := auth.uid();
  v_key text := public.multiplayer_league_normalize_key(p_key);
  v_league public.multiplayer_leagues;
begin
  if v_caller is null then
    raise exception 'multiplayer-league-auth-required' using errcode = '42501';
  end if;
  select * into v_league from public.multiplayer_leagues leagues where leagues.key = v_key;
  if not found then
    raise exception 'multiplayer-league-not-found' using errcode = 'P0002';
  end if;
  -- The owner closes the league instead of leaving it.
  if v_league.owner_id = v_caller then
    raise exception 'multiplayer-league-owner-stays' using errcode = '42501';
  end if;

  delete from public.multiplayer_league_members league_members
  where league_members.league_id = v_league.id and league_members.user_id = v_caller;
  return true;
end;
$$;

revoke execute on function public.multiplayer_league_leave(text) from public, anon;
grant execute on function public.multiplayer_league_leave(text) to authenticated;

create or replace function public.multiplayer_league_kick(p_key text, p_user_key text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller uuid := auth.uid();
  v_key text := public.multiplayer_league_normalize_key(p_key);
  v_user_key text := lower(btrim(coalesce(p_user_key, '')));
  v_league public.multiplayer_leagues;
  v_target uuid;
begin
  if v_caller is null then
    raise exception 'multiplayer-league-auth-required' using errcode = '42501';
  end if;
  if v_user_key !~ '^[0-9a-f]{64}$' then
    raise exception 'multiplayer-league-invalid-user-key' using errcode = '22023';
  end if;
  select * into v_league from public.multiplayer_leagues leagues where leagues.key = v_key;
  if not found then
    raise exception 'multiplayer-league-not-found' using errcode = 'P0002';
  end if;
  if v_league.owner_id <> v_caller then
    raise exception 'multiplayer-league-owner-only' using errcode = '42501';
  end if;

  select profiles.id into v_target
  from public.profiles profiles
  where profiles.user_key = v_user_key;
  if v_target is null then
    raise exception 'multiplayer-league-member-not-found' using errcode = 'P0002';
  end if;
  if v_target = v_caller then
    raise exception 'multiplayer-league-owner-stays' using errcode = '42501';
  end if;

  delete from public.multiplayer_league_members league_members
  where league_members.league_id = v_league.id and league_members.user_id = v_target;
  return true;
end;
$$;

revoke execute on function public.multiplayer_league_kick(text, text) from public, anon;
grant execute on function public.multiplayer_league_kick(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Read RPCs. No column exposes a uuid.

create or replace function public.multiplayer_my_leagues()
returns table (
  key text,
  name text,
  role text,
  member_count bigint,
  owner_display_name text,
  is_open boolean,
  created_at timestamptz,
  my_rank bigint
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
  ), ranks as (
    select member_ranks.league_id, member_ranks.rank
    from public._multiplayer_league_member_ranks(
      (select coalesce(array_agg(mine.id), array[]::uuid[]) from mine),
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
    ranks.rank as my_rank
  from mine
  left join public.profiles owner_profile on owner_profile.id = mine.owner_id
  left join ranks on ranks.league_id = mine.id
  order by (mine.closed_at is not null), mine.created_at asc;
$$;

revoke execute on function public.multiplayer_my_leagues() from public, anon;
grant execute on function public.multiplayer_my_leagues() to authenticated;

create or replace function public.multiplayer_league_public(p_key text)
returns table (
  key text,
  name text,
  owner_display_name text,
  owner_user_key text,
  member_count bigint,
  created_at timestamptz,
  is_open boolean,
  viewer_role text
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
    ) as viewer_role
  from public.multiplayer_leagues leagues
  left join public.profiles owner_profile on owner_profile.id = leagues.owner_id
  where leagues.key = public.multiplayer_league_normalize_key(p_key)
  limit 1;
$$;

revoke execute on function public.multiplayer_league_public(text) from public;
grant execute on function public.multiplayer_league_public(text) to anon, authenticated;

create or replace function public.multiplayer_league_standings(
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
  games_between bigint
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

  return query
  with members as (
    select league_members.user_id, league_members.role
    from public.multiplayer_league_members league_members
    where league_members.league_id = v_league.id
  ), season_window as (
    select current_window.season_start, current_window.season_end
    from public.multiplayer_current_season_window() current_window
    where lower(btrim(coalesce(p_season, 'current'))) is distinct from 'previous'
    union all
    select previous_window.season_start, previous_window.season_end
    from public.multiplayer_previous_season_window() previous_window
    where lower(btrim(coalesce(p_season, 'current'))) = 'previous'
  ), duels as (
    select matches.winner_user_id
    from public.multiplayer_head_to_head_matches matches
    cross join season_window
    where matches.played_at >= season_window.season_start
      and matches.played_at < season_window.season_end
      and matches.user_a_id in (select members.user_id from members)
      and matches.user_b_id in (select members.user_id from members)
  ), duel_wins as (
    select duels.winner_user_id as user_id, count(*)::bigint as wins_in_league
    from duels
    where duels.winner_user_id is not null
    group by duels.winner_user_id
  ), ranks as (
    select member_ranks.user_id,
      member_ranks.rank,
      member_ranks.total_points,
      member_ranks.rooms_played,
      member_ranks.titles,
      member_ranks.families_played
    from public._multiplayer_league_member_ranks(array[v_league.id], p_season) member_ranks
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
    (members.role = 'owner') as is_owner,
    (profiles.id = v_caller) as is_me,
    coalesce(duel_wins.wins_in_league, 0)::bigint as wins_in_league,
    (select count(*)::bigint from duels) as games_between
  from members
  join public.profiles profiles on profiles.id = members.user_id
  join ranks on ranks.user_id = members.user_id
  left join duel_wins on duel_wins.user_id = members.user_id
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

commit;
