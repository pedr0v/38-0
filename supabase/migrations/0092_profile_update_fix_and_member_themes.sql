-- Fix the 42804 profile-save failure after 0089 added user_key to the shared row,
-- and enforce that only active members may change their public page theme.

alter table public.profiles
  drop constraint if exists profiles_multiplayer_theme_check;

alter table public.profiles
  add constraint profiles_multiplayer_theme_check check (
    multiplayer_theme in ('classic', 'stadium', 'midnight', 'gold', 'neon', 'aurora')
  ) not valid;

alter table public.profiles validate constraint profiles_multiplayer_theme_check;

drop function if exists public.multiplayer_update_public_profile(text, text, text);

create or replace function public.multiplayer_update_public_profile(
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
  member_since timestamptz,
  equipped_frame_key text,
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
    profiles.paid is true
      and (profiles.paid_until is null or profiles.paid_until > now())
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
