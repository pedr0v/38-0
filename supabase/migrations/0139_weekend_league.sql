-- Liga do Fim de Semana: server-owned queue, immutable Patron snapshot and one overall winner.
do $$
begin
  -- Validate the wider constraints before the name swap.
  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_competition_check_v2;
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_competition_check_v2 check (
      competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'weekend')
    ) not valid;
  alter table public.multiplayer_rooms
    validate constraint multiplayer_rooms_competition_check_v2;

  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_check_v2;
  alter table public.multiplayer_rooms
    add constraint multiplayer_rooms_check_v2 check (
      (competition = 'weekend' and capacity = 32 and league = 'brasileirao' and mode = 'copadobrasil') or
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
  alter table public.multiplayer_rooms
    validate constraint multiplayer_rooms_check_v2;

  alter table public.multiplayer_results
    drop constraint if exists multiplayer_results_competition_check_v2;
  alter table public.multiplayer_results
    add constraint multiplayer_results_competition_check_v2 check (
      competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'weekend')
    ) not valid;
  alter table public.multiplayer_results
    validate constraint multiplayer_results_competition_check_v2;

  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_competition_check;
  alter table public.multiplayer_rooms
    rename constraint multiplayer_rooms_competition_check_v2 to multiplayer_rooms_competition_check;
  alter table public.multiplayer_rooms
    drop constraint if exists multiplayer_rooms_check;
  alter table public.multiplayer_rooms
    rename constraint multiplayer_rooms_check_v2 to multiplayer_rooms_check;
  alter table public.multiplayer_results
    drop constraint if exists multiplayer_results_competition_check;
  alter table public.multiplayer_results
    rename constraint multiplayer_results_competition_check_v2 to multiplayer_results_competition_check;
end $$;


