-- Patrono frames: a sixth cosmetic tier that a Patrono equips on top of a displayed medal.
-- 0115 adds profiles.patron_until and public.is_patron(profiles). This migration adds the
-- loadout column, the equip RPC, and the profile projection that revokes an expired frame.

begin;

alter table public.multiplayer_medal_loadouts
  add column if not exists patron_frame_key text;

-- Keep this allowlist identical to MULTIPLAYER_PATRON_FRAMES in src/multiplayerMedals.ts.
alter table public.multiplayer_medal_loadouts
  drop constraint if exists multiplayer_medal_loadouts_patron_frame_key_check;
alter table public.multiplayer_medal_loadouts
  add constraint multiplayer_medal_loadouts_patron_frame_key_check
  check (
    patron_frame_key is null
    or patron_frame_key in (
      'patron_aurora',
      'patron_mare',
      'patron_prisma',
      'patron_brasa',
      'patron_relva',
      'patron_eclipse'
    )
  ) not valid;
alter table public.multiplayer_medal_loadouts
  validate constraint multiplayer_medal_loadouts_patron_frame_key_check;

-- A patron loadout keeps award_id optional: the award is the displayed medal, not the frame.
alter table public.multiplayer_medal_loadouts
  drop constraint if exists multiplayer_medal_loadouts_frame_key_check;
alter table public.multiplayer_medal_loadouts
  add constraint multiplayer_medal_loadouts_frame_key_check
  check (
    (frame_key = 'medal' and award_id is not null and patron_frame_key is null)
    or (frame_key = 'member' and award_id is null and patron_frame_key is null)
    or (frame_key = 'patron' and patron_frame_key is not null)
  ) not valid;
alter table public.multiplayer_medal_loadouts
  validate constraint multiplayer_medal_loadouts_frame_key_check;

-- A patron may display a medal while a patron frame surrounds it.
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
    loadouts.frame_key in ('medal', 'patron') and loadouts.award_id = awards.id as equipped
  from public.multiplayer_medal_awards awards
  left join public.multiplayer_medal_loadouts loadouts
    on loadouts.user_id = awards.user_id
  where auth.uid() is not null
    and awards.user_id = auth.uid()
  order by (loadouts.frame_key in ('medal', 'patron') and loadouts.award_id = awards.id) desc,
    awards.awarded_at desc,
    awards.final_rank asc nulls last,
    awards.id;
$$;

revoke execute on function public.multiplayer_my_medals() from public;
grant execute on function public.multiplayer_my_medals() to authenticated;

create or replace function public.multiplayer_equip_patron_frame(
  p_frame_key text,
  p_award_id uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_frame text := lower(btrim(coalesce(p_frame_key, '')));
  active_patron boolean;
begin
  if auth.uid() is null then
    raise exception 'multiplayer-frame-auth-required' using errcode = '42501';
  end if;
  if normalized_frame not in (
    'patron_aurora',
    'patron_mare',
    'patron_prisma',
    'patron_brasa',
    'patron_relva',
    'patron_eclipse'
  ) then
    raise exception 'multiplayer-frame-unknown' using errcode = '22023';
  end if;

  select public.is_patron(profiles)
  into active_patron
  from public.profiles profiles
  where profiles.id = auth.uid();

  if coalesce(active_patron, false) is false then
    raise exception 'multiplayer-frame-patron-only' using errcode = '42501';
  end if;

  if p_award_id is not null and not exists (
    select 1
    from public.multiplayer_medal_awards awards
    where awards.id = p_award_id
      and awards.user_id = auth.uid()
  ) then
    raise exception 'multiplayer-frame-medal-not-owned' using errcode = '42501';
  end if;

  insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key, patron_frame_key, updated_at)
  values (auth.uid(), p_award_id, 'patron', normalized_frame, now())
  on conflict (user_id) do update set
    award_id = excluded.award_id,
    frame_key = 'patron',
    patron_frame_key = excluded.patron_frame_key,
    updated_at = excluded.updated_at;
  return true;
end;
$$;

revoke execute on function public.multiplayer_equip_patron_frame(text, uuid) from public, anon;
grant execute on function public.multiplayer_equip_patron_frame(text, uuid) to authenticated;

-- An active Patrono keeps the patron frame and only swaps the displayed medal.
create or replace function public.multiplayer_equip_medal(p_award_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  keeps_patron_frame boolean;
begin
  if auth.uid() is null then return false; end if;
  if not exists (
    select 1
    from public.multiplayer_medal_awards
    where id = p_award_id
      and user_id = auth.uid()
  ) then
    return false;
  end if;

  select loadouts.frame_key = 'patron'
      and loadouts.patron_frame_key is not null
      and public.is_patron(profiles)
  into keeps_patron_frame
  from public.multiplayer_medal_loadouts loadouts
  join public.profiles profiles on profiles.id = loadouts.user_id
  where loadouts.user_id = auth.uid();

  if coalesce(keeps_patron_frame, false) then
    update public.multiplayer_medal_loadouts
    set award_id = p_award_id,
      updated_at = now()
    where user_id = auth.uid();
    return true;
  end if;

  insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key, patron_frame_key, updated_at)
  values (auth.uid(), p_award_id, 'medal', null, now())
  on conflict (user_id) do update set
    award_id = excluded.award_id,
    frame_key = 'medal',
    patron_frame_key = null,
    updated_at = excluded.updated_at;
  return true;
