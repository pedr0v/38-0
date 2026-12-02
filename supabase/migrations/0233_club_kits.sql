-- Club kits: the Patrono picks a shirt pattern and its two colors in the profile customizer.
--
-- Three flat keys in profiles.club_identity, like the other club keys: kit (one of
-- public.club_kits(), in the order of CLUB_KITS in supabase/functions/_shared/clubIdentity.ts;
-- tests/club-kit.test.tsx compares the two), kitPrimary and kitSecondary (#rrggbb, lowercase). Their
-- defaults are the crest's: plain, #245b3d, #f4ecd3. They add about 70 bytes to the object, far below
-- the 2500-byte check of 0145.
--
-- club_update is re-created from its latest definition (0217, which keeps the room entrances): the
-- three keys are validated like the others (club-invalid-identity) and join the Patrono loop
-- (club-patrons-only), so an account that is not an active Patrono can only re-send the stored kit
-- or the default one (the refusal leaves a log line naming the key). club_identity_visible is re-created from 0149 and shows the default kit of a
-- member who is not a Patrono (a lapsed Patrono's kit stays stored and hidden, like the crest
-- colors); a free account's visible identity has no kit keys, which the client reads as the default.
-- Cosmetic only: a kit never reaches the simulation, the replay fingerprint, points or rankings.

create or replace function public.club_kits() returns text[]
language sql immutable set search_path = '' as $$
  select array['plain','stripes','hoops','sash','halves','sleeves']::text[]
$$;
revoke all on function public.club_kits() from public, anon, authenticated;

create or replace function public.club_identity_visible(p public.profiles) returns jsonb
language sql stable set search_path = public as $$
 select case when public.is_member(p) or public.is_patron(p) then
   p.club_identity || case when public.is_patron(p) then '{}'::jsonb else
     jsonb_build_object('initials','','shape','shield','primary','#245b3d','secondary','#f4ecd3','stadium','','pitch','plain','entrance','none','kit','plain','kitPrimary','#245b3d','kitSecondary','#f4ecd3','title',case when p.club_identity->>'title' in ('legend','founder') then 'coach' else coalesce(p.club_identity->>'title','coach') end) end
 else jsonb_build_object('pitch','plain','clubName',coalesce(p.club_identity->>'clubName',''),'hideFrame',coalesce((p.club_identity->>'hideFrame')::boolean,false),'featuredMedalKey',p.club_identity->>'featuredMedalKey','title',case when p.club_identity->>'title'='passport_master' then 'passport_master' else 'coach' end) end;
$$;
revoke all on function public.club_identity_visible(public.profiles) from public, anon, authenticated;

create or replace function public.club_update(p_slug text,p_bio text,p_theme text,p_identity jsonb,p_frame text,p_medal uuid default null) returns jsonb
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
