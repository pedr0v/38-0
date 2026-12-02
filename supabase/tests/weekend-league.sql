\set ON_ERROR_STOP on
begin;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create function pg_temp.check_weekend(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Weekend check failed: %',label; end if; end $$;
-- The ranking and the settlement. db:verify runs this file twice (scripts/verify-migrations.mjs): on
-- the bodies of the read switch (0244), where the ranking and the settlement answer from the
-- standings, and again after its rollback, on the bodies of main before it, which score the results
-- on each call. A result written by hand here has no standings, so on the first run
-- tests/deno/standingsSqlTestsDb.ts runs the settlement writer at every "-- @standings" line (for
-- psql, on the second run, the line is a comment). Put one between the statement that writes results
-- and the statement that reads the ranking or settles: never inside a DO block.

-- The signup trigger derives a slug from a 24-bit hash prefix of the user ID.
-- These fixed case/slot pairs have distinct generated slugs; keep the real signup triggers enabled.
create function pg_temp.weekend_user_id(fixture_case integer, slot integer) returns uuid
language sql immutable strict as $$
 select ('fdfd3820-0000-4000-8000-' || lpad(to_hex(fixture_case),6,'0') || lpad(to_hex(slot),6,'0'))::uuid
$$;
-- Every future edition opens Friday 08:00 and closes Sunday 21:00, with the Patron snapshot at the
-- opening. A regular edition has 1.5x from Saturday 00:00 and R$50. The FdS edição Black (0180) has
-- 2x from the opening and R$100.
select pg_temp.check_weekend(not exists(
 select 1 from public.weekend_league_events event
 where event.id ~ '^weekend-[0-9]{8}$'
   and event.starts_at > now()
   and (
     extract(isodow from event.starts_at at time zone 'America/Sao_Paulo') <> 5
     or (event.starts_at at time zone 'America/Sao_Paulo')::time <> time '08:00'
     or (event.ends_at at time zone 'America/Sao_Paulo')::date
       <> (event.starts_at at time zone 'America/Sao_Paulo')::date + 2
     or (event.ends_at at time zone 'America/Sao_Paulo')::time <> time '21:00'
     or event.patron_cutoff_at <> event.starts_at
     or case when event.edition_theme is null then
         event.points_multiplier <> 1.5 or event.champion_pix_brl <> 50
         or extract(isodow from event.multiplier_starts_at at time zone 'America/Sao_Paulo') is distinct from 6::numeric
         or (event.multiplier_starts_at at time zone 'America/Sao_Paulo')::time is distinct from time '00:00'
       else event.id <> 'weekend-20261127' or event.edition_theme <> 'black' or event.points_multiplier <> 2
         or event.multiplier_starts_at is distinct from event.starts_at or event.champion_pix_brl <> 100 end
   )
),'future edition opens Friday: a regular one with an independent Saturday multiplier, the Black one with 2x from the opening');
-- The edition code of the frame award (0190) reads the id. For every edition as maintain_weekend_league
-- creates it, it is the number the client shows from starts_at (weekendEditionNumber): whole weeks
-- since Friday 2026-10-02 00:00, Brasília, plus one.
select pg_temp.check_weekend(not exists(
 select 1 from public.weekend_league_events event
 where event.id ~ '^weekend-[0-9]{8}$' and event.starts_at > now()
   and public.weekend_edition_code(event.id) is distinct from
     lpad((floor(extract(epoch from event.starts_at - timestamptz '2026-10-02 00:00:00-03') / 604800) + 1)::text, 3, '0')
),'the edition code of a future edition is the edition number of its opening');
select pg_temp.check_weekend(now()>=timestamptz '2026-11-29 21:00:00-03' or exists(
 select 1 from public.weekend_league_events event
 where event.id='weekend-20261127' and event.enabled and event.settled_at is null
   and event.starts_at=timestamptz '2026-11-27 08:00:00-03' and event.ends_at=timestamptz '2026-11-29 21:00:00-03'
   and event.patron_cutoff_at=event.starts_at and event.multiplier_starts_at=event.starts_at
   and event.points_multiplier=2 and event.champion_pix_brl=100 and event.edition_theme='black'
),'0180 configures the FdS edição Black until it ends: 2x from the opening, R$100, black theme');
-- A Friday room and a Saturday room of every future edition: a regular edition stamps 1x, then
-- 1.5x; the Black edition stamps 2x in both.
do $$ declare event public.weekend_league_events%rowtype; friday_room uuid; saturday_room uuid; saturday timestamptz; editions integer:=0; begin
 for event in select * from public.weekend_league_events where id ~ '^weekend-[0-9]{8}$' and starts_at>now() order by starts_at loop
  editions:=editions+1;
  saturday:=(date_trunc('day',event.starts_at at time zone 'America/Sao_Paulo')+interval '1 day') at time zone 'America/Sao_Paulo';
  insert into public.multiplayer_rooms(code,visibility,competition,league,mode,capacity,status,seed,engine_version,settings,started_at)
  values('TESTFRI','public','weekend','brasileirao','copadobrasil',32,'drafting',1,7,jsonb_build_object('weekendEventId',event.id),event.starts_at+interval '1 hour')
  returning id into friday_room;
  perform pg_temp.check_weekend((select weekend_points_multiplier=case when event.edition_theme is null then 1 else 2 end from public.multiplayer_rooms where id=friday_room),
    'Friday tournament: 1x in a regular edition, 2x in the Black edition: '||event.id);
  update public.multiplayer_rooms set status='finished' where id=friday_room;
  insert into public.multiplayer_rooms(code,visibility,competition,league,mode,capacity,status,seed,engine_version,settings,started_at)
  values('TESTSAT','public','weekend','brasileirao','copadobrasil',32,'drafting',2,7,jsonb_build_object('weekendEventId',event.id),saturday)
  returning id into saturday_room;
  perform pg_temp.check_weekend((select weekend_points_multiplier=case when event.edition_theme is null then 1.5 else 2 end from public.multiplayer_rooms where id=saturday_room),
    'Saturday tournament: 1.5x in a regular edition, 2x in the Black edition: '||event.id);
  delete from public.multiplayer_rooms where id in (friday_room,saturday_room);
 end loop;
 perform pg_temp.check_weekend(editions>0,'maintain_weekend_league prepares the next edition');
end $$;
-- Activation opens the pilot at release time and cannot move it on retry.
select pg_temp.check_weekend(not (select enabled from public.weekend_league_events where id='weekend-001'),'pilot remains closed before release');
update public.weekend_league_events set starts_at=now()-interval '1 day',ends_at=greatest(now()+interval '2 days',patron_cutoff_at+interval '1 day') where id='weekend-001';
do $$ declare opened timestamptz; cutoff timestamptz; multiplier_cutoff timestamptz; begin
 select patron_cutoff_at into cutoff from public.weekend_league_events where id='weekend-001';
 opened:=public.activate_weekend_pilot();
 perform pg_temp.check_weekend(opened>=now(),'release records actual activation time');
 perform pg_temp.check_weekend(public.activate_weekend_pilot()=opened,'activation retry is idempotent');
 perform pg_temp.check_weekend((select patron_cutoff_at=cutoff from public.weekend_league_events where id='weekend-001'),'activation preserves Patron cutoff');
 perform pg_temp.check_weekend(not has_function_privilege('authenticated','public.activate_weekend_pilot()','EXECUTE'),'players cannot activate the pilot');
 multiplier_cutoff:=public.activate_weekend_points_multiplier('weekend-001');
 perform pg_temp.check_weekend(multiplier_cutoff>=opened,'multiplier starts only after publication activation');
 perform pg_temp.check_weekend(public.activate_weekend_points_multiplier('weekend-001')=multiplier_cutoff,'multiplier activation retry preserves cutoff');
 perform pg_temp.check_weekend(not has_function_privilege('authenticated','public.activate_weekend_points_multiplier(text)','EXECUTE'),'players cannot activate multiplier');
end $$;
-- Keep these tests independent of the real calendar and pilot fixtures.
update public.weekend_league_events set starts_at=now()+interval '1 year',ends_at=now()+interval '2 years',patron_cutoff_at=now()+interval '1 year';
insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,settled_at) values('test-queue',now()-interval '1 hour',now()+interval '1 hour',now()+interval '30 minutes',null);
create temporary table weekend_fixture (first_room uuid, original jsonb, free_expiry timestamptz) on commit drop;
do $$
declare users uuid[]:='{}'; u uuid; result jsonb; original jsonb; other jsonb; first_room uuid; multiplier_cutoff timestamptz; i integer;
begin
 for i in 1..33 loop
  u:=pg_temp.weekend_user_id(1,i);users:=array_append(users,u);
  insert into auth.users(id,email) values(u,'weekend-'||u||'@example.invalid');
  insert into public.profiles(id,paid) values(u,false) on conflict(id) do update set paid=false;
  result:=public.enter_weekend_league(u,'Player '||i,'hash-'||i,false,false,7);
  if i=1 then original:=result; end if;
  if i=33 then other:=result; end if;
 end loop;
 perform pg_temp.check_weekend(original->>'code'=other->>'watchCode','33rd entrant watches the full room');
 select id into first_room from public.multiplayer_rooms where code=original->>'code';
 perform pg_temp.check_weekend((select count(*)=32 from public.multiplayer_players where room_id=first_room),'first lobby has 32 humans');
 perform pg_temp.check_weekend((public.list_public_multiplayer_rooms(now())->'rooms') @> jsonb_build_array(jsonb_build_object('room',jsonb_build_object('code',original->>'code'))),'public list includes v7 Weekend room');
 perform pg_temp.check_weekend((public.list_public_multiplayer_rooms(now(),true)->'rooms') @> jsonb_build_array(jsonb_build_object('room',jsonb_build_object('code',original->>'code'))),'admin list includes v7 Weekend room');
 result:=public.enter_weekend_league(users[1],'Retry','retry-token',false,false,7);
 perform pg_temp.check_weekend(result=original,'queue retry resumes same seat');
 perform pg_temp.check_weekend((select count(*)=32 from public.weekend_league_entries where event_id='test-queue'),'one registration per user');
 perform pg_temp.check_weekend((select capacity=32 and competition='weekend' and settings ? 'stars' and settings ? 'encyclopedia' from public.multiplayer_rooms where id=first_room),'server owns format and modifiers');
 -- A tournament already started before multiplier activation remains 1x forever.
 update public.multiplayer_rooms set status='drafting',started_at=now()-interval '30 minutes' where id=first_room;
 perform pg_temp.check_weekend((select weekend_points_multiplier=1 from public.multiplayer_rooms where id=first_room),'pre-publication tournament is stamped 1x');
 multiplier_cutoff:=public.activate_weekend_points_multiplier('test-queue');
 perform pg_temp.check_weekend(public.activate_weekend_points_multiplier('test-queue')=multiplier_cutoff,'event multiplier activation is idempotent');
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',users[1])::text,true);
 perform pg_temp.check_weekend(public.claim_weekend_league_notice('test-queue'),'player can claim the original League announcement');
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-queue:multiplier'),'the multiplier key of an old bundle is the same announcement (0177)');
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-queue'),'the announcement stays closed once the multiplier starts');
 perform set_config('request.jwt.claims','{"role":"service_role"}',true);
 update public.multiplayer_rooms set started_at=started_at where id=first_room;
 perform pg_temp.check_weekend((select weekend_points_multiplier=1 from public.multiplayer_rooms where id=first_room),'later retries cannot boost an in-flight tournament');
 result:=public.enter_weekend_league(users[33],'Watcher','watch-token',false,false,7);
 perform pg_temp.check_weekend(result->>'watchCode'=original->>'code','running room blocks new queue');
 result:=public.enter_weekend_league(users[1],'Resume','resume-token',false,false,7);
 perform pg_temp.check_weekend(result=original,'existing player can resume running room');
 perform pg_temp.check_weekend((select count(*)=1 from public.multiplayer_rooms where competition='weekend' and status<>'finished'),'only one unfinished room');
 -- Snapshot true before cutoff, and false forever for the late upgrade.
 update public.profiles set paid=true,paid_until=now()+interval '1 year',patron_until=now()+interval '1 year' where id=users[1];
 update public.weekend_league_events set patron_cutoff_at=now()-interval '1 minute' where id='test-queue';
 update public.profiles set paid=true,paid_until=now()+interval '1 year',patron_until=now()+interval '1 year' where id=users[2];
 perform pg_temp.check_weekend((select eligible from public.weekend_league_patron_snapshot where event_id='test-queue' and user_id=users[1]),'pre-cutoff Patron qualifies');
 perform pg_temp.check_weekend(not (select eligible from public.weekend_league_patron_snapshot where event_id='test-queue' and user_id=users[2]),'late upgrade does not qualify');
 update public.multiplayer_rooms set status='finished' where id=first_room;
 insert into weekend_fixture (first_room,original) values(first_room,original);
