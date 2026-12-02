-- Both room writers append to multiplayer_results. Awards commit with those results,
-- not with the standings writer, and survive pruning of the room itself.
alter table public.multiplayer_medal_awards add column if not exists source_room_id uuid;
comment on column public.multiplayer_medal_awards.source_room_id is
  'Room that crossed this threshold, if awarded live. No FK: results and frames outlive the room.';

create index if not exists multiplayer_results_user_pass_window_idx
  on public.multiplayer_results (user_id, (coalesce(season_started_at, created_at)))
  where server_verified is true and engine_version >= 2 and human_count >= 2;

alter table public.multiplayer_medal_awards add column if not exists source_season_number integer;
comment on column public.multiplayer_medal_awards.source_season_number is
  'Origin season of a milestone. The permanent medal key is independent of this season.';

create table if not exists public.multiplayer_season_milestones (
  user_id uuid not null references auth.users(id) on delete cascade,
  season_number integer not null check (season_number >= 7),
  goals bigint not null,
  wins bigint not null,
  titles bigint not null,
  rooms bigint not null,
  scorers bigint not null,
  won_competitions text[] not null,
  primary key (user_id, season_number)
);
alter table public.multiplayer_season_milestones enable row level security;
revoke all on table public.multiplayer_season_milestones from public, anon, authenticated, service_role;

-- A fixed launch roster, not a live query over competition definitions. Weekend League
-- is a separate competition here even though its rooms use the Copa do Brasil format.
create or replace function public._multiplayer_milestone_competitions()
returns text[] language sql immutable set search_path = '' as $$
  select array['worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout',
    'copadobrasil', 'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup',
    'sudamericana', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls', 'weekend']
$$;
revoke all on function public._multiplayer_milestone_competitions() from public, anon, authenticated, service_role;

create or replace function public._multiplayer_milestone_targets()
returns table (metric text, thresholds integer[])
language sql immutable set search_path = '' as $$
  -- Fixed published targets, calibrated on the complete T4–T6 windows.
  values ('goals', array[200, 750, 5276]), ('wins', array[50, 150, 1305]),
    ('titles', array[1, 3, 19]), ('rooms', array[5, 20, 182]),
    ('scorers', array[1, 3, 24]), ('competitions', array[1, 2, 8])
$$;
revoke all on function public._multiplayer_milestone_targets() from public, anon, authenticated, service_role;

create or replace function public._multiplayer_achievement_lock_key(p_user uuid)
returns bigint language sql immutable strict set search_path = '' as $$
  select pg_catalog.hashtextextended('multiplayer-achievements:' || p_user::text, 0)
$$;
revoke all on function public._multiplayer_achievement_lock_key(uuid) from public, anon, authenticated, service_role;

create or replace function public._multiplayer_lock_achievements(p_user uuid)
returns boolean language plpgsql set search_path = '' as $$
begin
  -- Match the FK lock already held by result insertion. If deletion won, do not
  -- bootstrap or attempt an award after waiting for that transaction to finish.
  perform 1 from auth.users u where u.id = p_user for key share;
  if not found then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(public._multiplayer_achievement_lock_key(p_user));
  return true;
end;
$$;
revoke all on function public._multiplayer_lock_achievements(uuid) from public, anon, authenticated, service_role;

create or replace function public._multiplayer_grant_season_milestones(
  p_progress public.multiplayer_season_milestones, p_room uuid
) returns void language sql set search_path = '' as $$
  insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, source_room_id, source_season_number)
  select p_progress.user_id, k.medal_key, 'season-milestones', p_room, p_progress.season_number
  from public._multiplayer_milestone_targets() t
  cross join lateral unnest(t.thresholds) with ordinality m(threshold, tier)
  cross join lateral (select 'milestone_' || t.metric || '_' || (array['bronze','silver','gold'])[m.tier]) k(medal_key)
  where m.threshold <= case t.metric
    when 'goals' then p_progress.goals when 'wins' then p_progress.wins when 'titles' then p_progress.titles
    when 'rooms' then p_progress.rooms when 'scorers' then p_progress.scorers
    when 'competitions' then cardinality(p_progress.won_competitions) end
    -- Preserve previously issued draft awards (including their IDs and loadouts).
    and not exists (select 1 from public.multiplayer_medal_awards a
      where a.user_id = p_progress.user_id and a.medal_key = k.medal_key
        and a.season_key in ('career-milestones', 'season-milestones'))
  on conflict (user_id, medal_key, season_key) do nothing
