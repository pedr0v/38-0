\set ON_ERROR_STOP on
-- "Jogar agora": the catalog a lobby of the queue is born with (0264).
--
-- One connection: what the insert trigger answers to each word under each state of the policy,
-- what a later write may change in a lobby with an admission, and what the claim of a seat asks of
-- the app. tests/deno/quickPlayCatalogAdmissionDb.ts runs the races on two connections (an older
-- function against a new one, the switch against an insert, a burst) and the rollback file.
begin;

create function pg_temp.adm_check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'db:verify assertion failed: quick play catalog admission: %', label; end if;
end $$;

-- Runs a statement in a subtransaction: 'ok', or the SQLSTATE and message it failed with.
create function pg_temp.adm_run(p_sql text) returns text language plpgsql as $$
declare
  v_state text;
  v_message text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
  return v_state || ' ' || v_message;
end $$;

-- The insert multiplayer-room makes for a lobby (createRoom), with these settings.
create function pg_temp.adm_insert(p_code text, p_settings jsonb, p_competition text default 'bundesliga', p_visibility text default 'public')
returns text language sql as $$
  select format(
    'insert into public.multiplayer_rooms (code, visibility, competition, league, mode, capacity, seed, engine_version, settings) values (%L, %L, %L, %L, %L, %s, 1, 8, %L::jsonb)',
    p_code, p_visibility, p_competition, p_competition, 'roundRobin', case p_competition when 'bundesliga' then 18 else 20 end, p_settings)
$$;

create function pg_temp.adm_mark() returns jsonb language sql as $$
  select jsonb_build_object('quickPlay', jsonb_build_object('key', 'quick:2026-12-01T06:00:00.000Z', 'version', 2, 'competition', 'champions'), 'roundSpeed', 'fast')
$$;

create function pg_temp.adm_word(p_generation bigint, p_revision text, p_reason text default null) returns jsonb language sql as $$
  select jsonb_build_object('quickPlayAdmission',
    jsonb_strip_nulls(jsonb_build_object('generation', p_generation, 'revision', p_revision, 'reason', p_reason)))
$$;

create function pg_temp.adm_generation() returns bigint language sql as $$
  select generation from public.multiplayer_quick_play_catalog_policy where competition = 'bundesliga'
$$;

create function pg_temp.adm_room(p_code text) returns public.multiplayer_rooms language sql as $$
  select * from public.multiplayer_rooms where code = p_code
$$;

create function pg_temp.adm_admission(p_code text) returns public.multiplayer_quick_play_admissions language sql as $$
  select admission.* from public.multiplayer_quick_play_admissions admission
  join public.multiplayer_rooms room on room.id = admission.room_id where room.code = p_code
$$;

create function pg_temp.adm_seats(p_code text) returns integer language sql as $$
  select count(*)::integer from public.multiplayer_players player
  join public.multiplayer_rooms room on room.id = player.room_id
  where room.code = p_code and player.is_cpu = false and player.draft_status <> 'left'
$$;

-- A claim of a seat: the nine-argument function with what the app reads, or the one of 0075 (null).
create function pg_temp.adm_claim(p_code text, p_user uuid, p_reads text[], p_legacy boolean default false, p_token text default 'token')
returns text language sql as $$
  select pg_temp.adm_run(format(
    'select public.claim_multiplayer_room_seat(%L::uuid, %L::uuid, %L, %L, %L, false, false, now()%s)',
    (select id from public.multiplayer_rooms where code = p_code), p_user, 'Entrant', '4-3-3', p_token,
    case when p_legacy then '' else format(', %L::text[]', p_reads) end))
$$;

-- The rows a function before 0264 never wrote: the queue of this transaction starts with the policy
-- as the migration leaves it.
do $$
declare
  v_policy public.multiplayer_quick_play_catalog_policy%rowtype;
begin
  select * into v_policy from public.multiplayer_quick_play_catalog_policy where competition = 'bundesliga';
  perform pg_temp.adm_check(found, 'the Bundesliga has a policy row');
  perform pg_temp.adm_check(v_policy.engine_version = 8 and v_policy.catalog_revision = 'v8-bundesliga-positions'
    and v_policy.pool_group = 'multi-bundesliga'
    and v_policy.pool_digest = '106c6bc3fbf9ca26ee725cdf6950e2ed4c6dc16d862152f179d144904a46d080',
    'the row names revision E, its group and its digest');
  perform pg_temp.adm_check((select count(*) from public.multiplayer_quick_play_catalog_policy) = 1, 'no other competition has a row');
  -- A run that failed half way may have left it on: this transaction starts with it off.
  perform public.set_multiplayer_quick_play_catalog_admission('bundesliga', false);