end;
$$;

revoke execute on function public.multiplayer_equip_medal(uuid) from public;
grant execute on function public.multiplayer_equip_medal(uuid) to authenticated;

-- The member frame drops the patron frame, because the new check constraint forbids both.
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
  select public.is_member(profiles)
  into active_member
  from public.profiles
  where profiles.id = auth.uid();
  if coalesce(active_member, false) is false then return false; end if;

  insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key, patron_frame_key, updated_at)
  values (auth.uid(), null, 'member', null, now())
  on conflict (user_id) do update set
    award_id = null,
    frame_key = 'member',
    patron_frame_key = null,
    updated_at = excluded.updated_at;
  return true;
end;
$$;

revoke execute on function public.multiplayer_equip_member_frame() from public;
grant execute on function public.multiplayer_equip_member_frame() to authenticated;

-- The profile row gains is_patron and equipped_medal_key. PostgreSQL refuses to replace a
-- function whose result type changes (error 42804), so drop every wrapper first and recreate
-- all of them with the same column list.
drop function if exists public.multiplayer_public_profile(text);
drop function if exists public.multiplayer_public_profile_by_user_key(text);
drop function if exists public.multiplayer_my_public_profile();
drop function if exists public.multiplayer_update_public_profile(text, text, text);
drop function if exists public._multiplayer_profile_row(uuid);

create function public._multiplayer_profile_row(profile_user_id uuid)
returns table (
  slug text,
  user_key text,
  display_name text,
  bio text,
  theme text,
  is_owner boolean,
  is_member boolean,
  is_patron boolean,
  member_since timestamptz,
  equipped_frame_key text,
  equipped_medal_key text,
  medals jsonb,
  current_season jsonb
)
language sql
security definer
set search_path = public
as $$
  select profiles.multiplayer_slug as slug,
    profiles.user_key,
    profiles.display_name,
    profiles.multiplayer_bio as bio,
    profiles.multiplayer_theme as theme,
    coalesce(auth.uid() = profiles.id, false) as is_owner,
    public.is_member(profiles) as is_member,
    public.is_patron(profiles) as is_patron,
    profiles.member_since,
    case
      when loadouts.frame_key = 'patron' and public.is_patron(profiles) then loadouts.patron_frame_key
      when loadouts.frame_key = 'patron' and equipped_award.medal_key is not null then equipped_award.medal_key
      when loadouts.frame_key = 'patron' and public.is_member(profiles) then 'member'
      when loadouts.frame_key = 'member' then 'member'
      when loadouts.frame_key = 'medal' then equipped_award.medal_key
      else null
    end as equipped_frame_key,
    equipped_award.medal_key as equipped_medal_key,
    coalesce(gallery.medals, '[]'::jsonb) as medals,
    season.current_season
  from public.profiles profiles
  left join public.multiplayer_medal_loadouts loadouts
    on loadouts.user_id = profiles.id
  left join public.multiplayer_medal_awards equipped_award
    on loadouts.frame_key in ('medal', 'patron')
    and equipped_award.id = loadouts.award_id
    and equipped_award.user_id = profiles.id
  left join lateral (
    select jsonb_agg(
      jsonb_build_object(
        'medal_key', awards.medal_key,
        'season_key', awards.season_key,
        'final_rank', awards.final_rank,
        'awarded_at', awards.awarded_at,
        'equipped', loadouts.frame_key in ('medal', 'patron') and loadouts.award_id = awards.id
      )
      order by
        (loadouts.frame_key in ('medal', 'patron') and loadouts.award_id = awards.id) desc,
        awards.awarded_at desc,
        awards.final_rank asc nulls last,
        awards.medal_key
    ) as medals
    from public.multiplayer_medal_awards awards
    where awards.user_id = profiles.id
  ) gallery on true
  left join lateral (
    select to_jsonb(season_row) - 'user_id' as current_season
    from public.multiplayer_season_ranking_rows() season_row
    where season_row.user_id = profiles.id
    limit 1
  ) season on true
  where profiles.id = profile_user_id;
$$;

revoke all on function public._multiplayer_profile_row(uuid) from public, anon, authenticated;