$$;
revoke all on function public._multiplayer_grant_season_milestones(public.multiplayer_season_milestones, uuid)
  from public, anon, authenticated, service_role;

-- Caller holds the account lock. Only the first touch reads results, bounded by
-- this user's ranking window. The current statement's transition rows are already
-- visible, so exclude them before applying their individual increments.
create or replace function public._multiplayer_bootstrap_season_milestones(
  p_user uuid, p_season integer, p_start timestamptz, p_end timestamptz, p_excluded uuid[]
) returns public.multiplayer_season_milestones language plpgsql set search_path = '' as $$
declare
  v_progress public.multiplayer_season_milestones;
begin
  select c.* into v_progress from public.multiplayer_season_milestones c
  where c.user_id = p_user and c.season_number = p_season;
  if found then return v_progress; end if;

  insert into public.multiplayer_season_milestones
    (user_id, season_number, goals, wins, titles, rooms, scorers, won_competitions)
  select p_user, p_season, coalesce(sum(r.gf), 0), coalesce(sum(r.wins), 0),
    count(*) filter (where r.final_rank = 1), count(*), count(*) filter (where r.top_scorer is true),
    coalesce(array_agg(distinct r.competition order by r.competition) filter (
      where r.final_rank = 1 and r.competition = any(public._multiplayer_milestone_competitions())), '{}')
  from public.multiplayer_results r
  where r.user_id = p_user and r.server_verified is true and r.engine_version >= 2 and r.human_count >= 4
    and coalesce(r.season_started_at, r.created_at) >= p_start
    and coalesce(r.season_started_at, r.created_at) < p_end
    and r.id <> all(p_excluded)
  returning * into v_progress;
  perform public._multiplayer_grant_season_milestones(v_progress, null);
  return v_progress;
end;
$$;
revoke all on function public._multiplayer_bootstrap_season_milestones(uuid, integer, timestamptz, timestamptz, uuid[])
  from public, anon, authenticated, service_role;

-- Shared key and thresholds for closing and live awards. Keep pre-T7 snapshots on
-- the original single-highest-tier policy (in production the miles start at T7).
create or replace function public._multiplayer_pass_frame_marks(p_season integer)
returns table (level integer, medal_key text, season_key text)
language sql immutable set search_path = '' as $$
  select marks.level, 'pass_s' || p_season || '_' || marks.tier, 'pass-season-' || p_season
  from (values (10, 'bronze'), (20, 'silver'), (30, 'gold')) marks(level, tier)
$$;
revoke all on function public._multiplayer_pass_frame_marks(integer) from public, anon, authenticated, service_role;

-- Use 0225's exact formula to compare a result's before/after states, including
-- the daily, style and weekly bonuses. Install a private, row-excluding variant
-- from the canonical SQL rather than forking its formula or changing the pinned
-- ranking function. If the canonical inputs change, review award attribution too.
do $install$
declare
  v_formula text;
  v_anchor constant text := 'and (p_user_ids is null or results.user_id = any(p_user_ids))';
begin
  select p.prosrc into strict v_formula from pg_catalog.pg_proc p
  where p.oid = 'public.multiplayer_pass_rows_for_users(timestamptz,timestamptz,uuid[])'::regprocedure;
  if strpos(v_formula, v_anchor) = 0 then
    raise exception 'cannot locate the 0225 Passport result filter';
  end if;
  v_formula := replace(v_formula, v_anchor, v_anchor || ' and results.id <> all(p_excluded)');
  execute format($ddl$
    create or replace function public._multiplayer_pass_level_excluding(
      p_season_start timestamptz, p_season_end timestamptz, p_user_ids uuid[], p_excluded uuid[]
    ) returns integer language sql stable set search_path = '' as %L
  $ddl$, 'select coalesce((select pass.level from (' || regexp_replace(v_formula, ';\s*$', '')
    || ') pass(user_id, miles, level)), 0)');
end;
$install$;
revoke all on function public._multiplayer_pass_level_excluding(timestamptz, timestamptz, uuid[], uuid[])
  from public, anon, authenticated, service_role;

create or replace function public._multiplayer_grant_live_pass_frames(
  p_user uuid, p_start timestamptz, p_end timestamptz, p_season integer,
  p_room uuid, p_result uuid, p_later_results uuid[]
) returns void language plpgsql set search_path = '' as $$
declare
  v_missing integer;
  v_level integer;
  v_prior_level integer;
