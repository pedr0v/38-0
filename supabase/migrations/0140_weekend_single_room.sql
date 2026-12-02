-- Keep existing rooms and seats intact; new rooms wait until all prior rooms finish.
create or replace function public.enter_weekend_league(
 p_user_id uuid,p_display_name text,p_token_hash text,p_is_member boolean,p_is_admin boolean,p_engine_version integer
) returns jsonb language plpgsql security definer set search_path=public as $$
declare e public.weekend_league_events%rowtype; r public.multiplayer_rooms%rowtype;
 p public.multiplayer_players%rowtype;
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
   -- Existing seats above may resume; everyone else watches the running room.
   select rooms.* into r from public.multiplayer_rooms rooms
   where rooms.competition='weekend' and rooms.status <> 'finished'
   order by (rooms.status <> 'lobby') desc, rooms.created_at limit 1 for update;
   if found and (r.status <> 'lobby' or r.settings->>'weekendEventId' is distinct from e.id or r.engine_version <> p_engine_version
     or (select count(*) from public.multiplayer_players pp where pp.room_id=r.id and not pp.is_cpu and pp.draft_status<>'left') >= 32) then
     return jsonb_build_object('watchCode', r.code);
   end if;
   if not found then
     insert into public.multiplayer_rooms(code,visibility,competition,league,mode,capacity,seed,engine_version,settings)
     values (upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)),'public','weekend','brasileirao','copadobrasil',32,
       floor(random()*2147483647)::integer,p_engine_version,
       jsonb_build_object('weekendEventId',e.id,'weekendSeededHumans',true,'stars',random()<0.5,'encyclopedia',random()<0.5,'roundSpeed','fast','formationId','4-3-3')) returning * into r;
   end if;
   select * into p from public.claim_multiplayer_room_seat(r.id,p_user_id,p_display_name,'4-3-3',p_token_hash,p_is_member,p_is_admin,now());
 end if;
 insert into public.weekend_league_entries(event_id,user_id) values(e.id,p_user_id) on conflict do nothing;
 return jsonb_build_object('code',r.code,'playerId',p.id);
end $$;
revoke all on function public.enter_weekend_league(uuid,text,text,boolean,boolean,integer) from public,anon,authenticated;
grant execute on function public.enter_weekend_league(uuid,text,text,boolean,boolean,integer) to service_role;

-- Serialize kickoff too: a lobby that predates this rollout must wait for the running room.
create function public.guard_weekend_room_start() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 if new.competition <> 'weekend' or new.status = 'finished' then return new; end if;
 if TG_OP='UPDATE' and old.status <> 'lobby' then return new; end if;
 perform pg_advisory_xact_lock(hashtext('weekend-single-room'));
 if exists (select 1 from public.multiplayer_rooms r where r.competition='weekend'
   and r.id<>new.id and r.status<>'finished'
   and (TG_OP='INSERT' or (new.status<>'lobby' and r.status<>'lobby'))) then
   raise exception 'weekend-in-progress';
 end if;
 return new;
end $$;
revoke all on function public.guard_weekend_room_start() from public,anon,authenticated;
create trigger weekend_single_room before insert or update of status on public.multiplayer_rooms
 for each row execute function public.guard_weekend_room_start();

-- Opt rooms into the new draw only before their first match; preserve replay of ongoing games.
update public.multiplayer_rooms set settings=settings || '{"weekendSeededHumans":true}'::jsonb
where competition='weekend' and current_round=0 and status in ('lobby','drafting','ready');