end $$;

-- 1. The policy is off: the queue as before, and a word is judged all the same.
do $$
declare
  v_gen bigint := pg_temp.adm_generation();
  v_room public.multiplayer_rooms%rowtype;
  v_admission public.multiplayer_quick_play_admissions%rowtype;
begin
  -- A function from before 0264: no word. The row is stored as it came, with no admission.
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264A1', pg_temp.adm_mark())) = 'ok', 'policy off: a lobby without a word is inserted');
  v_room := pg_temp.adm_room('QCA264A1');
  perform pg_temp.adm_check(v_room.settings = pg_temp.adm_mark(), 'policy off: its settings are stored as they came');
  perform pg_temp.adm_check((pg_temp.adm_admission('QCA264A1')).room_id is null, 'policy off: a lobby without a word has no admission row');

  -- The function of 0264: A under the generation it read. The word is not stored.
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264A2', pg_temp.adm_mark() || pg_temp.adm_word(v_gen, 'v8-legacy'))) = 'ok', 'policy off: A with the current generation is inserted');
  v_room := pg_temp.adm_room('QCA264A2');
  perform pg_temp.adm_check(v_room.settings = pg_temp.adm_mark(), 'the word of an insert is never stored');
  v_admission := pg_temp.adm_admission('QCA264A2');
  perform pg_temp.adm_check(v_admission.catalog_revision = 'v8-legacy' and v_admission.reason = 'policy-off' and v_admission.generation = v_gen
    and v_admission.pool_digest is null and v_admission.competition = 'bundesliga' and v_admission.engine_version = 8,
    'policy off: the admission row says A, why and under which generation');

  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264A3', pg_temp.adm_mark() || pg_temp.adm_word(v_gen - 1, 'v8-legacy'))) = 'MPQ02 quick-play-admission-stale',
    'policy off: a word of another generation is refused as stale');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264A3', pg_temp.adm_mark() || pg_temp.adm_word(v_gen, 'v8-bundesliga-positions'))) = 'MPQ03 quick-play-admission-invalid',
    'policy off: no lobby is born on E');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264A3', pg_temp.adm_mark() || pg_temp.adm_word(v_gen, 'v8-bundesliga-history'))) = 'MPQ03 quick-play-admission-invalid',
    'policy off: nor on a revision the row does not name');
  -- A lobby on A never carries an admission of another catalog.
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264A4', pg_temp.adm_mark() || pg_temp.adm_word(v_gen, 'v8-legacy') || '{"catalogAdmission":"v8-bundesliga-positions"}')) = 'ok',
    'policy off: A with a stray catalogAdmission is inserted');
  perform pg_temp.adm_check(not ((pg_temp.adm_room('QCA264A4')).settings ? 'catalogAdmission'), 'and the stray catalogAdmission is removed');
  perform pg_temp.adm_check(not exists (select 1 from public.multiplayer_rooms where code = 'QCA264A3'), 'a refused insert writes no room');
end $$;

-- 2. The switch: one generation per change, and none for a call that changes nothing.
do $$
declare
  v_gen bigint := pg_temp.adm_generation();
  v_answer jsonb;
begin
  v_answer := public.set_multiplayer_quick_play_catalog_admission('bundesliga', false);
  perform pg_temp.adm_check((v_answer->>'generation')::bigint = v_gen and (v_answer->>'enabled')::boolean = false, 'switching off what is off keeps the generation');
  v_answer := public.set_multiplayer_quick_play_catalog_admission('bundesliga', true);
  perform pg_temp.adm_check((v_answer->>'generation')::bigint = v_gen + 1 and (v_answer->>'enabled')::boolean = true, 'switching on moves the generation by one');
  v_answer := public.set_multiplayer_quick_play_catalog_admission('bundesliga', true);
  perform pg_temp.adm_check((v_answer->>'generation')::bigint = v_gen + 1, 'switching on what is on keeps the generation');
  perform pg_temp.adm_check(pg_temp.adm_run($q$select public.set_multiplayer_quick_play_catalog_admission('laliga', true)$q$) = 'P0002 quick-play-policy-not-found', 'a competition without a row cannot be switched');
  perform pg_temp.adm_check(pg_temp.adm_run($q$select public.set_multiplayer_quick_play_catalog_admission('bundesliga', null)$q$) = '22023 invalid-quick-play-policy', 'a switch says on or off');
