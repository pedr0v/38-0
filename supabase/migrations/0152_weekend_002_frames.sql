-- FDS #2 (weekend-20261009) gets its own edition frames, the same rules as FDS #1 in 0147.
-- Preserve award IDs/loadouts and never touch financial rewards.
create or replace function public.award_weekend_edition_frames(p_event_id text, p_edition text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  champion_key text := 'weekend_' || p_edition || '_champion';
  participant_key text := 'weekend_' || p_edition || '_participant';
begin
  if p_edition !~ '^\d{3}$' then raise exception 'invalid-weekend-edition'; end if;
  if not exists(select 1 from public.weekend_league_events where id=p_event_id and settled_at is not null) then return; end if;

  -- Rename the existing champion award so an equipped frame stays equipped.
  update public.multiplayer_medal_awards a set medal_key=champion_key
  where a.season_key=p_event_id and a.medal_key='weekend_champion'
    and exists(select 1 from public.weekend_league_rewards r where r.event_id=p_event_id and r.user_id=a.user_id)
    and not exists(select 1 from public.multiplayer_medal_awards b where b.user_id=a.user_id and b.season_key=a.season_key and b.medal_key=champion_key);
  insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank)
  select user_id,champion_key,event_id,1 from public.weekend_league_rewards where event_id=p_event_id
  on conflict(user_id,medal_key,season_key) do nothing;

  -- The generic key does not name an edition, so only the winner of this edition gets the rename.
  update public.profiles p set club_identity=jsonb_set(p.club_identity,'{featuredMedalKey}',to_jsonb(champion_key))
  where p.club_identity->>'featuredMedalKey'='weekend_champion'
    and exists(select 1 from public.weekend_league_rewards r where r.event_id=p_event_id and r.user_id=p.id);

  -- A recorded room result proves participation. No points/rank/human-count threshold.
  -- Queue-only entries have no result; verification status does not erase participation.
  insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank)
  select distinct user_id,participant_key,p_event_id,null::integer
  from public.multiplayer_results
  where weekend_event_id=p_event_id and competition='weekend'
    and user_id is not null
  on conflict(user_id,medal_key,season_key) do nothing;
end $$;
revoke all on function public.award_weekend_edition_frames(text,text) from public,anon,authenticated;
grant execute on function public.award_weekend_edition_frames(text,text) to service_role;

-- FDS #2 settled on 2026-10-12, so the award runs once here. No settlement trigger is necessary.
select public.award_weekend_edition_frames('weekend-20261009','002');