end $$;

create function pg_temp.weekend_queue_results() returns void language sql as $$
 insert into public.multiplayer_results(room_id,room_code,competition,user_id,display_name,final_rank,engine_version,server_verified,human_count,season_started_at,weekend_event_id)
 select first_room,original->>'code','weekend',pg_temp.weekend_user_id(1,i),'Player '||i,i,7,true,32,now()-interval '30 minutes','test-queue'
 from weekend_fixture cross join generate_series(1,32) i;
$$;
-- 0158: a result moved to another season keeps its edition by its original start.
-- Move it before the writer sees it, then roll back the results and their standings together.
savepoint weekend_moved_result;
select pg_temp.weekend_queue_results();
do $$
declare users uuid[]:=array(select pg_temp.weekend_user_id(1,i) from generate_series(1,33) i order by i);
begin
 insert into public.multiplayer_result_season_moves(result_id,original_season_started_at,moved_season_started_at)
 select id,season_started_at,now()+interval '30 days' from public.multiplayer_results where weekend_event_id='test-queue' and user_id=users[1];
 update public.multiplayer_results set season_started_at=now()+interval '30 days' where weekend_event_id='test-queue' and user_id=users[1];
end $$;
-- @standings
do $$
declare users uuid[]:=array(select pg_temp.weekend_user_id(1,i) from generate_series(1,33) i order by i);
begin
 perform pg_temp.check_weekend((select user_id=users[1] from public.weekend_league_ranking('test-queue') where rank=1),'a moved result keeps its edition by the original start');
end $$;
rollback to savepoint weekend_moved_result;
release savepoint weekend_moved_result;

select pg_temp.weekend_queue_results();
-- @standings
do $$
declare users uuid[]:=array(select pg_temp.weekend_user_id(1,i) from generate_series(1,33) i order by i);
begin
 perform pg_temp.check_weekend((select user_id=users[1] from public.weekend_league_ranking('test-queue') where rank=1),'one overall leader');
 perform pg_temp.check_weekend((select total_points=floor(public.multiplayer_v4_result_score(1,32,1,null,null,null,null,null,null,null,false,false,false)) from public.weekend_league_ranking('test-queue') where rank=1),'exact normal Passport score');
 perform pg_temp.check_weekend((select bool_and(weekend_points_multiplier=1) from public.multiplayer_results where weekend_event_id='test-queue'),'pre-publication results persist 1x');
 perform pg_temp.check_weekend((select is_member and is_patron from public.weekend_league_ranking('test-queue') where user_id=users[1]),'ranking carries current Patron identity');
 perform pg_temp.check_weekend((select not is_member and not is_patron from public.weekend_league_ranking('test-queue') where user_id=users[3]),'ranking preserves free identity');
 perform pg_temp.check_weekend(not public.settle_weekend_league('test-queue'),'cannot grant while event open');
 update public.weekend_league_events set ends_at=now()-interval '1 second' where id='test-queue';
 perform pg_temp.check_weekend(public.settle_weekend_league('test-queue'),'closed event settles');
 perform pg_temp.check_weekend(not public.settle_weekend_league('test-queue'),'settlement is idempotent');
 perform pg_temp.check_weekend((select count(*)=1 from public.weekend_league_rewards where event_id='test-queue' and reward='pix_50' and user_id=users[1] and pix_paid_at is null),'one manual PIX reward, never an automatic transfer');
 perform pg_temp.check_weekend((select count(*)=1 from public.multiplayer_medal_awards where season_key='test-queue' and medal_key='weekend_champion'),'exclusive overall champion frame');
end $$;
-- A later event can create its room once the previous room finishes.
do $$
declare users uuid[]:=array(select pg_temp.weekend_user_id(1,i) from generate_series(1,33) i order by i);
 original jsonb:=(select original from weekend_fixture); result jsonb; next_room uuid;
begin
 insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,multiplier_starts_at) values('test-next',now()-interval '1 hour',now()+interval '1 hour',now(),now()-interval '1 minute');
 result:=public.enter_weekend_league(users[33],'Next','next-token',false,false,7);
 perform pg_temp.check_weekend(result->>'code' is not null and result->>'code'<>original->>'code','queue reopens after final');
 select id into next_room from public.multiplayer_rooms where code=result->>'code';
 update public.multiplayer_rooms set status='drafting',started_at=now() where id=next_room;
 perform pg_temp.check_weekend((select weekend_points_multiplier=1.5 from public.multiplayer_rooms where id=next_room),'post-publication tournament is stamped 1.5x');
 update public.multiplayer_rooms set started_at=started_at+interval '1 second' where id=next_room;
 perform pg_temp.check_weekend((select weekend_points_multiplier=1.5 from public.multiplayer_rooms where id=next_room),'start retry cannot compound multiplier');
 update public.multiplayer_rooms set status='finished' where id=next_room;
 insert into public.multiplayer_results(room_id,room_code,competition,user_id,display_name,final_rank,engine_version,server_verified,human_count,season_started_at,weekend_event_id)
 values(next_room,result->>'code','weekend',users[33],'Boosted',1,7,true,32,now(),'test-next');
 perform pg_temp.check_weekend((select weekend_points_multiplier=1.5 from public.multiplayer_results where room_id=next_room),'result persists tournament multiplier once');
end $$;
-- @standings
do $$
declare users uuid[]:=array(select pg_temp.weekend_user_id(1,i) from generate_series(1,33) i order by i);
 expected_points numeric; passport_points bigint;
begin
 expected_points:=public.multiplayer_v4_result_score(1,32,1,null,null,null,null,null,null,null,false,false,false)*1.5;
 perform pg_temp.check_weekend((select total_points=floor(expected_points) from public.weekend_league_ranking('test-next') where user_id=users[33]),'League ranking applies 1.5x before the existing final floor');
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',users[33])::text,true);
 select best_points into passport_points from public.multiplayer_passport_status() where family='weekend';
 perform pg_temp.check_weekend(passport_points=floor(expected_points),'Passport applies the same persisted 1.5x');
 perform set_config('request.jwt.claims','{"role":"service_role"}',true);
end $$;
-- A separate free winner receives access exactly once, without touching lifetime accounts.
insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,settled_at) values('test-month',now()-interval '1 hour',now()-interval '1 second',now()-interval '1 minute',null);
insert into public.multiplayer_results(room_id,room_code,competition,user_id,display_name,final_rank,engine_version,server_verified,human_count,season_started_at,weekend_event_id)
values(gen_random_uuid(),'TESTMONTH','weekend',pg_temp.weekend_user_id(1,3),'Free winner',1,7,true,4,now()-interval '30 minutes','test-month');
-- @standings
do $$
declare users uuid[]:=array(select pg_temp.weekend_user_id(1,i) from generate_series(1,33) i order by i); expiry timestamptz;
begin
 perform pg_temp.check_weekend(public.settle_weekend_league('test-month'),'free champion granted');
 select paid_until into expiry from public.profiles where id=users[3];
 perform pg_temp.check_weekend(expiry=now()+interval '1 month','one calendar month');
 perform public.settle_weekend_league('test-month');
 perform pg_temp.check_weekend((select paid and paid_until=expiry from public.profiles where id=users[3]),'retry cannot extend grant twice');
 update weekend_fixture set free_expiry=expiry;
