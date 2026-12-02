-- 0244 must be live before these replacements. A ledger entry alone is not
-- enough: its rollback leaves the standings helpers installed.
do $$
begin
  if position('public.multiplayer_season_standings_rows(' in
      pg_get_functiondef('public._multiplayer_profile_row(uuid)'::regprocedure)) = 0
    or position('join public.multiplayer_season_standings r' in
      pg_get_functiondef('public.club_update(text,text,text,jsonb,text,uuid)'::regprocedure)) = 0 then
    raise exception '0262 requires the active 0244 standings reads';
  end if;
end;
$$;

-- Award rows are history, including the IDs used by old clients and receipts.
-- Only the six 0257 seasonal/career milestone families have a winning tier.
create or replace function public._multiplayer_milestone_tier(p_medal text, p_season_key text)
returns integer language sql immutable strict set search_path = '' as $$
  select case when p_season_key in ('career-milestones', 'season-milestones')
    and p_medal ~ '^milestone_(goals|wins|titles|rooms|scorers|competitions)_(bronze|silver|gold)$'
    then case split_part(p_medal, '_', 3) when 'bronze' then 1 when 'silver' then 2 when 'gold' then 3 end end
$$;
revoke all on function public._multiplayer_milestone_tier(text, text) from public, anon, authenticated, service_role;

-- Can be called with a room filter only AFTER choosing the account's winners.
-- Equal tiers (legacy + current) keep the first issue, without guessing its origin.
create or replace function public._multiplayer_visible_medal_awards(p_user uuid)
returns setof public.multiplayer_medal_awards language sql stable set search_path = '' as $$
  with owned as materialized (
    select a, a.id, a.awarded_at, split_part(a.medal_key, '_', 2) as family,
      public._multiplayer_milestone_tier(a.medal_key, a.season_key) as tier
    from public.multiplayer_medal_awards a where a.user_id = p_user
  ), winners as (
    select distinct on (family) * from owned where tier is not null
    order by family, tier desc, awarded_at, id
  )
  select (a).* from winners
  union all
  select (a).* from owned where tier is null
$$;
revoke all on function public._multiplayer_visible_medal_awards(uuid) from public, anon, authenticated, service_role;

-- The room router validates the session and the target seat before reading this
-- compact gallery. Apply the existing room cap to visible awards, not to history.
create or replace function public.multiplayer_room_player_medals(p_user_id uuid)
returns table (
  id uuid, medal_key text, season_key text, final_rank integer,
  awarded_at timestamptz, equipped boolean, source_season_number integer
)
language sql stable security definer set search_path = '' as $$
  select a.id, a.medal_key, a.season_key, a.final_rank, a.awarded_at,
    coalesce(l.frame_key <> 'member' and l.award_id = a.id, false), a.source_season_number
  from public._multiplayer_visible_medal_awards(p_user_id) a
  left join public.multiplayer_medal_loadouts l on l.user_id = a.user_id
  order by a.awarded_at desc, a.id
  limit 30
$$;
revoke all on function public.multiplayer_room_player_medals(uuid) from public, anon, authenticated, service_role;
grant execute on function public.multiplayer_room_player_medals(uuid) to service_role;

-- Resolve even a stale owned ID to its winner. An unknown or foreign ID still fails
-- the caller's original ownership check. Callers serialize with the result writer.
create or replace function public._multiplayer_resolve_medal_award(p_user uuid, p_award uuid)
returns uuid language sql stable strict set search_path = '' as $$
  select case when public._multiplayer_milestone_tier(a.medal_key, a.season_key) is null then a.id
    else (select winner.id from public._multiplayer_visible_medal_awards(p_user) winner
      where public._multiplayer_milestone_tier(winner.medal_key, winner.season_key) is not null
        and split_part(winner.medal_key, '_', 2) = split_part(a.medal_key, '_', 2)) end
  from public.multiplayer_medal_awards a where a.user_id = p_user and a.id = p_award