end $$;

-- 3. The policy is on: only a lobby decided under it is born, on E or (object unavailable) on A.
do $$
declare
  v_gen bigint := pg_temp.adm_generation();
  v_room public.multiplayer_rooms%rowtype;
  v_admission public.multiplayer_quick_play_admissions%rowtype;
  v_v1_mark jsonb := jsonb_build_object('quickPlay', jsonb_build_object('key', 'quick:2026-12-01T06:00:00.000Z', 'version', 1, 'competition', 'champions'));
begin
  -- A function from before 0264 (the mark of either version, any code): no lobby.
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264B1', pg_temp.adm_mark())) = 'MPQ01 quick-play-admission-required', 'policy on: a lobby without a word is refused');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264B1', v_v1_mark)) = 'MPQ01 quick-play-admission-required', 'policy on: also with the mark of version 1');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264B1', pg_temp.adm_mark() || '{"catalogAdmission":"v8-bundesliga-positions"}')) = 'MPQ01 quick-play-admission-required',
    'policy on: a catalogAdmission alone is not a word');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264B1', pg_temp.adm_mark() || '{"quickPlayAdmission":"v8-bundesliga-positions"}')) = 'MPQ01 quick-play-admission-required',
    'policy on: a word that is not an object is no word');
  -- A decision made before the switch.
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264B1', pg_temp.adm_mark() || pg_temp.adm_word(v_gen - 1, 'v8-legacy'))) = 'MPQ02 quick-play-admission-stale',
    'policy on: A decided under the generation before the switch is refused as stale');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264B1', pg_temp.adm_mark() || pg_temp.adm_word(v_gen + 1, 'v8-bundesliga-positions'))) = 'MPQ02 quick-play-admission-stale',
    'policy on: a generation that does not exist yet is stale too');
  -- A without the reason, and a revision the row does not name.
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264B1', pg_temp.adm_mark() || pg_temp.adm_word(v_gen, 'v8-legacy'))) = 'MPQ03 quick-play-admission-invalid',
    'policy on: A without a reason is refused');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264B1', pg_temp.adm_mark() || pg_temp.adm_word(v_gen, 'v8-legacy', 'app-cannot-read'))) = 'MPQ03 quick-play-admission-invalid',
    'policy on: what an app reads is no reason for A');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264B1', pg_temp.adm_mark() || pg_temp.adm_word(v_gen, 'v8-bundesliga-history'))) = 'MPQ03 quick-play-admission-invalid',
    'policy on: a revision the row does not name is refused');
  perform pg_temp.adm_check(not exists (select 1 from public.multiplayer_rooms where code = 'QCA264B1'), 'none of the refused inserts wrote a room');

  -- E.
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264E1', pg_temp.adm_mark() || pg_temp.adm_word(v_gen, 'v8-bundesliga-positions'))) = 'ok', 'policy on: a lobby decided on E is inserted');
  v_room := pg_temp.adm_room('QCA264E1');
  perform pg_temp.adm_check(v_room.settings = pg_temp.adm_mark() || '{"catalogAdmission":"v8-bundesliga-positions"}', 'it is stored with the admission of E and without the word');
  v_admission := pg_temp.adm_admission('QCA264E1');
  perform pg_temp.adm_check(v_admission.catalog_revision = 'v8-bundesliga-positions' and v_admission.pool_group = 'multi-bundesliga'
    and v_admission.pool_digest = '106c6bc3fbf9ca26ee725cdf6950e2ed4c6dc16d862152f179d144904a46d080' and v_admission.generation = v_gen and v_admission.reason is null,
    'its admission row holds the revision, the group and the digest of the policy');
  -- A for the whole lobby: the object could not be read.
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264F1', pg_temp.adm_mark() || pg_temp.adm_word(v_gen, 'v8-legacy', 'object-unavailable') || '{"catalogAdmission":"v8-bundesliga-positions"}')) = 'ok',
    'policy on: A with the object unavailable is inserted');
  v_room := pg_temp.adm_room('QCA264F1');
  perform pg_temp.adm_check(v_room.settings = pg_temp.adm_mark(), 'the fallback lobby is stored on A');
  v_admission := pg_temp.adm_admission('QCA264F1');
  perform pg_temp.adm_check(v_admission.catalog_revision = 'v8-legacy' and v_admission.reason = 'object-unavailable' and v_admission.pool_digest is null, 'its admission row says A and why');

  -- Everything that is not a Bundesliga lobby of the queue is as before.
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264O1', pg_temp.adm_mark(), 'brasileirao')) = 'ok', 'policy on: the lobby of another competition needs no word');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264O2', '{"roundSpeed":"normal"}', 'bundesliga')) = 'ok', 'policy on: a hosted public Bundesliga room needs no word');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264O3', '{"catalogAdmission":"v8-bundesliga-positions"}', 'bundesliga', 'private')) = 'ok', 'policy on: a private Bundesliga room needs no word');
  perform pg_temp.adm_check((pg_temp.adm_room('QCA264O3')).settings = '{"catalogAdmission":"v8-bundesliga-positions"}', 'a private room keeps the admission it was created with');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264O4', pg_temp.adm_mark() || pg_temp.adm_word(v_gen, 'v8-bundesliga-positions'), 'bundesliga', 'private')) = 'ok', 'a private room with the mark and a word is inserted');
  perform pg_temp.adm_check((pg_temp.adm_room('QCA264O4')).settings = pg_temp.adm_mark(), 'outside the queue a word admits nothing and is not stored');
  perform pg_temp.adm_check((select count(*) from public.multiplayer_quick_play_admissions admission join public.multiplayer_rooms room on room.id = admission.room_id
    where room.code in ('QCA264O1', 'QCA264O2', 'QCA264O3', 'QCA264O4')) = 0, 'no room outside the policy has an admission row');
  -- The rows the trigger wrote before the rooms satisfy the foreign key.
  set constraints all immediate;
  set constraints all deferred;
