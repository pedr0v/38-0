-- Weekend League: the draw belongs to the event until a room starts.
--
-- 0173 stored the draw of the edge function on every new lobby. A player alone in a lobby could
-- leave and enter again to open another lobby with another draw, and so pick the mode. Now:
--
-- 1. weekend_league_events.rotation_draw keeps the draw of the last lobby the rotation overload
--    opened. A lobby that closes or is abandoned before kickoff leaves it in place, so the next
--    lobby of the event plays the same draft, pool and format, even after the closed room is gone.
--    p_rotation only counts when the event keeps no draw.
-- 2. guard_weekend_room_start clears it when a room of the event starts, so the next lobby draws
--    again. A start that rolls back to the lobby (a failed start, or a stale start claim the presence
--    reconciliation resets) hands the room's draw back to the event.
-- 3. WEEKEND_LIVE_DRAFT=0 also covers a kept live draw: the next lobby plays the classic draft with
--    the whole pool and the same format, as a live room that cannot start its live draft does.
--
-- Only the service role reads or writes weekend_league_events (0139), so the kept draw is not
-- public before its lobby opens.
begin;

alter table public.weekend_league_events add column rotation_draw jsonb;
comment on column public.weekend_league_events.rotation_draw is
  'Draw ({draftKind,pool,format}) of the last Weekend lobby of the event. The next lobby reuses it until a room of the event starts (0175).';

-- Copy of the 0173 body. The differences: the start clears the draw of the event, and a start that
-- rolls back to the lobby hands the room's draw back to the event.
create or replace function public.guard_weekend_room_start() returns trigger
language plpgsql security definer set search_path = '' as $$
declare human_cap integer; human_count integer;
begin
 if new.competition <> 'weekend' or new.status = 'finished' then return new; end if;
 if TG_OP='UPDATE' and old.status <> 'lobby' and new.status = 'lobby' then
   -- The room did not start after all. Its draw goes back to the event, unless a newer lobby keeps
   -- one. No queue lock here: the room row is locked already, and an entrant that holds the queue
   -- lock may wait for this row (it resumes its seat here).
   if new.settings->>'weekendRotation'='1' and new.settings ?& array['draftKind','pool','format'] then
     update public.weekend_league_events event
     set rotation_draw=jsonb_build_object('draftKind',new.settings->>'draftKind','pool',new.settings->>'pool','format',new.settings->>'format')
     where event.id=new.settings->>'weekendEventId' and event.rotation_draw is null;
   end if;
   return new;
 end if;
 if TG_OP='UPDATE' and (old.status <> 'lobby' or new.status = 'lobby') then return new; end if;
 perform pg_advisory_xact_lock(hashtext('weekend-single-room'));
 if TG_OP='INSERT' then
   if exists (select 1 from public.multiplayer_rooms r where r.competition='weekend'
     and r.id<>new.id and r.status<>'finished'
     and (r.status='lobby' or coalesce(r.settings->>'weekendStartedFull','false')<>'true')) then
     raise exception 'weekend-in-progress';
   end if;
   return new;
 end if;
 -- The start writes the status before the CPU seats exist, so this count has humans only.
 human_cap:=least(coalesce(new.capacity,32), case when new.settings->>'liveDraft'='1' then 16 else 32 end);
 select count(*) into human_count from public.multiplayer_players p
 where p.room_id=new.id and not p.is_cpu and p.draft_status<>'left';
 new.settings:=coalesce(new.settings,'{}'::jsonb) || jsonb_build_object('weekendStartedFull', human_count>=human_cap);
 -- A room of the event starts: the next lobby draws again.
 update public.weekend_league_events event set rotation_draw=null
 where event.id=new.settings->>'weekendEventId' and event.rotation_draw is not null;
 return new;
end $$;
revoke all on function public.guard_weekend_room_start() from public,anon,authenticated;

-- Copy of the 0173 body. The difference: a new lobby takes the draw the event keeps, and p_rotation
-- only when the event keeps none. Either way, the event keeps the draw of the new lobby.
create or replace function public.enter_weekend_league(
 p_user_id uuid,p_display_name text,p_token_hash text,p_is_member boolean,p_is_admin boolean,p_engine_version integer,
 p_live_draft boolean,p_groups boolean,p_rotation jsonb
) returns jsonb language plpgsql security definer set search_path=public as $$
declare e public.weekend_league_events%rowtype; r public.multiplayer_rooms%rowtype;
 p public.multiplayer_players%rowtype; room_settings jsonb; draft_kind text; pool_kind text; room_format text; kept jsonb;
