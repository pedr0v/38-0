-- Live draft ("Draft ao vivo") for the Weekend League.
--
-- 1. multiplayer_live_drafts keeps one shared draft per room. Only the multiplayer-room edge
--    function reads and writes it (service_role). The edge function writes state with an
--    optimistic version check: update ... where room_id = $id and version = $v.
-- 2. enter_weekend_league gets a new overload with p_live_draft. When p_live_draft is true, new
--    rooms get liveDraft = 1, stars = true and encyclopedia = false. A live room admits at most
--    16 humans. CPUs fill the other seats of the 32 bracket. Human 17 and later watch the room.
--
-- The 6-argument enter_weekend_league (0140) does not change. A rollback of the edge function
-- can call it again.
begin;

create table public.multiplayer_live_drafts (
  room_id uuid primary key references public.multiplayer_rooms(id) on delete cascade,
  version integer not null default 0,
  core jsonb not null,   -- LiveDraftCore: seed, start time and humans. It does not change.
  heavy jsonb not null,  -- LiveDraftHeavy: deck and fillers. It does not change.
  state jsonb not null,  -- LiveDraftState: rounds, choices and picks.
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.multiplayer_live_drafts enable row level security;
revoke all on public.multiplayer_live_drafts from public, anon, authenticated;
grant all on public.multiplayer_live_drafts to service_role;

-- Copy of the 0140 body. The differences are the live room settings and the human cap.
create function public.enter_weekend_league(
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
   -- Existing seats above may resume; everyone else watches the running room.
   -- The room settings set the human cap: 16 for a live room, 32 for a private draft room.
   select rooms.* into r from public.multiplayer_rooms rooms
   where rooms.competition='weekend' and rooms.status <> 'finished'
   order by (rooms.status <> 'lobby') desc, rooms.created_at limit 1 for update;
   if found and (r.status <> 'lobby' or r.settings->>'weekendEventId' is distinct from e.id or r.engine_version <> p_engine_version
     or (select count(*) from public.multiplayer_players pp where pp.room_id=r.id and not pp.is_cpu and pp.draft_status<>'left')
       >= case when r.settings->>'liveDraft'='1' then 16 else 32 end) then
     return jsonb_build_object('watchCode', r.code);
   end if;
   if not found then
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

-- The server stores the XIs of a finished live draft in one call. PostgREST retries errcode 40001
-- in a loop, so this function never raises it: a closed window or a confirmed seat gives a status.
-- It uses the same room locks as commit_multiplayer_draft_confirmation (0043). It does not change
-- last_seen_at, because the server commits for humans that can be away.
create or replace function public.commit_multiplayer_live_draft_xis(
  p_room_id uuid,
  p_started_at timestamptz,
  p_entries jsonb,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_entry jsonb;
  v_average integer;
  v_player_id uuid;
  v_committed integer := 0;
  v_active_count integer;
  v_confirmed_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if jsonb_typeof(p_entries) is distinct from 'array' then
    raise exception 'invalid-live-draft-commit' using errcode = '22000';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found then
    return jsonb_build_object('committed', 0, 'status', null);
  end if;
  if v_room.status not in ('drafting', 'ready') or v_room.started_at is distinct from p_started_at
     or v_room.settings ? 'draftInitialization' or v_room.settings ? 'simulationClaim' then
    return jsonb_build_object('committed', 0, 'status', v_room.status);
  end if;

  for v_entry in select value from jsonb_array_elements(p_entries) loop
    v_average := case when jsonb_typeof(v_entry->'average') = 'number' then (v_entry->>'average')::numeric::integer end;
    if jsonb_typeof(v_entry->'xi') is distinct from 'array' or jsonb_array_length(v_entry->'xi') <> 11
       or v_average is null or v_average < 1 or v_average > 100 or v_entry->>'playerId' is null then
      continue;
    end if;
    update public.multiplayer_players set
      draft_status = 'confirmed', picks_count = 11, average = v_average, xi = v_entry->'xi', confirmed_at = p_now
    where id::text = v_entry->>'playerId' and room_id = p_room_id
      and is_cpu = false and draft_status <> 'left' and draft_status <> 'confirmed'
    returning id into v_player_id;
    if v_player_id is not null then
      v_committed := v_committed + 1;
      v_player_id := null;
    end if;
  end loop;

  if v_room.status = 'drafting' then
    select count(*), count(*) filter (where draft_status = 'confirmed')
    into v_active_count, v_confirmed_count
    from public.multiplayer_players
    where room_id = p_room_id and is_cpu = false and draft_status <> 'left';
    if v_active_count > 0 and v_confirmed_count >= v_active_count then
      update public.multiplayer_rooms set status = 'ready', updated_at = p_now
      where id = p_room_id
      returning * into v_room;
    end if;
  end if;
  return jsonb_build_object('committed', v_committed, 'status', v_room.status);
end;
$$;
revoke all on function public.commit_multiplayer_live_draft_xis(uuid, timestamptz, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.commit_multiplayer_live_draft_xis(uuid, timestamptz, jsonb, timestamptz) to service_role;

commit;