end $$;
insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,settled_at) values('test-patron-month',now()-interval '1 hour',now()-interval '1 second',now()-interval '1 minute',null);
insert into public.multiplayer_results(room_id,room_code,competition,user_id,display_name,final_rank,engine_version,server_verified,human_count,season_started_at,weekend_event_id)
values(gen_random_uuid(),'TESTPATRON','weekend',pg_temp.weekend_user_id(1,3),'Member winner',1,7,true,4,now()-interval '30 minutes','test-patron-month');
-- @standings
do $$
declare users uuid[]:=array(select pg_temp.weekend_user_id(1,i) from generate_series(1,33) i order by i);
 expiry timestamptz:=(select free_expiry from weekend_fixture);
begin
 perform pg_temp.check_weekend(public.settle_weekend_league('test-patron-month'),'member champion settles');
 -- 0215: a member champion without the Pix gets one more month of membership, never a month of Patrono.
 perform pg_temp.check_weekend((select paid and patron_until is null and paid_until=expiry+interval '1 month' from public.profiles where id=users[3]),'member champion gets another member month, not Patrono');
 perform pg_temp.check_weekend((select reward='member_month' from public.weekend_league_rewards where event_id='test-patron-month'),'member champion reward is member_month');
end $$;
-- 0159: the live draft overload stamps new rooms and admits at most 16 humans.
insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,settled_at) values('test-live',now()-interval '10 minutes',now()+interval '1 hour',now()+interval '30 minutes',null);
do $$
declare users uuid[]:='{}'; u uuid; result jsonb; original jsonb; watcher jsonb; entries jsonb; live_room uuid; private_room uuid; changed integer; i integer;
begin
 perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_rooms where competition='weekend' and status<>'finished'),'live test starts without an open Weekend room');
 for i in 1..17 loop
  u:=pg_temp.weekend_user_id(2,i);users:=array_append(users,u);
  insert into auth.users(id,email) values(u,'weekend-live-'||u||'@example.invalid');
  insert into public.profiles(id,paid) values(u,false) on conflict(id) do update set paid=false;
  result:=public.enter_weekend_league(u,'Live '||i,'live-hash-'||i,false,false,7,true);
  if i=1 then original:=result; end if;
  if i=17 then watcher:=result; end if;
 end loop;
 select id into live_room from public.multiplayer_rooms where code=original->>'code';
 perform pg_temp.check_weekend((select capacity=32 and competition='weekend' and settings->'liveDraft'='1'::jsonb
   and settings->'stars'='true'::jsonb and settings->'encyclopedia'='false'::jsonb and settings->>'weekendEventId'='test-live'
   from public.multiplayer_rooms where id=live_room),'live room keeps 32 seats and gets liveDraft, stars and no encyclopedia');
 perform pg_temp.check_weekend((select count(*)=16 from public.multiplayer_players where room_id=live_room and not is_cpu and draft_status<>'left'),'live lobby seats 16 humans');
 perform pg_temp.check_weekend(watcher->>'watchCode'=original->>'code' and watcher->>'code' is null,'17th live entrant watches the room');
 perform pg_temp.check_weekend((select count(*)=16 from public.weekend_league_entries where event_id='test-live'),'live watcher is not registered');
 result:=public.enter_weekend_league(users[1],'Live retry','live-retry',false,false,7,true);
 perform pg_temp.check_weekend(result=original,'live queue retry resumes same seat');
 -- A free seat lets the next entrant in.
 update public.multiplayer_players set draft_status='left' where room_id=live_room and auth_user_id=users[16];
 result:=public.enter_weekend_league(users[17],'Live late','live-late',false,false,7,true);
 perform pg_temp.check_weekend(result->>'code'=original->>'code' and result->>'playerId' is not null,'a left seat admits the next live entrant');
 -- The live room cap comes from the room, also when the kill switch is off.
 result:=public.enter_weekend_league(gen_random_uuid(),'Live off','live-off',false,false,7,false);
 perform pg_temp.check_weekend(result->>'watchCode'=original->>'code','kill switch keeps the 16 human cap of a live lobby');
 -- The server keeps one shared draft per room and writes it with a version check.
 insert into public.multiplayer_live_drafts(room_id,core,heavy,state) values(live_room,'{"v":1}','{"deck":[]}','{"round":0}');
 update public.multiplayer_live_drafts set state='{"round":1}',version=version+1,updated_at=now() where room_id=live_room and version=0;
 get diagnostics changed=row_count;
 perform pg_temp.check_weekend(changed=1,'current version writes the live draft');
 update public.multiplayer_live_drafts set state='{"round":9}',version=version+1,updated_at=now() where room_id=live_room and version=0;
 get diagnostics changed=row_count;
 perform pg_temp.check_weekend(changed=0,'stale version cannot write the live draft');
 perform pg_temp.check_weekend((select version=1 and state->>'round'='1' from public.multiplayer_live_drafts where room_id=live_room),'live draft keeps the first write');
 -- The batch commit stores the live XIs and opens the room. It gives a status and never raises
 -- errcode 40001, because PostgREST retries that errcode in a loop.
 perform set_config('request.jwt.claim.role','service_role',true);
 update public.multiplayer_rooms set status='drafting',started_at=now() where id=live_room;
 select jsonb_agg(jsonb_build_object('playerId',p.id,'average',80,'xi',
   (select jsonb_agg(jsonb_build_object('pos','CA','name','Live '||g,'overall',80)) from generate_series(1,11) g)))
 into entries from public.multiplayer_players p where p.room_id=live_room and not p.is_cpu and p.draft_status<>'left';
 result:=public.commit_multiplayer_live_draft_xis(live_room,(select started_at from public.multiplayer_rooms where id=live_room),entries,now());
 perform pg_temp.check_weekend((result->>'committed')::integer=16 and result->>'status'='ready','batch commit confirms 16 humans and opens the room');
 perform pg_temp.check_weekend((select count(*)=16 from public.multiplayer_players where room_id=live_room and draft_status='confirmed' and jsonb_array_length(xi)=11 and average=80),'batch commit stores every XI');
 result:=public.commit_multiplayer_live_draft_xis(live_room,(select started_at from public.multiplayer_rooms where id=live_room),entries,now());
 perform pg_temp.check_weekend((result->>'committed')::integer=0 and result->>'status'='ready','repeated batch commit changes nothing');
 update public.multiplayer_rooms set status='finished' where id=live_room;
 result:=public.commit_multiplayer_live_draft_xis(live_room,(select started_at from public.multiplayer_rooms where id=live_room),entries,now());
 perform pg_temp.check_weekend((result->>'committed')::integer=0 and result->>'status'='finished','batch commit on a finished room gives a status');
 -- Without the live flag, the overload creates a private draft room.
 result:=public.enter_weekend_league(users[1],'Private','private-token',false,false,7,false);
 perform pg_temp.check_weekend(result->>'code' is not null and result->>'code'<>original->>'code','queue reopens after the live room');
 select id into private_room from public.multiplayer_rooms where code=result->>'code';
 perform pg_temp.check_weekend((select not (settings ? 'liveDraft') and settings ? 'stars' and settings ? 'encyclopedia' from public.multiplayer_rooms where id=private_room),'private room has no liveDraft flag');
 update public.multiplayer_rooms set status='finished' where id=private_room;
 delete from public.multiplayer_rooms where id=live_room;
 perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_live_drafts where room_id=live_room),'room delete removes its live draft');
end $$;
-- 0160: a room that starts full opens the next lobby; a room started by the timer holds the queue.
insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,settled_at) values('test-multi',now()-interval '5 minutes',now()+interval '1 hour',now()+interval '30 minutes',null);
do $$
declare users uuid[]:='{}'; u uuid; result jsonb; full_code text; timer_code text; full_room uuid; timer_room uuid; raised boolean; i integer;
begin
 perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_rooms where competition='weekend' and status<>'finished'),'parallel test starts without an open Weekend room');
 for i in 1..20 loop
  u:=pg_temp.weekend_user_id(3,i);users:=array_append(users,u);
  insert into auth.users(id,email) values(u,'weekend-multi-'||u||'@example.invalid');
  insert into public.profiles(id,paid) values(u,false) on conflict(id) do update set paid=false;
 end loop;
 for i in 1..16 loop
  result:=public.enter_weekend_league(users[i],'Multi '||i,'multi-hash-'||i,false,false,7,true);
  if i=1 then full_code:=result->>'code'; end if;
 end loop;
 select id into full_room from public.multiplayer_rooms where code=full_code;
 result:=public.enter_weekend_league(users[17],'Multi 17','multi-hash-17',false,false,7,true);
 perform pg_temp.check_weekend(result->>'watchCode'=full_code,'entrant watches a full lobby until it starts');
 update public.multiplayer_rooms set status='drafting',started_at=now() where id=full_room;
 perform pg_temp.check_weekend((select settings->'weekendStartedFull'='true'::jsonb from public.multiplayer_rooms where id=full_room),'a room that starts with 16 humans is stamped full');
 result:=public.enter_weekend_league(users[17],'Multi 17','multi-hash-17',false,false,7,true);
 timer_code:=result->>'code';
 perform pg_temp.check_weekend(timer_code is not null and timer_code<>full_code,'a full room opens the next lobby');
 result:=public.enter_weekend_league(users[18],'Multi 18','multi-hash-18',false,false,7,true);
 perform pg_temp.check_weekend(result->>'code'=timer_code,'the next entrant joins the open lobby');
 perform pg_temp.check_weekend((select count(*)=2 from public.multiplayer_rooms where competition='weekend' and status<>'finished'),'two Weekend rooms run at once');
 raised:=false;
 begin
  insert into public.multiplayer_rooms(code,visibility,competition,league,mode,capacity,seed,engine_version,settings)
  values('MULTI2LB','public','weekend','brasileirao','copadobrasil',32,1,7,jsonb_build_object('weekendEventId','test-multi','liveDraft',1));
 exception when others then raised:=sqlerrm='weekend-in-progress';
 end;
 perform pg_temp.check_weekend(raised,'a second lobby is impossible');
 select id into timer_room from public.multiplayer_rooms where code=timer_code;
 update public.multiplayer_rooms set status='drafting',started_at=now() where id=timer_room;
 perform pg_temp.check_weekend((select settings->'weekendStartedFull'='false'::jsonb from public.multiplayer_rooms where id=timer_room),'a timer start with 2 humans is not full');
 result:=public.enter_weekend_league(users[19],'Multi 19','multi-hash-19',false,false,7,true);
 perform pg_temp.check_weekend(result->>'watchCode'=timer_code and result->>'code' is null,'a room started by the timer holds the queue');
 raised:=false;
 begin
  insert into public.multiplayer_rooms(code,visibility,competition,league,mode,capacity,seed,engine_version,settings)
  values('MULTI3LB','public','weekend','brasileirao','copadobrasil',32,1,7,jsonb_build_object('weekendEventId','test-multi','liveDraft',1));
 exception when others then raised:=sqlerrm='weekend-in-progress';
 end;
 perform pg_temp.check_weekend(raised,'the guard blocks a lobby while a room started by the timer plays');
 result:=public.enter_weekend_league(users[1],'Multi resume','multi-resume',false,false,7,true);
 perform pg_temp.check_weekend(result->>'code'=full_code,'a seated player resumes the full room');
 update public.multiplayer_rooms set status='finished' where id=timer_room;
 result:=public.enter_weekend_league(users[19],'Multi 19','multi-hash-19',false,false,7,true);
 perform pg_temp.check_weekend(result->>'code' is not null and result->>'code' not in (full_code,timer_code),'the queue reopens when the timer room finishes, while the full room plays');
 update public.multiplayer_rooms set status='finished' where competition='weekend' and status<>'finished';