$$;
revoke all on function public._multiplayer_resolve_medal_award(uuid, uuid) from public, anon, authenticated, service_role;

-- Only retarget a preference already pointing into this family. In particular,
-- do not change frame_key, patron_frame_key, or the club's hideFrame flag.
create or replace function public._multiplayer_promote_milestone_preferences(p_user uuid)
returns void language plpgsql set search_path = '' as $$
begin
  update public.multiplayer_medal_loadouts l set award_id = w.id, updated_at = now()
  from public.multiplayer_medal_awards previous
  join public._multiplayer_visible_medal_awards(p_user) w
    on public._multiplayer_milestone_tier(w.medal_key, w.season_key) is not null
    and split_part(w.medal_key, '_', 2) = split_part(previous.medal_key, '_', 2)
  where l.user_id = p_user and previous.user_id = p_user and previous.id = l.award_id
    and public._multiplayer_milestone_tier(previous.medal_key, previous.season_key) is not null
    and l.award_id <> w.id;

  -- The optional featured medal is a key, not an award ID. Keep the same family
  -- for clients/room readers that already read the stored club identity.
  update public.profiles p set club_identity = p.club_identity || jsonb_build_object('featuredMedalKey', w.medal_key)
  from public._multiplayer_visible_medal_awards(p_user) w
  where p.id = p_user and public._multiplayer_milestone_tier(w.medal_key, w.season_key) is not null
    and split_part(w.medal_key, '_', 2) = split_part(p.club_identity->>'featuredMedalKey', '_', 2)
    and public._multiplayer_milestone_tier(p.club_identity->>'featuredMedalKey', 'season-milestones')
      < public._multiplayer_milestone_tier(w.medal_key, w.season_key);
end;
$$;
revoke all on function public._multiplayer_promote_milestone_preferences(uuid) from public, anon, authenticated, service_role;

-- The 0257 result writer and bootstrap already hold the per-account lock. Keep
-- the published thresholds and never create a lower or equal tier on reprocessing.
create or replace function public._multiplayer_grant_season_milestones(
  p_progress public.multiplayer_season_milestones, p_room uuid
) returns void language plpgsql set search_path = '' as $$
begin
  insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, source_room_id, source_season_number)
  select p_progress.user_id, 'milestone_' || t.metric || '_' || (array['bronze','silver','gold'])[reached.tier],
    'season-milestones', p_room, p_progress.season_number
  from public._multiplayer_milestone_targets() t
  cross join lateral (
    select max(m.tier) as tier from unnest(t.thresholds) with ordinality m(threshold, tier)
    where m.threshold <= case t.metric
      when 'goals' then p_progress.goals when 'wins' then p_progress.wins when 'titles' then p_progress.titles
      when 'rooms' then p_progress.rooms when 'scorers' then p_progress.scorers
      when 'competitions' then cardinality(p_progress.won_competitions) end
  ) reached
  where reached.tier is not null and not exists (
    select 1 from public.multiplayer_medal_awards a
    where a.user_id = p_progress.user_id and split_part(a.medal_key, '_', 2) = t.metric
      and public._multiplayer_milestone_tier(a.medal_key, a.season_key) >= reached.tier
  )
  on conflict (user_id, medal_key, season_key) do nothing;
  if found then perform public._multiplayer_promote_milestone_preferences(p_progress.user_id); end if;
end;
$$;
revoke all on function public._multiplayer_grant_season_milestones(public.multiplayer_season_milestones, uuid)
  from public, anon, authenticated, service_role;

