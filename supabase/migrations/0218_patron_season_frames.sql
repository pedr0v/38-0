-- Patrono season frames (the owner, 20/11/2026): several exclusive frames per multiplayer season, for
-- every account that is an active Patrono at any moment of that season. Collectible: an account earns
-- every frame of the season once, and keeps it after the Patrono ends. Season 7 (from 00:00 of
-- 30/11/2026 in Brasília) brings three: patron_s7_listrada, patron_s7_faixa, patron_s7_aros.
--
-- The frames are medal awards (multiplayer_medal_awards: patron_s<N>_<slug> / patron-season-<N>, no
-- rank), so the owner equips one like any earned frame (club_update 'medal:<id>',
-- multiplayer_equip_medal), also after the Patrono ends. They are cosmetic: nothing reads them for
-- points or results.
--
-- The sets are data: public.patron_season_frames, one row per frame, the same keys as
-- src/data/patronSeasonFrames.json (tests/patron-season-frames.test.tsx compares them). A new season
-- is a new migration that inserts its rows (`node scripts/patron-season-frames.mjs --sql <N>`); the
-- functions below read the season from the season calendar (multiplayer_season_window_at) and the
-- frames from the table, never a season number. docs/patron-season-frames.md lists the steps.
--
-- Who earns them: public.is_patron(profiles) (0115: an active member whose patron_until is ahead),
-- while the season of the set is the season in progress. Nothing before the season starts, nothing
-- after it ends, no backfill for seasons 1-6. Two paths, both idempotent (one row per account and
-- frame: on conflict do nothing):
--   * a profile whose Patrono clock is active after an insert or an update of paid, paid_until or
--     patron_until (a payment, a gift, a League prize, an admin grant): the trigger below;
--   * every account already Patrono when the season starts, and anyone a profile write missed: the
--     season rollover job, roll-multiplayer-season-series (pg_cron, minutes 7 and 37 of every hour,
--     0129), which now calls the award first.
-- Fail-open: an award that fails leaves a warning in the database log and never blocks the profile
-- write or the rollover.
--
-- Rollout: db push, then the front end (it reads the new patron_season_frame_window). No Edge
-- Function change.

begin;

-- ---------------------------------------------------------------------------
-- 1. The sets.

create table public.patron_season_frames (
  medal_key text primary key check (medal_key ~ '^patron_s[1-9][0-9]*_[a-z0-9]+$' and char_length(medal_key) <= 64),
  season_number integer not null check (season_number >= 7),
  position integer not null check (position > 0),
  unique (season_number, position),
  check (medal_key like 'patron_s' || season_number::text || '\_%')
);

alter table public.patron_season_frames enable row level security;
revoke all on table public.patron_season_frames from public, anon, authenticated;

insert into public.patron_season_frames (medal_key, season_number, position) values
  ('patron_s7_listrada', 7, 1),
  ('patron_s7_faixa', 7, 2),
  ('patron_s7_aros', 7, 3)
on conflict (medal_key) do nothing;

-- ---------------------------------------------------------------------------
-- 2. The season in progress at a moment, by the season calendar. Its own function so that a test can
-- move the clock of the award without touching the calendar.

create or replace function public.patron_season_frames_season_at(p_at timestamptz)
returns integer
language sql
stable
set search_path = ''
as $$
  select season_window.season_number
  from public.multiplayer_season_window_at(p_at) season_window;
$$;

