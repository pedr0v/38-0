\set ON_ERROR_STOP on
-- Permanent refusals of the multiplayer RPCs (0270). PostgREST runs a transaction again, with no
-- limit, when it fails with errcode 40001, so a refusal that a new attempt cannot change must use
-- another code. The messages are the contract with the Edge Function and the client.
begin;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

create function pg_temp.refusal_check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'Multiplayer refusals: %', label; end if;
end $$;

create function pg_temp.refusal_is(p_call text, p_message text, p_label text) returns void language plpgsql as $$
begin
  begin
    execute p_call;
  exception when others then
    perform pg_temp.refusal_check(sqlstate <> '40001', p_label || ' uses 40001, which PostgREST retries with no limit');
    perform pg_temp.refusal_check(sqlstate = 'PT409' and sqlerrm = p_message,
      p_label || ' expected PT409 ' || p_message || ', got ' || sqlstate || ' ' || sqlerrm);
    return;
  end;
  perform pg_temp.refusal_check(false, p_label || ' did not refuse');
end $$;

create temporary table refusal_users as select gen_random_uuid() as id;
insert into auth.users(id) select id from refusal_users;

do $$
declare
  v_user uuid;
  v_room uuid;
  v_lobby uuid;
  v_starting uuid;
  v_old uuid;
  v_seat uuid := gen_random_uuid();
  v_left uuid := gen_random_uuid();
  v_abandoned uuid := gen_random_uuid();
  v_lobby_seat uuid := gen_random_uuid();
  v_starting_seat uuid := gen_random_uuid();
  v_old_seat uuid := gen_random_uuid();
  v_started timestamptz := now();
  v_xi jsonb;
  v_beat text := 'select public.multiplayer_presence_beat_unbudgeted(%1$L, %2$L, %2$L, false, 0, now())';
  v_progress text := 'select public.record_multiplayer_draft_progress_unbudgeted(%1$L, %2$L, %2$L, 1, ''[["p",0,0]]'', %3$s)';
  v_confirm text := 'select public.commit_multiplayer_draft_confirmation(%L, %L, %L, %L, %L, 80)';
  v_chat text := 'select public.multiplayer_chat_send_unbudgeted(%1$L, %2$L, %2$L, ''hello'', null, now())';
  v_public_progress text := 'select public.record_multiplayer_draft_progress(%1$L, %2$L, %2$L, 1, ''[["p",0,0]]'', 8, %3$L, now(), 100)';
  v_answer jsonb;
  v_case record;
  v_functions text;
