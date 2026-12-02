\set ON_ERROR_STOP on
-- 0226: what the server published for the Daily Challenge. The engine fingerprints come only from
-- daily-challenge-submit (service role) and the agenda etags only from daily_agenda, through a
-- trigger: no client can write or read either history.
begin;

create function pg_temp.published_check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'Daily published values: %', label; end if;
end $$;

-- The replaced_at of a fingerprint in an answer of publish_daily_engine_fingerprint: 'absent' when
-- the answer does not name it, 'published' when it is the published one.
create function pg_temp.fingerprint_in(answer jsonb, fingerprint text) returns text language sql as $$
  select coalesce(
    (select coalesce(item->>'replaced_at', 'published') from jsonb_array_elements(answer) item where item->>'fingerprint' = fingerprint),
    'absent')
$$;

do $$
declare
  v_first constant text := repeat('a', 64);
  v_second constant text := repeat('b', 64);
  v_third constant text := repeat('c', 64);
  v_day constant date := date '2031-03-10';
  v_role text;
  v_table text;
  v_function text;
  v_answer jsonb;
  v_history jsonb;
begin
  -- Both tables: RLS on, no policy, nothing for the browser roles.
  foreach v_table in array array['daily_engine_fingerprints', 'daily_agenda_etags'] loop
    perform pg_temp.published_check(
      (select relrowsecurity from pg_class where oid = ('public.' || v_table)::regclass),
      v_table || ' has RLS on');
    perform pg_temp.published_check(
      not exists (select 1 from pg_policies where schemaname = 'public' and tablename = v_table),
      v_table || ' has no policy');
    foreach v_role in array array['anon', 'authenticated'] loop
      perform pg_temp.published_check(
        not has_table_privilege(v_role, 'public.' || v_table, 'select')
        and not has_table_privilege(v_role, 'public.' || v_table, 'insert')
        and not has_table_privilege(v_role, 'public.' || v_table, 'update')
        and not has_table_privilege(v_role, 'public.' || v_table, 'delete'),
        v_role || ' has no privilege on ' || v_table);
    end loop;
  end loop;
  foreach v_function in array array[
    'public.publish_daily_engine_fingerprint(text)',
    'public.daily_agenda_etag_history(date, text, text)',
    'public.record_daily_agenda_etag()'
  ] loop
    foreach v_role in array array['anon', 'authenticated'] loop
      perform pg_temp.published_check(
        not has_function_privilege(v_role, v_function, 'execute'),
        v_role || ' cannot execute ' || v_function);
    end loop;
  end loop;
  perform pg_temp.published_check(
    has_function_privilege('service_role', 'public.publish_daily_engine_fingerprint(text)', 'execute')
    and has_function_privilege('service_role', 'public.daily_agenda_etag_history(date, text, text)', 'execute'),
    'service_role executes both functions');

  -- Without the service role claim both functions refuse.
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  begin
    perform public.publish_daily_engine_fingerprint(v_first);
    perform pg_temp.published_check(false, 'publish_daily_engine_fingerprint refuses another role');
  exception when insufficient_privilege then
    perform pg_temp.published_check(sqlerrm = 'service-role-only', 'the fingerprint refusal says service-role-only, got ' || sqlerrm);
  end;
  begin
    perform public.daily_agenda_etag_history(v_day, 'main', v_first);
    perform pg_temp.published_check(false, 'daily_agenda_etag_history refuses another role');
  exception when insufficient_privilege then
    perform pg_temp.published_check(sqlerrm = 'service-role-only', 'the etag refusal says service-role-only, got ' || sqlerrm);
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- 1. Engine fingerprints. The rows the migration entered depend on the day it runs: start clean.
  delete from public.daily_engine_fingerprints;

  v_answer := public.publish_daily_engine_fingerprint(v_first);
  perform pg_temp.published_check(
    jsonb_array_length(v_answer) = 1 and pg_temp.fingerprint_in(v_answer, v_first) = 'published',
    'the first bundle is the published one');

  -- The same instance asks again, and so does every other instance of that deploy: nothing moves.
  update public.daily_engine_fingerprints set first_published_at = now() - interval '3 days', last_published_at = now() - interval '3 days'
  where fingerprint = v_first;
  v_answer := public.publish_daily_engine_fingerprint(v_first);
  perform pg_temp.published_check(
    jsonb_array_length(v_answer) = 1
    and (select last_published_at = now() - interval '3 days' and replaced_at is null from public.daily_engine_fingerprints where fingerprint = v_first),
    'publishing the published bundle again writes nothing');

  -- A deploy with another bundle replaces the one before, at that moment.
  v_answer := public.publish_daily_engine_fingerprint(v_second);
  perform pg_temp.published_check(
    jsonb_array_length(v_answer) = 2
    and pg_temp.fingerprint_in(v_answer, v_second) = 'published'
    and pg_temp.fingerprint_in(v_answer, v_first)::timestamptz = now(),
    'a new bundle is the published one and the one before is replaced now');
  perform pg_temp.published_check(
    (select count(*) from public.daily_engine_fingerprints where replaced_at is null) = 1,
    'one bundle is the published one');

  -- A rollback brings the first bundle back: it is the published one again, the second is replaced.
  update public.daily_engine_fingerprints set replaced_at = now() - interval '2 days' where fingerprint = v_first;
  v_answer := public.publish_daily_engine_fingerprint(v_first);
  perform pg_temp.published_check(
    pg_temp.fingerprint_in(v_answer, v_first) = 'published'
    and pg_temp.fingerprint_in(v_answer, v_second)::timestamptz = now()
    and (select first_published_at = now() - interval '3 days' and last_published_at = now() from public.daily_engine_fingerprints where fingerprint = v_first),
    'a bundle that comes back is the published one again');

  -- The answer carries when each one was replaced (the function applies the 7 days) and leaves out
  -- what was replaced more than 30 days ago.
  update public.daily_engine_fingerprints set replaced_at = now() - interval '8 days' where fingerprint = v_second;
  insert into public.daily_engine_fingerprints (fingerprint, replaced_at) values (v_third, now() - interval '31 days');
  v_answer := public.publish_daily_engine_fingerprint(v_first);
  perform pg_temp.published_check(
    jsonb_array_length(v_answer) = 2
    and pg_temp.fingerprint_in(v_answer, v_second)::timestamptz = now() - interval '8 days'
    and pg_temp.fingerprint_in(v_answer, v_third) = 'absent',
    'the answer says when a bundle was replaced and leaves out the ones of more than 30 days ago');

  begin
    perform public.publish_daily_engine_fingerprint('not-a-fingerprint');
    perform pg_temp.published_check(false, 'a fingerprint that is not 64 hex digits is refused');
  exception when sqlstate '22000' then
    perform pg_temp.published_check(sqlerrm = 'invalid-engine-fingerprint', 'the refusal says invalid-engine-fingerprint, got ' || sqlerrm);
  end;
  begin
    insert into public.daily_engine_fingerprints (fingerprint) values (v_third || 'x');
    perform pg_temp.published_check(false, 'the table refuses a fingerprint that is not 64 hex digits');
  exception when check_violation then
    null;
  end;
  begin
    insert into public.daily_engine_fingerprints (fingerprint) values (repeat('d', 64));
    perform pg_temp.published_check(false, 'the table refuses a second published bundle');
  exception when unique_violation then
    null;
  end;

  -- 2. Agenda etags. A day far ahead, so the publisher may rewrite it.
  perform public.publish_daily_agenda(jsonb_build_array(jsonb_build_object(
    'challenge_date', v_day, 'slot', 'main', 'day_index', 1, 'daily_number', 1, 'pool', 'br', 'league', 'brasileirao',
    'mode', 'roundRobin', 'formation_id', '4-3-3', 'style', 'balanced', 'seed', 1, 'etag', v_first)));
  v_history := public.daily_agenda_etag_history(v_day, 'main', v_first);
  perform pg_temp.published_check(
    v_history = jsonb_build_object('published', true, 'replaced_at', null),
    'the etag of a published day is on record as the published one, got ' || v_history::text);
  perform pg_temp.published_check(
    public.daily_agenda_etag_history(v_day, 'main', v_second) = jsonb_build_object('published', false)
    and public.daily_agenda_etag_history(v_day, 'extra', v_first) = jsonb_build_object('published', false)
    and public.daily_agenda_etag_history(v_day + 1, 'main', v_first) = jsonb_build_object('published', false),
    'an etag is published only for its own day and slot');

  -- A republish with the same descriptor moves nothing.
  update public.daily_agenda_etags set published_at = now() - interval '5 days' where challenge_date = v_day;
  perform public.publish_daily_agenda(jsonb_build_array(jsonb_build_object(
    'challenge_date', v_day, 'slot', 'main', 'day_index', 1, 'daily_number', 1, 'pool', 'br', 'league', 'brasileirao',
    'mode', 'roundRobin', 'formation_id', '4-3-3', 'style', 'balanced', 'seed', 1, 'etag', v_first)));
  perform pg_temp.published_check(
    (select count(*) = 1 and bool_and(published_at = now() - interval '5 days' and replaced_at is null)
     from public.daily_agenda_etags where challenge_date = v_day),
    'a republish of the same etag writes nothing to the history');

  -- A republish with another descriptor replaces the etag, and the history keeps both.
  perform public.publish_daily_agenda(jsonb_build_array(jsonb_build_object(
    'challenge_date', v_day, 'slot', 'main', 'day_index', 1, 'daily_number', 1, 'pool', 'br', 'league', 'brasileirao',
    'mode', 'roundRobin', 'formation_id', '4-4-2', 'style', 'balanced', 'seed', 1, 'etag', v_second)));
  perform pg_temp.published_check(
    public.daily_agenda_etag_history(v_day, 'main', v_first) = jsonb_build_object('published', true, 'replaced_at', now())
    and public.daily_agenda_etag_history(v_day, 'main', v_second) = jsonb_build_object('published', true, 'replaced_at', null),
    'a republish replaces the etag now and keeps the one before on record');

  -- A correction written straight to the table is on record too.
  update public.daily_agenda_etags set replaced_at = now() - interval '9 days' where challenge_date = v_day and etag = v_first;
  update public.daily_agenda set etag = v_third where challenge_date = v_day and slot = 'main';
  perform pg_temp.published_check(
    public.daily_agenda_etag_history(v_day, 'main', v_third) = jsonb_build_object('published', true, 'replaced_at', null)
    and public.daily_agenda_etag_history(v_day, 'main', v_second) = jsonb_build_object('published', true, 'replaced_at', now())
    and public.daily_agenda_etag_history(v_day, 'main', v_first) = jsonb_build_object('published', true, 'replaced_at', now() - interval '9 days'),
    'a direct update is recorded, and an older etag keeps the moment it was replaced');
  perform pg_temp.published_check(
    (select count(*) from public.daily_agenda_etags where challenge_date = v_day and replaced_at is null) = 1,
    'one etag is the published one of a day and slot');

  -- An etag that comes back is the published one again.
  update public.daily_agenda set etag = v_first where challenge_date = v_day and slot = 'main';
  perform pg_temp.published_check(
    public.daily_agenda_etag_history(v_day, 'main', v_first) = jsonb_build_object('published', true, 'replaced_at', null)
    and public.daily_agenda_etag_history(v_day, 'main', v_third) = jsonb_build_object('published', true, 'replaced_at', now()),
    'an etag that comes back is the published one again');

  -- An update of another column records nothing; a deleted day has no published etag.
  update public.daily_agenda_etags set published_at = now() - interval '1 day' where challenge_date = v_day and etag = v_first;
  update public.daily_agenda set seed = 2 where challenge_date = v_day and slot = 'main';
  perform pg_temp.published_check(
    (select published_at = now() - interval '1 day' and replaced_at is null from public.daily_agenda_etags where challenge_date = v_day and etag = v_first),
    'an update that keeps the etag writes nothing to the history');
  delete from public.daily_agenda where challenge_date = v_day and slot = 'main';
  perform pg_temp.published_check(
    public.daily_agenda_etag_history(v_day, 'main', v_first) = jsonb_build_object('published', true, 'replaced_at', now())
    and (select count(*) from public.daily_agenda_etags where challenge_date = v_day) = 3,
    'a deleted day keeps its etags, all replaced');

  -- Every row of the agenda has its etag on record as the published one (the migration entered the
  -- rows that were there, the trigger enters the rest).
  perform pg_temp.published_check(
    not exists (
      select 1 from public.daily_agenda agenda
      where not exists (
        select 1 from public.daily_agenda_etags etags
        where etags.challenge_date = agenda.challenge_date and etags.slot = agenda.slot
          and etags.etag = agenda.etag and etags.replaced_at is null)),
    'every agenda row has its etag on record');
end $$;

rollback;
