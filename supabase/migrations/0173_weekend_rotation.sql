-- Weekend League rotation (Pedro, 05/11).
--
-- Every new Weekend room draws its draft and its format on the server. multiplayer-room draws them
-- with the CSPRNG (crypto.getRandomValues, src/weekendRotation.ts), 1/4 each and independently:
--   draft:  classic draft with the whole pool, clubs only or national teams only, or the live draft
--           (always the whole pool);
--   format: 16-team knockout, league (15 rounds), 4 groups of 4, or Champions 16 (6-match league
--           phase, play-off 5th-12th). Always 16 seats and single matches, the final included.
--
-- 1. A new enter_weekend_league overload takes p_rotation, the draw of the edge function. A new
--    lobby stores it in settings (weekendRotation, draftKind, pool, format) and gets 16 seats.
--    Joining an open lobby ignores p_rotation: a room keeps the draw it opened with, and rooms
--    without a draw keep their format. 0175 keeps the draw with the event until a room starts: a
--    lobby that closes before kickoff hands its draw to the next one.
-- 2. guard_weekend_room_start and the lobby check of the new overload cap humans at the room
--    capacity too: a classic 16-seat room is full at 16 humans (before, only a live room was). 0174
--    gives the same cap to the 8-argument overload (0162), which the function calls with
--    WEEKEND_ROTATION=0.
-- 3. claim_weekend_league_notice accepts the rotation keys (<event>:rotation and
--    <event>:rotation:multiplier), so the edition notice opens again with the news.
--
-- Switching the rotation off: WEEKEND_ROTATION=0. The function then calls the 8-argument overload
-- (0162): new lobbies open without a draw, and drawn rooms keep their format. While a drawn room is
-- alive, never roll the function back instead: the old function plays every 16-seat Weekend room as
-- the two-legged groups of 0162, so a drawn room would change format mid-tournament.
begin;

-- Copy of the 0160 body. The difference is the human cap: least(capacity, 16 live / 32 private).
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
 human_cap:=least(coalesce(new.capacity,32), case when new.settings->>'liveDraft'='1' then 16 else 32 end);
 select count(*) into human_count from public.multiplayer_players p
 where p.room_id=new.id and not p.is_cpu and p.draft_status<>'left';
 new.settings:=coalesce(new.settings,'{}'::jsonb) || jsonb_build_object('weekendStartedFull', human_count>=human_cap);
 return new;
end $$;
revoke all on function public.guard_weekend_room_start() from public,anon,authenticated;

-- Copy of the 0162 body. The differences: the human cap of the lobby check, and a new lobby that
-- stores the draw of p_rotation with 16 seats.
create function public.enter_weekend_league(
 p_user_id uuid,p_display_name text,p_token_hash text,p_is_member boolean,p_is_admin boolean,p_engine_version integer,
 p_live_draft boolean,p_groups boolean,p_rotation jsonb
) returns jsonb language plpgsql security definer set search_path=public as $$
declare e public.weekend_league_events%rowtype; r public.multiplayer_rooms%rowtype;
 p public.multiplayer_players%rowtype; room_settings jsonb; draft_kind text; pool_kind text; room_format text;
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

-- Copy of the 0143 body. The rotation notice is new news in the same edition: it has its own keys,
-- before and after the Saturday multiplier.
create or replace function public.claim_weekend_league_notice(p_campaign text) returns boolean
language plpgsql security definer set search_path=public as $$
declare inserted integer;
begin
 if auth.uid() is null or not exists(
   select 1 from public.weekend_league_events event
   where event.enabled
     and event.starts_at<=clock_timestamp() and event.ends_at>clock_timestamp()
     and (
       p_campaign in (event.id, event.id||':rotation')
       or (p_campaign in (event.id||':multiplier', event.id||':rotation:multiplier')
         and event.multiplier_starts_at is not null
         and event.multiplier_starts_at<=clock_timestamp())
     )
 ) then return false; end if;
 insert into public.membership_promo_notices(user_id,campaign)
 values(auth.uid(),p_campaign) on conflict do nothing;
 get diagnostics inserted=row_count;
 return inserted=1;
end $$;
revoke all on function public.claim_weekend_league_notice(text) from public,anon;
grant execute on function public.claim_weekend_league_notice(text) to authenticated;

commit;