create or replace function public.multiplayer_passport_status()
returns table (
  family text,
  best_points bigint,
  second_points bigint,
  third_points bigint,
  contribution_points bigint,
  rooms_played bigint,
  titles bigint,
  normal_completed boolean,
  encyclopedia_completed boolean,
  stars_completed boolean,
  completed boolean,
  mastered boolean,
  season_key text,
  season_ends_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select auth.uid() as user_id,
      season_window.season_start,
      season_window.season_end,
      season_window.season_key
    from public.multiplayer_current_season_window() season_window
  ), families(family) as (
    values
      ('worldcup'), ('worldcup2026'),
      ('brasileirao'), ('brasileirao2026'), ('brasileirao_knockout'), ('copadobrasil'),
      ('english'), ('champions'), ('libertadores'), ('euro'), ('copaamerica'), ('clubworldcup'), ('weekend')
  ), room_ranked_results as (
    select results.*,
      rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank,
      results.competition as family
    from public.multiplayer_results results cross join params
    where coalesce(results.season_started_at, results.created_at) >= params.season_start
      and coalesce(results.season_started_at, results.created_at) < params.season_end
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ), own_scored as (
    select room_ranked_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points
    from room_ranked_results cross join params
    where params.user_id is not null
      and room_ranked_results.user_id = params.user_id
  ), grouped_families as (
    select own_scored.family,
      array_agg(own_scored.raw_points order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as scores,
      array_agg(own_scored.stars order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as stars_flags,
      array_agg(own_scored.encyclopedia order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as encyclopedia_flags,
      count(*)::bigint as rooms_played,
      count(*) filter (where own_scored.final_rank = 1)::bigint as titles
    from own_scored
    group by own_scored.family
  ), totals as (
    select grouped_families.family,
      floor(coalesce(grouped_families.scores[1], 0::numeric))::bigint as best_points,
      floor(coalesce(grouped_families.scores[2], 0::numeric))::bigint as second_points,
      floor(coalesce(grouped_families.scores[3], 0::numeric))::bigint as third_points,
      floor(decay.contribution_points)::bigint as contribution_points,
      grouped_families.rooms_played,
      grouped_families.titles,
      decay.normal_completed,
      decay.encyclopedia_completed,
      decay.stars_completed
    from grouped_families
    cross join lateral public.multiplayer_decay_portfolio(
      grouped_families.scores,
      grouped_families.stars_flags,
      grouped_families.encyclopedia_flags
    ) decay
  )
  select families.family,
    coalesce(totals.best_points, 0)::bigint,
    coalesce(totals.second_points, 0)::bigint,
    coalesce(totals.third_points, 0)::bigint,
    coalesce(totals.contribution_points, 0)::bigint,
    coalesce(totals.rooms_played, 0)::bigint,
    coalesce(totals.titles, 0)::bigint,
    coalesce(totals.normal_completed, false),
    coalesce(totals.encyclopedia_completed, false),
    coalesce(totals.stars_completed, false),
    coalesce(totals.rooms_played, 0) >= 1,
    coalesce(totals.normal_completed, false)
      and coalesce(totals.encyclopedia_completed, false)
      and coalesce(totals.stars_completed, false),
    params.season_key,
    params.season_end
  from families cross join params
  left join totals using (family)
  where params.user_id is not null
  order by case families.family
    when 'worldcup' then 1
    when 'worldcup2026' then 2
    when 'brasileirao' then 3
    when 'brasileirao2026' then 4
    when 'brasileirao_knockout' then 5
    when 'copadobrasil' then 6
    when 'english' then 7
    when 'champions' then 8
    when 'libertadores' then 9
    when 'euro' then 10
    when 'copaamerica' then 11
    when 'clubworldcup' then 12
    when 'weekend' then 13
    end;
$$;


-- Keep closed Passport seasons on the rules that existed while they were active.
-- S1 and S2 had ten competitions; Copa America and Club World Cup join in S3.

create or replace function public.multiplayer_season_ranking_rows_for_window(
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
  season_ends_at timestamptz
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
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points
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
      count(*) filter (where mastered and family <> 'weekend') = params.required_families as passport_complete,
      floor(
        sum(family_points)::numeric
        * case
            when count(*) filter (where mastered and family <> 'weekend') = params.required_families then 1.10::numeric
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
    params.season_end as season_ends_at
  from portfolio
  join latest_profile on latest_profile.user_id = portfolio.user_id
  cross join params;
$$;

revoke all on function public.multiplayer_season_ranking_rows_for_window(
  timestamptz, timestamptz, text
) from public, anon, authenticated;

-- The Passport is private account progress. Reassert the access contract while
-- repairing the function used by the public season leaderboard.
revoke execute on function public.multiplayer_passport_status() from public, anon;
grant execute on function public.multiplayer_passport_status() to authenticated;

create table public.weekend_league_events (
  id text primary key check (id ~ '^[a-z0-9_-]{1,40}$'),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  patron_cutoff_at timestamptz not null,
  settled_at timestamptz,
  enabled boolean not null default true,
  check (starts_at < ends_at and patron_cutoff_at <= ends_at)
);
create table public.weekend_league_entries (
  event_id text not null references public.weekend_league_events(id),
  user_id uuid not null references auth.users(id) on delete cascade,
  entered_at timestamptz not null default now(),
  primary key (event_id, user_id)
);
create table public.weekend_league_patron_snapshot (
  event_id text not null references public.weekend_league_events(id),
  user_id uuid not null references auth.users(id) on delete cascade,
  eligible boolean not null,
  captured_at timestamptz not null default now(),
  primary key (event_id, user_id)
);
create table public.weekend_league_rewards (
  event_id text primary key references public.weekend_league_events(id),
  user_id uuid not null references auth.users(id),
  reward text not null check (reward in ('member_month','patron_month','pix_50')),
  granted_at timestamptz not null default now(),
  pix_paid_at timestamptz
);
alter table public.multiplayer_results add column weekend_event_id text references public.weekend_league_events(id);
create index multiplayer_results_weekend_idx on public.multiplayer_results(weekend_event_id, user_id) where weekend_event_id is not null;
create index multiplayer_rooms_weekend_idx on public.multiplayer_rooms((settings->>'weekendEventId'), status) where competition = 'weekend';

alter table public.weekend_league_events enable row level security;
alter table public.weekend_league_entries enable row level security;
alter table public.weekend_league_patron_snapshot enable row level security;
alter table public.weekend_league_rewards enable row level security;
revoke all on public.weekend_league_events, public.weekend_league_entries, public.weekend_league_patron_snapshot, public.weekend_league_rewards from public, anon, authenticated;
grant all on public.weekend_league_events, public.weekend_league_entries, public.weekend_league_patron_snapshot, public.weekend_league_rewards to service_role;

-- Pilot: queue opens on release Friday. 15:00 Saturday is ONLY the Patron snapshot.
insert into public.weekend_league_events(id, starts_at, ends_at, patron_cutoff_at, enabled)
values ('weekend-001', '2026-10-02 00:00:00-03', '2026-10-04 21:00:00-03', '2026-10-03 15:00:00-03', false);

-- Activate only after the approved release. Retries preserve the original opening time.
create function public.activate_weekend_pilot() returns timestamptz
language plpgsql security definer set search_path=public as $$
declare e public.weekend_league_events%rowtype;
begin
 select * into strict e from public.weekend_league_events where id='weekend-001' for update;
 if e.enabled then return e.starts_at; end if;
 if clock_timestamp() >= e.ends_at then raise exception 'weekend-pilot-expired'; end if;
 update public.weekend_league_events set starts_at=clock_timestamp(),enabled=true
 where id=e.id returning starts_at into e.starts_at;
 return e.starts_at;
end $$;
revoke all on function public.activate_weekend_pilot() from public,anon,authenticated;
grant execute on function public.activate_weekend_pilot() to service_role;

create function public.claim_weekend_league_notice(p_campaign text) returns boolean
language plpgsql security definer set search_path=public as $$
declare inserted integer;
begin
 if auth.uid() is null or not exists(select 1 from public.weekend_league_events
   where id=p_campaign and enabled and starts_at<=now() and ends_at>now()) then return false; end if;
 insert into public.membership_promo_notices(user_id,campaign) values(auth.uid(),p_campaign) on conflict do nothing;
 get diagnostics inserted=row_count;
 return inserted=1;
end $$;
revoke all on function public.claim_weekend_league_notice(text) from public,anon;
grant execute on function public.claim_weekend_league_notice(text) to authenticated;


-- Maintain the snapshot until its deadline, then freeze it. Late upgrades cannot rewrite it.
-- Installing after the cutoff intentionally cannot reconstruct historical eligibility.
create function public.capture_weekend_patron() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.weekend_league_patron_snapshot(event_id,user_id,eligible,captured_at)
  select e.id,new.id,
    coalesce(new.paid and (new.paid_until is null or new.paid_until > e.patron_cutoff_at)
      and new.patron_until > e.patron_cutoff_at,false), clock_timestamp()
  from public.weekend_league_events e where clock_timestamp() <= e.patron_cutoff_at
  on conflict (event_id,user_id) do update set eligible=excluded.eligible,captured_at=excluded.captured_at;
  return new;
end $$;
revoke all on function public.capture_weekend_patron() from public,anon,authenticated;
create trigger weekend_patron_snapshot after insert or update of paid,paid_until,patron_until on public.profiles
for each row execute function public.capture_weekend_patron();
insert into public.weekend_league_patron_snapshot(event_id,user_id,eligible)
select e.id,p.id,coalesce(p.paid and (p.paid_until is null or p.paid_until>e.patron_cutoff_at)
 and p.patron_until>e.patron_cutoff_at,false)
from public.weekend_league_events e cross join public.profiles p where now() <= e.patron_cutoff_at;

create function public.enter_weekend_league(
 p_user_id uuid,p_display_name text,p_token_hash text,p_is_member boolean,p_is_admin boolean,p_engine_version integer
) returns jsonb language plpgsql security definer set search_path=public as $$
declare e public.weekend_league_events%rowtype; r public.multiplayer_rooms%rowtype;
 p public.multiplayer_players%rowtype;
begin
 select * into e from public.weekend_league_events where enabled and starts_at<=now() and ends_at>now() and settled_at is null order by starts_at desc limit 1;
 if not found then raise exception 'weekend-closed'; end if;
 perform pg_advisory_xact_lock(hashtext('weekend-queue:'||e.id));
 -- Resume an existing seat, even after kickoff. Retry cannot enroll twice or open another lobby.
 select rooms.* into r from public.multiplayer_rooms rooms join public.multiplayer_players players on players.room_id=rooms.id
 where rooms.settings->>'weekendEventId'=e.id and rooms.status<>'finished'
   and players.auth_user_id=p_user_id and not players.is_cpu and players.draft_status<>'left'
 order by rooms.created_at limit 1 for update of rooms;
 if found then
   update public.multiplayer_players set guest_token_hash=p_token_hash,last_seen_at=now()
   where room_id=r.id and auth_user_id=p_user_id and draft_status<>'left' returning * into p;
 else
   select rooms.* into r from public.multiplayer_rooms rooms
   where rooms.competition='weekend' and rooms.settings->>'weekendEventId'=e.id and rooms.status='lobby'
     and rooms.engine_version=p_engine_version
     and (select count(*) from public.multiplayer_players pp where pp.room_id=rooms.id and not pp.is_cpu and pp.draft_status<>'left')<32
   order by rooms.created_at limit 1 for update;
   if not found then
     insert into public.multiplayer_rooms(code,visibility,competition,league,mode,capacity,seed,engine_version,settings)
     values (upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)),'public','weekend','brasileirao','copadobrasil',32,
       floor(random()*2147483647)::integer,p_engine_version,
       jsonb_build_object('weekendEventId',e.id,'stars',random()<0.5,'encyclopedia',random()<0.5,'roundSpeed','fast','formationId','4-3-3')) returning * into r;
   end if;
   select * into p from public.claim_multiplayer_room_seat(r.id,p_user_id,p_display_name,'4-3-3',p_token_hash,p_is_member,p_is_admin,now());
 end if;
 insert into public.weekend_league_entries(event_id,user_id) values(e.id,p_user_id) on conflict do nothing;
 return jsonb_build_object('code',r.code,'playerId',p.id);
end $$;
revoke all on function public.enter_weekend_league(uuid,text,text,boolean,boolean,integer) from public,anon,authenticated;
grant execute on function public.enter_weekend_league(uuid,text,text,boolean,boolean,integer) to service_role;

create function public.weekend_league_ranking(p_event_id text)
returns table(rank bigint,user_id uuid,display_name text,total_points bigint,titles bigint,rooms_played bigint,is_member boolean,is_patron boolean)
language sql stable security definer set search_path=public as $$
 with ranked as (
   select r.*,rank() over(partition by r.room_id order by r.final_rank)::integer human_rank
   from public.multiplayer_results r join public.weekend_league_events e on e.id=r.weekend_event_id
   where e.id=p_event_id and r.competition='weekend' and r.server_verified is true and r.engine_version>=2 and r.human_count>=4
     and r.season_started_at>=e.starts_at and r.season_started_at<e.ends_at
 ), scored as (
   select ranked.*, public.multiplayer_v4_result_score(human_rank,human_count,final_rank,wins,draws,losses,gf,ga,camp_pts,camp_max_pts,top_scorer,top_assister,best_squad) raw_points from ranked
 ), totals as (
   select user_id,floor(sum(raw_points))::bigint points,count(*) filter(where final_rank=1) titles,count(*) rooms,min(created_at) first_result from scored group by user_id
 ), profiles as (
   select distinct on(user_id) user_id,display_name from scored order by user_id,created_at desc,id desc
 ) select row_number() over(order by t.points desc,t.titles desc,t.rooms asc,t.first_result asc,t.user_id),t.user_id,p.display_name,t.points,t.titles,t.rooms,coalesce(public.is_member(account),false),coalesce(public.is_patron(account),false)
 from totals t join profiles p using(user_id) left join public.profiles account on account.id=t.user_id;
$$;
revoke all on function public.weekend_league_ranking(text) from public,anon,authenticated;
grant execute on function public.weekend_league_ranking(text) to service_role;

-- Settlement and grants share one transaction. One event => one reward, including retries.
-- Wait for every room started before closing to finish and persist its results.
create function public.settle_weekend_league(p_event_id text) returns boolean
language plpgsql security definer set search_path=public as $$
declare e public.weekend_league_events%rowtype; winner uuid; prize text; p public.profiles%rowtype; until_at timestamptz;
begin
 select * into e from public.weekend_league_events where id=p_event_id for update;
 if not found or not e.enabled or now()<e.ends_at or e.settled_at is not null then return false; end if;
 if exists(select 1 from public.multiplayer_rooms r where r.settings->>'weekendEventId'=e.id
   and r.started_at<e.ends_at and (r.status<>'finished' or not exists(select 1 from public.multiplayer_results res where res.room_id=r.id))) then return false; end if;
 select user_id into winner from public.weekend_league_ranking(e.id) where rank=1;
 if winner is null then return false; end if;
 insert into public.profiles(id) values(winner) on conflict do nothing;
 select * into p from public.profiles where id=winner for update;
 prize:=case when exists(select 1 from public.weekend_league_patron_snapshot s where s.event_id=e.id and s.user_id=winner and s.eligible)
   then 'pix_50' when public.is_member(p) then 'patron_month' else 'member_month' end;
 insert into public.weekend_league_rewards(event_id,user_id,reward) values(e.id,winner,prize);
 if prize='patron_month' then
   until_at:=case when p.patron_until=public.membership_lifetime_until() then p.patron_until else greatest(now(),coalesce(p.patron_until,now()))+interval '1 month' end;
   update public.profiles set paid=true,patron_until=until_at,
     paid_until=case when paid and paid_until is null then null else greatest(coalesce(paid_until,now()),until_at) end where id=winner;
 elsif prize='member_month' then
   update public.profiles set paid=true,paid_until=greatest(now(),coalesce(paid_until,now()))+interval '1 month' where id=winner;
 end if;
 insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank)
 values(winner,'weekend_champion',e.id,1) on conflict do nothing;
 update public.weekend_league_events set settled_at=now() where id=e.id;
 return true;
end $$;
revoke all on function public.settle_weekend_league(text) from public,anon,authenticated;
grant execute on function public.settle_weekend_league(text) to service_role;

-- Preserve older room versions while preparing the coordinated v7 rollout.
-- Support the outgoing v5 rooms during the coordinated engine v6 rollout.
-- A later migration can retire v5 after its active rooms drain.

create or replace function public.multiplayer_presence_beat_unbudgeted(
  p_room_id uuid,
  p_player_id uuid,
  p_token_hash text,
  p_idle boolean,
  p_idle_for_ms integer,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_joined record;
  v_readiness record;
  v_room public.multiplayer_rooms%rowtype;
  v_ready_room public.multiplayer_rooms%rowtype;
  v_player public.multiplayer_players%rowtype;
  v_idle_for_ms integer;
  v_last_seen_at timestamptz;
  v_after_online integer := 0;
  v_min_humans integer;
  v_lobby_ready_changed boolean := false;
  v_settle_due boolean;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_room_id is null or p_player_id is null or nullif(p_token_hash, '') is null
     or p_now is null then
    raise exception 'invalid-session' using errcode = '22023';
  end if;

  select room as room_row, player as player_row
  into v_joined
  from public.multiplayer_rooms room
  join public.multiplayer_players player on player.room_id = room.id
  where room.id = p_room_id
    and player.id = p_player_id
    and player.guest_token_hash = p_token_hash
    and player.is_cpu = false;
  if not found then
    raise exception 'player-not-found' using errcode = 'P0002';
  end if;
  v_room := v_joined.room_row;
  v_player := v_joined.player_row;
  if v_room.engine_version not in (5, 6, 7) then
    raise exception 'room-engine-version-mismatch' using errcode = '40001';
  end if;
  if v_player.draft_status = 'left' then
    if v_player.slot_number > v_room.capacity then
      raise exception 'draft-abandoned' using errcode = '40001';
    end if;
    raise exception 'player-left' using errcode = '40001';
  end if;

  -- Reference elapsed milliseconds follow the TypeScript helper.
  -- Active inputs 0, 1, 90000, and 600000 use 0.
  -- Idle inputs -1, 0, 89999, 90000, 120000, and 599999 use 91000.
  -- Idle inputs 600000 and 900000 use 181000.
  v_idle_for_ms := greatest(0, least(coalesce(p_idle_for_ms, 0), 600000));
  v_last_seen_at := case
    when coalesce(p_idle, false) is not true then p_now
    when v_idle_for_ms >= 600000 then p_now - interval '181 seconds'
    else p_now - interval '91 seconds'
  end;
  v_settle_due := coalesce(p_idle, false) and v_idle_for_ms >= 600000;
  v_min_humans := public.multiplayer_room_min_humans(v_room.settings);

  insert into public.multiplayer_presence (
    player_id,
    room_id,
    last_seen_at,
    idle,
    updated_at
  ) values (
    p_player_id,
    p_room_id,
    v_last_seen_at,
    coalesce(p_idle, false),
    p_now
  )
  on conflict (player_id) do update
  set room_id = excluded.room_id,
      last_seen_at = excluded.last_seen_at,
      idle = excluded.idle,
      updated_at = excluded.updated_at;

  if v_room.status = 'lobby' then
    select count(*) into v_after_online
    from public.multiplayer_players player
    left join public.multiplayer_presence presence on presence.player_id = player.id
    where player.room_id = p_room_id
      and player.is_cpu = false
      and player.draft_status <> 'left'
      and case
        when presence.updated_at >= player.last_seen_at then presence.last_seen_at
        else player.last_seen_at
      end >= p_now - interval '90 seconds';

    if (
         nullif(coalesce(v_room.settings, '{}'::jsonb)->>'lobbyReadyAt', '')
           is not null
       ) is distinct from (v_after_online >= v_min_humans) then
      perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
      select ready.room as room_row, ready.changed as changed
      into v_readiness
      from public.set_multiplayer_lobby_readiness(
        p_room_id,
        p_now,
        v_min_humans
      ) ready;
      v_ready_room := v_readiness.room_row;
      v_lobby_ready_changed := v_readiness.changed;
      v_room := v_ready_room;
    end if;
  end if;

  return jsonb_build_object(
    'status', v_room.status,
    'lobby_ready_changed', v_lobby_ready_changed,
    'settle_due', v_settle_due
  );
end;
$$;

revoke all on function public.multiplayer_presence_beat_unbudgeted(
  uuid, uuid, text, boolean, integer, timestamptz
) from public, anon, authenticated, service_role;

create or replace function public.list_public_multiplayer_rooms(p_now timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with lobby_candidates as (
    select room.*, 'lobby'::text as list_kind
    from public.multiplayer_rooms room
    where room.visibility = 'public'
      and room.engine_version in (5, 6, 7)
      and room.status = 'lobby'
    order by room.created_at desc
    limit 20
  ),
  active_candidates as (
    select room.*, 'active'::text as list_kind
    from public.multiplayer_rooms room
    where room.visibility = 'public'
      and room.engine_version in (5, 6, 7)
      and room.status in ('drafting', 'ready', 'live')
    order by room.updated_at desc
    limit 20
  ),
  candidates as (
    select * from lobby_candidates
    union all
    select * from active_candidates
  ),
  counted as (
    select candidate.*,
      coalesce(humans.human_count, 0)::integer as human_count,
      coalesce(humans.online_humans, 0)::integer as online_humans,
      host.display_name as host_name,
      coalesce(host.is_member, false) as host_is_member,
      coalesce(host.is_admin, false) as host_is_admin,
      public.multiplayer_room_daily_challenge(candidate.settings) as daily_challenge
    from candidates candidate
    left join lateral (
      select
        count(*)::integer as human_count,
        count(*) filter (
          where case
            when presence.updated_at >= player.last_seen_at then presence.last_seen_at
            else player.last_seen_at
          end >= p_now - case
            when candidate.status = 'lobby' then interval '90 seconds'
            else interval '3 minutes'
          end
        )::integer as online_humans
      from public.multiplayer_players player
      left join public.multiplayer_presence presence on presence.player_id = player.id
      where player.room_id = candidate.id
        and player.is_cpu = false
        and player.draft_status <> 'left'
    ) humans on true
    left join lateral (
      select player.display_name, player.is_member, player.is_admin
      from public.multiplayer_players player
      where player.id = candidate.host_player_id
        and player.room_id = candidate.id
        and player.is_cpu = false
        and player.draft_status <> 'left'
      limit 1
    ) host on true
  ),
  shaped as (
    select counted.list_kind,
      counted.online_humans,
      counted.updated_at,
      jsonb_build_object(
        'room', jsonb_build_object(
          'id', counted.id,
          'code', counted.code,
          'competition', counted.competition,
          'capacity', counted.capacity,
          'status', counted.status,
          'settings', jsonb_build_object(
            'lobbyReadyAt', nullif(btrim(counted.settings->>'lobbyReadyAt'), ''),
            'stars', coalesce(counted.settings->'stars' = 'true'::jsonb, false),
            'encyclopedia', coalesce(
              counted.settings->'encyclopedia' = 'true'::jsonb,
              false
            ),
            'dailyChallenge', counted.daily_challenge
          ),
          'updated_at', counted.updated_at
        ),
        'humanCount', counted.human_count,
        'onlineHumans', counted.online_humans,
        'memberRoom', coalesce(
          counted.settings->'memberRoom' = 'true'::jsonb,
          false
        ) or counted.host_is_member,
        'hostName', counted.host_name,
        'hostIsMember', counted.host_is_member,
        'hostIsAdmin', counted.host_is_admin
      ) as summary
    from counted
    where (counted.list_kind = 'lobby' and counted.online_humans > 0)
      or (
        counted.list_kind = 'active'
        and (
          counted.online_humans > 0
          or counted.settings ? 'draftInitialization'
        )
      )
  )
  select jsonb_build_object(
    'rooms', coalesce(
      jsonb_agg(shaped.summary order by shaped.online_humans desc, shaped.updated_at desc)
        filter (where shaped.list_kind = 'lobby'),
      '[]'::jsonb
    ),
    'activeRooms', coalesce(
      jsonb_agg(shaped.summary order by shaped.online_humans desc, shaped.updated_at desc)
        filter (where shaped.list_kind = 'active'),
      '[]'::jsonb
    )
  )
  from shaped;
$$;

revoke all on function public.list_public_multiplayer_rooms(timestamptz)
  from public, anon, authenticated;
grant execute on function public.list_public_multiplayer_rooms(timestamptz)
  to service_role;

create or replace function public.reconcile_stale_public_multiplayer_rooms(
  p_now timestamptz
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room record;
  v_reconciled integer := 0;
begin
  if p_now is null then
    raise exception 'invalid-reconcile-time' using errcode = '22023';
  end if;

  -- Cron has no request JWT. This local claim lets the service-only RPC validate this call.
  perform set_config('request.jwt.claim.role', 'service_role', true);
  for v_room in
    with lobby_candidates as (
      select room.*
      from public.multiplayer_rooms room
      where room.visibility = 'public'
        and room.engine_version in (5, 6, 7)
        and room.status = 'lobby'
      order by room.created_at desc
      limit 20
    ), active_candidates as (
      select room.*
      from public.multiplayer_rooms room
      where room.visibility = 'public'
        and room.engine_version in (5, 6, 7)
        and room.status in ('drafting', 'ready', 'live')
      order by room.updated_at desc
      limit 20
    ), candidates as (
      select * from lobby_candidates
      union all
      select * from active_candidates
    )
    select candidate.id,
      public.multiplayer_room_min_humans(candidate.settings) as min_humans
    from candidates candidate
    left join lateral (
      select count(*) filter (
        where case
          when presence.updated_at >= player.last_seen_at then presence.last_seen_at
          else player.last_seen_at
        end >= p_now - case
          when candidate.status = 'lobby' then interval '90 seconds'
          else interval '3 minutes'
        end
      )::integer as online_humans
      from public.multiplayer_players player
      left join public.multiplayer_presence presence on presence.player_id = player.id
      where player.room_id = candidate.id
        and player.is_cpu = false
        and player.draft_status <> 'left'
    ) humans on true
    where (
        (candidate.status = 'lobby' and coalesce(humans.online_humans, 0) = 0)
        or (
          candidate.status in ('drafting', 'ready', 'live')
          and not (candidate.settings ? 'draftInitialization')
        )
      )
    order by candidate.updated_at
  loop
    perform public.reconcile_multiplayer_room_presence(
      v_room.id,
      p_now - interval '3 minutes',
      p_now - interval '90 seconds',
      p_now,
      null,
      v_room.min_humans
    );
    v_reconciled := v_reconciled + 1;
  end loop;
  return v_reconciled;
end;
$$;

revoke all on function public.reconcile_stale_public_multiplayer_rooms(timestamptz)
  from public, anon, authenticated;
grant execute on function public.reconcile_stale_public_multiplayer_rooms(timestamptz)
  to service_role;

create or replace function public.prune_multiplayer_rooms(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_incompatible integer := 0;
  v_abandoned integer := 0;
  v_deleted integer := 0;
begin
  if p_now is null then
    raise exception 'invalid-prune-time' using errcode = '22023';
  end if;

  with targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.engine_version not in (5, 6, 7)
      and room.status in ('lobby', 'drafting', 'ready', 'live')
    order by room.updated_at
    limit 100
    for update skip locked
  )
  update public.multiplayer_rooms room
  set status = 'finished',
      host_player_id = null,
      live_state = null,
      settings = '{}'::jsonb,
      updated_at = p_now
  from targets
  where room.id = targets.id;
  get diagnostics v_incompatible = row_count;

  with targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.status in ('lobby', 'drafting', 'ready', 'live')
      and room.updated_at < p_now - interval '6 hours'
    order by room.updated_at
    limit 100
    for update skip locked
  )
  update public.multiplayer_rooms room
  set status = 'finished',
      host_player_id = null,
      live_state = null,
      settings = '{}'::jsonb,
      updated_at = p_now
  from targets
  where room.id = targets.id;
  get diagnostics v_abandoned = row_count;

  with targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.status = 'finished'
      and room.updated_at < p_now - interval '5 minutes'
    order by room.updated_at
    limit 100
    for update skip locked
  )
  -- Room deletion cascades to players, presence, and chat.
  delete from public.multiplayer_rooms room
  using targets
  where room.id = targets.id;
  get diagnostics v_deleted = row_count;

  return jsonb_build_object(
    'incompatible_closed', v_incompatible,
    'abandoned_closed', v_abandoned,
    'finished_deleted', v_deleted
  );
end;
$$;

revoke all on function public.prune_multiplayer_rooms(timestamptz)
  from public, anon, authenticated;
grant execute on function public.prune_multiplayer_rooms(timestamptz)
  to service_role;


-- Prepare the next regular edition ahead of Friday 08:00, keeping its Patron snapshot
-- current until opening. Pilot cutoff is the explicit Saturday exception above.
create function public.maintain_weekend_league() returns void
language plpgsql security definer set search_path=public as $$
declare next_start timestamptz; event_key text; created_key text; closed record;
begin
 next_start:=(date_trunc('week',now() at time zone 'America/Sao_Paulo')+interval '4 days 8 hours') at time zone 'America/Sao_Paulo';
 if next_start<=now() then next_start:=next_start+interval '7 days'; end if;
 -- Skip the pilot's Friday: it has a deliberately later opening and cutoff.
 if (next_start at time zone 'America/Sao_Paulo')::date='2026-10-02'::date then next_start:=next_start+interval '7 days'; end if;
 event_key:='weekend-'||to_char(next_start at time zone 'America/Sao_Paulo','YYYYMMDD');
 insert into public.weekend_league_events(id,starts_at,ends_at,patron_cutoff_at)
 values(event_key,next_start,next_start+interval '2 days 13 hours',next_start)
 on conflict do nothing returning id into created_key;
 if created_key is not null then
   insert into public.weekend_league_patron_snapshot(event_id,user_id,eligible)
   select created_key,p.id,coalesce(p.paid and (p.paid_until is null or p.paid_until>next_start) and p.patron_until>next_start,false)
   from public.profiles p;
 end if;
 update public.multiplayer_rooms r set status='finished',updated_at=now()
 from public.weekend_league_events e where r.settings->>'weekendEventId'=e.id and r.status='lobby' and e.ends_at<=now();
 for closed in select id from public.weekend_league_events where ends_at<=now() and settled_at is null loop
   perform public.settle_weekend_league(closed.id);
 end loop;
end $$;
revoke all on function public.maintain_weekend_league() from public,anon,authenticated;
grant execute on function public.maintain_weekend_league() to service_role;
select public.maintain_weekend_league();
select cron.schedule('maintain-weekend-league','* * * * *',$cron$select public.maintain_weekend_league();$cron$);

create or replace function public.multiplayer_overall_ranking(
  period text default 'all',
  limit_n integer default 20,
  caller uuid default null,
  offset_n integer default 0
)
returns table (
  rank bigint,
  user_id uuid,
  user_key text,
  display_name text,
  is_member boolean,
  total_points bigint,
  titles bigint,
  rooms_played bigint
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case when coalesce($1, 'all') in ('all', 'month', 'week', 'day') then coalesce($1, 'all') else 'all' end as period_name,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank
    from public.multiplayer_results results
    where results.engine_version >= 2
      and results.human_count is not null
  ),
  post_cutoff_eligible as (
    select results.*,
      date_trunc('week', results.created_at at time zone 'America/Sao_Paulo') as scoring_week,
      case
        -- v3 scores the player's finish among the humans who joined.
        when results.created_at >= '2026-07-31T23:00:00Z'::timestamptz then
          public.multiplayer_result_points(results.human_rank)::numeric
            * 30::numeric
            * v3.human_factor
            * v3.quality_multiplier
            * case
                when v3.aproveitamento = 1::numeric and results.final_rank = 1 then 1.20::numeric
                when results.losses = 0
                  and coalesce(results.wins, 0) + coalesce(results.draws, 0) + coalesce(results.losses, 0) > 0
                  then 1.05::numeric
                else 1::numeric
              end
            + case when results.top_scorer is true then 4::numeric * v3.human_factor else 0::numeric end
            + case when results.top_assister is true then 3::numeric * v3.human_factor else 0::numeric end
            + case when results.best_squad is true then 2::numeric * v3.human_factor else 0::numeric end
        else
          -- Keep this capacity CASE in sync with ROOM_SIZES in supabase/functions/multiplayer-room/index.ts.
          public.multiplayer_result_points(results.final_rank)::numeric
            * 30::numeric
            * power(
                least(
                  greatest(results.human_count - 1, 0)::numeric
                    / greatest(
                        (case results.competition
                          when 'worldcup' then 48
                          when 'worldcup2026' then 48
                          when 'brasileirao' then 20
                          when 'brasileirao_knockout' then 26
                          when 'copadobrasil' then 64
                          when 'brasileirao2026' then 20
                          when 'english' then 20
                          when 'champions' then 36
                          when 'libertadores' then 32
                          when 'euro' then 24
                          when 'copaamerica' then 16
                          when 'clubworldcup' then 32
                          when 'weekend' then 32
                          else 48
                        end) - 1,
                        1
                      )::numeric,
                  1::numeric
                ),
                2::numeric
              )
      end as raw_points
    from ranked_results results
    cross join lateral (
      select
        least(results.human_count - 1, 19)::numeric / 19::numeric
          + 0.5::numeric * greatest(results.human_count - 20, 0)::numeric / 28::numeric as human_factor,
        case
          when results.camp_pts is null
            or results.camp_max_pts is null
            or results.camp_max_pts <= 0
            or results.wins is null
            or results.draws is null
            or results.losses is null
            or results.gf is null
            or results.ga is null
            or results.wins + results.draws + results.losses <= 0
            then 1::numeric
          else 0.85::numeric
            + 0.25::numeric * least(greatest(
                results.camp_pts::numeric / nullif(results.camp_max_pts, 0),
                0::numeric
              ), 1::numeric)
            + 0.03::numeric * least(greatest(
                (results.gf - results.ga)::numeric
                  / nullif(results.wins + results.draws + results.losses, 0),
                -1.5::numeric
              ), 1.5::numeric) / 1.5::numeric
        end as quality_multiplier,
        case
          when results.camp_pts is null or results.camp_max_pts is null or results.camp_max_pts <= 0 then null::numeric
          else least(greatest(
            results.camp_pts::numeric / nullif(results.camp_max_pts, 0),
            0::numeric
          ), 1::numeric)
        end as aproveitamento
    ) v3
    where results.server_verified is true
      and results.human_count is not null
      and results.human_count >= 4
  ),
  post_cutoff_tiered as (
    select post_cutoff_eligible.*,
      row_number() over (
        partition by post_cutoff_eligible.user_id, post_cutoff_eligible.scoring_week
        order by post_cutoff_eligible.raw_points desc,
          post_cutoff_eligible.created_at asc, post_cutoff_eligible.id asc
      ) as rn
    from post_cutoff_eligible
  ),
  post_cutoff_scoped as (
    select post_cutoff_tiered.*
    from post_cutoff_tiered cross join params
    where params.period_name = 'all'
      or (params.period_name = 'day'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
      or (params.period_name = 'week'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
      or (params.period_name = 'month'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
  ),
  legacy_scoped as (
    select results.*
    from public.multiplayer_results results cross join params
    where params.period_name = 'all'
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count is null
  ),
  post_cutoff_totals as (
    select post_cutoff_scoped.user_id,
      -- Floor the sum once to keep fractional room credit deterministic.
      floor(sum(
        post_cutoff_scoped.raw_points
        * power(0.5::numeric, floor((post_cutoff_scoped.rn - 1)::numeric / 10::numeric))
      ))::bigint as total_points
    from post_cutoff_scoped
    group by post_cutoff_scoped.user_id
  ),
  legacy_totals as (
    select legacy_scoped.user_id,
      least(sum(legacy_scoped.points)::bigint, 50::bigint) as total_points
    from legacy_scoped
    group by legacy_scoped.user_id
  ),
  activity as (
    select post_cutoff_scoped.user_id, post_cutoff_scoped.display_name,
      post_cutoff_scoped.is_member, post_cutoff_scoped.final_rank,
      post_cutoff_scoped.created_at, post_cutoff_scoped.id, post_cutoff_scoped.human_count
    from post_cutoff_scoped
    union all
    select legacy_scoped.user_id, legacy_scoped.display_name,
      legacy_scoped.is_member, legacy_scoped.final_rank,
      legacy_scoped.created_at, legacy_scoped.id, legacy_scoped.human_count
    from legacy_scoped
  ),
  totals as (
    select activity.user_id,
      (coalesce(post_cutoff_totals.total_points, 0)
        + coalesce(legacy_totals.total_points, 0))::bigint as total_points,
      count(*) filter (where activity.final_rank = 1
        and activity.human_count is not null)::bigint as titles,
      count(*) filter (where activity.human_count is not null)::bigint as rooms_played
    from activity
    left join post_cutoff_totals on post_cutoff_totals.user_id = activity.user_id
    left join legacy_totals on legacy_totals.user_id = activity.user_id
    group by activity.user_id, post_cutoff_totals.total_points, legacy_totals.total_points
  ),
  latest_profile as (
    select distinct on (activity.user_id)
      activity.user_id, activity.display_name, activity.is_member
    from activity
    order by activity.user_id, activity.created_at desc, activity.id desc
  ),
  ranked as (
    select row_number() over (
      order by totals.total_points desc, totals.titles desc, totals.rooms_played asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, profile.user_key, latest_profile.display_name, latest_profile.is_member,
    totals.total_points, totals.titles, totals.rooms_played
    from totals join latest_profile on latest_profile.user_id = totals.user_id
    join public.profiles profile on profile.id = totals.user_id
  ),
  page_rows as (
    select ranked.*
    from ranked
    order by ranked.rank
    limit (select params.limit_value from params)
    offset (select params.offset_value from params)
  ),
  caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select * from page_rows union all select * from caller_row order by rank;
$$;

create or replace function public.multiplayer_competition_ranking(
  competition text,
  period text default 'all',
  limit_n integer default 20,
  caller uuid default null,
  offset_n integer default 0
)
returns table (
  rank bigint,
  user_id uuid,
  user_key text,
  display_name text,
  is_member boolean,
  total bigint,
  rooms_played bigint,
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case
        when coalesce($1, '') in (
          'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout',
          'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro',
          'copaamerica', 'clubworldcup', 'weekend'
        ) then $1
        else null
      end as competition_name,
      case when coalesce($2, 'all') in ('all', 'month', 'week', 'day') then coalesce($2, 'all') else 'all' end as period_name,
      greatest(1, least(coalesce($3, 20), 100))::bigint as limit_value,
      $4::uuid as caller_id,
      greatest(0, least(coalesce($5, 0), 980))::bigint as offset_value,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank
    from public.multiplayer_results results cross join params
    where results.engine_version >= 2
      and results.human_count is not null
      and results.competition = params.competition_name
  ),
  post_cutoff_eligible as (
    select results.*,
      date_trunc('week', results.created_at at time zone 'America/Sao_Paulo') as scoring_week,
      case
        -- v3 scores the player's finish among the humans who joined.
        when results.created_at >= '2026-07-31T23:00:00Z'::timestamptz then
          public.multiplayer_result_points(results.human_rank)::numeric
            * 30::numeric
            * v3.human_factor
            * v3.quality_multiplier
            * case
                when v3.aproveitamento = 1::numeric and results.final_rank = 1 then 1.20::numeric
                when results.losses = 0
                  and coalesce(results.wins, 0) + coalesce(results.draws, 0) + coalesce(results.losses, 0) > 0
                  then 1.05::numeric
                else 1::numeric
              end
            + case when results.top_scorer is true then 4::numeric * v3.human_factor else 0::numeric end
            + case when results.top_assister is true then 3::numeric * v3.human_factor else 0::numeric end
            + case when results.best_squad is true then 2::numeric * v3.human_factor else 0::numeric end
        else
          -- Keep this capacity CASE in sync with ROOM_SIZES in supabase/functions/multiplayer-room/index.ts.
          public.multiplayer_result_points(results.final_rank)::numeric
            * 30::numeric
            * power(
                least(
                  greatest(results.human_count - 1, 0)::numeric
                    / greatest(
                        (case results.competition
                          when 'worldcup' then 48
                          when 'worldcup2026' then 48
                          when 'brasileirao' then 20
                          when 'brasileirao_knockout' then 26
                          when 'copadobrasil' then 64
                          when 'brasileirao2026' then 20
                          when 'english' then 20
                          when 'champions' then 36
                          when 'libertadores' then 32
                          when 'euro' then 24
                          when 'copaamerica' then 16
                          when 'clubworldcup' then 32
                          when 'weekend' then 32
                          else 48
                        end) - 1,
                        1
                      )::numeric,
                  1::numeric
                ),
                2::numeric
              )
      end as raw_points
    from ranked_results results
    cross join lateral (
      select
        least(results.human_count - 1, 19)::numeric / 19::numeric
          + 0.5::numeric * greatest(results.human_count - 20, 0)::numeric / 28::numeric as human_factor,
        case
          when results.camp_pts is null
            or results.camp_max_pts is null
            or results.camp_max_pts <= 0
            or results.wins is null
            or results.draws is null
            or results.losses is null
            or results.gf is null
            or results.ga is null
            or results.wins + results.draws + results.losses <= 0
            then 1::numeric
          else 0.85::numeric
            + 0.25::numeric * least(greatest(
                results.camp_pts::numeric / nullif(results.camp_max_pts, 0),
                0::numeric
              ), 1::numeric)
            + 0.03::numeric * least(greatest(
                (results.gf - results.ga)::numeric
                  / nullif(results.wins + results.draws + results.losses, 0),
                -1.5::numeric
              ), 1.5::numeric) / 1.5::numeric
        end as quality_multiplier,
        case
          when results.camp_pts is null or results.camp_max_pts is null or results.camp_max_pts <= 0 then null::numeric
          else least(greatest(
            results.camp_pts::numeric / nullif(results.camp_max_pts, 0),
            0::numeric
          ), 1::numeric)
        end as aproveitamento
    ) v3
    where results.server_verified is true
      and results.human_count is not null
      and results.human_count >= 4
  ),
  post_cutoff_tiered as (
    select post_cutoff_eligible.*,
      row_number() over (
        partition by post_cutoff_eligible.user_id, post_cutoff_eligible.scoring_week
        order by post_cutoff_eligible.raw_points desc,
          post_cutoff_eligible.created_at asc, post_cutoff_eligible.id asc
      ) as rn
    from post_cutoff_eligible
  ),
  post_cutoff_scoped as (
    select post_cutoff_tiered.*
    from post_cutoff_tiered cross join params
    where params.period_name = 'all'
      or (params.period_name = 'day'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
      or (params.period_name = 'week'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
      or (params.period_name = 'month'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
  ),
  legacy_scoped as (
    select results.*
    from public.multiplayer_results results cross join params
    where params.period_name = 'all'
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count is null
      and results.competition = params.competition_name
  ),
  post_cutoff_totals as (
    select post_cutoff_scoped.user_id,
      -- Floor the sum once to keep fractional room credit deterministic.
      floor(sum(
        post_cutoff_scoped.raw_points
        * power(0.5::numeric, floor((post_cutoff_scoped.rn - 1)::numeric / 10::numeric))
      ))::bigint as total_points
    from post_cutoff_scoped
    group by post_cutoff_scoped.user_id
  ),
  legacy_totals as (
    select legacy_scoped.user_id,
      least(sum(legacy_scoped.points)::bigint, 50::bigint) as total_points
    from legacy_scoped
    group by legacy_scoped.user_id
  ),
  activity as (
    select post_cutoff_scoped.user_id, post_cutoff_scoped.display_name,
      post_cutoff_scoped.is_member, post_cutoff_scoped.final_rank,
      post_cutoff_scoped.created_at, post_cutoff_scoped.id, post_cutoff_scoped.human_count
    from post_cutoff_scoped
    union all
    select legacy_scoped.user_id, legacy_scoped.display_name,
      legacy_scoped.is_member, legacy_scoped.final_rank,
      legacy_scoped.created_at, legacy_scoped.id, legacy_scoped.human_count
    from legacy_scoped
  ),
  totals as (
    select activity.user_id,
      (coalesce(post_cutoff_totals.total_points, 0)
        + coalesce(legacy_totals.total_points, 0))::bigint as total_points,
      count(*) filter (where activity.final_rank = 1
        and activity.human_count is not null)::bigint as titles,
      count(*) filter (where activity.human_count is not null)::bigint as rooms_played
    from activity
    left join post_cutoff_totals on post_cutoff_totals.user_id = activity.user_id
    left join legacy_totals on legacy_totals.user_id = activity.user_id
    group by activity.user_id, post_cutoff_totals.total_points, legacy_totals.total_points
  ),
  latest_profile as (
    select distinct on (activity.user_id)
      activity.user_id, activity.display_name, activity.is_member
    from activity
    order by activity.user_id, activity.created_at desc, activity.id desc
  ),
  ranked as (
    select row_number() over (
      order by totals.total_points desc, totals.titles desc, totals.rooms_played asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, profile.user_key, latest_profile.display_name, latest_profile.is_member,
    totals.total_points as total, totals.rooms_played
    from totals join latest_profile on latest_profile.user_id = totals.user_id
    join public.profiles profile on profile.id = totals.user_id
  ),
  page_rows as (
    select ranked.*
    from ranked
    order by ranked.rank
    limit (select params.limit_value from params)
    offset (select params.offset_value from params)
  ),
  caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select combined.*, loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key
  from (
    select * from page_rows
    union all
    select * from caller_row
  ) combined
  left join lateral public.multiplayer_player_loadout(combined.user_id) loadout on true
  order by combined.rank;
$$;

create or replace function public.multiplayer_overall_ranking_rows(
  period text default 'all'
)
returns table (
  rank bigint,
  user_id uuid,
  display_name text,
  is_member boolean,
  total_points bigint,
  titles bigint,
  rooms_played bigint
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case when coalesce($1, 'all') in ('all', 'month', 'week', 'day') then coalesce($1, 'all') else 'all' end as period_name,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank
    from public.multiplayer_results results
    where results.engine_version >= 2
      and results.human_count is not null
  ),
  post_cutoff_eligible as (
    select results.*,
      date_trunc('week', results.created_at at time zone 'America/Sao_Paulo') as scoring_week,
      case
        -- v3 scores the player's finish among the humans who joined.
        when results.created_at >= '2026-07-31T23:00:00Z'::timestamptz then
          public.multiplayer_result_points(results.human_rank)::numeric
            * 30::numeric
            * v3.human_factor
            * v3.quality_multiplier
            * case
                when v3.aproveitamento = 1::numeric and results.final_rank = 1 then 1.20::numeric
                when results.losses = 0
                  and coalesce(results.wins, 0) + coalesce(results.draws, 0) + coalesce(results.losses, 0) > 0
                  then 1.05::numeric
                else 1::numeric
              end
            + case when results.top_scorer is true then 4::numeric * v3.human_factor else 0::numeric end
            + case when results.top_assister is true then 3::numeric * v3.human_factor else 0::numeric end
            + case when results.best_squad is true then 2::numeric * v3.human_factor else 0::numeric end
        else
          -- Keep this capacity CASE in sync with ROOM_SIZES in supabase/functions/multiplayer-room/index.ts.
          public.multiplayer_result_points(results.final_rank)::numeric
            * 30::numeric
            * power(
                least(
                  greatest(results.human_count - 1, 0)::numeric
                    / greatest(
                        (case results.competition
                          when 'worldcup' then 48
                          when 'worldcup2026' then 48
                          when 'brasileirao' then 20
                          when 'brasileirao_knockout' then 26
                          when 'copadobrasil' then 64
                          when 'brasileirao2026' then 20
                          when 'english' then 20
                          when 'champions' then 36
                          when 'libertadores' then 32
                          when 'euro' then 24
                          when 'copaamerica' then 16
                          when 'clubworldcup' then 32
                          when 'weekend' then 32
                          else 48
                        end) - 1,
                        1
                      )::numeric,
                  1::numeric
                ),
                2::numeric
              )
      end as raw_points
    from ranked_results results
    cross join lateral (
      select
        least(results.human_count - 1, 19)::numeric / 19::numeric
          + 0.5::numeric * greatest(results.human_count - 20, 0)::numeric / 28::numeric as human_factor,
        case
          when results.camp_pts is null
            or results.camp_max_pts is null
            or results.camp_max_pts <= 0
            or results.wins is null
            or results.draws is null
            or results.losses is null
            or results.gf is null
            or results.ga is null
            or results.wins + results.draws + results.losses <= 0
            then 1::numeric
          else 0.85::numeric
            + 0.25::numeric * least(greatest(
                results.camp_pts::numeric / nullif(results.camp_max_pts, 0),
                0::numeric
              ), 1::numeric)
            + 0.03::numeric * least(greatest(
                (results.gf - results.ga)::numeric
                  / nullif(results.wins + results.draws + results.losses, 0),
                -1.5::numeric
              ), 1.5::numeric) / 1.5::numeric
        end as quality_multiplier,
        case
          when results.camp_pts is null or results.camp_max_pts is null or results.camp_max_pts <= 0 then null::numeric
          else least(greatest(
            results.camp_pts::numeric / nullif(results.camp_max_pts, 0),
            0::numeric
          ), 1::numeric)
        end as aproveitamento
    ) v3
    where results.server_verified is true
      and results.human_count is not null
      and results.human_count >= 4
  ),
  post_cutoff_tiered as (
    select post_cutoff_eligible.*,
      row_number() over (
        partition by post_cutoff_eligible.user_id, post_cutoff_eligible.scoring_week
        order by post_cutoff_eligible.raw_points desc,
          post_cutoff_eligible.created_at asc, post_cutoff_eligible.id asc
      ) as rn
    from post_cutoff_eligible
  ),
  post_cutoff_scoped as (
    select post_cutoff_tiered.*
    from post_cutoff_tiered cross join params
    where params.period_name = 'all'
      or (params.period_name = 'day'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
      or (params.period_name = 'week'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
      or (params.period_name = 'month'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
  ),
  legacy_scoped as (
    select results.*
    from public.multiplayer_results results cross join params
    where params.period_name = 'all'
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count is null
  ),
  post_cutoff_totals as (
    select post_cutoff_scoped.user_id,
      -- Floor the sum once to keep fractional room credit deterministic.
      floor(sum(
        post_cutoff_scoped.raw_points
        * power(0.5::numeric, floor((post_cutoff_scoped.rn - 1)::numeric / 10::numeric))
      ))::bigint as total_points
    from post_cutoff_scoped
    group by post_cutoff_scoped.user_id
  ),
  legacy_totals as (
    select legacy_scoped.user_id,
      least(sum(legacy_scoped.points)::bigint, 50::bigint) as total_points
    from legacy_scoped
    group by legacy_scoped.user_id
  ),
  activity as (
    select post_cutoff_scoped.user_id, post_cutoff_scoped.display_name,
      post_cutoff_scoped.is_member, post_cutoff_scoped.final_rank,
      post_cutoff_scoped.created_at, post_cutoff_scoped.id, post_cutoff_scoped.human_count
    from post_cutoff_scoped
    union all
    select legacy_scoped.user_id, legacy_scoped.display_name,
      legacy_scoped.is_member, legacy_scoped.final_rank,
      legacy_scoped.created_at, legacy_scoped.id, legacy_scoped.human_count
    from legacy_scoped
  ),
  totals as (
    select activity.user_id,
      (coalesce(post_cutoff_totals.total_points, 0)
        + coalesce(legacy_totals.total_points, 0))::bigint as total_points,
      count(*) filter (where activity.final_rank = 1
        and activity.human_count is not null)::bigint as titles,
      count(*) filter (where activity.human_count is not null)::bigint as rooms_played
    from activity
    left join post_cutoff_totals on post_cutoff_totals.user_id = activity.user_id
    left join legacy_totals on legacy_totals.user_id = activity.user_id
    group by activity.user_id, post_cutoff_totals.total_points, legacy_totals.total_points
  ),
  latest_profile as (
    select distinct on (activity.user_id)
      activity.user_id, activity.display_name, activity.is_member
    from activity
    order by activity.user_id, activity.created_at desc, activity.id desc
  ),
  ranked as (
    select row_number() over (
      order by totals.total_points desc, totals.titles desc, totals.rooms_played asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, latest_profile.display_name, latest_profile.is_member,
    totals.total_points, totals.titles, totals.rooms_played
    from totals join latest_profile on latest_profile.user_id = totals.user_id
  )
  select * from ranked order by rank;
$$;
