-- Opening a club page read every profile of the database.
--
-- club_profile (0145) chose its row with `where case when p_slug is not null then ... end`. No index
-- answers a CASE that compares a different column in each branch, so every call scanned the whole
-- table, and a call by slug normalized the slug once per profile it passed.
--
-- The CASE now gives the id of the profile, and the row is read by that id. Each branch is a lookup in
-- an index that already exists (profiles_multiplayer_slug_unique_idx, profiles_user_key_unique_idx),
-- it runs once, and only the branch the arguments choose runs. Both indexes are unique, so a branch
-- never finds two profiles.
--
-- What stays: a slug wins over a key and never falls back to it, a key that is not 64 lowercase hex
-- digits finds nothing, no argument means the signed-in player, and no profile answers null. The
-- select list, who sees which part of the identity, the signature and the attributes are 0145 as it was.
--
-- Replayable: `create or replace` keeps the grants of the function.
create or replace function public.club_profile(p_slug text default null, p_user_key text default null) returns jsonb
language sql stable security definer set search_path = public as $$
 select to_jsonb(info) || jsonb_build_object(
   'club_identity', case when auth.uid()=p.id then p.club_identity else public.club_identity_visible(p) end,
   'equipped_frame_key',case when p.club_identity->>'hideFrame'='true' then 'none' else info.equipped_frame_key end,
   'featured_medal_key',p.club_identity->>'featuredMedalKey',
   'earned_titles',case when coalesce((info.current_season->>'passport_complete')::boolean,false) or exists(select 1 from public.multiplayer_season_ranking_snapshots s where s.user_id=p.id and s.passport_complete) then jsonb_build_array('passport_master') else '[]'::jsonb end)
 from public.profiles p cross join lateral public._multiplayer_profile_row(p.id) info
 where p.id = case
   when p_slug is not null then (select s.id from public.profiles s where s.multiplayer_slug=public.normalize_multiplayer_slug(p_slug))
   when p_user_key is not null then (select k.id from public.profiles k where k.user_key=p_user_key and p_user_key ~ '^[0-9a-f]{64}$')
   else auth.uid() end;
$$;
