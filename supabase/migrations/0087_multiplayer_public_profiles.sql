-- Slug-addressed public multiplayer profiles. Public callers receive only display data; UUIDs,
-- entitlement internals, and billing records remain private.

create or replace function public.normalize_multiplayer_slug(raw_slug text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(
    trim(both '-' from regexp_replace(
      lower(btrim(coalesce(raw_slug, ''))),
      '[^a-z0-9]+',
      '-',
      'g'
    )),
    ''
  );
$$;

revoke all on function public.normalize_multiplayer_slug(text) from public, anon, authenticated;
grant execute on function public.normalize_multiplayer_slug(text) to service_role;

alter table public.profiles
  add column if not exists multiplayer_slug text,
  add column if not exists multiplayer_bio text,
  add column if not exists multiplayer_theme text not null default 'classic',
  add column if not exists member_since timestamptz;

-- Existing players receive readable, deterministic slugs based on their locked display names.
-- Allocate the normal duplicate suffixes in one set-based update: the profiles table also contains
-- anonymous/legacy rows, so probing and updating it once per row can exceed the hosted statement
-- timeout. No UUID is ever embedded in the public slug.
with normalized as (
  select profiles.id,
    profiles.created_at,
    case
      when names.normalized_slug is null
        or char_length(names.normalized_slug) < 3
        or names.normalized_slug ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      then 'player'
      else left(names.normalized_slug, 48)
    end as base_slug
  from public.profiles profiles
  cross join lateral (
    select public.normalize_multiplayer_slug(profiles.display_name) as normalized_slug
  ) names
  where profiles.multiplayer_slug is null
),
numbered as (
  select normalized.*,
    row_number() over (
      partition by normalized.base_slug
      order by normalized.created_at, normalized.id
    ) as duplicate_number
  from normalized
),
candidates as (
  select numbered.id,
    case
      when numbered.duplicate_number = 1 then numbered.base_slug
      else rtrim(left(
        numbered.base_slug,
        48 - char_length(numbered.duplicate_number::text) - 1
      ), '-') || '-' || numbered.duplicate_number::text
    end as candidate_slug
  from numbered
)
update public.profiles profiles
set multiplayer_slug = candidates.candidate_slug
from candidates
where candidates.id = profiles.id;

-- A natural display name such as "player-2" can still overlap a suffix allocated to another base.
-- Such cross-base collisions are rare; resolve only those rows with an indexed lookup rather than
-- sending the entire backfill through a quadratic loop.
create index if not exists profiles_multiplayer_slug_backfill_idx
  on public.profiles (multiplayer_slug);

do $$
declare
  profile_row record;
  base_slug text;
  candidate_slug text;
  suffix_number bigint;
begin
  for profile_row in
    select profiles.id, profiles.multiplayer_slug
    from public.profiles profiles
    join (
      select duplicated.multiplayer_slug
      from public.profiles duplicated
      where duplicated.multiplayer_slug is not null
      group by duplicated.multiplayer_slug
      having count(*) > 1
    ) collisions using (multiplayer_slug)
    order by profiles.created_at, profiles.id
  loop
    base_slug := profile_row.multiplayer_slug;
    suffix_number := 2;
    loop
      candidate_slug := rtrim(left(
        base_slug,
        48 - char_length('-p' || suffix_number::text)
      ), '-') || '-p' || suffix_number::text;
      exit when not exists (
        select 1
        from public.profiles existing
        where existing.multiplayer_slug = candidate_slug
          and existing.id <> profile_row.id
      );
      suffix_number := suffix_number + 1;
    end loop;

    update public.profiles
    set multiplayer_slug = candidate_slug
    where id = profile_row.id;
  end loop;
end
$$;

alter table public.profiles
  drop constraint if exists profiles_multiplayer_slug_check,
  drop constraint if exists profiles_multiplayer_bio_check,
  drop constraint if exists profiles_multiplayer_theme_check;

alter table public.profiles
  add constraint profiles_multiplayer_slug_check check (
    multiplayer_slug is null or (
      char_length(multiplayer_slug) between 3 and 48
      and multiplayer_slug = lower(multiplayer_slug)
      and multiplayer_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
      and multiplayer_slug !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    )
  ) not valid,
  add constraint profiles_multiplayer_bio_check check (
    multiplayer_bio is null or (
      multiplayer_bio = btrim(multiplayer_bio)
      and multiplayer_bio <> ''
      and char_length(multiplayer_bio) <= 160
    )
  ) not valid,
  add constraint profiles_multiplayer_theme_check check (
    multiplayer_theme in ('classic', 'stadium', 'midnight')
  ) not valid;

alter table public.profiles validate constraint profiles_multiplayer_slug_check;
alter table public.profiles validate constraint profiles_multiplayer_bio_check;
alter table public.profiles validate constraint profiles_multiplayer_theme_check;

create unique index if not exists profiles_multiplayer_slug_unique_idx
  on public.profiles (multiplayer_slug)
  where multiplayer_slug is not null;

drop index if exists public.profiles_multiplayer_slug_backfill_idx;

-- The first durable approval is the best historical membership date. Legacy active members without
-- provider evidence fall back to profile creation so the public tenure is stable across deploys.
with membership_evidence as (
  select evidence.user_id, min(evidence.evidence_at) as first_approved_at
  from (
    select events.user_id, events.created_at as evidence_at
    from public.billing_webhook_events events
    where events.user_id is not null
    union all
    select attempts.user_id, attempts.updated_at as evidence_at
    from public.billing_attempts attempts
    where attempts.user_id is not null
      and lower(attempts.status) = 'approved'
  ) evidence
  group by evidence.user_id
)
update public.profiles profiles
set member_since = coalesce(
  membership_evidence.first_approved_at,
  case
    when profiles.paid is true
      and (profiles.paid_until is null or profiles.paid_until > now())
    then profiles.created_at
    else null
  end
)
from membership_evidence
where membership_evidence.user_id = profiles.id
  and profiles.member_since is null;

update public.profiles profiles
set member_since = profiles.created_at
where profiles.member_since is null
  and profiles.paid is true
  and (profiles.paid_until is null or profiles.paid_until > now());

create or replace function public.set_profile_member_since_once()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  first_approved_at timestamptz;
begin
  if tg_op = 'UPDATE' and old.member_since is not null then
    new.member_since := old.member_since;
    return new;
  end if;

  -- Never trust a caller-supplied date. Only the first paid transition may create it.
  new.member_since := null;
  if new.paid is true and (tg_op = 'INSERT' or old.paid is not true) then
    select min(evidence.evidence_at)
    into first_approved_at
    from (
      select events.created_at as evidence_at
      from public.billing_webhook_events events
      where events.user_id = new.id
      union all
      select attempts.updated_at as evidence_at
      from public.billing_attempts attempts
      where attempts.user_id = new.id
        and lower(attempts.status) = 'approved'
    ) evidence;

    new.member_since := coalesce(first_approved_at, now());
  end if;
  return new;
end;
$$;

drop trigger if exists set_profile_member_since_once on public.profiles;
create trigger set_profile_member_since_once
  before insert or update of paid, member_since on public.profiles
  for each row execute function public.set_profile_member_since_once();

revoke all on function public.set_profile_member_since_once() from public, anon, authenticated;
revoke update (multiplayer_slug, multiplayer_bio, multiplayer_theme, member_since)
  on public.profiles from anon, authenticated;

-- Shared UUID lookup is deliberately private. The public entry points below are the only callable
-- surfaces and project this row without UUIDs or payment/provider columns.
create or replace function public._multiplayer_profile_row(profile_user_id uuid)
returns table (
  slug text,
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

create or replace function public.multiplayer_my_public_profile()
returns table (
  slug text,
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

create or replace function public.multiplayer_update_public_profile(
  p_slug text,
  p_bio text,
  p_theme text
)
returns table (
  slug text,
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
  if normalized_theme not in ('classic', 'stadium', 'midnight') then
    raise exception 'multiplayer-profile-invalid-theme' using errcode = '22023';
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