begin
  select id into v_user from refusal_users;
  insert into public.multiplayer_rooms(code, visibility, competition, league, mode, capacity, status, seed, engine_version, started_at)
  values ('REFDRAFT', 'private', 'worldcup', 'selecoes', 'worldcup', 48, 'drafting', 1, 8, v_started) returning id into v_room;
  insert into public.multiplayer_rooms(code, visibility, competition, league, mode, capacity, status, seed, engine_version)
  values ('REFLOBBY', 'private', 'worldcup', 'selecoes', 'worldcup', 48, 'lobby', 1, 8) returning id into v_lobby;
  insert into public.multiplayer_rooms(code, visibility, competition, league, mode, capacity, status, seed, engine_version, settings)
  values ('REFSTART', 'private', 'worldcup', 'selecoes', 'worldcup', 48, 'drafting', 1, 8,
    jsonb_build_object('draftInitialization', jsonb_build_object('token', gen_random_uuid()))) returning id into v_starting;
  insert into public.multiplayer_rooms(code, visibility, competition, league, mode, capacity, status, seed, engine_version)
  values ('REFOLD', 'private', 'worldcup', 'selecoes', 'worldcup', 48, 'drafting', 1, 6) returning id into v_old;

  -- The token hash of each seat is its own id. A seat above the capacity abandoned the draft.
  insert into public.multiplayer_players(id, room_id, slot_number, display_name, guest_token_hash, draft_status)
  select seat.id, seat.room_id, seat.slot, seat.name, seat.id::text, seat.draft_status
  from (values
    (v_seat, v_room, 1, 'Seated', 'drafting'),
    (v_left, v_room, 2, 'Left', 'left'),
    (v_abandoned, v_room, 49, 'Abandoned', 'left'),
    (v_lobby_seat, v_lobby, 1, 'Lobby', 'drafting'),
    (v_starting_seat, v_starting, 1, 'Starting', 'drafting'),
    (v_old_seat, v_old, 1, 'Old', 'drafting')
  ) as seat(id, room_id, slot, name, draft_status);
  select jsonb_agg(jsonb_build_object('name', 'Player ' || g)) into v_xi from generate_series(1, 11) g;

  perform pg_temp.refusal_is(format(v_beat, v_old, v_old_seat), 'room-engine-version-mismatch', 'heartbeat in a room of an older engine');
  perform pg_temp.refusal_is(format(v_beat, v_room, v_abandoned), 'draft-abandoned', 'heartbeat of an abandoned draft');
  perform pg_temp.refusal_is(format(v_beat, v_room, v_left), 'player-left', 'heartbeat of a player who left');

  perform pg_temp.refusal_is(format(v_progress, v_room, v_seat, 7), 'room-engine-version-mismatch', 'progress of another engine');
  perform pg_temp.refusal_is(format(v_progress, v_starting, v_starting_seat, 8), 'draft-initializing', 'progress while the draft starts');
  perform pg_temp.refusal_is(format(v_progress, v_room, v_abandoned, 8), 'draft-abandoned', 'progress of an abandoned draft');
  perform pg_temp.refusal_is(format(v_progress, v_room, v_left, 8), 'player-left', 'progress of a player who left');
  perform pg_temp.refusal_is(format(v_progress, v_lobby, v_lobby_seat, 8), 'room-not-drafting', 'progress in a lobby');

  perform pg_temp.refusal_is(format(v_confirm, v_room, v_seat, v_user, v_started - interval '1 minute', v_xi),
    'draft-confirmation-window-closed', 'confirmation of another draft start');
  perform pg_temp.refusal_is(format(v_confirm, v_room, v_seat, v_user, v_started, v_xi),
    'draft-confirmation-player-lost', 'confirmation of a seat of another account');
  perform pg_temp.refusal_is(format('select public.complete_multiplayer_draft_initialization(%L, %L)', v_starting, gen_random_uuid()),
    'draft-initialization-lost', 'draft start of another claim');
  perform pg_temp.refusal_is(format(v_chat, v_room, v_left), 'player-left', 'chat of a player who left');

  -- The public draft progress returns four refusals as data with HTTP 409, so the budget charge stays.
  for v_case in
    select * from (values
      ('draft-abandoned', v_room, v_abandoned, 'PT409'),
      ('player-left', v_room, v_left, 'PT409'),
      ('player-not-found', v_room, gen_random_uuid(), 'P0002'),
      ('room-engine-version-mismatch', v_old, v_old_seat, 'PT409')
    ) as refusal(message, room_id, player_id, code)
  loop
    perform set_config('response.status', '', true);
    execute format(v_public_progress, v_case.room_id, v_case.player_id, v_user) into v_answer;
    perform pg_temp.refusal_check(
      v_answer = jsonb_build_object('error', v_case.message, 'message', v_case.message, 'code', v_case.code),
      'public progress returns ' || v_case.message || ', got ' || v_answer::text);
    perform pg_temp.refusal_check(current_setting('response.status') = '409', 'public progress answers 409 for ' || v_case.message);
  end loop;
  perform pg_temp.refusal_check(
    (select request_count = 4 from public.multiplayer_user_budget where user_id = v_user),
    'refused progress keeps its budget charge');
  -- The other two go through its catch and leave as errors.
  perform pg_temp.refusal_is(format(v_public_progress, v_starting, v_starting_seat, v_user), 'draft-initializing', 'public progress while the draft starts');
  perform pg_temp.refusal_is(format(v_public_progress, v_lobby, v_lobby_seat, v_user), 'room-not-drafting', 'public progress in a lobby');

  select string_agg(p.oid::regprocedure::text, '; ' order by p.oid::regprocedure::text) into v_functions
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosrc ~* 'errcode\s*=\s*''(40001|serialization_failure)''';
  perform pg_temp.refusal_check(v_functions is null, 'a public function raises 40001: ' || coalesce(v_functions, ''));
end $$;

rollback;