end $$;
-- 0162: the group overload opens 16-seat live rooms; 16 humans fill them without CPUs.
insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,settled_at) values('test-groups',now()-interval '4 minutes',now()+interval '1 hour',now()+interval '30 minutes',null);
do $$
declare users uuid[]:='{}'; u uuid; result jsonb; first_code text; first_room uuid; i integer;
begin
 perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_rooms where competition='weekend' and status<>'finished'),'group test starts without an open Weekend room');
 for i in 1..17 loop
  u:=pg_temp.weekend_user_id(4,i);users:=array_append(users,u);
  insert into auth.users(id,email) values(u,'weekend-groups-'||u||'@example.invalid');
  insert into public.profiles(id,paid) values(u,false) on conflict(id) do update set paid=false;
 end loop;
 for i in 1..16 loop
  result:=public.enter_weekend_league(users[i],'Group '||i,'group-hash-'||i,false,false,7,true,true);
  if i=1 then first_code:=result->>'code'; end if;
 end loop;
 select id into first_room from public.multiplayer_rooms where code=first_code;
 perform pg_temp.check_weekend((select capacity=16 and mode='copadobrasil' and settings->'liveDraft'='1'::jsonb from public.multiplayer_rooms where id=first_room),'group room has 16 seats and the live draft');
 perform pg_temp.check_weekend((select count(*)=16 from public.multiplayer_players where room_id=first_room and not is_cpu),'16 humans fill the group room');
 result:=public.enter_weekend_league(users[17],'Group 17','group-hash-17',false,false,7,true,true);
 perform pg_temp.check_weekend(result->>'watchCode'=first_code,'a full group lobby makes the next entrant watch');
 update public.multiplayer_rooms set status='drafting',started_at=now() where id=first_room;
 result:=public.enter_weekend_league(users[17],'Group 17','group-hash-17',false,false,7,true,true);
 perform pg_temp.check_weekend(result->>'code' is not null and result->>'code'<>first_code,'a full group room opens the next group lobby');
 perform pg_temp.check_weekend((select capacity=16 from public.multiplayer_rooms where code=result->>'code'),'the next lobby is a group room');
 -- Without p_groups the live room keeps 32 seats (old function path).
 update public.multiplayer_rooms set status='finished' where competition='weekend' and status<>'finished';
 result:=public.enter_weekend_league(users[1],'Group knockout','group-ko',false,false,7,true,false);
 perform pg_temp.check_weekend((select capacity=32 from public.multiplayer_rooms where code=result->>'code'),'a live room without groups keeps 32 seats');
 update public.multiplayer_rooms set status='finished' where competition='weekend' and status<>'finished';
end $$;
-- 0173: the rotation overload stores the server draw on a new 16-seat lobby. Joining an open lobby
-- keeps its draw; a classic room is full at 16 humans; a bad draw stores nothing.
insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,settled_at,multiplier_starts_at) values('test-rotation',now()-interval '3 minutes',now()+interval '1 hour',now()+interval '30 minutes',null,now()+interval '10 minutes');
do $$
declare users uuid[]:='{}'; u uuid; result jsonb; first_code text; first_room uuid; next_room uuid; i integer; failed boolean;
 draw jsonb:='{"draftKind":"classic","pool":"nations","format":"champions16"}';
 other jsonb:='{"draftKind":"live","pool":"full","format":"league16"}';
 bad jsonb;
begin
 perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_rooms where competition='weekend' and status<>'finished'),'rotation test starts without an open Weekend room');
 for i in 1..18 loop
  u:=pg_temp.weekend_user_id(5,i);users:=array_append(users,u);
  insert into auth.users(id,email) values(u,'weekend-rotation-'||u||'@example.invalid');
  insert into public.profiles(id,paid) values(u,false) on conflict(id) do update set paid=false;
 end loop;
 foreach bad in array array['null'::jsonb,'[]'::jsonb,'{"draftKind":"live","pool":"clubs","format":"league16"}'::jsonb,
   '{"draftKind":"classic","pool":"full","format":"knockout32"}'::jsonb,'{"draftKind":"classic","pool":"full"}'::jsonb] loop
  failed:=false;
  begin
   perform public.enter_weekend_league(users[18],'Bad draw','bad-hash',false,false,7,true,true,bad);
  exception when others then failed:=sqlerrm='weekend-rotation-invalid';
  end;
  perform pg_temp.check_weekend(failed,'a bad draw is rejected: '||bad::text);
 end loop;
 failed:=false;
 begin
  perform public.enter_weekend_league(users[18],'Live off','bad-hash',false,false,7,false,false,other);
 exception when others then failed:=sqlerrm='weekend-rotation-invalid';
 end;
 perform pg_temp.check_weekend(failed,'a live draw needs the live draft');
 perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_rooms where competition='weekend' and status<>'finished'),'a bad draw opens no room');
 for i in 1..16 loop
  -- Every entrant brings another draw; only the one that opens the lobby counts.
  result:=public.enter_weekend_league(users[i],'Rotation '||i,'rotation-hash-'||i,false,false,7,true,true,case when i=1 then draw else other end);
  if i=1 then first_code:=result->>'code'; end if;
  perform pg_temp.check_weekend(result->>'code'=first_code,'entrant joins the open rotation lobby: '||i);
 end loop;
 select id into first_room from public.multiplayer_rooms where code=first_code;
 perform pg_temp.check_weekend((select capacity=16 and mode='copadobrasil' and settings->'weekendRotation'='1'::jsonb
   and settings->>'draftKind'='classic' and settings->>'pool'='nations' and settings->>'format'='champions16'
   and not settings ? 'liveDraft' and jsonb_typeof(settings->'stars')='boolean' and jsonb_typeof(settings->'encyclopedia')='boolean'
   from public.multiplayer_rooms where id=first_room),'the lobby stores the draw that opened it, with 16 seats and the classic draft');
 perform pg_temp.check_weekend((select count(*)=16 from public.multiplayer_players where room_id=first_room and not is_cpu),'16 humans fill the classic rotation room');
 result:=public.enter_weekend_league(users[17],'Rotation 17','rotation-hash-17',false,false,7,true,true,other);
 perform pg_temp.check_weekend(result->>'watchCode'=first_code,'a full classic rotation lobby makes the next entrant watch');
 update public.multiplayer_rooms set status='drafting',started_at=now() where id=first_room;
 perform pg_temp.check_weekend((select settings->'weekendStartedFull'='true'::jsonb from public.multiplayer_rooms where id=first_room),'16 humans start a classic rotation room full');
 result:=public.enter_weekend_league(users[17],'Rotation 17','rotation-hash-17',false,false,7,true,true,other);
 perform pg_temp.check_weekend(result->>'code' is not null and result->>'code'<>first_code,'a full rotation room opens the next lobby');
 select id into next_room from public.multiplayer_rooms where code=result->>'code';
 perform pg_temp.check_weekend((select capacity=16 and settings->'liveDraft'='1'::jsonb and settings->'stars'='true'::jsonb and settings->'encyclopedia'='false'::jsonb
   and settings->>'draftKind'='live' and settings->>'pool'='full' and settings->>'format'='league16'
   from public.multiplayer_rooms where id=next_room),'the next lobby stores its own draw; a live draw keeps the live draft rules');
 -- A seated player resumes the seat; the draw stays.
 result:=public.enter_weekend_league(users[17],'Rotation 17','rotation-hash-17b',false,false,7,true,true,draw);
 perform pg_temp.check_weekend((select settings->>'format'='league16' from public.multiplayer_rooms where id=next_room),'a resumed seat cannot change the draw');
 -- Without the draw, the 0162 overload still opens a two-legged group room.
 update public.multiplayer_rooms set status='finished' where competition='weekend' and status<>'finished';
 result:=public.enter_weekend_league(users[18],'Groups','groups-hash',false,false,7,true,true);
 perform pg_temp.check_weekend((select capacity=16 and not settings ? 'weekendRotation' and not settings ? 'format' from public.multiplayer_rooms where code=result->>'code'),'WEEKEND_ROTATION=0 keeps the group room');
 update public.multiplayer_rooms set status='finished' where competition='weekend' and status<>'finished';
 -- The rotation notice has its own one-time key. Since 0177 the ':multiplier' key of an old bundle
 -- claims that same key, before and after the Saturday multiplier: one notice per edition.
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',users[1])::text,true);
 perform pg_temp.check_weekend(public.claim_weekend_league_notice('test-rotation'),'the edition notice claim still works');
 perform pg_temp.check_weekend(public.claim_weekend_league_notice('test-rotation:rotation'),'the rotation notice opens again for a player who saw the edition notice');
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-rotation:rotation'),'the rotation notice opens once');
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-rotation:rotation:multiplier'),'an old bundle claims the same rotation notice before the multiplier');
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-rotation:other'),'unknown notice keys stay closed');
 perform set_config('request.jwt.claims','{"role":"service_role"}',true);
 update public.weekend_league_events set multiplier_starts_at=now()-interval '1 second' where id='test-rotation';
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',users[1])::text,true);
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-rotation:rotation:multiplier'),'an old bundle does not reopen the notice once the multiplier starts');
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-rotation:rotation'),'the rotation notice stays closed once the multiplier starts');
 -- A player who first opens it on Saturday with an old bundle sees it once; the new bundle keeps it closed.
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',users[2])::text,true);
 perform pg_temp.check_weekend(public.claim_weekend_league_notice('test-rotation:rotation:multiplier'),'an old bundle opens the notice once for a player who had not seen it');
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-rotation:rotation'),'the new bundle keeps it closed after the old bundle showed it');
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-rotation:multiplier:multiplier'),'only one multiplier suffix folds into the edition key');
 perform pg_temp.check_weekend((select array_agg(campaign order by campaign)=array['test-rotation:rotation'] from public.membership_promo_notices where user_id=users[2]),'the old bundle claim is stored under the edition key');
 perform set_config('request.jwt.claims','{"role":"service_role"}',true);
 update public.weekend_league_events set enabled=false where id='test-rotation';
