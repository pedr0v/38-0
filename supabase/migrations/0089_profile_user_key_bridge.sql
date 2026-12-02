-- Bridge slug-addressed multiplayer profiles to the stable public user keys used by friends.

drop function if exists public.multiplayer_public_profile(text);
drop function if exists public.multiplayer_my_public_profile();
drop function if exists public._multiplayer_profile_row(uuid);

-- Shared UUID lookup is deliberately private. The public entry points below are the only callable
-- surfaces and project this row without UUIDs or payment/provider columns.
create or replace function public._multiplayer_profile_row(profile_user_id uuid)
returns table (
  slug text,
  user_key text,
  display_name text,
  bio text,
  theme text,
  is_owner boolean,
  is_member boolean,
  member_since timestamptz,
  equipped_frame_key text,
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
    profiles.paid is true
      and (profiles.paid_until is null or profiles.paid_until > now()) as is_member,
    profiles.member_since,
    case
      when loadouts.frame_key = 'member' then 'member'
      when loadouts.frame_key = 'medal' then equipped_award.medal_key
      else null
    end as equipped_frame_key,
    coalesce(gallery.medals, '[]'::jsonb) as medals,
    season.current_season
  from public.profiles profiles
  left join public.multiplayer_medal_loadouts loadouts
    on loadouts.user_id = profiles.id
  left join public.multiplayer_medal_awards equipped_award
    on loadouts.frame_key = 'medal'
    and equipped_award.id = loadouts.award_id
    and equipped_award.user_id = profiles.id
  left join lateral (
    select jsonb_agg(
      jsonb_build_object(
        'medal_key', awards.medal_key,
        'season_key', awards.season_key,
        'final_rank', awards.final_rank,
        'awarded_at', awards.awarded_at,
        'equipped', loadouts.frame_key = 'medal' and loadouts.award_id = awards.id
      )
      order by
        (loadouts.frame_key = 'medal' and loadouts.award_id = awards.id) desc,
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

create or replace function public.multiplayer_public_profile(profile_slug text)
returns table (
  slug text,
  user_key text,
  display_name text,
  bio text,
  theme text,
  is_owner boolean,
  is_member boolean,
  member_since timestamptz,
  equipped_frame_key text,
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

create or replace function public.multiplayer_public_profile_by_user_key(profile_user_key text)
returns table (
  slug text,
  user_key text,
  display_name text,
  bio text,
  theme text,
  is_owner boolean,
  is_member boolean,
  member_since timestamptz,
  equipped_frame_key text,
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

create or replace function public.multiplayer_my_public_profile()
returns table (
  slug text,
  user_key text,
  display_name text,
  bio text,
  theme text,
  is_owner boolean,
  is_member boolean,
  member_since timestamptz,
  equipped_frame_key text,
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