end $$;

-- 4. A lobby with an admission keeps it, whatever is written to it later.
do $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_digest text := '106c6bc3fbf9ca26ee725cdf6950e2ed4c6dc16d862152f179d144904a46d080';
begin
  -- A write that stores the settings without the admission (an older function): it is put back.
  update public.multiplayer_rooms set settings = pg_temp.adm_mark() || '{"lobbyReadyAt":"2026-12-01T06:00:10.000Z"}' where code = 'QCA264E1';
  v_room := pg_temp.adm_room('QCA264E1');
  perform pg_temp.adm_check(v_room.settings->>'catalogAdmission' = 'v8-bundesliga-positions' and v_room.settings ? 'lobbyReadyAt', 'a lobby born on E keeps its admission through a write that drops it');
  update public.multiplayer_rooms set settings = settings || '{"catalogAdmission":"v8-bundesliga-history"}' where code = 'QCA264E1';
  perform pg_temp.adm_check((pg_temp.adm_room('QCA264E1')).settings->>'catalogAdmission' = 'v8-bundesliga-positions', 'nor does a write move it to another revision');
  update public.multiplayer_rooms set settings = settings || '{"catalogAdmission":"v8-bundesliga-positions"}' where code in ('QCA264F1', 'QCA264A2');
  perform pg_temp.adm_check(not exists (select 1 from public.multiplayer_rooms where code in ('QCA264F1', 'QCA264A2') and settings ? 'catalogAdmission'),
    'a lobby born on A is never promoted');
  -- A lobby from before the policy (no admission row) is not judged.
  update public.multiplayer_rooms set settings = settings || '{"catalogAdmission":"v8-bundesliga-positions"}' where code = 'QCA264A1';
  perform pg_temp.adm_check((pg_temp.adm_room('QCA264A1')).settings->>'catalogAdmission' = 'v8-bundesliga-positions', 'a room without an admission row is written as before');
  update public.multiplayer_rooms set settings = settings - 'catalogAdmission' where code = 'QCA264A1';

  -- The pin of the kickoff: the revision and the digest of the admission, or nothing.
  perform pg_temp.adm_check(pg_temp.adm_run($q$update public.multiplayer_rooms set status = 'drafting', settings = settings || '{"catalogRevision":"v8-legacy"}', replay_pool_hash = repeat('a', 64) where code = 'QCA264E1'$q$)
    = 'MPQ04 quick-play-admission-mismatch', 'a lobby born on E cannot be pinned on A');
  perform pg_temp.adm_check(pg_temp.adm_run(format($q$update public.multiplayer_rooms set status = 'drafting', settings = settings || '{"catalogRevision":"v8-bundesliga-positions"}', replay_pool_hash = %L where code = 'QCA264E1'$q$, repeat('a', 64)))
    = 'MPQ04 quick-play-admission-mismatch', 'nor on another digest of E');
  perform pg_temp.adm_check(pg_temp.adm_run($q$update public.multiplayer_rooms set status = 'drafting', settings = settings || '{"catalogRevision":"v8-bundesliga-positions"}' where code = 'QCA264F1'$q$)
    = 'MPQ04 quick-play-admission-mismatch', 'a lobby born on A cannot be pinned on E');
  perform pg_temp.adm_check((pg_temp.adm_room('QCA264E1')).status = 'lobby' and (pg_temp.adm_room('QCA264F1')).status = 'lobby', 'a refused kickoff leaves the lobby as it was');
  -- The kickoff of the room function: pin and digest together.
  perform pg_temp.adm_check(pg_temp.adm_run(format($q$update public.multiplayer_rooms set status = 'drafting', started_at = now(),
    settings = settings || '{"catalogRevision":"v8-bundesliga-positions","draftInitialization":{"token":"t","claimedAt":"2026-12-01T06:01:00.000Z"}}', replay_pool_hash = %L where code = 'QCA264E1'$q$, v_digest)) = 'ok',
    'a lobby born on E is pinned on E with its digest');
  -- 0106 reopens an expired kickoff: the lobby comes back with its pin, its digest and its admission.
  update public.multiplayer_rooms set status = 'lobby', started_at = null, settings = settings - 'draftInitialization' - 'catalogAdmission' where code = 'QCA264E1';
  v_room := pg_temp.adm_room('QCA264E1');
  perform pg_temp.adm_check(v_room.settings->>'catalogAdmission' = 'v8-bundesliga-positions' and v_room.settings->>'catalogRevision' = 'v8-bundesliga-positions' and v_room.replay_pool_hash = v_digest,
    'a reopened kickoff is the same lobby on E, even from a writer that dropped the admission');
  update public.multiplayer_rooms set settings = settings - 'catalogRevision', replay_pool_hash = null where code = 'QCA264E1';
  perform pg_temp.adm_check(pg_temp.adm_run($q$update public.multiplayer_rooms set status = 'drafting', settings = settings || '{"catalogRevision":"v8-legacy"}', replay_pool_hash = repeat('b', 64) where code = 'QCA264F1'$q$) = 'ok',
    'a lobby born on A is pinned on A with the digest of its pool');
  update public.multiplayer_rooms set status = 'lobby', settings = settings - 'catalogRevision', replay_pool_hash = null where code = 'QCA264F1';

  -- Nothing rewrites an admission: the service role reads the tables and writes neither.
  perform pg_temp.adm_check(not has_table_privilege('service_role', 'public.multiplayer_quick_play_admissions', 'insert, update, delete, truncate')
    and has_table_privilege('service_role', 'public.multiplayer_quick_play_admissions', 'select'), 'the service role only reads the admissions');
  perform pg_temp.adm_check(not has_table_privilege('service_role', 'public.multiplayer_quick_play_catalog_policy', 'insert, update, delete, truncate')
    and has_table_privilege('service_role', 'public.multiplayer_quick_play_catalog_policy', 'select'), 'the service role only reads the policy');
  perform pg_temp.adm_check(not has_table_privilege('anon', 'public.multiplayer_quick_play_catalog_policy', 'select, insert, update, delete')
    and not has_table_privilege('authenticated', 'public.multiplayer_quick_play_catalog_policy', 'select, insert, update, delete')
    and not has_table_privilege('anon', 'public.multiplayer_quick_play_admissions', 'select, insert, update, delete')
    and not has_table_privilege('authenticated', 'public.multiplayer_quick_play_admissions', 'select, insert, update, delete'), 'the browser roles reach neither table');
  perform pg_temp.adm_check(has_function_privilege('service_role', 'public.set_multiplayer_quick_play_catalog_admission(text, boolean)', 'execute')
    and not has_function_privilege('authenticated', 'public.set_multiplayer_quick_play_catalog_admission(text, boolean)', 'execute')
    and not has_function_privilege('anon', 'public.set_multiplayer_quick_play_catalog_admission(text, boolean)', 'execute'), 'only the service role switches the policy');
  perform pg_temp.adm_check(not has_function_privilege('authenticated', 'public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz, text[])', 'execute')
    and not has_function_privilege('anon', 'public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz, text[])', 'execute')
    and has_function_privilege('service_role', 'public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz, text[])', 'execute')
    and has_function_privilege('service_role', 'public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz)', 'execute')
    and not has_function_privilege('authenticated', 'public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz)', 'execute'),
    'both claims stay with the service role');