begin
  select min(m.level) into v_missing
  from public._multiplayer_pass_frame_marks(p_season) m
  where not exists (select 1 from public.multiplayer_medal_awards a
    where a.user_id = p_user and a.medal_key = m.medal_key and a.season_key = m.season_key);
  if v_missing is null then return; end if;

  if cardinality(p_later_results) = 0 then
    select r.level into v_level from public.multiplayer_pass_rows_for_users(p_start, p_end, array[p_user]) r;
  else
    v_level := public._multiplayer_pass_level_excluding(p_start, p_end, array[p_user], p_later_results);
  end if;

  -- At a live crossing, first distinguish already-earned historical tiers from
  -- those unlocked by this very result. Reads/backfills never attribute a room.
  if p_result is not null then
    if coalesce(v_level, 0) < v_missing then return; end if;
    v_prior_level := public._multiplayer_pass_level_excluding(p_start, p_end, array[p_user],
      array_append(p_later_results, p_result));
  end if;

  insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, source_room_id)
  select p_user, m.medal_key, m.season_key, case when m.level > v_prior_level then p_room end
  from public._multiplayer_pass_frame_marks(p_season) m
  where m.level <= greatest(v_level, v_prior_level) and m.level >= v_missing
  order by m.level
  on conflict (user_id, medal_key, season_key) do nothing;
end;
$$;
revoke all on function public._multiplayer_grant_live_pass_frames(uuid, timestamptz, timestamptz, integer, uuid, uuid, uuid[])
  from public, anon, authenticated, service_role;

create or replace function public.multiplayer_result_achievement_frames()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
  v_results uuid[];
  v_progress public.multiplayer_season_milestones;
  v_result record;
  v_origin_at timestamptz;
  v_season record;
  v_i integer := 0;
  v_starts_at timestamptz := public.multiplayer_pass_starts_at();
begin
  -- A statement may have many seats; acquire achievement locks in one total
  -- order, regardless of the input order or the rooms that the accounts share.
  for v_user, v_results in
    select r.user_id, array_agg(r.id order by r.created_at, r.id)
    from achievement_result_rows r
    where r.server_verified is true and r.engine_version >= 2
      and (r.human_count >= 4 or (r.human_count >= 2
        and coalesce(r.season_started_at, r.created_at) >= v_starts_at))
    group by r.user_id
    order by public._multiplayer_achievement_lock_key(r.user_id), r.user_id
  loop
    if not public._multiplayer_lock_achievements(v_user) then continue; end if;
    v_i := 0;
    for v_result in
      select r.* from achievement_result_rows r where r.id = any(v_results) order by r.created_at, r.id
    loop
      v_i := v_i + 1;
      v_origin_at := coalesce(v_result.season_started_at, v_result.created_at);
      select s.* into v_season from public.multiplayer_season_window_at(v_origin_at) s;
      if v_season.season_number >= 7 and v_result.human_count >= 4 then
        v_progress := public._multiplayer_bootstrap_season_milestones(v_user, v_season.season_number,
          v_season.season_start, v_season.season_end, v_results);
        v_progress.goals := v_progress.goals + coalesce(v_result.gf, 0);
        v_progress.wins := v_progress.wins + coalesce(v_result.wins, 0);
        v_progress.titles := v_progress.titles + (v_result.final_rank = 1)::integer;
        v_progress.rooms := v_progress.rooms + 1;
        v_progress.scorers := v_progress.scorers + (v_result.top_scorer is true)::integer;
        if v_result.final_rank = 1
          and v_result.competition = any(public._multiplayer_milestone_competitions())
          and not (v_result.competition = any(v_progress.won_competitions)) then
          v_progress.won_competitions := array_append(v_progress.won_competitions, v_result.competition);
        end if;
        update public.multiplayer_season_milestones c
        set (goals, wins, titles, rooms, scorers, won_competitions) =
          (v_progress.goals, v_progress.wins, v_progress.titles, v_progress.rooms, v_progress.scorers, v_progress.won_competitions)
        where c.user_id = v_user and c.season_number = v_season.season_number;
        perform public._multiplayer_grant_season_milestones(v_progress, v_result.room_id);
      end if;

      if v_origin_at >= v_starts_at and v_season.season_number >= 7 and v_season.season_start >= v_starts_at then
        perform public._multiplayer_grant_live_pass_frames(v_user, v_season.season_start, v_season.season_end,
          v_season.season_number, v_result.room_id, v_result.id, v_results[v_i + 1:cardinality(v_results)]);
      end if;
    end loop;
  end loop;
  return null;
end;
$$;
revoke all on function public.multiplayer_result_achievement_frames() from public, anon, authenticated, service_role;

