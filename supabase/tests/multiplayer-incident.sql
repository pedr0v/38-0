\set ON_ERROR_STOP on
begin;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create function pg_temp.incident_check(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Incident regression: %', label; end if; end $$;
-- Preserve the pre-incident scoring implementation as an independent parity oracle. Since 0203 its
-- bonus count leaves out Copa Sudamericana as well as the Weekend League, and since 0210 the six
-- league rooms, each a family of its own (`results.competition as family` below). Since 0225 the
-- rows carry the Passport miles; the seasons compared here are before the miles (season 7), so the
-- oracle keeps the old bonus and answers 0, 0 and false there.
create or replace function pg_temp.incident_baseline_season_rows(
  p_season_start timestamptz,
  p_season_end timestamptz,
  p_season_key text
)
returns table (
  rank bigint,
  user_id uuid,
  display_name text,
  is_member boolean,
  total_points bigint,
  titles bigint,
  rooms_played bigint,
  families_played bigint,
  passport_complete boolean,
  season_key text,
  season_ends_at timestamptz,
  passport_miles bigint,
  passport_level integer,
  passport_all_competitions boolean
)
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select $1 as season_start, $2 as season_end, $3 as season_key,
      case
        when $1 < '2026-09-06T03:00:00Z'::timestamptz then 10::bigint
        else 12::bigint
      end as required_families
  ), ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank,
      results.competition as family
    from public.multiplayer_results results cross join params
    where coalesce(results.season_started_at, results.created_at) >= params.season_start
      and coalesce(results.season_started_at, results.created_at) < params.season_end
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ), scored as (
    select ranked_results.*,
      (public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      )) * coalesce(ranked_results.weekend_points_multiplier, 1::numeric) as raw_points
    from ranked_results
  ), grouped_families as (
    select scored.user_id, scored.family,
      array_agg(scored.raw_points order by scored.raw_points desc, scored.created_at asc, scored.id asc) as scores,
      array_agg(scored.stars order by scored.raw_points desc, scored.created_at asc, scored.id asc) as stars_flags,
      array_agg(scored.encyclopedia order by scored.raw_points desc, scored.created_at asc, scored.id asc) as encyclopedia_flags,
      count(*)::bigint as rooms_played,
      count(*) filter (where scored.final_rank = 1)::bigint as titles
    from scored
    group by scored.user_id, scored.family
  ), family_totals as (
    select grouped_families.user_id, grouped_families.family,
      floor(decay.contribution_points)::bigint as family_points,
      grouped_families.rooms_played,
      grouped_families.titles,
      decay.normal_completed
        and decay.encyclopedia_completed
        and decay.stars_completed as mastered
    from grouped_families
    cross join lateral public.multiplayer_decay_portfolio(
      grouped_families.scores,
      grouped_families.stars_flags,
      grouped_families.encyclopedia_flags
    ) decay
  ), portfolio as (
    select family_totals.user_id,
      count(*)::bigint as families_played,
      count(*) filter (where mastered and family not in ('weekend', 'sudamericana', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls')) = params.required_families as passport_complete,
      floor(
        sum(family_points)::numeric
        * case
            when count(*) filter (where mastered and family not in ('weekend', 'sudamericana', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls')) = params.required_families then 1.10::numeric
            else 1::numeric
          end
      )::bigint as total_points,
      sum(family_totals.rooms_played)::bigint as rooms_played,
      sum(family_totals.titles)::bigint as titles
    from family_totals
    cross join params
    group by family_totals.user_id, params.required_families
  ), latest_profile as (
    select distinct on (scored.user_id)
      scored.user_id, scored.display_name, scored.is_member
    from scored
    order by scored.user_id, scored.created_at desc, scored.id desc
  )
  select row_number() over (
      order by portfolio.total_points desc,
        portfolio.passport_complete desc,
        portfolio.families_played desc,
        portfolio.titles desc,
        portfolio.rooms_played asc,
        latest_profile.display_name asc,
        portfolio.user_id asc
    ) as rank,
    portfolio.user_id,
    latest_profile.display_name,
    latest_profile.is_member,
    portfolio.total_points,
    portfolio.titles,
    portfolio.rooms_played,
    portfolio.families_played,
    portfolio.passport_complete,
    params.season_key,
    params.season_end as season_ends_at,
    0::bigint,
    0,
    false
  from portfolio
  join latest_profile on latest_profile.user_id = portfolio.user_id
  cross join params;
$$;
create temporary table incident_users as select gen_random_uuid() as id, i from generate_series(1,4) i;
insert into auth.users(id) select id from incident_users;
insert into public.profiles(id) select id from incident_users on conflict do nothing;
create temporary table incident_rooms as
select gen_random_uuid() as id, i, competition,
  case when i % 2=0 then '2026-09-27T03:00Z'::timestamptz else '2026-08-16T03:00Z'::timestamptz end as started
from unnest(array['worldcup','worldcup2026','brasileirao','brasileirao2026','brasileirao_knockout','copadobrasil',
  'english','champions','libertadores','euro','copaamerica','clubworldcup','sudamericana',
  'bundesliga','seriea','ligue1','ligamx','argentina','mls','weekend']) competition
cross join generate_series(1,16) i;
insert into public.multiplayer_results(room_id,room_code,user_id,display_name,competition,final_rank,human_count,
 engine_version,server_verified,season_started_at,created_at,stars,encyclopedia,wins,draws,losses,gf,ga,camp_pts,camp_max_pts)
select r.id,'INCIDENT',u.id,'Incident '||u.i,r.competition,
 case when r.i%4=0 then 4 else u.i*2 end, case when r.i%7=0 then 3 else 20 end,
 case when r.i%9=0 then 1 else 7 end, r.i%11<>0,
 r.started,r.started + (r.i||' days')::interval,
 (r.i/2)%4 in(1,3),(r.i/2)%4 in(2,3),5,2,1,20,7,17,24
from incident_rooms r cross join incident_users u
where r.started>='2026-09-06T03:00Z'
  or r.competition not in ('copaamerica','clubworldcup','sudamericana','bundesliga','seriea','ligue1','ligamx','argentina','mls');
update public.multiplayer_results set weekend_points_multiplier=1.5
where room_id in(select id from incident_rooms where competition='weekend');
-- Equal finishes retain equal human ranks. Unrequested opponents must still affect the score.
do $$ declare s timestamptz; actual jsonb; expected jsonb; u uuid; begin
 foreach s in array array['2026-08-16T03:00Z'::timestamptz,'2026-09-27T03:00Z'::timestamptz] loop
  select jsonb_agg(to_jsonb(r) order by r.rank) into expected from pg_temp.incident_baseline_season_rows(s,s+interval '21 days','test') r;
  select jsonb_agg(to_jsonb(r) order by r.rank) into actual from public.multiplayer_season_ranking_rows_for_window(s,s+interval '21 days','test') r;
  perform pg_temp.incident_check(actual=expected,'complete leaderboard preserves every field and tie break');
  for u in select id from incident_users loop
   select to_jsonb(r)-'rank' into expected from pg_temp.incident_baseline_season_rows(s,s+interval '21 days','test') r where r.user_id=u;
   select to_jsonb(r) into actual from public.multiplayer_season_portfolio_rows_for_users(s,s+interval '21 days','test',array[u]) r;
   perform pg_temp.incident_check(actual=expected,'one requested user retains all room opponents');
   perform pg_temp.incident_check((actual->>'passport_complete')::boolean,'ten-family and twelve-family passport bonuses remain active, with the league pages mastered too');
  end loop;
 end loop;
end $$;
select pg_temp.incident_check(not exists(select 1 from public.multiplayer_ranking_totals_for_users_at('{}','2026-10-06')), 'empty request has no rows');
select pg_temp.incident_check(not exists(select 1 from public.multiplayer_ranking_totals_for_users_at(null,'2026-10-06')), 'null request has no rows');
select pg_temp.incident_check((select count(*)=1 and max(total_points)=0 from public.multiplayer_ranking_totals_for_users_at(array['aaaaaaaa-1111-4444-8888-111111111111'::uuid,'aaaaaaaa-1111-4444-8888-111111111111'::uuid,null],'2026-10-06')), 'unknown users get zero once');
select pg_temp.incident_check(not has_function_privilege('authenticated','public.multiplayer_season_portfolio_rows_for_users(timestamptz,timestamptz,text,uuid[])','execute'), 'portfolio helper remains private');

do $$ declare r uuid; p uuid; u uuid; answer jsonb; n integer; begin
 select id into u from incident_users where i=1;
 insert into public.multiplayer_rooms(code,visibility,competition,league,mode,capacity,status,seed,engine_version)
 values('INCDRAFT','private','worldcup','selecoes','worldcup',48,'drafting',1,7) returning id into r;
 insert into public.multiplayer_players(room_id,slot_number,display_name,guest_token_hash,auth_user_id,draft_status)
 values(r,49,'Expired draft','incident-token',u,'left') returning id into p;
 for n in 1..3 loop
  answer:=public.record_multiplayer_draft_progress(r,p,'incident-token',1,'[["p",0,0]]',7,u,now(),2);
  perform pg_temp.incident_check(answer->>'error'=case when n<=2 then 'draft-abandoned' else 'rate-limit' end,'terminal errors consume the budget');
  perform pg_temp.incident_check(current_setting('response.status')=case when n<=2 then '409' else '429' end,'older Edge Functions receive HTTP errors');
 end loop;
 perform pg_temp.incident_check((select request_count=3 from public.multiplayer_user_budget where user_id=u),'failed calls keep the budget increment');
 perform pg_temp.incident_check((select draft_status='left' and picks_count=0 from public.multiplayer_players where id=p),'terminal failure never revives the player');
end $$;
-- Cached rank does not cache attempt counts or daily points.
do $$ declare u uuid; first_stamp timestamptz; begin
 select id into u from incident_users where i=2;
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',u)::text,true);
 perform public.multiplayer_arena_status_rank();
 select refreshed_at into first_stamp from public.multiplayer_arena_status_cache;
 update public.multiplayer_arena_status_cache set ranks=jsonb_build_object(u::text,17);
 perform pg_temp.incident_check(public.multiplayer_arena_status_rank()=17,'fresh rank cache avoids recalculation');
 perform pg_temp.incident_check((select refreshed_at=first_stamp from public.multiplayer_arena_status_cache),'cache read does not write');
 update public.multiplayer_arena_status_cache set refreshed_at=now()-interval '61 seconds';
 perform public.multiplayer_arena_status_rank();
 perform pg_temp.incident_check((select refreshed_at>first_stamp from public.multiplayer_arena_status_cache),'expired cache refreshes');
end $$;
rollback;