end $$;
-- 0180: configure_weekend_edition() writes the configuration of one edition. It creates an edition
-- maintain_weekend_league has not created yet, with the regular schedule and the Patron snapshot, and
-- only reconfigures one that exists. Two Fridays years ahead, so no real edition has their ids.
do $$
declare patron uuid:=pg_temp.weekend_user_id(6,1); free uuid:=pg_temp.weekend_user_id(6,2); friday date; black_id text; regular_id text;
  opening timestamptz; snapshot_rows integer; failed boolean; bad record; event public.weekend_league_events%rowtype;
begin
 insert into auth.users(id,email) values(patron,patron||'@example.invalid'),(free,free||'@example.invalid');
 insert into public.profiles(id,paid,paid_until,patron_until) values(patron,true,null,public.membership_lifetime_until()),(free,false,null,null)
 on conflict(id) do update set paid=excluded.paid,paid_until=excluded.paid_until,patron_until=excluded.patron_until;
 friday:=(date_trunc('week',now() at time zone 'America/Sao_Paulo')::date+4+7*520);
 black_id:='weekend-'||to_char(friday,'YYYYMMDD');
 regular_id:='weekend-'||to_char(friday+7,'YYYYMMDD');
 opening:=(friday+time '08:00') at time zone 'America/Sao_Paulo';
 perform pg_temp.check_weekend(public.configure_weekend_edition(black_id,2.00,true,100,'black'),'configure creates an edition ahead of maintain_weekend_league');
 select * into strict event from public.weekend_league_events where id=black_id;
 perform pg_temp.check_weekend(event.starts_at=opening and event.ends_at=opening+interval '2 days 13 hours' and event.patron_cutoff_at=opening
   and (event.ends_at at time zone 'America/Sao_Paulo')::time=time '21:00' and event.enabled and event.settled_at is null,'a created edition has the regular schedule: Friday 08:00 to Sunday 21:00');
 perform pg_temp.check_weekend(event.points_multiplier=2 and event.multiplier_starts_at=opening and event.champion_pix_brl=100 and event.edition_theme='black','a created edition has the configuration');
 select count(*) into snapshot_rows from public.weekend_league_patron_snapshot where event_id=black_id;
 perform pg_temp.check_weekend(snapshot_rows=(select count(*) from public.profiles),'a created edition takes the Patron snapshot of every account, as maintain does');
 perform pg_temp.check_weekend((select eligible from public.weekend_league_patron_snapshot where event_id=black_id and user_id=patron)
   and not (select eligible from public.weekend_league_patron_snapshot where event_id=black_id and user_id=free),'the snapshot of a created edition follows the 0139 rule');
 -- The row maintain_weekend_league creates: 1.5x from Saturday 00:00, R$50, no theme, and its snapshot.
 insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,points_multiplier,multiplier_starts_at)
 values(regular_id,opening+interval '7 days',opening+interval '7 days'+interval '2 days 13 hours',opening+interval '7 days',1.50,
   ((friday+8)::timestamp at time zone 'America/Sao_Paulo'));
 insert into public.weekend_league_patron_snapshot(event_id,user_id,eligible) values(regular_id,patron,false);
 perform pg_temp.check_weekend(public.configure_weekend_edition(regular_id,2.00,true,100,'black'),'configure reconfigures an edition maintain created');
 select * into strict event from public.weekend_league_events where id=regular_id;
 perform pg_temp.check_weekend(event.starts_at=opening+interval '7 days' and event.patron_cutoff_at=event.starts_at
   and event.points_multiplier=2 and event.multiplier_starts_at=event.starts_at and event.champion_pix_brl=100 and event.edition_theme='black','an existing edition keeps its schedule and takes the configuration');
 perform pg_temp.check_weekend(not (select eligible from public.weekend_league_patron_snapshot where event_id=regular_id and user_id=patron),'an existing edition keeps its snapshot');
 perform pg_temp.check_weekend(public.configure_weekend_edition(regular_id,1.50,false,50,null),'configure gives a regular edition back');
 select * into strict event from public.weekend_league_events where id=regular_id;
 perform pg_temp.check_weekend(event.points_multiplier=1.5 and event.champion_pix_brl=50 and event.edition_theme is null
   and event.multiplier_starts_at=((friday+8)::timestamp at time zone 'America/Sao_Paulo'),'a regular edition gets back 1.5x from Saturday 00:00 and R$50');
 -- An edition that ended or settled keeps what it had.
 update public.weekend_league_events set settled_at=now() where id=regular_id;
 perform pg_temp.check_weekend(not public.configure_weekend_edition(regular_id,2.00,true,100,'black'),'a settled edition is not reconfigured');
 perform pg_temp.check_weekend((select points_multiplier=1.5 and edition_theme is null from public.weekend_league_events where id=regular_id),'a settled edition keeps its configuration');
 perform pg_temp.check_weekend(not public.configure_weekend_edition('weekend-20200103',2.00,true,100,'black'),'an edition in the past is not created');
 perform pg_temp.check_weekend(not exists(select 1 from public.weekend_league_events where id='weekend-20200103'),'nothing is written for an edition in the past');
 for bad in select * from (values
   ('weekend-20261126',2.00::numeric,true,100,'black'::text),('weekend-20261131',2.00,true,100,'black'),('test-black',2.00,true,100,'black'),
   (black_id,3.50,true,100,'black'),(black_id,2.00,true,75,'black'),(black_id,2.00,true,100,'gold'),(black_id,2.00,null,100,'black')
 ) v(id,multiplier,from_opening,pix,theme) loop
  failed:=false;
  begin
   perform public.configure_weekend_edition(bad.id,bad.multiplier,bad.from_opening,bad.pix,bad.theme);
  exception when others then failed:=true;
  end;
  perform pg_temp.check_weekend(failed,'configure rejects '||bad::text);
 end loop;
 perform pg_temp.check_weekend((select points_multiplier=2 and champion_pix_brl=100 and edition_theme='black' from public.weekend_league_events where id=black_id),'a rejected configuration changes nothing');
 perform pg_temp.check_weekend(not has_function_privilege(role_name,'public.configure_weekend_edition(text,numeric,boolean,integer,text)','EXECUTE'),'only the server configures an edition: '||role_name)
 from unnest(array['anon','authenticated']) role_name;
 perform pg_temp.check_weekend(has_function_privilege('service_role','public.configure_weekend_edition(text,numeric,boolean,integer,text)','EXECUTE'),'the service role configures an edition');
 delete from public.weekend_league_patron_snapshot where event_id in (black_id,regular_id);
 delete from public.weekend_league_events where id in (black_id,regular_id);
end $$;
-- 0180: an open Black edition. Every room counts double from the opening, the champion who was a
-- Patron at the opening gets pix_100, and the notice answers only to <event>:black.
insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,settled_at,points_multiplier,multiplier_starts_at,champion_pix_brl,edition_theme)
values('test-black',now()-interval '2 minutes',now()+interval '1 hour',now()-interval '2 minutes',null,2.00,now()-interval '2 minutes',100,'black');
do $$
declare users uuid[]:='{}'; u uuid; i integer; room uuid;
begin
 perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_rooms where competition='weekend' and status<>'finished'),'Black test starts without an open Weekend room');
 for i in 1..4 loop
  u:=pg_temp.weekend_user_id(7,i);users:=array_append(users,u);
  insert into auth.users(id,email) values(u,'weekend-black-'||u||'@example.invalid');
  insert into public.profiles(id,paid) values(u,false) on conflict(id) do update set paid=false;
 end loop;
 -- The first player was a Patron when the edition opened.
 insert into public.weekend_league_patron_snapshot(event_id,user_id,eligible,paid_tier) values('test-black',users[1],true,'patron')
 on conflict(event_id,user_id) do update set eligible=true,paid_tier='patron';
 insert into public.multiplayer_rooms(code,visibility,competition,league,mode,capacity,status,seed,engine_version,settings,started_at)
 values('TESTBLK','public','weekend','brasileirao','copadobrasil',16,'drafting',3,7,jsonb_build_object('weekendEventId','test-black'),now()-interval '1 minute')
 returning id into room;
 perform pg_temp.check_weekend((select weekend_points_multiplier=2 from public.multiplayer_rooms where id=room),'a room of the Black edition is stamped 2x from the opening');
 update public.multiplayer_rooms set status='finished' where id=room;
 for i in 1..4 loop
  insert into public.multiplayer_results(room_id,room_code,competition,user_id,display_name,final_rank,engine_version,server_verified,human_count,season_started_at,weekend_event_id)
  values(room,'TESTBLK','weekend',users[i],'Black '||i,i,7,true,4,now()-interval '1 minute','test-black');
 end loop;
 perform pg_temp.check_weekend((select bool_and(weekend_points_multiplier=2) from public.multiplayer_results where room_id=room),'Black results keep the 2x stamp');