-- PostgREST keeps the original no-argument RPC and all existing column names.
-- The result row gains an optional field; PostgreSQL requires recreation for OUT changes.
drop function if exists public.multiplayer_my_medals();
create or replace function public.multiplayer_my_medals()
returns table (
  id uuid,
  medal_key text,
  season_key text,
  final_rank integer,
  awarded_at timestamptz,
  equipped boolean,
  source_season_number integer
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
    loadouts.frame_key in ('medal', 'patron') and loadouts.award_id = awards.id as equipped,
    awards.source_season_number
  from public._multiplayer_visible_medal_awards(auth.uid()) awards
  left join public.multiplayer_medal_loadouts loadouts
    on loadouts.user_id = awards.user_id
  where auth.uid() is not null
    and awards.user_id = auth.uid()
  order by (loadouts.frame_key in ('medal', 'patron') and loadouts.award_id = awards.id) desc,
    awards.awarded_at desc,
    awards.final_rank asc nulls last,
    awards.id;
$$;
revoke all on function public.multiplayer_my_medals() from public, anon, authenticated, service_role;
grant execute on function public.multiplayer_my_medals() to authenticated, service_role;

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
        'source_season_number', awards.source_season_number,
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
    from public._multiplayer_visible_medal_awards(profiles.id) awards
  ) gallery on true
  left join lateral (
    -- The keys of the profile season cache (0148: to_jsonb of a season ranking row, without user_id).
    select to_jsonb(ranking) - 'user_id' as current_season
    from public.multiplayer_current_season_window() season_window
    cross join lateral public.multiplayer_season_standings_rows(
      season_window.season_start,
      season_window.season_end,
      season_window.season_key,
      profiles.id
    ) ranking
    where ranking.user_id = profiles.id
  ) season on true
  where profiles.id = profile_user_id;
$$;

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
  -- The frame other players see (0145: an active Patrono frame wins over the reserve award,
  -- the club's "no frame" shows none). An award is in use only when it is that frame.
  select l.equipped_frame_key into v_frame from public.multiplayer_player_loadout(v_user) l;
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
      from public._multiplayer_visible_medal_awards(v_user) a
      left join public.multiplayer_medal_loadouts l on l.user_id = a.user_id
      where a.user_id = v_user and (a.season_key in ('season-milestones', 'career-milestones') or a.season_key ~ '^pass-season-[0-9]+$')
        and (p_room_id is null or a.source_room_id = p_room_id)));
end;
$$;
revoke all on function public.multiplayer_achievements(uuid) from public, anon, authenticated, service_role;
grant execute on function public.multiplayer_achievements(uuid) to authenticated;

-- Resolve owned stale IDs under the same account lock used by the result writer.
-- Legacy callers keep their boolean result and their existing frame semantics.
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
  if not public._multiplayer_lock_achievements(auth.uid()) then return false; end if;
  p_award_id := public._multiplayer_resolve_medal_award(auth.uid(), p_award_id);
  if p_award_id is null then return false; end if;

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

  if not public._multiplayer_lock_achievements(auth.uid()) then
    raise exception 'multiplayer-frame-auth-required' using errcode = '42501';
  end if;
  if p_award_id is not null then
    p_award_id := public._multiplayer_resolve_medal_award(auth.uid(), p_award_id);
    if p_award_id is null then
      raise exception 'multiplayer-frame-medal-not-owned' using errcode = '42501';
    end if;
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