begin
 -- The edge function draws one of these combinations. Anything else is a bug: store nothing.
 draft_kind:=case when jsonb_typeof(p_rotation)='object' then p_rotation->>'draftKind' end;
 pool_kind:=case when jsonb_typeof(p_rotation)='object' then p_rotation->>'pool' end;
 room_format:=case when jsonb_typeof(p_rotation)='object' then p_rotation->>'format' end;
 if draft_kind is null or pool_kind is null or room_format is null
   or (draft_kind,pool_kind) not in (('classic','full'),('classic','clubs'),('classic','nations'),('live','full'))
   or room_format not in ('knockout16','league16','groups16','champions16')
   or (draft_kind='live' and not coalesce(p_live_draft,false)) then
   raise exception 'weekend-rotation-invalid';
 end if;
 select * into e from public.weekend_league_events where enabled and starts_at<=now() and ends_at>now() and settled_at is null order by starts_at desc limit 1;
 if not found then raise exception 'weekend-closed'; end if;
 perform pg_advisory_xact_lock(hashtext('weekend-single-room'));
 -- Resume an existing seat, even after kickoff. Retry cannot enroll twice or open another lobby.
 select rooms.* into r from public.multiplayer_rooms rooms join public.multiplayer_players players on players.room_id=rooms.id
 where rooms.settings->>'weekendEventId'=e.id and rooms.status<>'finished'
   and players.auth_user_id=p_user_id and not players.is_cpu and players.draft_status<>'left'
 order by rooms.created_at limit 1 for update of rooms;
 if found then
   update public.multiplayer_players set guest_token_hash=p_token_hash,last_seen_at=now()
   where room_id=r.id and auth_user_id=p_user_id and draft_status<>'left' returning * into p;
 else
   -- One global queue lock serializes all entrants, including event transitions.
   select rooms.* into r from public.multiplayer_rooms rooms
   where rooms.competition='weekend' and rooms.status='lobby'
   order by rooms.created_at limit 1 for update;
   if found then
     -- A full lobby starts at once. Until then, the entrant watches it. The human cap is the room
     -- capacity, and 16 for a live room.
     if (r.settings->>'weekendEventId' is distinct from e.id or r.engine_version <> p_engine_version
       or (select count(*) from public.multiplayer_players pp where pp.room_id=r.id and not pp.is_cpu and pp.draft_status<>'left')
         >= least(r.capacity, case when r.settings->>'liveDraft'='1' then 16 else 32 end)) then
       return jsonb_build_object('watchCode', r.code);
     end if;
   else
     -- A room that started without a full table holds the queue until it finishes.
     select rooms.* into r from public.multiplayer_rooms rooms
     where rooms.competition='weekend' and rooms.status not in ('lobby','finished')
       and coalesce(rooms.settings->>'weekendStartedFull','false')<>'true'
     order by rooms.created_at limit 1;
     if found then
       return jsonb_build_object('watchCode', r.code);
     end if;
     -- The draw belongs to the event until a room starts: a lobby that closed before kickoff hands
     -- its draw to this one, so leaving and entering again does not change the mode. The queue lock
     -- serializes this with the start, which clears the draw (guard_weekend_room_start).
     select event.rotation_draw into kept from public.weekend_league_events event where event.id=e.id for update;
     if jsonb_typeof(kept)='object'
       and (kept->>'draftKind',kept->>'pool') in (('classic','full'),('classic','clubs'),('classic','nations'),('live','full'))
       and kept->>'format' in ('knockout16','league16','groups16','champions16') then
       draft_kind:=kept->>'draftKind'; pool_kind:=kept->>'pool'; room_format:=kept->>'format';
       -- WEEKEND_LIVE_DRAFT=0: a kept live draw plays the classic draft with the whole pool, like a
       -- live room that cannot start its live draft (multiplayer-room startLiveDraft).
       if draft_kind='live' and not coalesce(p_live_draft,false) then
         draft_kind:='classic'; pool_kind:='full';
       end if;
     end if;
     update public.weekend_league_events event
     set rotation_draw=jsonb_build_object('draftKind',draft_kind,'pool',pool_kind,'format',room_format)
     where event.id=e.id;
     -- Stars and encyclopedia keep the rules of each draft: a coin flip for the classic draft,
     -- stars without encyclopedia for the live draft.
     room_settings:=jsonb_build_object('weekendEventId',e.id,'weekendSeededHumans',true,'stars',random()<0.5,'encyclopedia',random()<0.5,'roundSpeed','fast','formationId','4-3-3',
       'weekendRotation',1,'draftKind',draft_kind,'pool',pool_kind,'format',room_format);
     if draft_kind='live' then
       room_settings:=room_settings || jsonb_build_object('liveDraft',1,'stars',true,'encyclopedia',false);
     end if;
     insert into public.multiplayer_rooms(code,visibility,competition,league,mode,capacity,seed,engine_version,settings)
     values (upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)),'public','weekend','brasileirao','copadobrasil',16,
       floor(random()*2147483647)::integer,p_engine_version,room_settings) returning * into r;
   end if;
   select * into p from public.claim_multiplayer_room_seat(r.id,p_user_id,p_display_name,'4-3-3',p_token_hash,p_is_member,p_is_admin,now());
 end if;
 insert into public.weekend_league_entries(event_id,user_id) values(e.id,p_user_id) on conflict do nothing;
 return jsonb_build_object('code',r.code,'playerId',p.id);
end $$;
revoke all on function public.enter_weekend_league(uuid,text,text,boolean,boolean,integer,boolean,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.enter_weekend_league(uuid,text,text,boolean,boolean,integer,boolean,boolean,jsonb) to service_role;

commit;