drop trigger if exists multiplayer_result_achievement_frames on public.multiplayer_results;
create trigger multiplayer_result_achievement_frames
  after insert on public.multiplayer_results
  referencing new table as achievement_result_rows
  for each statement execute function public.multiplayer_result_achievement_frames();

-- The closing/release entrypoints, ranking snapshot and bonuses stay as in 0225.
-- Only the grant changes: fill missing attained tiers; never replace live awards.
create or replace function public.grant_multiplayer_pass_season_medals(p_season_number integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_inserted integer;
begin
  insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank, awarded_at)
  select s.user_id, m.medal_key, m.season_key, null, s.season_end + interval '1 hour'
  from public.multiplayer_season_ranking_snapshots s
  join auth.users u on u.id = s.user_id
  cross join public._multiplayer_pass_frame_marks(p_season_number) m
  where s.season_number = p_season_number and s.passport_level >= m.level
    and (p_season_number >= 7 or m.level = least(30, s.passport_level / 10 * 10))
    and not exists (select 1 from public.multiplayer_medal_awards a
      where a.user_id = s.user_id and a.medal_key = m.medal_key and a.season_key = m.season_key)
  order by public._multiplayer_achievement_lock_key(s.user_id), s.user_id, m.level
  for key share of u
  on conflict (user_id, medal_key, season_key) do nothing;
  get diagnostics v_inserted = row_count;
  return v_inserted;
end;
$$;
revoke all on function public.grant_multiplayer_pass_season_medals(integer) from public, anon, authenticated;
grant execute on function public.grant_multiplayer_pass_season_medals(integer) to service_role;

create or replace function public.multiplayer_achievements(p_room_id uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_season record;
  v_progress public.multiplayer_season_milestones;
  v_frame text;
begin
  if v_user is null then raise insufficient_privilege using message = 'authentication required'; end if;
  select s.* into v_season from public.multiplayer_season_window_at(now()) s;
  -- The frame other players see (0145: an active Patrono frame wins over the reserve award,
  -- the club's "no frame" shows none). An award is in use only when it is that frame.
  select l.equipped_frame_key into v_frame from public.multiplayer_player_loadout(v_user) l;
  if p_room_id is null then
    if not public._multiplayer_lock_achievements(v_user) then
      raise insufficient_privilege using message = 'account not found';
    end if;
    if v_season.season_number = 7 then
      v_progress := public._multiplayer_bootstrap_season_milestones(v_user, v_season.season_number,
        v_season.season_start, v_season.season_end, '{}');
    end if;
    if v_season.season_number >= 7 and v_season.season_start >= public.multiplayer_pass_starts_at() then
      perform public._multiplayer_grant_live_pass_frames(v_user, v_season.season_start, v_season.season_end,
        v_season.season_number, null, null, '{}');
    end if;
  end if;

  -- Room reads only look up stored progress and source awards. After launch (T7),
  -- the result writer is also the sole initializer of seasonal milestone progress.
  if v_progress.user_id is null then
    select c.* into v_progress from public.multiplayer_season_milestones c
    where c.user_id = v_user and c.season_number = v_season.season_number;
  end if;
  return jsonb_build_object(
    'season_number', v_season.season_number,
    'equipped_frame_key', v_frame,
    -- A room read: the awards commit with this result, so once it is recorded they are final.
    'result_recorded', case when p_room_id is null then null else exists (select 1 from public.multiplayer_results r
      where r.room_id = p_room_id and r.user_id = v_user) end,
    'counts', jsonb_build_object('goals', coalesce(v_progress.goals, 0), 'wins', coalesce(v_progress.wins, 0),
      'titles', coalesce(v_progress.titles, 0), 'rooms', coalesce(v_progress.rooms, 0),
      'scorers', coalesce(v_progress.scorers, 0), 'competitions', coalesce(cardinality(v_progress.won_competitions), 0)),
    'targets', (select jsonb_object_agg(t.metric, t.thresholds) from public._multiplayer_milestone_targets() t),
    'awards', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'medal_key', a.medal_key,
        'season_key', a.season_key, 'source_season_number', a.source_season_number,
        'final_rank', a.final_rank, 'awarded_at', a.awarded_at,
        'equipped', coalesce(l.award_id = a.id and a.medal_key = v_frame, false)) order by a.awarded_at desc, a.medal_key, a.id), '[]')
      from public.multiplayer_medal_awards a
      left join public.multiplayer_medal_loadouts l on l.user_id = a.user_id
      where a.user_id = v_user and (a.season_key in ('season-milestones', 'career-milestones') or a.season_key ~ '^pass-season-[0-9]+$')
        and (p_room_id is null or a.source_room_id = p_room_id)));