end $$;

-- 5. A seat in a lobby born on E: only for an app that reads E, whoever asks.
do $$
declare
  v_reader uuid := '00000000-0000-4000-8000-000000026401';
  v_old uuid := '00000000-0000-4000-8000-000000026402';
  v_other uuid := '00000000-0000-4000-8000-000000026403';
  v_e constant text[] := array['v8-league-positions', 'v8-bundesliga-history', 'v8-bundesliga-positions'];
  v_c constant text[] := array['v8-league-positions', 'v8-bundesliga-history'];
  v_hash text;
  v_slot integer;
begin
  insert into auth.users (id, email) values
    (v_reader, 'quick-admission-0264-a@example.invalid'), (v_old, 'quick-admission-0264-b@example.invalid'), (v_other, 'quick-admission-0264-c@example.invalid');

  -- An app without E: no protocol (no list), a list without E, and the function of 0075.
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264E1', v_old, array[]::text[]) = 'P0001 app-update-required', 'E lobby: an app that lists nothing is asked to update');
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264E1', v_old, v_c) = 'P0001 app-update-required', 'E lobby: an app that reads B and C is asked to update');
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264E1', v_old, null) = 'P0001 quick-play-writer-outdated', 'E lobby: a caller that does not say what the app reads gets no seat');
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264E1', v_old, null, true) = 'P0001 quick-play-writer-outdated', 'E lobby: the claim of 0075 gets no seat');
  perform pg_temp.adm_check(pg_temp.adm_seats('QCA264E1') = 0 and (select count(*) from public.multiplayer_players player where player.room_id = (pg_temp.adm_room('QCA264E1')).id) = 0,
    'E lobby: the refused claims wrote no seat');

  -- An app that reads E: the lowest free seat, as 0075 gives it.
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264E1', v_reader, v_e, false, 'reader-token') = 'ok', 'E lobby: an app that reads E takes a seat');
  select slot_number, guest_token_hash into v_slot, v_hash from public.multiplayer_players where room_id = (pg_temp.adm_room('QCA264E1')).id and auth_user_id = v_reader;
  perform pg_temp.adm_check(v_slot = 1 and v_hash = 'reader-token', 'it is seat 1');
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264E1', v_other, array['v8-bundesliga-positions'], false, 'other-token') = 'ok', 'E lobby: E alone in the list is enough');
  perform pg_temp.adm_check((select slot_number from public.multiplayer_players where room_id = (pg_temp.adm_room('QCA264E1')).id and auth_user_id = v_other) = 2, 'the next entrant gets seat 2');

  -- The same account from an app without E: its seat is neither refreshed nor given a new session.
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264E1', v_reader, v_c, false, 'stolen-token') = 'P0001 app-update-required', 'E lobby: the seat of an account is not refreshed from an app without E');
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264E1', v_reader, null, true, 'stolen-token') = 'P0001 quick-play-writer-outdated', 'nor through the claim of 0075');
  perform pg_temp.adm_check((select guest_token_hash from public.multiplayer_players where room_id = (pg_temp.adm_room('QCA264E1')).id and auth_user_id = v_reader) = 'reader-token',
    'the session of that seat is the one it had');
  -- A seat somebody left is a new seat: not for an app without E.
  update public.multiplayer_players set draft_status = 'left' where room_id = (pg_temp.adm_room('QCA264E1')).id and auth_user_id = v_other;
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264E1', v_old, v_c) = 'P0001 app-update-required', 'E lobby: a seat somebody left is not given to an app without E');
  perform pg_temp.adm_check((select auth_user_id from public.multiplayer_players where room_id = (pg_temp.adm_room('QCA264E1')).id and slot_number = 2) = v_other
    and pg_temp.adm_seats('QCA264E1') = 1, 'the left seat is as it was');

  -- Lobbies on A (from before the policy, by the policy off, by the fallback) seat every app, through either claim.
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264A1', v_old, null, true) = 'ok', 'A lobby from before the policy: the claim of 0075 seats as before');
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264A2', v_old, array[]::text[]) = 'ok', 'A lobby by the policy off: an app that lists nothing takes a seat');
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264F1', v_old, null, true) = 'ok', 'A lobby by the fallback: the claim of 0075 seats as before');
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264F1', v_reader, v_e) = 'ok', 'A lobby by the fallback: an app that reads E takes a seat too');
  perform pg_temp.adm_check(pg_temp.adm_seats('QCA264A1') = 1 and pg_temp.adm_seats('QCA264A2') = 1 and pg_temp.adm_seats('QCA264F1') = 2, 'those seats were written');
  -- A private room on E is outside the queue: its seats are judged by the room function, as before.
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264O3', v_old, null, true) = 'ok', 'a private room on E: the claim of 0075 is as before');
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264O2', v_old, array[]::text[]) = 'ok', 'a hosted public room: the new claim seats every app');

  -- The answers of 0075 are the same through both functions.
  update public.multiplayer_rooms set status = 'live' where code = 'QCA264O2';
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264O2', v_other, v_e) = 'P0001 room-already-started' and pg_temp.adm_claim('QCA264O2', v_other, null, true) = 'P0001 room-already-started',
    'a started room answers room-already-started');
  perform pg_temp.adm_check(pg_temp.adm_run(format($q$select public.claim_multiplayer_room_seat(%L::uuid, %L::uuid, 'x', '4-3-3', 't', false, false, now(), null)$q$, gen_random_uuid(), v_other)) = 'P0001 room-not-found',
    'a room that does not exist answers room-not-found');
  -- A started room on E: the answer is still the one of a started room (the reclaim of a seat in
  -- play is the room function's to judge).
  update public.multiplayer_rooms set status = 'drafting', settings = settings || '{"catalogRevision":"v8-bundesliga-positions"}',
    replay_pool_hash = '106c6bc3fbf9ca26ee725cdf6950e2ed4c6dc16d862152f179d144904a46d080' where code = 'QCA264E1';
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264E1', v_old, null, true) = 'P0001 room-already-started' and pg_temp.adm_claim('QCA264E1', v_old, v_c) = 'P0001 room-already-started',
    'a started room on E answers room-already-started');
  update public.multiplayer_rooms set status = 'lobby', settings = settings - 'catalogRevision', replay_pool_hash = null where code = 'QCA264E1';
