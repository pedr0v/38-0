-- Weekend League: the kill switch respects the seats of a drawn room.
--
-- multiplayer-room calls the 8-argument enter_weekend_league (0162) when WEEKEND_ROTATION=0. Its
-- lobby check capped humans at 16 for a live room and 32 for any other room, but a classic room
-- drawn by 0173 has 16 seats. With the switch off, the 17th entrant of a full classic lobby that
-- did not start (a failed start) tried to take a seat and failed with room-full. Now the cap is the
-- room capacity too, as in the 0173 overload, so that entrant watches the room.
begin;

-- Copy of the 0162 body. The difference is the human cap of the lobby check: least(capacity,
-- 16 live / 32 private), as in the 0173 overload and guard_weekend_room_start.
create or replace function public.enter_weekend_league(
 p_user_id uuid,p_display_name text,p_token_hash text,p_is_member boolean,p_is_admin boolean,p_engine_version integer,
 p_live_draft boolean,p_groups boolean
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
   select rooms.* into r from public.multiplayer_rooms rooms
   where rooms.competition='weekend' and rooms.status='lobby'
   order by rooms.created_at limit 1 for update;
   if found then
     -- A full lobby starts at once. Until then, the entrant watches it. The human cap is the room
     -- capacity, and 16 for a live room: a drawn classic room (0173) is full at 16.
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
     room_settings:=jsonb_build_object('weekendEventId',e.id,'weekendSeededHumans',true,'stars',random()<0.5,'encyclopedia',random()<0.5,'roundSpeed','fast','formationId','4-3-3');
     if coalesce(p_live_draft,false) then
       room_settings:=room_settings || jsonb_build_object('liveDraft',1,'stars',true,'encyclopedia',false);
     end if;
     -- A live group room has 16 seats: 4 groups of 4. CPUs only take seats that stay empty.
     insert into public.multiplayer_rooms(code,visibility,competition,league,mode,capacity,seed,engine_version,settings)
     values (upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)),'public','weekend','brasileirao','copadobrasil',
       case when coalesce(p_live_draft,false) and coalesce(p_groups,false) then 16 else 32 end,
       floor(random()*2147483647)::integer,p_engine_version,room_settings) returning * into r;
   end if;
   select * into p from public.claim_multiplayer_room_seat(r.id,p_user_id,p_display_name,'4-3-3',p_token_hash,p_is_member,p_is_admin,now());
 end if;
 insert into public.weekend_league_entries(event_id,user_id) values(e.id,p_user_id) on conflict do nothing;
 return jsonb_build_object('code',r.code,'playerId',p.id);
end $$;
revoke all on function public.enter_weekend_league(uuid,text,text,boolean,boolean,integer,boolean,boolean) from public,anon,authenticated;
grant execute on function public.enter_weekend_league(uuid,text,text,boolean,boolean,integer,boolean,boolean) to service_role;

commit;