end;
$$;
revoke all on function public.multiplayer_achievements(uuid) from public, anon, authenticated, service_role;
grant execute on function public.multiplayer_achievements(uuid) to authenticated;

-- The Passport's explicit choice. The legacy multiplayer_equip_medal (0116) keeps an active
-- Patrono frame and only swaps the reserve award, which is still what the profile and the club
-- customizer call. Here the chosen award becomes the frame that the profile, the boards and the
-- room seat show: one transaction locks the profile row (as club_update does), re-checks that
-- the award is the caller's own achievement under a key-share lock, replaces the loadout, lifts
-- the club's "no frame" and reads the effective frame back before it reports success.
create or replace function public.multiplayer_equip_achievement_frame(p_award_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_medal_key text;
  v_frame text;
begin
  if v_user is null then raise insufficient_privilege using message = 'authentication required'; end if;
  perform 1 from public.profiles p where p.id = v_user for update;
  if not found then raise insufficient_privilege using message = 'account not found'; end if;

  select a.medal_key into v_medal_key
  from public.multiplayer_medal_awards a
  where a.id = p_award_id and a.user_id = v_user
    and (a.season_key in ('season-milestones', 'career-milestones') or a.season_key ~ '^pass-season-[0-9]+$')
  for key share;
  if not found then
    raise exception 'multiplayer-frame-medal-not-owned' using errcode = '42501';
  end if;

  insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key, patron_frame_key, updated_at)
  values (v_user, p_award_id, 'medal', null, now())
  on conflict (user_id) do update set
    award_id = excluded.award_id,
    frame_key = 'medal',
    patron_frame_key = null,
    updated_at = excluded.updated_at;
  update public.profiles p
  set club_identity = p.club_identity || jsonb_build_object('hideFrame', false)
  where p.id = v_user and p.club_identity->>'hideFrame' = 'true';

  select l.equipped_frame_key into v_frame from public.multiplayer_player_loadout(v_user) l;
  if v_frame is distinct from v_medal_key then
    -- Never report a frame the profile does not show; the whole change rolls back.
    raise exception 'multiplayer-frame-not-applied' using errcode = 'P0001';
  end if;
  return jsonb_build_object('award_id', p_award_id, 'equipped_frame_key', v_frame);
end;
$$;
revoke all on function public.multiplayer_equip_achievement_frame(uuid) from public, anon, authenticated, service_role;
grant execute on function public.multiplayer_equip_achievement_frame(uuid) to authenticated;

-- Retire the callable entrypoint if QA previously applied the unmerged draft.
drop function if exists public.backfill_multiplayer_career_milestones(uuid, integer);

-- Only T7 accepts retroactive milestone backfill. Run one short transaction per
-- page, starting with (null, 100), then pass next_after until done. Replaying a
-- committed page does not recount or re-award; there is no roster scan at install.
create or replace function public.backfill_multiplayer_season_milestones(p_after uuid default null, p_limit integer default 100)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_season record;
  v_users uuid[];
  v_user uuid;
  v_limit integer := least(500, greatest(1, coalesce(p_limit, 100)));
begin
  select s.* into v_season from public.multiplayer_season_window_at(now()) s;
  if v_season.season_number is distinct from 7 then
    return jsonb_build_object('processed', 0, 'next_after', null::uuid, 'done', true);
  end if;

  if p_after is null then
    select array_agg(page.id order by page.id) into v_users
    from (select u.id from auth.users u order by u.id limit v_limit) page;
  else
    select array_agg(page.id order by page.id) into v_users
    from (select u.id from auth.users u where u.id > p_after order by u.id limit v_limit) page;
  end if;

  for v_user in select u.id from unnest(v_users) u(id)
    order by public._multiplayer_achievement_lock_key(u.id), u.id
  loop
    if public._multiplayer_lock_achievements(v_user) then
      perform public._multiplayer_bootstrap_season_milestones(v_user, v_season.season_number,
        v_season.season_start, v_season.season_end, '{}');
    end if;
  end loop;
  return jsonb_build_object('processed', coalesce(cardinality(v_users), 0),
    'next_after', v_users[cardinality(v_users)], 'done', coalesce(cardinality(v_users), 0) < v_limit);
end;
$$;
revoke all on function public.backfill_multiplayer_season_milestones(uuid, integer) from public, anon, authenticated;
grant execute on function public.backfill_multiplayer_season_milestones(uuid, integer) to service_role;
