-- Favorite club ("time do coração") on the player profile.
-- WHY: the Daily Challenge club ranking groups players by their favorite club.
--
-- profiles.favorite_club holds a club id from src/data/clubs.ts, or null.
-- The app owns the club list, so the database checks only the id format.
-- profiles.favorite_club_prompted_at records the first answer, a club or a skip.
-- The app asks the question once, while this column is null.
--
-- Browser roles cannot update profiles. The caller-scoped RPC below is the only write path.

alter table public.profiles
  add column if not exists favorite_club text,
  add column if not exists favorite_club_prompted_at timestamptz;

create or replace function public.set_favorite_club(p_club_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_club text := nullif(lower(btrim(coalesce(p_club_id, ''))), '');
begin
  if auth.uid() is null then
    raise exception 'favorite-club-auth-required' using errcode = '42501';
  end if;
  -- A null id is a skip, or a player who clears the club.
  if normalized_club is not null
     and (length(normalized_club) > 40 or normalized_club !~ '^[a-z0-9]+(-[a-z0-9]+)*$') then
    raise exception 'favorite-club-invalid' using errcode = '22023';
  end if;

  insert into public.profiles (id, favorite_club, favorite_club_prompted_at)
  values (auth.uid(), normalized_club, now())
  on conflict (id) do update set
    favorite_club = excluded.favorite_club,
    favorite_club_prompted_at = coalesce(public.profiles.favorite_club_prompted_at, excluded.favorite_club_prompted_at);
  return true;
end;
$$;

revoke execute on function public.set_favorite_club(text) from public, anon;
grant execute on function public.set_favorite_club(text) to authenticated;
