-- Weekend League: 16-seat group rooms.
--
-- 1. multiplayer_rooms_check accepts a Weekend room with 16 seats. Such a room plays 4 groups of 4
--    (home and away), then two-legged quarterfinals, semifinals and final (src/multiplayerLive.ts).
-- 2. A new enter_weekend_league overload with p_groups opens 16-seat live rooms. The 7-argument
--    overload (0160) does not change and still opens 32-seat rooms, so a rollback stays safe.
begin;

alter table public.multiplayer_rooms drop constraint if exists multiplayer_rooms_check_v3;
alter table public.multiplayer_rooms
  add constraint multiplayer_rooms_check_v3 check (
    (competition = 'weekend' and capacity in (16, 32) and league = 'brasileirao' and mode = 'copadobrasil') or
    (competition = 'worldcup' and capacity = 48 and league = 'selecoes' and mode = 'worldcup') or
    (competition = 'worldcup2026' and capacity = 48 and league = 'wc2026' and mode = 'worldcup') or
    (competition = 'brasileirao' and capacity = 20 and league = 'brasileirao' and mode = 'roundRobin') or
    (competition = 'brasileirao_knockout' and capacity = 26 and league = 'brasileirao' and mode = 'knockout2002') or
    (competition = 'copadobrasil' and capacity = 64 and league = 'brasileirao' and mode = 'copadobrasil') or
    (competition = 'brasileirao2026' and capacity = 20 and league = 'brasileirao2026' and mode = 'roundRobin') or
    (competition = 'english' and capacity = 20 and league = 'english' and mode = 'roundRobin') or
    (competition = 'champions' and capacity = 36 and league = 'champions' and mode = 'champions') or
    (competition = 'libertadores' and capacity = 32 and league = 'libertadores' and mode = 'libertadores') or
    (competition = 'euro' and capacity = 24 and league = 'euro' and mode = 'euro') or
    (competition = 'copaamerica' and capacity = 16 and league = 'copaamerica' and mode = 'copaamerica') or
    (competition = 'clubworldcup' and capacity = 32 and league = 'clubworldcup' and mode = 'clubworldcup')
  ) not valid;
alter table public.multiplayer_rooms validate constraint multiplayer_rooms_check_v3;
alter table public.multiplayer_rooms drop constraint multiplayer_rooms_check;
alter table public.multiplayer_rooms rename constraint multiplayer_rooms_check_v3 to multiplayer_rooms_check;

-- Copy of the 0160 body. The difference is the 16-seat group room when p_groups is true.
create function public.enter_weekend_league(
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
