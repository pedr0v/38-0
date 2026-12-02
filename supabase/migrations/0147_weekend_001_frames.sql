-- Inaugural edition only. Preserve award IDs/loadouts and never touch financial rewards.
create or replace function public.award_weekend_001_frames()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select 1 from public.weekend_league_events where id='weekend-001' and settled_at is not null) then return; end if;

  -- Rename the existing champion award so an equipped frame stays equipped.
  update public.multiplayer_medal_awards a set medal_key='weekend_001_champion'
  where a.season_key='weekend-001' and a.medal_key='weekend_champion'
    and exists(select 1 from public.weekend_league_rewards r where r.event_id='weekend-001' and r.user_id=a.user_id)
    and not exists(select 1 from public.multiplayer_medal_awards b where b.user_id=a.user_id and b.season_key=a.season_key and b.medal_key='weekend_001_champion');
  insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank)
  select user_id,'weekend_001_champion',event_id,1 from public.weekend_league_rewards where event_id='weekend-001'
  on conflict(user_id,medal_key,season_key) do nothing;

  update public.profiles p set club_identity=jsonb_set(p.club_identity,'{featuredMedalKey}','"weekend_001_champion"'::jsonb)
  where p.club_identity->>'featuredMedalKey'='weekend_champion'
    and exists(select 1 from public.weekend_league_rewards r where r.event_id='weekend-001' and r.user_id=p.id);

  -- A recorded room result proves participation. No points/rank/human-count threshold.
  -- Queue-only entries have no result; verification status does not erase participation.
  insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank)
  select distinct user_id,'weekend_001_participant','weekend-001',null::integer
  from public.multiplayer_results
  where weekend_event_id='weekend-001' and competition='weekend'
    and user_id is not null
  on conflict(user_id,medal_key,season_key) do nothing;
end $$;
revoke all on function public.award_weekend_001_frames() from public,anon,authenticated;
grant execute on function public.award_weekend_001_frames() to service_role;

-- Covers both the existing settled pilot and installations that settle it later.
create or replace function public.weekend_001_frames_after_settlement()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.award_weekend_001_frames();
  return new;
end $$;
revoke all on function public.weekend_001_frames_after_settlement() from public,anon,authenticated;
create trigger weekend_001_frames_after_settlement after update of settled_at on public.weekend_league_events
for each row when (new.id='weekend-001' and new.settled_at is not null and old.settled_at is null)
execute function public.weekend_001_frames_after_settlement();
select public.award_weekend_001_frames();
