-- On 2026-10-18 players also played Weekend League rooms from 00:00 to 9:55 in Brasília, while
-- Season 5 was open. 0155 kept these rooms in Season 4, because the edition ranking reads
-- season_started_at. This migration moves them to Season 5 too, so their points add to the
-- Season 5 totals. The closed Season 4 snapshot keeps them.
--
-- weekend_league_ranking now reads the original start from multiplayer_result_season_moves, so
-- the ranking of the edition (weekend-20261016) does not change.
begin;

-- Previous definition: 0143. The window reads the original start of a moved result.
create or replace function public.weekend_league_ranking(p_event_id text)
returns table(rank bigint, user_id uuid, display_name text, total_points bigint, titles bigint, rooms_played bigint, is_member boolean, is_patron boolean)
language sql
stable
security definer
set search_path to 'public'
as $function$
 with ranked as (
   select r.*,rank() over(partition by r.room_id order by r.final_rank)::integer human_rank
   from public.multiplayer_results r join public.weekend_league_events e on e.id=r.weekend_event_id
   left join public.multiplayer_result_season_moves moves on moves.result_id=r.id
   where e.id=p_event_id and r.competition='weekend' and r.server_verified is true and r.engine_version>=2 and r.human_count>=4
     and coalesce(moves.original_season_started_at,r.season_started_at)>=e.starts_at
     and coalesce(moves.original_season_started_at,r.season_started_at)<e.ends_at
 ), scored as (
   select ranked.*, (public.multiplayer_v4_result_score(human_rank,human_count,final_rank,wins,draws,losses,gf,ga,camp_pts,camp_max_pts,top_scorer,top_assister,best_squad)) * coalesce(ranked.weekend_points_multiplier, 1::numeric) raw_points from ranked
 ), totals as (
   select user_id,floor(sum(raw_points))::bigint points,count(*) filter(where final_rank=1) titles,count(*) rooms,min(created_at) first_result from scored group by user_id
 ), profiles as (
   select distinct on(user_id) user_id,display_name from scored order by user_id,created_at desc,id desc
 ) select row_number() over(order by t.points desc,t.titles desc,t.rooms asc,t.first_result asc,t.user_id),t.user_id,p.display_name,t.points,t.titles,t.rooms,coalesce(public.is_member(account),false),coalesce(public.is_patron(account),false)
 from totals t join profiles p using(user_id) left join public.profiles account on account.id=t.user_id;
$function$;

with moved as (
  select results.id, results.season_started_at
  from public.multiplayer_results results
  where coalesce(results.season_started_at, results.created_at) >= '2026-10-18T03:00:00Z'
    and coalesce(results.season_started_at, results.created_at) < '2026-10-18T12:55:00Z'
    and results.daily_challenge_key is null
    and not exists (
      select 1 from public.multiplayer_result_season_moves moves where moves.result_id = results.id
    )
)
insert into public.multiplayer_result_season_moves (result_id, original_season_started_at, moved_season_started_at)
select moved.id, moved.season_started_at, '2026-10-19T03:00:00Z'
from moved
on conflict (result_id) do nothing;

update public.multiplayer_results results
set season_started_at = moves.moved_season_started_at
from public.multiplayer_result_season_moves moves
where moves.result_id = results.id
  and results.season_started_at is distinct from moves.moved_season_started_at;

select public.refresh_multiplayer_profile_season_cache();

commit;