revoke all on function public.patron_season_frames_season_at(timestamptz) from public, anon, authenticated;
grant execute on function public.patron_season_frames_season_at(timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 3. The award: the frames of the season in progress to one account (p_user_id) or to every active
-- Patrono (null). Returns how many frames it wrote. Never raises.

create or replace function public.award_patron_season_frames(p_user_id uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_season integer;
  v_count integer;
begin
  v_season := public.patron_season_frames_season_at(now());
  if v_season is null then
    return 0;
  end if;
  insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank)
  select profile.id, frame.medal_key, 'patron-season-' || v_season::text, null
  from public.patron_season_frames frame
  cross join public.profiles profile
  join auth.users account on account.id = profile.id
  where frame.season_number = v_season
    and (p_user_id is null or profile.id = p_user_id)
    and profile.patron_until > now()
    and public.is_patron(profile)
  order by profile.id, frame.position
  on conflict (user_id, medal_key, season_key) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
exception when others then
  raise warning '[patron-season-frames] award failed for %: % (%)', coalesce(p_user_id::text, 'every Patrono'), sqlerrm, sqlstate;
  return 0;
end;
$$;

revoke all on function public.award_patron_season_frames(uuid) from public, anon, authenticated;
grant execute on function public.award_patron_season_frames(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 4. A Patrono clock that becomes active during a season: the frames at once.

create or replace function public.patron_season_frames_after_profile_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.is_patron(new) then
    perform public.award_patron_season_frames(new.id);
  end if;
  return null;
exception when others then
  raise warning '[patron-season-frames] profile check failed for %: % (%)', new.id, sqlerrm, sqlstate;
  return null;
end;
$$;

revoke all on function public.patron_season_frames_after_profile_change() from public, anon, authenticated;

drop trigger if exists patron_season_frames_after_profile_change on public.profiles;
create trigger patron_season_frames_after_profile_change
  after insert or update of paid, paid_until, patron_until
  on public.profiles
  for each row
  when (new.paid is true and new.patron_until is not null)
  execute function public.patron_season_frames_after_profile_change();

-- ---------------------------------------------------------------------------
-- 5. The season rollover job awards the season in progress first. A copy of the 0157 body; the only
-- change is the award at the top, before any early return, so it runs twice an hour all season long
-- (at the season start, within minutes) whatever the draw does.

create or replace function public.roll_multiplayer_season_series()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current_key text;
  v_current_start timestamptz;
  v_previous_key text;
  v_previous_number integer;
  v_rolled integer;
begin
  -- The Patrono frames of the season in progress (0218). It never raises.
  perform public.award_patron_season_frames(null);

  select season_window.season_key, season_window.season_start
  into v_current_key, v_current_start
  from public.multiplayer_season_window_at(now()) season_window;

  select season_window.season_key, season_window.season_number
  into v_previous_key, v_previous_number
  from public.multiplayer_season_window_at(v_current_start - interval '1 second') season_window;

  if v_previous_key is null or v_previous_key = v_current_key or not exists (
    select 1 from public.multiplayer_season_closures closures
    where closures.season_key = v_previous_key
  ) then
    return 0;
  end if;

  v_rolled := public.multiplayer_series_roll(v_current_key, v_previous_key);

  if not public.multiplayer_season_rewards_held(v_previous_number) and not exists (
    select 1 from public.multiplayer_medal_awards awards
    where awards.season_key = 'series-season-' || v_previous_number::text
  ) then
    perform public.grant_multiplayer_series_season_medals(v_previous_number);
  end if;

  return v_rolled;
end;
$$;

revoke all on function public.roll_multiplayer_season_series() from public, anon, authenticated;
grant execute on function public.roll_multiplayer_season_series() to service_role;

-- ---------------------------------------------------------------------------
-- 6. What the profile editor shows: the season in progress and its frames, so an account that does
-- not own them sees them locked. The same season as the award.

create or replace function public.patron_season_frame_window()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'season_number', season.number,
    'medal_keys', coalesce((
      select jsonb_agg(frame.medal_key order by frame.position)
      from public.patron_season_frames frame
      where frame.season_number = season.number
    ), '[]'::jsonb)
  )
  from (select public.patron_season_frames_season_at(now()) as number) season
  where season.number is not null;
$$;

revoke all on function public.patron_season_frame_window() from public, anon, authenticated;
grant execute on function public.patron_season_frame_window() to authenticated;

-- A season with a set already in progress (a push after its start): its Patronos get the frames now.
-- Before season 7 this writes nothing.
select public.award_patron_season_frames(null);

commit;
