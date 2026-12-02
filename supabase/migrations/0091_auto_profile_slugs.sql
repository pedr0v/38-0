-- Give every multiplayer profile a readable, deterministic public nickname.

do $$
declare
  profile_row record;
  base_slug text;
  candidate_slug text;
begin
  for profile_row in
    select profiles.id, profiles.display_name, profiles.user_key
    from public.profiles profiles
    where profiles.multiplayer_slug is null
    order by profiles.user_key, profiles.id
  loop
    base_slug := public.normalize_multiplayer_slug(profile_row.display_name);
    if profile_row.display_name is null
        or base_slug is null
        or char_length(base_slug) not between 3 and 48
        or base_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
      base_slug := 'jogador-' || substr(profile_row.user_key, 1, 6);
    end if;

    candidate_slug := base_slug;
    if exists (
      select 1
      from public.profiles existing
      where existing.multiplayer_slug = candidate_slug
        and existing.id <> profile_row.id
    ) then
      candidate_slug := rtrim(left(base_slug, 43), '-')
        || '-' || substr(profile_row.user_key, 1, 4);
    end if;

    if exists (
      select 1
      from public.profiles existing
      where existing.multiplayer_slug = candidate_slug
        and existing.id <> profile_row.id
    ) then
      candidate_slug := rtrim(left(base_slug, 39), '-')
        || '-' || substr(profile_row.user_key, 1, 8);
    end if;

    update public.profiles profiles
    set multiplayer_slug = candidate_slug
    where profiles.id = profile_row.id
      and profiles.multiplayer_slug is null;
  end loop;
end
$$;

-- Keep the established user-key trigger as the single insert chokepoint so the slug is derived
-- only after the key is available, regardless of PostgreSQL trigger-name ordering.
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
  if new.multiplayer_slug is null then
    new.multiplayer_slug := 'jogador-' || substr(new.user_key, 1, 6);
  end if;
  return new;
end;
$$;

revoke execute on function public.set_profile_user_key() from public, anon, authenticated;
