-- Ligas for every member. An active Membro creates, renames and reopens a league.
-- 0117 gave these three RPCs to an active Patrono only. Every Patrono is also a member,
-- so a Patrono keeps them. Joining a league stays free for every account.
-- The bodies repeat 0117. Only the owner gate changes: public.is_member() replaces
-- public.is_patron(), and the error is multiplayer-league-member-only.
-- The limits in public.multiplayer_league_limits() do not change.
-- This file is idempotent. You can run it again on the dashboard without side effects.

begin;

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
    where profiles.id = v_caller and public.is_member(profiles)
  ) then
    raise exception 'multiplayer-league-member-only' using errcode = '42501';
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
  -- An expired member keeps the league. Only the rename needs an active membership.
  if not exists (
    select 1 from public.profiles profiles
    where profiles.id = v_caller and public.is_member(profiles)
  ) then
    raise exception 'multiplayer-league-member-only' using errcode = '42501';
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
  if not exists (
    select 1 from public.profiles profiles
    where profiles.id = v_caller and public.is_member(profiles)
  ) then
    raise exception 'multiplayer-league-member-only' using errcode = '42501';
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

commit;
