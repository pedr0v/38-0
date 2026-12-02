-- Unified club cosmetics. No engine, seed, match result or entitlement is client-controlled.
alter table public.profiles add column club_identity jsonb not null default '{}'::jsonb;
alter table public.profiles add constraint profiles_club_identity_object check (jsonb_typeof(club_identity) = 'object' and octet_length(club_identity::text) <= 2500);
revoke update (club_identity) on public.profiles from anon, authenticated;

create function public.club_identity_visible(p public.profiles) returns jsonb
language sql stable set search_path = public as $$
 select case when public.is_member(p) or public.is_patron(p) then
   p.club_identity || case when public.is_patron(p) then '{}'::jsonb else
     jsonb_build_object('initials','','shape','shield','primary','#245b3d','secondary','#f4ecd3','stadium','','pitch','striped','entrance','none','title',case when p.club_identity->>'title' in ('legend','founder') then 'coach' else coalesce(p.club_identity->>'title','coach') end) end
 else jsonb_build_object('clubName',coalesce(p.club_identity->>'clubName',''),'hideFrame',coalesce((p.club_identity->>'hideFrame')::boolean,false),'featuredMedalKey',p.club_identity->>'featuredMedalKey','title',case when p.club_identity->>'title'='passport_master' then 'passport_master' else 'coach' end) end;
$$;
revoke all on function public.club_identity_visible(public.profiles) from public, anon, authenticated;

create function public.club_profile(p_slug text default null, p_user_key text default null) returns jsonb
language sql stable security definer set search_path = public as $$
 select to_jsonb(info) || jsonb_build_object(
   'club_identity', case when auth.uid()=p.id then p.club_identity else public.club_identity_visible(p) end,
   'equipped_frame_key',case when p.club_identity->>'hideFrame'='true' then 'none' else info.equipped_frame_key end,
   'featured_medal_key',p.club_identity->>'featuredMedalKey',
   'earned_titles',case when coalesce((info.current_season->>'passport_complete')::boolean,false) or exists(select 1 from public.multiplayer_season_ranking_snapshots s where s.user_id=p.id and s.passport_complete) then jsonb_build_array('passport_master') else '[]'::jsonb end)
 from public.profiles p cross join lateral public._multiplayer_profile_row(p.id) info
 where case when p_slug is not null then p.multiplayer_slug=public.normalize_multiplayer_slug(p_slug)
   when p_user_key is not null then p.user_key=p_user_key and p_user_key ~ '^[0-9a-f]{64}$'
   else p.id=auth.uid() end limit 1;
$$;
revoke all on function public.club_profile(text,text) from public;
grant execute on function public.club_profile(text,text) to anon, authenticated;

