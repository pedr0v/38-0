-- The pre-season ran from 2026-07-10 to 2026-07-19, before the 2026-07-20 ranking reset (0054).
-- FixtureChampion finished first on the board of that time: verified engine v2 rooms, 190 points, 20 titles.
-- The select reads auth.users, so a database without this user (db:verify) inserts nothing.
insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank)
select u.id,'preseason_champion','pre-season',1
from auth.users u
where u.id='00000000-0000-4000-8000-000000990001'
on conflict(user_id,medal_key,season_key) do nothing;