end $$;

-- 6. The policy goes off again: new lobbies on A, and the lobby born on E stays what it is.
do $$
declare
  v_old uuid := '00000000-0000-4000-8000-000000026402';
  v_before bigint := pg_temp.adm_generation();
  v_gen bigint;
  v_rows bigint := (select count(*) from public.multiplayer_quick_play_admissions);
begin
  perform public.set_multiplayer_quick_play_catalog_admission('bundesliga', false);
  v_gen := pg_temp.adm_generation();
  perform pg_temp.adm_check(v_gen = v_before + 1, 'switching off moves the generation');
  perform pg_temp.adm_check((select count(*) from public.multiplayer_quick_play_admissions) = v_rows
    and (pg_temp.adm_admission('QCA264E1')).catalog_revision = 'v8-bundesliga-positions'
    and (pg_temp.adm_room('QCA264E1')).settings->>'catalogAdmission' = 'v8-bundesliga-positions', 'switching off touches no room and no admission');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264R1', pg_temp.adm_mark() || pg_temp.adm_word(v_before, 'v8-bundesliga-positions'))) = 'MPQ02 quick-play-admission-stale',
    'after the switch off: E decided before it is refused as stale');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264R1', pg_temp.adm_mark() || pg_temp.adm_word(v_gen, 'v8-legacy'))) = 'ok', 'after the switch off: the next lobby is born on A');
  perform pg_temp.adm_check(pg_temp.adm_run(pg_temp.adm_insert('QCA264R2', pg_temp.adm_mark())) = 'ok', 'after the switch off: a lobby without a word is inserted again');
  -- The lobby born on E: still E for a seat and for its pin.
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264E1', v_old, array['v8-bundesliga-history']) = 'P0001 app-update-required', 'after the switch off: the E lobby still asks an app without E to update');
  perform pg_temp.adm_check(pg_temp.adm_claim('QCA264E1', v_old, null, true) = 'P0001 quick-play-writer-outdated', 'and still refuses the claim of 0075');
  perform pg_temp.adm_check(pg_temp.adm_run($q$update public.multiplayer_rooms set status = 'drafting', settings = settings || '{"catalogRevision":"v8-legacy"}' where code = 'QCA264E1'$q$)
    = 'MPQ04 quick-play-admission-mismatch', 'and still cannot be pinned on A');