create function public.club_update(p_slug text,p_bio text,p_theme text,p_identity jsonb,p_frame text,p_medal uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p public.profiles%rowtype; c jsonb; member boolean; patron boolean; k text; medal_key text; normalized_slug text; frame_award uuid;
begin
 if auth.uid() is null then raise exception 'club-auth-required' using errcode='42501'; end if;
 select * into strict p from public.profiles where id=auth.uid() for update;
 member:=public.is_member(p) or public.is_patron(p); patron:=public.is_patron(p);
 if p_identity is null or jsonb_typeof(p_identity)<>'object' then raise exception 'club-invalid-identity'; end if;
 c:=jsonb_build_object(
  'clubName',btrim(coalesce(p_identity->>'clubName','')),'initials',upper(btrim(coalesce(p_identity->>'initials',''))),
  'shape',coalesce(p_identity->>'shape','shield'),'primary',lower(coalesce(p_identity->>'primary','#245b3d')),'secondary',lower(coalesce(p_identity->>'secondary','#f4ecd3')),
  'stadium',btrim(coalesce(p_identity->>'stadium','')),'pitch',coalesce(p_identity->>'pitch','striped'),'title',coalesce(p_identity->>'title','coach'),
  'entrance',coalesce(p_identity->>'entrance','none'),'hideFrame',p_frame='none');
 if char_length(c->>'clubName')>32 or char_length(c->>'initials')>4 or char_length(c->>'stadium')>40
   or c->>'shape' not in ('shield','round','diamond','pennant')
   or c->>'pitch' not in ('striped','checkered','plain','circles')
   or c->>'title' not in ('coach','unbeaten','draft_king','professor','defensive','attacking','legend','founder','passport_master')
   or c->>'entrance' not in ('none','whistle','flare','banner','fireworks')
   or c->>'primary' !~ '^#[0-9a-f]{6}$' or c->>'secondary' !~ '^#[0-9a-f]{6}$'
   or ((c->>'clubName')||(c->>'stadium')||(c->>'initials')) ~ '[[:cntrl:]]'
   then raise exception 'club-invalid-identity' using errcode='22023'; end if;
 if not member then
  foreach k in array array['title'] loop
   if c->>k is distinct from coalesce(p.club_identity->>k,case k when 'shape' then 'shield' when 'primary' then '#245b3d' when 'secondary' then '#f4ecd3' when 'pitch' then 'striped' when 'title' then 'coach' else '' end)
     and c->>k is distinct from (case k when 'shape' then 'shield' when 'primary' then '#245b3d' when 'secondary' then '#f4ecd3' when 'pitch' then 'striped' when 'title' then 'coach' else '' end)
     and not(k='title' and c->>k='passport_master') then raise exception 'club-members-only' using errcode='42501'; end if;
  end loop;
 end if;
 if not patron then
  foreach k in array array['initials','shape','primary','secondary','stadium','pitch'] loop
   if c->>k is distinct from coalesce(p.club_identity->>k,case k when 'shape' then 'shield' when 'primary' then '#245b3d' when 'secondary' then '#f4ecd3' when 'pitch' then 'striped' else '' end)
    and c->>k is distinct from (case k when 'shape' then 'shield' when 'primary' then '#245b3d' when 'secondary' then '#f4ecd3' when 'pitch' then 'striped' else '' end)
   then raise exception 'club-patrons-only' using errcode='42501'; end if;
  end loop;
 end if;
 if not patron and ((c->>'entrance'<>'none' and c->>'entrance' is distinct from p.club_identity->>'entrance')
   or (c->>'title' in ('legend','founder') and c->>'title' is distinct from p.club_identity->>'title')) then raise exception 'club-patrons-only' using errcode='42501'; end if;
 if c->>'title'='passport_master' and not (exists(select 1 from public.multiplayer_season_ranking_snapshots s where s.user_id=p.id and s.passport_complete) or exists(select 1 from public.multiplayer_season_ranking_rows() r where r.user_id=p.id and r.passport_complete)) then
  raise exception 'club-title-not-earned' using errcode='42501'; end if;
 if p_medal is not null then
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
revoke all on function public.club_update(text,text,text,jsonb,text,uuid) from public,anon;
grant execute on function public.club_update(text,text,text,jsonb,text,uuid) to authenticated;

-- Ranking pages share the same explicit no-frame selection.
create or replace function public.multiplayer_player_loadout(p_user_id uuid)
returns table (
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text
)
language sql
stable
set search_path = public
as $$
  select public.is_patron(profiles) as is_patron,
    case
      when profiles.club_identity->>'hideFrame'='true' then 'none'
      when loadouts.frame_key = 'patron' and public.is_patron(profiles) then loadouts.patron_frame_key
      when loadouts.frame_key = 'patron' and equipped_award.medal_key is not null then equipped_award.medal_key
      when loadouts.frame_key = 'patron' and public.is_member(profiles) then 'member'
      when loadouts.frame_key = 'member' then 'member'
      when loadouts.frame_key = 'medal' then equipped_award.medal_key
      else null
    end as equipped_frame_key,
    equipped_award.medal_key as equipped_medal_key
  from public.profiles profiles
  left join public.multiplayer_medal_loadouts loadouts on loadouts.user_id = profiles.id
  left join public.multiplayer_medal_awards equipped_award
    on loadouts.frame_key in ('medal', 'patron')
    and equipped_award.id = loadouts.award_id
    and equipped_award.user_id = profiles.id
  where profiles.id = p_user_id;
$$;

revoke all on function public.multiplayer_player_loadout(uuid) from public, anon, authenticated;