create function public.multiplayer_public_profile(profile_slug text)
returns table (
  slug text,
  user_key text,
  display_name text,
  bio text,
  theme text,
  is_owner boolean,
  is_member boolean,
  is_patron boolean,
  member_since timestamptz,
  equipped_frame_key text,
  equipped_medal_key text,
  medals jsonb,
  current_season jsonb
)
language sql
security definer
set search_path = public
as $$
  select profile_row.*
  from public.profiles profiles
  cross join lateral public._multiplayer_profile_row(profiles.id) profile_row
  where btrim(coalesce(profile_slug, ''))
      !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    and profiles.multiplayer_slug = public.normalize_multiplayer_slug(profile_slug)
  limit 1;
$$;

revoke all on function public.multiplayer_public_profile(text) from public, anon, authenticated;
grant execute on function public.multiplayer_public_profile(text) to anon, authenticated;

create function public.multiplayer_public_profile_by_user_key(profile_user_key text)
returns table (
  slug text,
  user_key text,
  display_name text,
  bio text,
  theme text,
  is_owner boolean,
  is_member boolean,
  is_patron boolean,
  member_since timestamptz,
  equipped_frame_key text,
  equipped_medal_key text,
  medals jsonb,
  current_season jsonb
)
language sql
security definer
set search_path = public
as $$
  select profile_row.*
  from public.profiles profiles
  cross join lateral public._multiplayer_profile_row(profiles.id) profile_row
  where lower(btrim(coalesce(profile_user_key, ''))) ~ '^[0-9a-f]{64}$'
    and profiles.user_key = lower(btrim(profile_user_key))
  limit 1;
$$;

revoke all on function public.multiplayer_public_profile_by_user_key(text) from public, anon, authenticated;
grant execute on function public.multiplayer_public_profile_by_user_key(text) to anon, authenticated;

create function public.multiplayer_my_public_profile()
returns table (
  slug text,
  user_key text,
  display_name text,
  bio text,
  theme text,
  is_owner boolean,
  is_member boolean,
  is_patron boolean,
  member_since timestamptz,
  equipped_frame_key text,
  equipped_medal_key text,
  medals jsonb,
  current_season jsonb
)
language sql
security definer
set search_path = public
as $$
  select profile_row.*
  from public._multiplayer_profile_row(auth.uid()) profile_row
  where auth.uid() is not null;
$$;

revoke all on function public.multiplayer_my_public_profile() from public, anon, authenticated;
grant execute on function public.multiplayer_my_public_profile() to authenticated;

create function public.multiplayer_update_public_profile(
  p_slug text,
  p_bio text,
  p_theme text
)
returns table (
  slug text,
  user_key text,
  display_name text,
  bio text,
  theme text,
  is_owner boolean,
  is_member boolean,
  is_patron boolean,
  member_since timestamptz,
  equipped_frame_key text,
  equipped_medal_key text,
  medals jsonb,
  current_season jsonb
)
language plpgsql
security definer
set search_path = public
as $$
declare
  profile_user_id uuid := auth.uid();
  normalized_slug text := public.normalize_multiplayer_slug(p_slug);
  normalized_bio text := nullif(btrim(coalesce(p_bio, '')), '');
  normalized_theme text := lower(btrim(coalesce(p_theme, '')));
  current_theme text;
  is_current_member boolean;
begin
  if profile_user_id is null then
    raise exception 'multiplayer-profile-auth-required' using errcode = '42501';
  end if;
  if normalized_slug is null
      or char_length(normalized_slug) not between 3 and 48
      or btrim(coalesce(p_slug, ''))
        ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'multiplayer-profile-invalid-slug' using errcode = '22023';
  end if;
  if normalized_bio is not null and char_length(normalized_bio) > 160 then
    raise exception 'multiplayer-profile-invalid-bio' using errcode = '22023';
  end if;
  if normalized_theme not in ('classic', 'stadium', 'midnight', 'gold', 'neon', 'aurora') then
    raise exception 'multiplayer-profile-invalid-theme' using errcode = '22023';
  end if;

  select profiles.multiplayer_theme,
    public.is_member(profiles)
  into current_theme, is_current_member
  from public.profiles profiles
  where profiles.id = profile_user_id;

  if found
      and not is_current_member
      and normalized_theme is distinct from current_theme then
    raise exception 'multiplayer-profile-theme-members-only' using errcode = '42501';
  end if;

  update public.profiles profiles
  set multiplayer_slug = normalized_slug,
    multiplayer_bio = normalized_bio,
    multiplayer_theme = normalized_theme
  where profiles.id = profile_user_id;

  if not found then
    raise exception 'multiplayer-profile-not-found' using errcode = 'P0002';
  end if;

  return query
  select profile_row.*
  from public._multiplayer_profile_row(profile_user_id) profile_row;
exception
  when unique_violation then
    raise exception 'multiplayer-profile-slug-taken' using errcode = 'P0001';
end;
$$;

revoke all on function public.multiplayer_update_public_profile(text, text, text)
  from public, anon, authenticated;
grant execute on function public.multiplayer_update_public_profile(text, text, text)
  to authenticated;

commit;