end $$;
-- @standings
do $$
declare users uuid[]:=array(select pg_temp.weekend_user_id(7,i) from generate_series(1,4) i order by i); expected numeric;
begin
 expected:=public.multiplayer_v4_result_score(1,4,1,null,null,null,null,null,null,null,false,false,false)*2;
 perform pg_temp.check_weekend((select user_id=users[1] and total_points=floor(expected) from public.weekend_league_ranking('test-black') where rank=1),'the League ranking counts the Black room double');
 -- The notice: <event>:black opens once. The keys of a bundle from before 0180 stay closed in a themed
 -- edition, and do not use up the Black notice.
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',users[1])::text,true);
 perform pg_temp.check_weekend(public.claim_weekend_league_notice('test-black:black'),'the Black notice opens');
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-black:black'),'the Black notice opens once');
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',users[2])::text,true);
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-black'),'an old bundle edition key stays closed in a themed edition');
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-black:rotation'),'an old bundle rotation key stays closed in a themed edition');
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-black:multiplier'),'an old bundle multiplier key stays closed in a themed edition');
 perform pg_temp.check_weekend(not public.claim_weekend_league_notice('test-black:rotation:multiplier'),'an old bundle rotation multiplier key stays closed in a themed edition');
 perform pg_temp.check_weekend(public.claim_weekend_league_notice('test-black:black'),'the Black notice opens once after the update');
 perform pg_temp.check_weekend((select array_agg(campaign)=array['test-black:black'] from public.membership_promo_notices where user_id=users[2]),'only the Black key is stored');
 perform set_config('request.jwt.claims','{"role":"service_role"}',true);
 -- Settlement: the Pix of the edition, once.
 update public.weekend_league_events set ends_at=now()-interval '1 second' where id='test-black';
 perform pg_temp.check_weekend(public.settle_weekend_league('test-black'),'the Black edition settles');
 perform pg_temp.check_weekend(not public.settle_weekend_league('test-black'),'the Black settlement is idempotent');
 perform pg_temp.check_weekend((select count(*)=1 from public.weekend_league_rewards where event_id='test-black' and reward='pix_100' and user_id=users[1] and pix_paid_at is null),'the Black champion who was a Patron at the opening gets one manual R$100 Pix');
 perform pg_temp.check_weekend((select count(*)=1 from public.multiplayer_medal_awards where season_key='test-black' and medal_key='weekend_champion'),'another edition keeps the generic champion award');
 perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_medal_awards where medal_key like 'weekend_009_%'),'only the FdS edição Black gives the FDS #9 frames');
end $$;
select pg_temp.check_weekend(not has_function_privilege(role_name,'public.enter_weekend_league(uuid,text,text,boolean,boolean,integer,boolean,boolean,jsonb)','EXECUTE'),'rotation queue RPC is server-only: '||role_name)
from unnest(array['anon','authenticated']) role_name;
select pg_temp.check_weekend(has_function_privilege('service_role','public.enter_weekend_league(uuid,text,text,boolean,boolean,integer,boolean,boolean,jsonb)','EXECUTE'),'service role calls the rotation queue RPC');
select pg_temp.check_weekend(not has_function_privilege(role_name,'public.enter_weekend_league(uuid,text,text,boolean,boolean,integer,boolean,boolean)','EXECUTE'),'group queue RPC is server-only: '||role_name)
from unnest(array['anon','authenticated']) role_name;
select pg_temp.check_weekend(has_function_privilege('service_role','public.enter_weekend_league(uuid,text,text,boolean,boolean,integer,boolean,boolean)','EXECUTE'),'service role calls the group queue RPC');
select pg_temp.check_weekend((select relrowsecurity from pg_class where oid='public.multiplayer_live_drafts'::regclass),'live drafts have RLS');
select pg_temp.check_weekend(not has_table_privilege(role_name,'public.multiplayer_live_drafts',privilege),'live drafts are server-only: '||role_name||' '||privilege)
from unnest(array['anon','authenticated']) role_name cross join unnest(array['SELECT','INSERT','UPDATE','DELETE']) privilege;
select pg_temp.check_weekend(has_table_privilege('service_role','public.multiplayer_live_drafts',privilege),'service role uses live drafts: '||privilege)
from unnest(array['SELECT','INSERT','UPDATE','DELETE']) privilege;
select pg_temp.check_weekend(not has_function_privilege(role_name,'public.enter_weekend_league(uuid,text,text,boolean,boolean,integer,boolean)','EXECUTE'),'live queue RPC is server-only: '||role_name)
from unnest(array['anon','authenticated']) role_name;
select pg_temp.check_weekend(has_function_privilege('service_role','public.enter_weekend_league(uuid,text,text,boolean,boolean,integer,boolean)','EXECUTE'),'service role calls the live queue RPC');
select pg_temp.check_weekend(not has_function_privilege(role_name,'public.commit_multiplayer_live_draft_xis(uuid,timestamptz,jsonb,timestamptz)','EXECUTE'),'live XI commit is server-only: '||role_name)
from unnest(array['anon','authenticated']) role_name;
select pg_temp.check_weekend(not has_function_privilege('authenticated','public.enter_weekend_league(uuid,text,text,boolean,boolean,integer)','EXECUTE'),'queue RPC is server-only');
select pg_temp.check_weekend(not has_function_privilege('authenticated','public.settle_weekend_league(text)','EXECUTE'),'grants are server-only');
-- First edition frames: recorded participants, not queue-only entries, no subscription gate.
do $$
declare winner uuid:=pg_temp.weekend_user_id(8,1); participant uuid:=pg_temp.weekend_user_id(8,2); queue_only uuid:=pg_temp.weekend_user_id(8,3); award uuid; room uuid:=gen_random_uuid();
begin
  insert into auth.users(id,email) values(winner,winner||'@example.invalid'),(participant,participant||'@example.invalid'),(queue_only,queue_only||'@example.invalid');
  insert into public.profiles(id) values(winner),(participant),(queue_only) on conflict do nothing;
  insert into public.weekend_league_entries(event_id,user_id) values('weekend-001',winner),('weekend-001',participant),('weekend-001',queue_only);
  insert into public.weekend_league_rewards(event_id,user_id,reward) values('weekend-001',winner,'patron_month');
  insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank) values(winner,'weekend_champion','weekend-001',1) returning id into award;
  insert into public.multiplayer_medal_loadouts(user_id,award_id,frame_key) values(winner,award,'medal');
  update public.profiles set club_identity='{"featuredMedalKey":"weekend_champion"}'::jsonb where id=winner;
  insert into public.multiplayer_results(room_id,room_code,competition,user_id,display_name,final_rank,engine_version,server_verified,human_count,weekend_event_id)
  values(room,'FDS1QA','weekend',winner,'Winner',1,7,true,2,'weekend-001'),(room,'FDS1QA','weekend',participant,'Participant',32,7,false,2,'weekend-001');
  perform public.award_weekend_001_frames();
  perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_medal_awards where medal_key='weekend_001_champion'),'no edition award before settlement');
  update public.weekend_league_events set settled_at=now() where id='weekend-001';
  perform public.award_weekend_001_frames();
  perform public.award_weekend_001_frames();
  perform pg_temp.check_weekend((select medal_key='weekend_001_champion' from public.multiplayer_medal_awards where id=award),'champion award ID retained');
  perform pg_temp.check_weekend((select award_id=award from public.multiplayer_medal_loadouts where user_id=winner),'equipped award preserved');
  perform pg_temp.check_weekend((select club_identity->>'featuredMedalKey'='weekend_001_champion' from public.profiles where id=winner),'featured medal renamed');
  perform pg_temp.check_weekend((select count(*)=2 from public.multiplayer_medal_awards where season_key='weekend-001' and medal_key='weekend_001_participant'),'all recorded participants including last place with two humans');
  perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_medal_awards where user_id=queue_only),'queue-only player excluded');
  perform pg_temp.check_weekend((select count(*)=1 from public.weekend_league_rewards where event_id='weekend-001'),'no duplicate financial reward');
  perform pg_temp.check_weekend(not has_function_privilege('authenticated','public.award_weekend_001_frames()','EXECUTE'),'cannot self-award');
end $$;
-- Later edition frames: same rules, and a two-time champion keeps the featured FDS #1 medal.
do $$
declare winner uuid:=pg_temp.weekend_user_id(9,1); participant uuid:=pg_temp.weekend_user_id(9,2); award uuid; room uuid:=gen_random_uuid();
begin
  insert into auth.users(id,email) values(winner,winner||'@example.invalid'),(participant,participant||'@example.invalid');
  insert into public.profiles(id) values(winner),(participant) on conflict do nothing;
  insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,enabled)
  values('weekend-qa-002',now()-interval '3 days',now()-interval '1 day',now()-interval '2 days',true);
  insert into public.weekend_league_rewards(event_id,user_id,reward) values('weekend-qa-002',winner,'pix_50');
  insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank) values(winner,'weekend_champion','weekend-qa-002',1) returning id into award;
  insert into public.multiplayer_medal_loadouts(user_id,award_id,frame_key) values(winner,award,'medal');
  update public.profiles set club_identity='{"featuredMedalKey":"weekend_001_champion"}'::jsonb where id=winner;
  insert into public.multiplayer_results(room_id,room_code,competition,user_id,display_name,final_rank,engine_version,server_verified,human_count,weekend_event_id)
  values(room,'FDS2QA','weekend',winner,'Winner',1,7,true,2,'weekend-qa-002'),(room,'FDS2QA','weekend',participant,'Participant',32,7,false,2,'weekend-qa-002');
  perform public.award_weekend_edition_frames('weekend-qa-002','002');
  perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_medal_awards where medal_key='weekend_002_champion'),'no later edition award before settlement');
  update public.weekend_league_events set settled_at=now() where id='weekend-qa-002';
  perform public.award_weekend_edition_frames('weekend-qa-002','002');
  perform public.award_weekend_edition_frames('weekend-qa-002','002');
  perform pg_temp.check_weekend((select medal_key='weekend_002_champion' from public.multiplayer_medal_awards where id=award),'later champion award ID retained');
  perform pg_temp.check_weekend((select award_id=award from public.multiplayer_medal_loadouts where user_id=winner),'later equipped award preserved');
  perform pg_temp.check_weekend((select club_identity->>'featuredMedalKey'='weekend_001_champion' from public.profiles where id=winner),'featured FDS #1 medal kept');
  perform pg_temp.check_weekend((select count(*)=2 from public.multiplayer_medal_awards where season_key='weekend-qa-002' and medal_key='weekend_002_participant'),'later edition participants');
  perform pg_temp.check_weekend((select count(*)=1 from public.weekend_league_rewards where event_id='weekend-qa-002'),'no duplicate later financial reward');
  perform pg_temp.check_weekend(not has_function_privilege('authenticated','public.award_weekend_edition_frames(text,text)','EXECUTE'),'cannot self-award a later edition');
