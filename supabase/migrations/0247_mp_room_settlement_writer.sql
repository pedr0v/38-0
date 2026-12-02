-- Multiplayer Phase 3 (issue #1, "Result write-back and idempotency"; 4/7, effect sink part 2): what
-- mp-api's database role needs to settle a Durable Object room and to file the head-to-head rows of
-- its rounds.
--
-- The settlement is the one of Phase 1 (supabase/functions/_shared/mpSettlement/writer.ts), run by
-- mp-api for the `room_results` effect of a room (workers/mp-api/src/roomSettlement.ts):
--   transaction 1  the settlement row (one per room: the idempotency key) and the room's results;
--   transaction 2  the standings of the players of the room.
-- `round_played` inserts the head-to-head rows of one round (unique on room, round and fixture).
--
-- mp_api_writer (0246) gets, and only gets:
--   * multiplayer_room_settlements   SELECT, INSERT, and UPDATE of the five columns the writer moves;
--   * multiplayer_results            SELECT, INSERT, and UPDATE of the five frozen columns. It cannot
--                                    change the rank, the account or the stats of a stored result,
--                                    and it deletes nothing;
--   * multiplayer_result_season_moves  SELECT (the standings read it);
--   * the four standings tables a custom room reaches (season, season families, daily stats,
--     competition days): SELECT, INSERT, UPDATE. They are rebuilt from the results;
--   * multiplayer_head_to_head_matches  SELECT, INSERT;
--   * two functions (below) in place of what it must not hold: a grant on auth.users, and EXECUTE on
--     upsert_email_automation_candidate (which queues any campaign for any account).
-- Not granted: the Arena and Weekend standings and events. A Durable Object room is a custom room
-- (the Arena and the Weekend move in Phase 4, with their own migration); mp-api does not settle a
-- room of those kinds.
--
-- RLS stays on in every table, and the policies below hold mp_api_writer to the rooms of the
-- Durable Objects: a room is one when it has a row in multiplayer_room_directory (0246), and the
-- writer cannot give a row there to a room id the legacy runtime knows (mp_room_id_taken). So it:
--   * writes and updates a settlement row, a result and a head-to-head row of a directory room
--     only. A legacy room's rows (which have settlement rows too) are out of its reach: an insert
--     is refused, an update finds no row;
--   * writes no Weekend, Arena (daily challenge) or event result, and no Weekend head-to-head or
--     competition standing, even in a directory room;
--   * reads every result (a standing is rebuilt from all the results of its account, legacy ones
--     included) but writes the standings only of an account with a result in a directory room;
--   * moves only the lifecycle columns of a directory row, never its room id or code.
-- The legacy writers (the Edge Functions as service_role, the scripts as postgres) do not go
-- through these policies. The triggers of multiplayer_results (the e-mail candidate, the Weekend
-- multiplier, the Weekend ranking cache) are SECURITY DEFINER and run for this role as for any
-- other writer.
--
-- Rollout: CREATE POLICY takes an ACCESS EXCLUSIVE lock on each of the eight live tables below.
-- The lock_timeout set here makes the push fail fast instead of queueing every reader of the
-- ranking behind a long query; apply it outside the peak (workers/README.md, "Effect sink").
set lock_timeout = '3s';

-- The accounts of a list that still exist. Transaction 1 joins it so a deleted account is skipped
-- (its foreign key would refuse the whole insert on every retry); the Edge Functions join
-- auth.users themselves, as postgres. It answers only about the ids it is given.
create function public.mp_room_existing_accounts(p_user_ids uuid[])
returns table (id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select u.id from auth.users u where u.id = any(p_user_ids)
$$;

revoke all on function public.mp_room_existing_accounts(uuid[]) from public, anon, authenticated;
grant execute on function public.mp_room_existing_accounts(uuid[]) to service_role, mp_api_writer;

-- The e-mail candidate of new results, as transaction 1 queues it for the Edge Functions and as
-- the trigger queue_email_candidate_from_multiplayer_activity (0037) does: one `activity`
-- candidate per verified result, keyed by the result id, so a second call changes nothing.
-- Everything it queues comes from the stored result rows, of the directory rooms alone.
create function public.mp_room_queue_result_emails(p_result_ids uuid[])
returns integer
language sql
security definer
set search_path = ''
as $$
  select count(*)::integer
  from (
    select public.upsert_email_automation_candidate(
      r.user_id, 'active-nonmember-v1', 'activity', 'pt', r.created_at,
      'activity:multiplayer:' || r.id::text, 'multiplayer_results', public.email_automation_variant(r.user_id))
    from public.multiplayer_results r
    join public.multiplayer_room_directory d on d.room_id = r.room_id
    where r.id = any(p_result_ids) and r.server_verified is true
    order by r.id
  ) queued
$$;

revoke all on function public.mp_room_queue_result_emails(uuid[]) from public, anon, authenticated;
grant execute on function public.mp_room_queue_result_emails(uuid[]) to service_role, mp_api_writer;

grant select, insert on table public.multiplayer_room_settlements to mp_api_writer;
grant update (result_count, hash_conflicts, standings_applied_at, standings_attempts, last_error)
  on table public.multiplayer_room_settlements to mp_api_writer;

grant select, insert on table public.multiplayer_results to mp_api_writer;
grant update (frozen_human_rank, frozen_arena_human_rank, score_points, day_sp, formula_version)
  on table public.multiplayer_results to mp_api_writer;

grant select on table public.multiplayer_result_season_moves to mp_api_writer;

grant select, insert, update on table public.multiplayer_season_standings to mp_api_writer;
grant select, insert, update on table public.multiplayer_season_family_standings to mp_api_writer;
grant select, insert, update on table public.multiplayer_user_daily_stats to mp_api_writer;
grant select, insert, update on table public.multiplayer_competition_daily_standings to mp_api_writer;

grant select, insert on table public.multiplayer_head_to_head_matches to mp_api_writer;

-- The scope of the policies. Both are SECURITY INVOKER: they read as mp_api_writer, through its
-- own grants and policies on the directory and the results.

-- A room of the Durable Objects: it has a row in the directory.
create function public.mp_room_writer_room(p_room_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.multiplayer_room_directory d where d.room_id = p_room_id)
$$;

revoke all on function public.mp_room_writer_room(uuid) from public, anon, authenticated;
grant execute on function public.mp_room_writer_room(uuid) to mp_api_writer;

-- An account the writer settled a room of the Durable Objects for: it has a result in one.
create function public.mp_room_writer_account(p_user_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.multiplayer_results r
    join public.multiplayer_room_directory d on d.room_id = r.room_id
    where r.user_id = p_user_id
  )
$$;

revoke all on function public.mp_room_writer_account(uuid) from public, anon, authenticated;
grant execute on function public.mp_room_writer_account(uuid) to mp_api_writer;

-- A room id the database already knows outside the directory: a legacy room, live or pruned
-- (its settlement, results and head-to-head rows outlive it). The directory refuses such an id,
-- so the writer cannot bring a legacy room into its reach. A room of the directory is never
-- taken, even once its results are written: the sink's status upsert runs the insert check on
-- the conflict path too. SECURITY DEFINER: the writer reads none of multiplayer_rooms, and it
-- answers only about the id it is given.
create function public.mp_room_id_taken(p_room_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (select 1 from public.multiplayer_room_directory where room_id = p_room_id)
    and (exists (select 1 from public.multiplayer_rooms where id = p_room_id)
      or exists (select 1 from public.multiplayer_room_settlements where room_id = p_room_id)
      or exists (select 1 from public.multiplayer_results where room_id = p_room_id)
      or exists (select 1 from public.multiplayer_head_to_head_matches where room_id = p_room_id))
$$;

revoke all on function public.mp_room_id_taken(uuid) from public, anon, authenticated;
grant execute on function public.mp_room_id_taken(uuid) to mp_api_writer;

-- The directory (0246): a row only for a room id the legacy runtime does not know, and of a row
-- only the lifecycle moves.
drop policy mp_api_writer_insert on public.multiplayer_room_directory;
create policy mp_api_writer_insert on public.multiplayer_room_directory
  for insert to mp_api_writer with check (not public.mp_room_id_taken(room_id));
revoke update on table public.multiplayer_room_directory from mp_api_writer;
grant update (status, human_count, started_at, finished_at, finish_reason, status_seq, updated_at)
  on table public.multiplayer_room_directory to mp_api_writer;

create policy mp_api_writer_select on public.multiplayer_room_settlements
  for select to mp_api_writer using (public.mp_room_writer_room(room_id));
create policy mp_api_writer_insert on public.multiplayer_room_settlements
  for insert to mp_api_writer with check (public.mp_room_writer_room(room_id));
create policy mp_api_writer_update on public.multiplayer_room_settlements
  for update to mp_api_writer using (public.mp_room_writer_room(room_id)) with check (public.mp_room_writer_room(room_id));

-- Every result is read (the standings of an account are rebuilt from all of them); a result is
-- written and frozen only in a directory room, and never as a Weekend, Arena or event result.
create policy mp_api_writer_select on public.multiplayer_results
  for select to mp_api_writer using (true);
create policy mp_api_writer_insert on public.multiplayer_results
  for insert to mp_api_writer with check (
    public.mp_room_writer_room(room_id) and competition <> 'weekend' and weekend_event_id is null
    and daily_challenge_key is null and daily_attempt is null);
create policy mp_api_writer_update on public.multiplayer_results
  for update to mp_api_writer using (public.mp_room_writer_room(room_id)) with check (
    public.mp_room_writer_room(room_id) and competition <> 'weekend' and weekend_event_id is null
    and daily_challenge_key is null and daily_attempt is null);

create policy mp_api_writer_select on public.multiplayer_result_season_moves
  for select to mp_api_writer using (true);

create policy mp_api_writer_select on public.multiplayer_season_standings
  for select to mp_api_writer using (public.mp_room_writer_account(user_id));
create policy mp_api_writer_insert on public.multiplayer_season_standings
  for insert to mp_api_writer with check (public.mp_room_writer_account(user_id));
create policy mp_api_writer_update on public.multiplayer_season_standings
  for update to mp_api_writer using (public.mp_room_writer_account(user_id)) with check (public.mp_room_writer_account(user_id));

create policy mp_api_writer_select on public.multiplayer_season_family_standings
  for select to mp_api_writer using (public.mp_room_writer_account(user_id));
create policy mp_api_writer_insert on public.multiplayer_season_family_standings
  for insert to mp_api_writer with check (public.mp_room_writer_account(user_id));
create policy mp_api_writer_update on public.multiplayer_season_family_standings
  for update to mp_api_writer using (public.mp_room_writer_account(user_id)) with check (public.mp_room_writer_account(user_id));

create policy mp_api_writer_select on public.multiplayer_user_daily_stats
  for select to mp_api_writer using (public.mp_room_writer_account(user_id));
create policy mp_api_writer_insert on public.multiplayer_user_daily_stats
  for insert to mp_api_writer with check (public.mp_room_writer_account(user_id));
create policy mp_api_writer_update on public.multiplayer_user_daily_stats
  for update to mp_api_writer using (public.mp_room_writer_account(user_id)) with check (public.mp_room_writer_account(user_id));

create policy mp_api_writer_select on public.multiplayer_competition_daily_standings
  for select to mp_api_writer using (public.mp_room_writer_account(user_id));
create policy mp_api_writer_insert on public.multiplayer_competition_daily_standings
  for insert to mp_api_writer with check (public.mp_room_writer_account(user_id) and competition <> 'weekend');
create policy mp_api_writer_update on public.multiplayer_competition_daily_standings
  for update to mp_api_writer using (public.mp_room_writer_account(user_id))
  with check (public.mp_room_writer_account(user_id) and competition <> 'weekend');

create policy mp_api_writer_select on public.multiplayer_head_to_head_matches
  for select to mp_api_writer using (public.mp_room_writer_room(room_id));
create policy mp_api_writer_insert on public.multiplayer_head_to_head_matches
  for insert to mp_api_writer with check (public.mp_room_writer_room(room_id) and competition <> 'weekend');

-- The times of the directory are what mp-api saw, not the times of the game. The room stamps its
-- own times on its results: multiplayer_results.season_started_at is when the room left the lobby
-- and created_at when it finished, both by the room's clock. Rankings, prizes and audits read those.
comment on column public.multiplayer_room_directory.started_at is
  'Time of the first status after the lobby that reached mp-api (a room_status effect; an earlier one may have been replaced on the way). Not the start of the game: rankings, prizes and audits read multiplayer_results.season_started_at, stamped by the room.';
comment on column public.multiplayer_room_directory.finished_at is
  'Time of the finished status, by the room''s clock, as the newest room_status effect carried it. The results of the room carry the same instant in multiplayer_results.created_at, which is what rankings, prizes and audits read.';
comment on column public.multiplayer_room_members.joined_at is
  'When mp-api applied the first seat_claimed of this account in this room (its own clock). Not a time of the game.';
comment on column public.multiplayer_room_members.left_at is
  'When mp-api applied the newest seat_released of this account in this room (its own clock). Not a time of the game.';

reset lock_timeout;