create or replace function public.multiplayer_equip_achievement_frame(p_award_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_medal_key text;
  v_frame text;
begin
  if v_user is null then raise insufficient_privilege using message = 'authentication required'; end if;
  if not public._multiplayer_lock_achievements(v_user) then
    raise insufficient_privilege using message = 'account not found';
  end if;
  -- Unlike the boolean legacy RPC, the Passport confirms the exact frame
  -- requested. A stale click must fail without changing that preference.
  if public._multiplayer_resolve_medal_award(v_user, p_award_id) is distinct from p_award_id then
    raise exception 'multiplayer-frame-medal-not-owned' using errcode = '42501';
  end if;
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

-- Keep the ordering account lock → profile row for the customizer too.
create or replace function public.club_update(p_slug text,p_bio text,p_theme text,p_identity jsonb,p_frame text,p_medal uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p public.profiles%rowtype; c jsonb; member boolean; patron boolean; k text; medal_key text; normalized_slug text; frame_award uuid;
begin
 if auth.uid() is null then raise exception 'club-auth-required' using errcode='42501'; end if;
 if not public._multiplayer_lock_achievements(auth.uid()) then raise exception 'club-auth-required' using errcode='42501'; end if;
 select * into strict p from public.profiles where id=auth.uid() for update;
 member:=public.is_member(p) or public.is_patron(p); patron:=public.is_patron(p);
 if p_identity is null or jsonb_typeof(p_identity)<>'object' then raise exception 'club-invalid-identity'; end if;
 c:=jsonb_build_object(
  'clubName',btrim(coalesce(p_identity->>'clubName','')),'initials',upper(btrim(coalesce(p_identity->>'initials',''))),
  'shape',coalesce(p_identity->>'shape','shield'),'primary',lower(coalesce(p_identity->>'primary','#245b3d')),'secondary',lower(coalesce(p_identity->>'secondary','#f4ecd3')),
  'stadium',btrim(coalesce(p_identity->>'stadium','')),'pitch',coalesce(p_identity->>'pitch','plain'),'title',coalesce(p_identity->>'title','coach'),
  'entrance',coalesce(p_identity->>'entrance','none'),
  'kit',coalesce(p_identity->>'kit','plain'),'kitPrimary',lower(coalesce(p_identity->>'kitPrimary','#245b3d')),'kitSecondary',lower(coalesce(p_identity->>'kitSecondary','#f4ecd3')),
  'hideFrame',p_frame='none');
 if char_length(c->>'clubName')>32 or char_length(c->>'initials')>4 or char_length(c->>'stadium')>40
   or c->>'shape' not in ('shield','round','diamond','pennant')
   or c->>'pitch' not in ('striped','checkered','plain','circles')
   or c->>'title' not in ('coach','unbeaten','draft_king','professor','defensive','attacking','legend','founder','passport_master')
   or not (c->>'entrance' = any(public.club_entrances()))
   or not (c->>'kit' = any(public.club_kits()))
   or c->>'primary' !~ '^#[0-9a-f]{6}$' or c->>'secondary' !~ '^#[0-9a-f]{6}$'
   or c->>'kitPrimary' !~ '^#[0-9a-f]{6}$' or c->>'kitSecondary' !~ '^#[0-9a-f]{6}$'
   or ((c->>'clubName')||(c->>'stadium')||(c->>'initials')) ~ '[[:cntrl:]]'
   then raise exception 'club-invalid-identity' using errcode='22023'; end if;
 if not member then
  foreach k in array array['title'] loop
   if c->>k is distinct from coalesce(p.club_identity->>k,case k when 'shape' then 'shield' when 'primary' then '#245b3d' when 'secondary' then '#f4ecd3' when 'pitch' then 'plain' when 'title' then 'coach' else '' end)
     and c->>k is distinct from (case k when 'shape' then 'shield' when 'primary' then '#245b3d' when 'secondary' then '#f4ecd3' when 'pitch' then 'plain' when 'title' then 'coach' else '' end)
     and not(k='title' and c->>k='passport_master') then raise exception 'club-members-only' using errcode='42501'; end if;
  end loop;
 end if;
 if not patron then
  foreach k in array array['initials','shape','primary','secondary','stadium','pitch','kit','kitPrimary','kitSecondary'] loop
   if c->>k is distinct from coalesce(p.club_identity->>k,case k when 'shape' then 'shield' when 'primary' then '#245b3d' when 'secondary' then '#f4ecd3' when 'pitch' then 'plain' when 'kit' then 'plain' when 'kitPrimary' then '#245b3d' when 'kitSecondary' then '#f4ecd3' else '' end)
    and c->>k is distinct from (case k when 'shape' then 'shield' when 'primary' then '#245b3d' when 'secondary' then '#f4ecd3' when 'pitch' then 'plain' when 'kit' then 'plain' when 'kitPrimary' then '#245b3d' when 'kitSecondary' then '#f4ecd3' else '' end)
   then
    -- The customizer re-sends a locked key unchanged: a refusal here is a lapsed tier mid-edit or a forged call.
    raise log 'club_update: club-patrons-only (%) for %', k, p.id;
    raise exception 'club-patrons-only' using errcode='42501';
   end if;
  end loop;
 end if;
 if not patron and ((c->>'entrance'<>'none' and c->>'entrance' is distinct from p.club_identity->>'entrance')
   or (c->>'title' in ('legend','founder') and c->>'title' is distinct from p.club_identity->>'title')) then raise exception 'club-patrons-only' using errcode='42501'; end if;
 if c->>'title'='passport_master' and not (exists(select 1 from public.multiplayer_season_ranking_snapshots s where s.user_id=p.id and s.passport_complete) or exists(select 1 from public.multiplayer_current_season_window() w join public.multiplayer_season_standings r on r.season_key=w.season_key::date where r.user_id=p.id and r.passport_complete)) then
  raise exception 'club-title-not-earned' using errcode='42501'; end if;
 if p_medal is not null then
  p_medal:=public._multiplayer_resolve_medal_award(p.id,p_medal);
  select a.medal_key into medal_key from public.multiplayer_medal_awards a where a.id=p_medal and a.user_id=p.id;
  if not found then raise exception 'club-medal-not-owned' using errcode='42501'; end if;
 end if;
 c:=c||jsonb_build_object('featuredMedalKey',medal_key);
 normalized_slug:=public.normalize_multiplayer_slug(p_slug);
 if normalized_slug is null or char_length(normalized_slug) not between 3 and 48 then raise exception 'multiplayer-profile-invalid-slug'; end if;
 if char_length(coalesce(p_bio,''))>160 then raise exception 'multiplayer-profile-invalid-bio'; end if;
 if p_theme not in ('classic','stadium','midnight','gold','neon','aurora') then raise exception 'multiplayer-profile-invalid-theme'; end if;
 if not member and p_theme in ('gold','neon','aurora') and p_theme is distinct from p.multiplayer_theme then raise exception 'club-members-only' using errcode='42501'; end if;
 if p_frame='none' then
  delete from public.multiplayer_medal_loadouts where user_id=p.id;
 elsif p_frame='member' then
  if not member then raise exception 'club-members-only' using errcode='42501'; end if;
  perform public.multiplayer_equip_member_frame();
 elsif p_frame like 'patron_%' then
  perform public.multiplayer_equip_patron_frame(p_frame,p_medal);
 elsif p_frame like 'medal:%' then
  frame_award:=substring(p_frame from 7)::uuid;
  -- Explicitly replace any old Patron frame; the legacy equip RPC intentionally preserves it.
  if not exists(select 1 from public.multiplayer_medal_awards where id=frame_award and user_id=p.id) then raise exception 'club-medal-not-owned' using errcode='42501'; end if;
  delete from public.multiplayer_medal_loadouts where user_id=p.id;
  perform public.multiplayer_equip_medal(frame_award);
 else raise exception 'club-invalid-frame'; end if;
 update public.profiles set multiplayer_slug=normalized_slug,multiplayer_bio=nullif(btrim(p_bio),''),multiplayer_theme=p_theme,club_identity=c where id=p.id;
 return public.club_profile();
exception when unique_violation then raise exception 'multiplayer-profile-slug-taken';
end;
$$;

-- Reconcile already-issued duplicates without touching any awards, receipts or
-- progress. Take locks in the same order as the 0257 statement trigger.
do $$
declare v_user uuid;
begin
  for v_user in
    select a.user_id from public.multiplayer_medal_awards a
    where a.season_key in ('career-milestones', 'season-milestones')
      and public._multiplayer_milestone_tier(a.medal_key, a.season_key) is not null
    group by a.user_id, split_part(a.medal_key, '_', 2)
    having count(*) > 1
    order by public._multiplayer_achievement_lock_key(a.user_id), a.user_id
  loop
    if public._multiplayer_lock_achievements(v_user) then
      perform public._multiplayer_promote_milestone_preferences(v_user);
    end if;
  end loop;
end;
$$;