end $$;

-- 7. Closing and deleting: the mark of 0258 stays, and the admission goes with the room alone.
do $$
declare
  v_id uuid := (pg_temp.adm_room('QCA264E1')).id;
begin
  -- As prune_multiplayer_rooms closes a room of the queue.
  update public.multiplayer_rooms set status = 'finished', host_player_id = null, live_state = null,
    settings = jsonb_build_object('quickPlay', settings->'quickPlay'), updated_at = now() - interval '2 days' where code = 'QCA264E1';
  perform pg_temp.adm_check((pg_temp.adm_room('QCA264E1')).settings = jsonb_build_object('quickPlay', pg_temp.adm_mark()->'quickPlay'), 'a closed room of the queue keeps its mark alone');
  perform pg_temp.adm_check(exists (select 1 from public.multiplayer_quick_play_admissions where room_id = v_id), 'and its admission row');
  delete from public.multiplayer_rooms where code = 'QCA264E1';
  perform pg_temp.adm_check(not exists (select 1 from public.multiplayer_quick_play_admissions where room_id = v_id), 'the admission row goes with the room');
end $$;

-- 8. As the service role, the role of the room function: the insert with a word, the claim and
--    the switch work; the tables are not writable.
do $$
declare
  v_gen bigint;
  v_denied integer := 0;
  v_seat integer;
  v_claim_error text;
  v_room uuid;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
  select (public.set_multiplayer_quick_play_catalog_admission('bundesliga', true)->>'generation')::bigint into v_gen;
  insert into public.multiplayer_rooms (code, visibility, competition, league, mode, capacity, seed, engine_version, settings)
  values ('QCA264S1', 'public', 'bundesliga', 'bundesliga', 'roundRobin', 18, 1, 8,
    jsonb_build_object('quickPlay', jsonb_build_object('key', 'quick:2026-12-01T06:00:00.000Z', 'version', 2, 'competition', 'champions'),
      'quickPlayAdmission', jsonb_build_object('generation', v_gen, 'revision', 'v8-bundesliga-positions')))
  returning id into v_room;
  select slot_number into v_seat from public.claim_multiplayer_room_seat(v_room, '00000000-0000-4000-8000-000000026401'::uuid, 'Entrant', '4-3-3', 'service-token', false, false, now(), array['v8-bundesliga-positions']);
  begin
    perform public.claim_multiplayer_room_seat(v_room, '00000000-0000-4000-8000-000000026402'::uuid, 'Entrant', '4-3-3', 'old-token', false, false, now());
  exception when others then
    v_claim_error := sqlerrm;
  end;
  begin
    update public.multiplayer_quick_play_catalog_policy set enabled = false;
  exception when insufficient_privilege then v_denied := v_denied + 1;
  end;
  begin
    update public.multiplayer_quick_play_admissions set catalog_revision = 'v8-legacy' where room_id = v_room;
  exception when insufficient_privilege then v_denied := v_denied + 1;
  end;
  begin
    delete from public.multiplayer_quick_play_admissions where room_id = v_room;
  exception when insufficient_privilege then v_denied := v_denied + 1;
  end;
  begin
    insert into public.multiplayer_quick_play_admissions (room_id, competition, engine_version, catalog_revision, generation)
    values (v_room, 'bundesliga', 8, 'v8-legacy', v_gen);
  exception when insufficient_privilege then v_denied := v_denied + 1;
  end;
  perform public.set_multiplayer_quick_play_catalog_admission('bundesliga', false);
  reset role;
  perform pg_temp.adm_check(v_seat = 1, 'service role: the claim with the list seats an app that reads E');
  perform pg_temp.adm_check(v_claim_error = 'quick-play-writer-outdated', 'service role: the claim of 0075 is refused in the E lobby');
  perform pg_temp.adm_check(v_denied = 4, 'service role: no direct write to the policy or to an admission');
  perform pg_temp.adm_check((pg_temp.adm_admission('QCA264S1')).catalog_revision = 'v8-bundesliga-positions', 'service role: the insert with a word wrote the admission');
  perform pg_temp.adm_check((select enabled from public.multiplayer_quick_play_catalog_policy where competition = 'bundesliga') = false, 'service role: the switch worked both ways');
end $$;

rollback;