end $$;
-- FDS #3 and #4 (0163): one player wins two editions in a row. Each title becomes its own frame.
do $$
declare winner uuid:=pg_temp.weekend_user_id(10,1); participant uuid:=pg_temp.weekend_user_id(10,2); award3 uuid; award4 uuid; room3 uuid:=gen_random_uuid(); room4 uuid:=gen_random_uuid();
begin
  insert into auth.users(id,email) values(winner,winner||'@example.invalid'),(participant,participant||'@example.invalid');
  insert into public.profiles(id) values(winner),(participant) on conflict do nothing;
  insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,enabled,settled_at)
  values('weekend-qa-003',now()-interval '10 days',now()-interval '8 days',now()-interval '9 days',true,now()-interval '8 days'),
        ('weekend-qa-004',now()-interval '3 days',now()-interval '1 day',now()-interval '2 days',true,now()-interval '1 day');
  insert into public.weekend_league_rewards(event_id,user_id,reward) values('weekend-qa-003',winner,'patron_month'),('weekend-qa-004',winner,'pix_50');
  insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank) values(winner,'weekend_champion','weekend-qa-003',1) returning id into award3;
  insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank) values(winner,'weekend_champion','weekend-qa-004',1) returning id into award4;
  update public.profiles set club_identity='{"featuredMedalKey":"weekend_champion"}'::jsonb where id=winner;
  insert into public.multiplayer_results(room_id,room_code,competition,user_id,display_name,final_rank,engine_version,server_verified,human_count,weekend_event_id)
  values(room3,'FDS3QA','weekend',winner,'Winner',1,7,true,2,'weekend-qa-003'),(room3,'FDS3QA','weekend',participant,'Participant',2,7,true,2,'weekend-qa-003'),
        (room4,'FDS4QA','weekend',winner,'Winner',1,7,true,2,'weekend-qa-004');
  perform public.award_weekend_edition_frames('weekend-qa-003','003');
  perform public.award_weekend_edition_frames('weekend-qa-004','004');
  perform pg_temp.check_weekend((select medal_key='weekend_003_champion' from public.multiplayer_medal_awards where id=award3),'FDS #3 champion award ID retained');
  perform pg_temp.check_weekend((select medal_key='weekend_004_champion' from public.multiplayer_medal_awards where id=award4),'FDS #4 champion award ID retained');
  perform pg_temp.check_weekend((select club_identity->>'featuredMedalKey'='weekend_003_champion' from public.profiles where id=winner),'featured generic medal takes the first edition key');
  perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_medal_awards where medal_key='weekend_champion' and season_key in ('weekend-qa-003','weekend-qa-004')),'no generic champion award left');
  perform pg_temp.check_weekend((select count(*)=2 from public.multiplayer_medal_awards where season_key='weekend-qa-003' and medal_key='weekend_003_participant'),'FDS #3 participants');
  perform pg_temp.check_weekend((select count(*)=1 from public.multiplayer_medal_awards where season_key='weekend-qa-004' and medal_key='weekend_004_participant'),'FDS #4 participants, not FDS #3 players');
end $$;
-- FDS #9, the FdS edição Black (0181): its frames come with its settlement, by the rules of 0152.
-- The edition row as 0180 leaves it, closed: the real row while it exists, the same row after that.
insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,points_multiplier,multiplier_starts_at,champion_pix_brl,edition_theme,enabled,settled_at)
values('weekend-20261127',now()-interval '3 days',now()-interval '1 second',now()-interval '3 days',2.00,now()-interval '3 days',100,'black',true,null)
on conflict(id) do update set starts_at=excluded.starts_at,ends_at=excluded.ends_at,patron_cutoff_at=excluded.patron_cutoff_at,
  multiplier_starts_at=excluded.multiplier_starts_at,enabled=true,settled_at=null;
do $$
declare winner uuid:=pg_temp.weekend_user_id(11,1); runner uuid:=pg_temp.weekend_user_id(11,2); participant uuid:=pg_temp.weekend_user_id(11,3); queue_only uuid:=pg_temp.weekend_user_id(11,4);
  room uuid:=gen_random_uuid(); award uuid;
begin
  perform pg_temp.check_weekend((select points_multiplier=2 and champion_pix_brl=100 and edition_theme='black' from public.weekend_league_events where id='weekend-20261127'),'the FdS edição Black keeps its configuration');
  insert into auth.users(id,email) values(winner,winner||'@example.invalid'),(runner,runner||'@example.invalid'),(participant,participant||'@example.invalid'),(queue_only,queue_only||'@example.invalid');
  insert into public.profiles(id) values(winner),(runner),(participant),(queue_only) on conflict do nothing;
  -- The winner was a Patron at the opening, and wears the generic champion frame of the edition.
  insert into public.weekend_league_patron_snapshot(event_id,user_id,eligible,paid_tier) values('weekend-20261127',winner,true,'patron')
  on conflict(event_id,user_id) do update set eligible=true,paid_tier='patron';
  insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank) values(winner,'weekend_champion','weekend-20261127',1) returning id into award;
  insert into public.multiplayer_medal_loadouts(user_id,award_id,frame_key) values(winner,award,'medal');
  update public.profiles set club_identity='{"featuredMedalKey":"weekend_champion"}'::jsonb where id=winner;
  insert into public.weekend_league_entries(event_id,user_id) values('weekend-20261127',winner),('weekend-20261127',runner),('weekend-20261127',participant),('weekend-20261127',queue_only);
  insert into public.multiplayer_results(room_id,room_code,competition,user_id,display_name,final_rank,engine_version,server_verified,human_count,season_started_at,weekend_event_id)
  values(room,'FDSBLK','weekend',winner,'Winner',1,7,true,4,now()-interval '1 day','weekend-20261127'),
        (room,'FDSBLK','weekend',runner,'Runner',2,7,true,4,now()-interval '1 day','weekend-20261127'),
        (room,'FDSBLK','weekend',participant,'Participant',3,7,false,4,now()-interval '1 day','weekend-20261127');
end $$;
-- @standings
do $$
declare winner uuid:=pg_temp.weekend_user_id(11,1); runner uuid:=pg_temp.weekend_user_id(11,2); participant uuid:=pg_temp.weekend_user_id(11,3);
  award uuid:=(select id from public.multiplayer_medal_awards where user_id=winner and medal_key='weekend_champion' and season_key='weekend-20261127');
begin
  perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_medal_awards where medal_key like 'weekend_009_%'),'no FDS #9 frame before the settlement');
  perform pg_temp.check_weekend(public.settle_weekend_league('weekend-20261127'),'the FdS edição Black settles');
  perform pg_temp.check_weekend((select count(*)=1 from public.weekend_league_rewards where event_id='weekend-20261127' and user_id=winner and reward='pix_100' and pix_paid_at is null),'the Black champion who was a Patron at the opening gets R$100 by Pix');
  perform pg_temp.check_weekend((select medal_key='weekend_009_champion' and season_key='weekend-20261127' and final_rank=1 from public.multiplayer_medal_awards where id=award),'the settlement turns the champion award into the FDS #9 frame, same award ID');
  perform pg_temp.check_weekend((select award_id=award from public.multiplayer_medal_loadouts where user_id=winner),'the equipped champion frame stays equipped');
  perform pg_temp.check_weekend((select club_identity->>'featuredMedalKey'='weekend_009_champion' from public.profiles where id=winner),'the featured champion medal follows');
  perform pg_temp.check_weekend((select count(*)=1 from public.multiplayer_medal_awards where medal_key='weekend_009_champion'),'one FDS #9 champion frame');
  perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_medal_awards where season_key='weekend-20261127' and medal_key='weekend_champion'),'no generic champion award left in the Black edition');
  perform pg_temp.check_weekend((select array_agg(user_id order by user_id)=(select array_agg(u order by u) from unnest(array[winner,runner,participant]) u)
    from public.multiplayer_medal_awards where season_key='weekend-20261127' and medal_key='weekend_009_participant' and final_rank is null),'every recorded result, verified or not, gets the FDS #9 participant frame; a queue-only entry does not');
  perform pg_temp.check_weekend(not public.settle_weekend_league('weekend-20261127'),'the Black settlement is idempotent');
  perform pg_temp.check_weekend((select count(*)=4 from public.multiplayer_medal_awards where season_key='weekend-20261127'),'a retry awards nothing twice');
  perform pg_temp.check_weekend(not has_function_privilege(role_name,'public.weekend_black_frames_after_settlement()','EXECUTE'),'the Black frame trigger is not callable: '||role_name)
  from unnest(array['anon','authenticated']) role_name;
