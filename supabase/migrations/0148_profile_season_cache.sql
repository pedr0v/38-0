-- Profile reads must not recalculate the complete ranking on every visit.
create table public.multiplayer_profile_season_cache (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  season_key text not null,
  current_season jsonb not null,
  refreshed_at timestamptz not null
);
alter table public.multiplayer_profile_season_cache enable row level security;
revoke all on public.multiplayer_profile_season_cache from public, anon, authenticated;
grant all on public.multiplayer_profile_season_cache to service_role;

create function public.refresh_multiplayer_profile_season_cache() returns void
language plpgsql security definer set search_path = public as $$
declare stamp timestamptz := clock_timestamp();
begin
  if not pg_try_advisory_xact_lock(hashtextextended('multiplayer-profile-season-cache', 0)) then return; end if;
  insert into public.multiplayer_profile_season_cache(user_id,season_key,current_season,refreshed_at)
  select r.user_id,r.season_key,to_jsonb(r)-'user_id',stamp
  from public.multiplayer_season_ranking_rows() r
  join public.profiles p on p.id=r.user_id
  on conflict(user_id) do update set season_key=excluded.season_key,
    current_season=excluded.current_season,refreshed_at=excluded.refreshed_at;
  delete from public.multiplayer_profile_season_cache where refreshed_at<>stamp;
end;
$$;
revoke all on function public.refresh_multiplayer_profile_season_cache() from public, anon, authenticated;
grant execute on function public.refresh_multiplayer_profile_season_cache() to service_role;

create or replace function public._multiplayer_profile_row(profile_user_id uuid)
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
    select cache.current_season
    from public.multiplayer_profile_season_cache cache
    where cache.user_id = profiles.id
      and cache.season_key = (select season_key from public.multiplayer_current_season_window())
  ) season on true
  where profiles.id = profile_user_id;
$$;

-- Refresh once per five minutes, independently of profile traffic.
do $$ begin
  if exists(select 1 from pg_extension where extname='pg_cron') then
    perform cron.schedule('refresh-profile-season-cache','*/5 * * * *',
      'select public.refresh_multiplayer_profile_season_cache();');
  end if;
end $$;
select public.refresh_multiplayer_profile_season_cache();
