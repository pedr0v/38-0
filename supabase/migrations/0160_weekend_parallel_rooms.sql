-- Weekend League: parallel rooms.
--
-- 1. guard_weekend_room_start keeps one lobby at a time. At the lobby -> started change it records
--    settings.weekendStartedFull: true when the room starts with its full human cap (16 for a live
--    room, 32 for a private draft room).
-- 2. A room that started full lets the queue open the next lobby at once. A room that started
--    without a full table (lobby timer) holds the queue until it finishes. New entrants watch it.
-- 3. The 7-argument enter_weekend_league joins the open lobby, or opens a lobby when no room holds
--    the queue.
--
-- The 6-argument enter_weekend_league (0140) does not change. It never opens a lobby while a room
-- plays, so a rollback of the edge function stays safe.
begin;

create or replace function public.guard_weekend_room_start() returns trigger
language plpgsql security definer set search_path = '' as $$
declare human_cap integer; human_count integer;
begin
 if new.competition <> 'weekend' or new.status = 'finished' then return new; end if;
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
 human_cap:=case when new.settings->>'liveDraft'='1' then 16 else 32 end;
 select count(*) into human_count from public.multiplayer_players p
 where p.room_id=new.id and not p.is_cpu and p.draft_status<>'left';
 new.settings:=coalesce(new.settings,'{}'::jsonb) || jsonb_build_object('weekendStartedFull', human_count>=human_cap);
 return new;
end $$;
revoke all on function public.guard_weekend_room_start() from public,anon,authenticated;

-- Copy of the 0159 body. The difference is the room choice for a new entrant.
create or replace function public.enter_weekend_league(
 p_user_id uuid,p_display_name text,p_token_hash text,p_is_member boolean,p_is_admin boolean,p_engine_version integer,
 p_live_draft boolean
) returns jsonb language plpgsql security definer set search_path=public as $$
declare e public.weekend_league_events%rowtype; r public.multiplayer_rooms%rowtype;
 p public.multiplayer_players%rowtype; room_settings jsonb;
begin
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
   -- The room settings set the human cap: 16 for a live room, 32 for a private draft room.
   select rooms.* into r from public.multiplayer_rooms rooms
   where rooms.competition='weekend' and rooms.status='lobby'
   order by rooms.created_at limit 1 for update;
   if found then
     -- A full lobby starts at once. Until then, the entrant watches it.
     if (r.settings->>'weekendEventId' is distinct from e.id or r.engine_version <> p_engine_version
       or (select count(*) from public.multiplayer_players pp where pp.room_id=r.id and not pp.is_cpu and pp.draft_status<>'left')
         >= case when r.settings->>'liveDraft'='1' then 16 else 32 end) then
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
     room_settings:=jsonb_build_object('weekendEventId',e.id,'weekendSeededHumans',true,'stars',random()<0.5,'encyclopedia',random()<0.5,'roundSpeed','fast','formationId','4-3-3');
     if coalesce(p_live_draft,false) then
       room_settings:=room_settings || jsonb_build_object('liveDraft',1,'stars',true,'encyclopedia',false);
     end if;
     insert into public.multiplayer_rooms(code,visibility,competition,league,mode,capacity,seed,engine_version,settings)
     values (upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)),'public','weekend','brasileirao','copadobrasil',32,
       floor(random()*2147483647)::integer,p_engine_version,room_settings) returning * into r;
   end if;
   select * into p from public.claim_multiplayer_room_seat(r.id,p_user_id,p_display_name,'4-3-3',p_token_hash,p_is_member,p_is_admin,now());
 end if;
 insert into public.weekend_league_entries(event_id,user_id) values(e.id,p_user_id) on conflict do nothing;
 return jsonb_build_object('code',r.code,'playerId',p.id);
end $$;
revoke all on function public.enter_weekend_league(uuid,text,text,boolean,boolean,integer,boolean) from public,anon,authenticated;
grant execute on function public.enter_weekend_league(uuid,text,text,boolean,boolean,integer,boolean) to service_role;

commit;