end $$;
-- Every regular edition (0190). The edition code comes from the id, weekend-YYYYMMDD of a Friday,
-- one edition a week from FDS #1 on 2026-10-02. tests/weekend-edition-frames.test.ts holds the same
-- Fridays for weekendEditionNumber.
select pg_temp.check_weekend(public.weekend_edition_code(v.id) is not distinct from v.code,'edition code of '||coalesce(v.id,'a null id')||' is '||coalesce(v.code,'null'))
from (values
  ('weekend-20261009','002'),('weekend-20261016','003'),('weekend-20261023','004'),('weekend-20261030','005'),
  ('weekend-20261106','006'),('weekend-20261113','007'),('weekend-20261120','008'),('weekend-20261127','009'),
  ('weekend-20261204','010'),('weekend-20270101','014'),('weekend-20280929','105'),
  ('weekend-'||to_char(date '2026-10-02'+7*998,'YYYYMMDD'),'999'),
  -- No edition code: the pilot and its Friday, a day that is not one of the Fridays, a day that does
  -- not exist, an id of another shape, an edition past #999.
  ('weekend-001',null),('weekend-20261002',null),('weekend-20260925',null),('weekend-20261121',null),('weekend-20261126',null),
  ('weekend-20261332',null),('weekend-20270229',null),('weekend-00000000',null),
  ('weekend-2026112',null),('weekend-202611200',null),('weekend-qa-002',null),('test-black',null),('Weekend-20261120',null),
  ('weekend-20261120 ',null),('xweekend-20261120',null),(null,null),
  ('weekend-'||to_char(date '2026-10-02'+7*999,'YYYYMMDD'),null)
) v(id,code);
select pg_temp.check_weekend(not has_function_privilege(role_name,'public.'||fn,'EXECUTE'),'the edition frame functions are not callable: '||role_name||' '||fn)
from unnest(array['anon','authenticated']) role_name cross join unnest(array['weekend_edition_code(text)','weekend_edition_frames_after_settlement()']) fn;
-- FDS #8 (weekend-20261120) stands for every regular edition: its frames come with its settlement.
-- The edition row as maintain_weekend_league leaves it, closed: the real row while it exists, the
-- same row after that.
insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at,points_multiplier,multiplier_starts_at,enabled,settled_at)
values('weekend-20261120',now()-interval '3 days',now()-interval '1 second',now()-interval '3 days',1.50,now()-interval '2 days',true,null)
on conflict(id) do update set starts_at=excluded.starts_at,ends_at=excluded.ends_at,patron_cutoff_at=excluded.patron_cutoff_at,
  multiplier_starts_at=excluded.multiplier_starts_at,enabled=true,settled_at=null;
do $$
declare winner uuid:=pg_temp.weekend_user_id(12,1); runner uuid:=pg_temp.weekend_user_id(12,2); participant uuid:=pg_temp.weekend_user_id(12,3); queue_only uuid:=pg_temp.weekend_user_id(12,4);
  room uuid:=gen_random_uuid();
begin
  insert into auth.users(id,email) values(winner,winner||'@example.invalid'),(runner,runner||'@example.invalid'),(participant,participant||'@example.invalid'),(queue_only,queue_only||'@example.invalid');
  insert into public.profiles(id) values(winner),(runner),(participant),(queue_only) on conflict do nothing;
  -- The winner already holds the generic award of an edition that has no code. It must stay as it is.
  insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank) values(winner,'weekend_champion','test-black',1)
  on conflict(user_id,medal_key,season_key) do update set final_rank=1;
  update public.profiles set club_identity='{"featuredMedalKey":"weekend_champion"}'::jsonb where id=winner;
  insert into public.weekend_league_entries(event_id,user_id) values('weekend-20261120',winner),('weekend-20261120',runner),('weekend-20261120',participant),('weekend-20261120',queue_only);
  insert into public.multiplayer_results(room_id,room_code,competition,user_id,display_name,final_rank,engine_version,server_verified,human_count,season_started_at,weekend_event_id)
  values(room,'FDS008','weekend',winner,'Winner',1,7,true,4,now()-interval '1 day','weekend-20261120'),
        (room,'FDS008','weekend',runner,'Runner',2,7,true,4,now()-interval '1 day','weekend-20261120'),
        (room,'FDS008','weekend',participant,'Participant',3,7,false,4,now()-interval '1 day','weekend-20261120');
end $$;
-- @standings
do $$
declare winner uuid:=pg_temp.weekend_user_id(12,1); runner uuid:=pg_temp.weekend_user_id(12,2); participant uuid:=pg_temp.weekend_user_id(12,3);
  award uuid; awards_after integer;
  other_award uuid:=(select id from public.multiplayer_medal_awards where user_id=winner and medal_key='weekend_champion' and season_key='test-black');
begin
  perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_medal_awards where medal_key like 'weekend_008_%'),'no FDS #8 frame before the settlement');
  perform pg_temp.check_weekend(public.settle_weekend_league('weekend-20261120'),'a regular edition settles');
  perform pg_temp.check_weekend((select count(*)=1 from public.weekend_league_rewards where event_id='weekend-20261120' and user_id=winner and reward='member_month'),'the regular champion gets the prize of the edition');
  select id into award from public.multiplayer_medal_awards where user_id=winner and season_key='weekend-20261120' and medal_key='weekend_008_champion' and final_rank=1;
  perform pg_temp.check_weekend(award is not null,'the settlement gives the champion the FDS #8 frame');
  perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_medal_awards where season_key='weekend-20261120' and medal_key='weekend_champion'),'no generic champion award left in a regular edition');
  perform pg_temp.check_weekend((select count(*)=1 from public.multiplayer_medal_awards where medal_key='weekend_008_champion'),'one FDS #8 champion frame');
  perform pg_temp.check_weekend((select club_identity->>'featuredMedalKey'='weekend_008_champion' from public.profiles where id=winner),'the featured generic medal of the champion follows');
  perform pg_temp.check_weekend((select medal_key='weekend_champion' and season_key='test-black' from public.multiplayer_medal_awards where id=other_award),'the generic award of an edition without a code stays');
  perform pg_temp.check_weekend((select array_agg(user_id order by user_id)=(select array_agg(u order by u) from unnest(array[winner,runner,participant]) u)
    from public.multiplayer_medal_awards where season_key='weekend-20261120' and medal_key='weekend_008_participant' and final_rank is null),'every recorded result, verified or not, gets the FDS #8 participant frame; a queue-only entry does not');
  perform pg_temp.check_weekend(not exists(select 1 from public.multiplayer_medal_awards where season_key='weekend-20261120' and medal_key not in ('weekend_008_champion','weekend_008_participant')),'the settlement of FDS #8 gives the frames of FDS #8 only');
  select count(*) into awards_after from public.multiplayer_medal_awards;
  perform pg_temp.check_weekend(not public.settle_weekend_league('weekend-20261120'),'the regular settlement is idempotent');
  perform public.award_weekend_edition_frames('weekend-20261120','008');
  perform pg_temp.check_weekend((select count(*)=awards_after from public.multiplayer_medal_awards)
    and (select id=award from public.multiplayer_medal_awards where user_id=winner and medal_key='weekend_008_champion'),'a retry awards nothing twice and keeps the award ID');
end $$;
-- A failed frame award never blocks the settlement or its prize (0181). Last, because it replaces the
-- award function for a moment.
do $$
declare award_body text:=pg_get_functiondef('public.award_weekend_edition_frames(text,text)'::regprocedure);
begin
  delete from public.multiplayer_medal_loadouts where award_id in (select id from public.multiplayer_medal_awards where season_key='weekend-20261127');
  delete from public.multiplayer_medal_awards where season_key='weekend-20261127';
  delete from public.weekend_league_rewards where event_id='weekend-20261127';
  update public.weekend_league_events set settled_at=null where id='weekend-20261127';
  create or replace function public.award_weekend_edition_frames(p_event_id text, p_edition text)
  returns void language plpgsql security definer set search_path = '' as $award$ begin raise exception 'award-down'; end $award$;
  perform pg_temp.check_weekend(public.settle_weekend_league('weekend-20261127'),'the Black edition settles while its frame award fails');
  perform pg_temp.check_weekend((select settled_at is not null from public.weekend_league_events where id='weekend-20261127'),'the failed award leaves the edition settled');
  perform pg_temp.check_weekend((select count(*)=1 from public.weekend_league_rewards where event_id='weekend-20261127' and reward='pix_100'),'the failed award leaves the R$100 Pix');
  perform pg_temp.check_weekend((select count(*)=1 from public.multiplayer_medal_awards where season_key='weekend-20261127' and medal_key='weekend_champion'),'the failed award leaves the generic champion award, to rename later');
  execute award_body;
  perform public.award_weekend_edition_frames('weekend-20261127','009');
  perform pg_temp.check_weekend((select count(*)=1 from public.multiplayer_medal_awards where season_key='weekend-20261127' and medal_key='weekend_009_champion')
    and not exists(select 1 from public.multiplayer_medal_awards where season_key='weekend-20261127' and medal_key='weekend_champion'),'running the award again later gives the frames');
  -- The same for a regular edition (0190).
  delete from public.multiplayer_medal_awards where season_key='weekend-20261120';
  delete from public.weekend_league_rewards where event_id='weekend-20261120';
  update public.weekend_league_events set settled_at=null where id='weekend-20261120';
  create or replace function public.award_weekend_edition_frames(p_event_id text, p_edition text)
  returns void language plpgsql security definer set search_path = '' as $award$ begin raise exception 'award-down'; end $award$;
  perform pg_temp.check_weekend(public.settle_weekend_league('weekend-20261120'),'a regular edition settles while its frame award fails');
  perform pg_temp.check_weekend((select settled_at is not null from public.weekend_league_events where id='weekend-20261120'),'the failed award leaves the regular edition settled');
  perform pg_temp.check_weekend((select count(*)=1 from public.weekend_league_rewards where event_id='weekend-20261120' and reward in ('member_month','patron_month')),'the failed award leaves the prize of the regular edition');
  perform pg_temp.check_weekend((select count(*)=1 from public.multiplayer_medal_awards where season_key='weekend-20261120' and medal_key='weekend_champion')
    and (select count(*)=1 from public.multiplayer_medal_awards where season_key='weekend-20261120'),'the failed award leaves the generic champion award of the regular edition, to rename later');
  execute award_body;
  perform public.award_weekend_edition_frames('weekend-20261120',public.weekend_edition_code('weekend-20261120'));
  perform pg_temp.check_weekend((select count(*)=1 from public.multiplayer_medal_awards where season_key='weekend-20261120' and medal_key='weekend_008_champion')
    and (select count(*)=3 from public.multiplayer_medal_awards where season_key='weekend-20261120' and medal_key='weekend_008_participant')
    and not exists(select 1 from public.multiplayer_medal_awards where season_key='weekend-20261120' and medal_key='weekend_champion'),'running the award of the regular edition again later gives the frames');
end $$;
rollback;
