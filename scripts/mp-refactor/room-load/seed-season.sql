-- Seeds a LOCAL load-test database with a season of multiplayer results, so that the season reads
-- (multiplayer_series_table, the profile season cache, the rankings) cost what they cost in
-- production. Used by `scripts/mp-refactor/room-load.mjs seed-season`; never run it anywhere else.
-- room-load.mjs replaces the four placeholders (users, rooms in the season, rooms before it,
-- divisão sizes) before it pipes the file to psql as supabase_admin.
--
-- Rows are synthetic: room codes start with "SD", the players are the accounts the orchestrator
-- created, and every stat is drawn at random within the ranges a real room produces.
do $seed$
declare
  v_users uuid[] := array(select (jsonb_array_elements_text('__USERS_JSON__'::jsonb))::uuid);
  v_names text[];
  v_window record;
  v_competitions text[] := array['worldcup', 'brasileirao', 'champions', 'worldcup2026', 'english', 'libertadores', 'brasileirao2026', 'euro'];
  v_capacities int[] := array[48, 20, 36, 48, 20, 32, 20, 24];
  v_room int;
  v_pick int;
  v_capacity int;
  v_humans int;
  v_competition text;
  v_room_id uuid;
  v_code text;
  v_at timestamptz;
  v_games int;
  v_wins int;
  v_draws int;
  v_losses int;
  v_rank int;
  v_ranks int[];
  v_members uuid[];
  v_stars boolean;
  v_encyclopedia boolean;
  v_series jsonb := '__SERIES_JSON__'::jsonb;
  v_offset int := 0;
  v_tier text;
  v_count int;
  v_total_rooms int := __ROOMS__ + __HISTORY_ROOMS__;
begin
  if exists (select 1 from public.multiplayer_results where room_code like 'SD%') then
    raise exception 'seed-season: this database already has seeded results';
  end if;
  select array_agg(coalesce(nullif(btrim(p.display_name), ''), 'Seed ' || left(p.id::text, 6)) order by array_position(v_users, p.id)) into v_names
  from public.profiles p where p.id = any(v_users);
  if coalesce(array_length(v_names, 1), 0) <> array_length(v_users, 1) then
    raise exception 'seed-season: every seeded account needs a profile';
  end if;
  select * into v_window from public.multiplayer_season_window_at(now());

  for v_room in 1..v_total_rooms loop
    v_pick := 1 + floor(random() * array_length(v_competitions, 1))::int;
    v_competition := v_competitions[v_pick];
    v_capacity := v_capacities[v_pick];
    v_humans := least(v_capacity, 4 + floor(random() * random() * 32)::int, array_length(v_users, 1));
    v_room_id := gen_random_uuid();
    v_code := 'SD' || upper(substr(md5(v_room_id::text), 1, 6));
    -- The first rooms fall in the current season window, the others before it.
    v_at := case when v_room <= __ROOMS__
      then v_window.season_start + random() * (least(now(), v_window.season_end) - v_window.season_start)
      else v_window.season_start - interval '1 minute' - random() * interval '240 days' end;
    v_stars := random() < 0.33;
    v_encyclopedia := not v_stars and random() < 0.1;
    select array_agg(u order by random()) into v_members
    from (select u from unnest(v_users) u order by random() limit v_humans) picked;
    select array_agg(r order by random()) into v_ranks
    from generate_series(1, v_capacity) r;
    for v_rank in 1..v_humans loop
      v_games := 3 + floor(random() * 6)::int;
      v_wins := floor(random() * (v_games + 1))::int;
      v_draws := floor(random() * (v_games - v_wins + 1))::int;
      v_losses := v_games - v_wins - v_draws;
      insert into public.multiplayer_results (
        room_id, room_code, competition, user_id, display_name, is_member, final_rank, created_at,
        engine_version, server_verified, human_count, wins, draws, losses, gf, ga, camp_pts,
        camp_max_pts, top_scorer, top_assister, best_squad, camp_assists, stars, encyclopedia,
        season_started_at
      ) values (
        v_room_id, v_code, v_competition, v_members[v_rank],
        v_names[array_position(v_users, v_members[v_rank])], random() < 0.2,
        v_ranks[v_rank], v_at, 7, true, v_humans, v_wins, v_draws, v_losses,
        v_wins * 2 + v_draws + floor(random() * 3)::int, v_losses * 2 + v_draws + floor(random() * 3)::int,
        v_wins * 3 + v_draws, v_games * 3, random() < 0.05, random() < 0.05, random() < 0.05,
        floor(random() * 8)::int, v_stars, v_encyclopedia, v_at
      );
    end loop;
  end loop;

  -- Divisões of the current season, as the season roll leaves them.
  for v_tier in select jsonb_object_keys(v_series) order by 1 loop
    v_count := (v_series ->> v_tier)::int;
    insert into public.multiplayer_series_assignments (season_key, user_id, series, seed_rank, movement, display_name)
    select v_window.season_key, v_users[v_offset + n], v_tier, n, 'seeded', v_names[v_offset + n]
    from generate_series(1, least(v_count, array_length(v_users, 1) - v_offset)) n;
    v_offset := v_offset + v_count;
  end loop;
end
$seed$;

select public.refresh_multiplayer_profile_season_cache();
analyze public.multiplayer_results;
analyze public.multiplayer_series_assignments;
analyze public.multiplayer_profile_season_cache;
