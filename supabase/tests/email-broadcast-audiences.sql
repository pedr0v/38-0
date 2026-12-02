\set ON_ERROR_STOP on
-- Broadcast audiences of 0201 (t_1887f984): the language of an account, the language filter of
-- every audience, active-30d-non-members and benefits-viewers:<campaign>.
-- Runs as postgres inside one rolled-back transaction.
begin;

do $$ begin perform set_config('request.jwt.claims', '{"role":"service_role"}', true); end $$;

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'db:verify assertion failed: %', p_name using errcode = 'P0001';
  end if;
end;
$$;

-- Every page of an audience, in the order the engine reads it.
create function pg_temp.audience_ids(p_audience text, p_language text default null) returns uuid[]
language plpgsql as $$
declare ids uuid[] := '{}'; page_ids uuid[]; page integer := 1;
begin
  loop
    select array_agg(a.user_id) into page_ids
    from public.email_broadcast_audience_page(p_audience, page, 500, p_language) a;
    ids := ids || coalesce(page_ids[1:500], '{}');
    exit when coalesce(cardinality(page_ids), 0) <= 500;
    page := page + 1;
  end loop;
  return ids;
end; $$;

-- The fixtures of this file that an audience answers with, in id order.
create function pg_temp.mine(p_audience text, p_language text default null) returns uuid[]
language sql as $$
  select coalesce(array_agg(id order by id), '{}')
  from unnest(pg_temp.audience_ids(p_audience, p_language)) id
  where id::text like '00000000-0000-4000-8000-0000000201%';
$$;

do $$
declare
  pt_user uuid := '00000000-0000-4000-8000-000000020101';
  en_user uuid := '00000000-0000-4000-8000-000000020102';
  es_user uuid := '00000000-0000-4000-8000-000000020103';
  fr_user uuid := '00000000-0000-4000-8000-000000020104';
  member uuid := '00000000-0000-4000-8000-000000020105';
  idle uuid := '00000000-0000-4000-8000-000000020106';
  school uuid := '00000000-0000-4000-8000-000000020107';
  unconfirmed uuid := '00000000-0000-4000-8000-000000020108';
  lapsed uuid := '00000000-0000-4000-8000-000000020109';
  everyone uuid[];
  players uuid[];
  v_bad text;
  n integer;
begin
  everyone := array[pt_user, en_user, es_user, fr_user, member, idle, school, unconfirmed, lapsed];
  -- Who played in the last 30 days: everyone but `idle`.
  players := array[pt_user, en_user, es_user, fr_user, member, school, unconfirmed, lapsed];

  perform pg_temp.assert_true(
    public.email_account_language(null) = 'pt'
      and public.email_account_language('{}') = 'pt'
      and public.email_account_language('{"language":"pt"}') = 'pt'
      and public.email_account_language('{"language":"en"}') = 'en'
      and public.email_account_language('{"language":"es"}') = 'es'
      and public.email_account_language('{"language":"fr"}') = 'pt'
      and public.email_account_language('{"language":"EN"}') = 'pt'
      and public.email_account_language('{"language":null}') = 'pt'
      and public.email_account_language('{"language":["en"]}') = 'pt',
    'an account reads its emails in pt, en or es, and in pt when the site wrote nothing else');

  insert into auth.users(id, email, created_at, email_confirmed_at, raw_user_meta_data) values
    (pt_user, 'audience-pt@example.invalid', now() - interval '90 days', now() - interval '90 days', '{}'),
    (en_user, 'audience-en@example.invalid', now() - interval '80 days', now() - interval '80 days', '{"language":"en"}'),
    (es_user, 'audience-es@example.invalid', now() - interval '70 days', now() - interval '70 days', '{"language":"es"}'),
    (fr_user, 'audience-fr@example.invalid', now() - interval '60 days', now() - interval '60 days', '{"language":"fr"}'),
    (member, 'audience-member@example.invalid', now() - interval '50 days', now() - interval '50 days', '{"language":"pt"}'),
    (idle, 'audience-idle@example.invalid', now() - interval '40 days', now() - interval '40 days', '{"language":"pt"}'),
    (school, 'audience@escola.pr.gov.br', now() - interval '30 days', now() - interval '30 days', '{"language":"pt"}'),
    (unconfirmed, 'audience-typo@example.invalid', now() - interval '20 days', null, '{"language":"pt"}'),
    (lapsed, 'audience-lapsed@example.invalid', now() - interval '10 days', now() - interval '10 days', '{"language":"pt"}');
  insert into public.profiles(id, paid) select unnest(everyone), false
    on conflict (id) do update set paid = false, paid_until = null;
  update public.profiles set paid = true, paid_until = now() + interval '20 days' where id = member;
  -- paid stayed true after the paid period ended: not a member.
  update public.profiles set paid = true, paid_until = now() - interval '3 days' where id = lapsed;
  insert into public.trophy_room(user_id, updated_at)
    select unnest(players), now() - interval '2 days'
    on conflict (user_id) do update set updated_at = excluded.updated_at;
  insert into public.trophy_room(user_id, updated_at) values (idle, now() - interval '31 days')
    on conflict (user_id) do update set updated_at = excluded.updated_at;

  -- active-30d-non-members: who played, has a confirmed address outside a school and is no member.
  perform pg_temp.assert_true(
    pg_temp.mine('active-30d') = array[pt_user, en_user, es_user, fr_user, member, lapsed],
    'active-30d keeps the members');
  perform pg_temp.assert_true(
    pg_temp.mine('active-30d-non-members') = array[pt_user, en_user, es_user, fr_user, lapsed],
    'active-30d-non-members is active-30d without the accounts that are members now');
  perform pg_temp.assert_true(
    pg_temp.mine('active-90d') = array[pt_user, en_user, es_user, fr_user, member, idle, lapsed],
    'active-90d keeps its 90-day window');

  -- The language filter.
  perform pg_temp.assert_true(
    pg_temp.mine('active-30d-non-members', 'pt') = array[pt_user, fr_user, lapsed]
      and pg_temp.mine('active-30d-non-members', 'en') = array[en_user]
      and pg_temp.mine('active-30d-non-members', 'es') = array[es_user],
    'a language keeps only the accounts that read in it');
  -- Three payloads, one per language, reach every account of the audience once.
  select count(*) into n from (
    select unnest(pg_temp.audience_ids('active-30d-non-members', 'pt'))
    union all select unnest(pg_temp.audience_ids('active-30d-non-members', 'en'))
    union all select unnest(pg_temp.audience_ids('active-30d-non-members', 'es'))
  ) per_language(id);
  perform pg_temp.assert_true(
    n = cardinality(pg_temp.audience_ids('active-30d-non-members'))
      and (select count(distinct id) = n from (
        select unnest(pg_temp.audience_ids('active-30d-non-members', 'pt'))
        union all select unnest(pg_temp.audience_ids('active-30d-non-members', 'en'))
        union all select unnest(pg_temp.audience_ids('active-30d-non-members', 'es'))
      ) per_language(id)),
    'the three languages split an audience with no account left out and none twice');
  perform pg_temp.assert_true(
    pg_temp.mine('all', 'en') = array[en_user]
      and pg_temp.mine('members', 'pt') = array[member]
      and pg_temp.mine('members', 'en') = '{}'
      and pg_temp.mine('non-members', 'es') = array[es_user]
      and pg_temp.mine('non-members-30d', 'pt') = array[lapsed]
      and pg_temp.mine('active-30d', 'pt') = array[pt_user, fr_user, member, lapsed]
      and pg_temp.mine('active-90d', 'es') = array[es_user],
    'every named audience takes the language');
  insert into public.account_notices(user_id, notice_key)
    select unnest(array[pt_user, es_user, school, unconfirmed]), 'db-verify-0201';
  perform pg_temp.assert_true(
    pg_temp.mine('account-notice:db-verify-0201') = array[pt_user, es_user, school]
      and pg_temp.mine('account-notice:db-verify-0201', 'es') = array[es_user]
      and pg_temp.mine('account-notice:db-verify-0201', 'pt') = array[pt_user, school],
    'an account notice takes the language and still reaches a school');
  foreach v_bad in array array['PT', 'fr', '', 'pt-BR', 'en '] loop
    begin
      perform count(*) from public.email_broadcast_audience_page('active-30d', 1, 500, v_bad);
      perform pg_temp.assert_true(false, 'invalid email language accepted: ' || v_bad);
    exception when sqlstate '22000' then
      perform pg_temp.assert_true(sqlerrm = 'invalid-email-broadcast-language', 'invalid email language error: ' || v_bad);
    end;
  end loop;
  foreach v_bad in array array['active-30d-members', 'active-90d-non-members', 'active-30d-non-members:pt'] loop
    begin
      perform count(*) from public.email_broadcast_audience_page(v_bad, 1, 500);
      perform pg_temp.assert_true(false, 'invalid email audience accepted: ' || v_bad);
    exception when sqlstate '22000' then
      perform pg_temp.assert_true(sqlerrm = 'invalid-email-broadcast-audience', 'invalid email audience error: ' || v_bad);
    end;
  end loop;

  -- The Edge Function deployed before this migration names three arguments.
  perform pg_temp.assert_true(
    (select count(*) from public.email_broadcast_audience_page(
      p_audience => 'active-30d-non-members', p_page => 1, p_page_size => 500) a where a.user_id = any(everyone)) = 5
      and to_regprocedure('public.email_broadcast_audience_page(text, integer, integer)') is null
      and (select count(*) = 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
        where s.nspname = 'public' and p.proname = 'email_broadcast_audience_page'),
    'a call with three named arguments reaches the one function there is');
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.email_broadcast_audience_page(text, integer, integer, text)', 'execute')
      and not has_function_privilege('authenticated', 'public.email_broadcast_audience_page(text, integer, integer, text)', 'execute')
      and has_function_privilege('service_role', 'public.email_broadcast_audience_page(text, integer, integer, text)', 'execute')
      and not has_function_privilege('anon', 'public.email_account_language(jsonb)', 'execute')
      and not has_function_privilege('authenticated', 'public.email_account_language(jsonb)', 'execute')
      and has_function_privilege('service_role', 'public.email_account_language(jsonb)', 'execute'),
    'the audience and the language of an account stay server-only');
  perform set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', pt_user)::text, true);
  begin
    perform count(*) from public.email_broadcast_audience_page('active-30d-non-members', 1, 500, 'pt');
    perform pg_temp.assert_true(false, 'a client read an email audience');
  exception when sqlstate '42501' then
    perform pg_temp.assert_true(sqlerrm = 'service-role-only', 'the email audience is service-role-only');
  end;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end; $$;

-- benefits-viewers:<campaign>: the reminder of a campaign.
do $$
declare
  clicked uuid := '00000000-0000-4000-8000-000000020111';
  called uuid := '00000000-0000-4000-8000-000000020112';
  unmoved uuid := '00000000-0000-4000-8000-000000020113';
  old_call uuid := '00000000-0000-4000-8000-000000020114';
  bought uuid := '00000000-0000-4000-8000-000000020115';
  failed uuid := '00000000-0000-4000-8000-000000020116';
  not_sent uuid := '00000000-0000-4000-8000-000000020117';
  school uuid := '00000000-0000-4000-8000-000000020118';
  english uuid := '00000000-0000-4000-8000-000000020119';
  everyone uuid[];
  first_campaign constant text := 'db-verify-black-pt';
  v_bad text;
begin
  everyone := array[clicked, called, unmoved, old_call, bought, failed, not_sent, school, english];
  insert into auth.users(id, email, created_at, email_confirmed_at, raw_user_meta_data)
    select id, 'viewer-' || n || case when id = school then '@escola.pr.gov.br' else '@example.invalid' end,
      now() - make_interval(days => 100 - n::integer), now() - interval '5 days',
      case when id = english then '{"language":"en"}'::jsonb else '{}'::jsonb end
    from unnest(everyone) with ordinality as fixture(id, n);
  insert into public.profiles(id, paid) select unnest(everyone), false
    on conflict (id) do update set paid = false, paid_until = null;

  -- Everyone but `not_sent` and `failed` got the first email two days ago.
  insert into public.email_sends(user_id, campaign, status, sent_at)
    select id, first_campaign, 'sent', now() - interval '2 days'
    from unnest(array[clicked, called, unmoved, old_call, bought, school, english]) id;
  insert into public.email_sends(user_id, campaign, status, sent_at, last_error)
    values (failed, first_campaign, 'failed', now() - interval '2 days', 'resend-batch-failed');
  insert into public.email_sends(user_id, campaign, status, sent_at, visited_at)
    values (not_sent, 'db-verify-other-campaign', 'sent', now() - interval '2 days', now() - interval '1 day');

  -- Came from a link of the email.
  update public.email_sends set visited_at = now() - interval '1 day'
    where campaign = first_campaign and user_id in (clicked, bought, english);
  -- Clicked a membership call inside the game.
  insert into public.membership_cta_events(user_id, source, created_at) values
    (called, 'db-verify', now() - interval '6 days'),
    (old_call, 'db-verify', now() - interval '8 days'),
    (failed, 'db-verify', now() - interval '1 day'),
    (not_sent, 'db-verify', now() - interval '1 day'),
    (school, 'db-verify', now() - interval '1 day');
  -- Bought after the click.
  update public.profiles set paid = true, paid_until = now() + interval '365 days' where id = bought;

  perform pg_temp.assert_true(
    pg_temp.audience_ids('benefits-viewers:' || first_campaign) = array[clicked, called, english],
    'the reminder goes to who got the first email, opened the membership page in 7 days and is no member, oldest account first');
  perform pg_temp.assert_true(
    pg_temp.audience_ids('benefits-viewers:' || first_campaign, 'pt') = array[clicked, called]
      and pg_temp.audience_ids('benefits-viewers:' || first_campaign, 'en') = array[english]
      and pg_temp.audience_ids('benefits-viewers:' || first_campaign, 'es') = '{}',
    'the reminder takes the language');
  perform pg_temp.assert_true(
    (select count(*) = 2 from public.email_broadcast_audience_page('benefits-viewers:' || first_campaign, 1, 1))
      and (select array_agg(page.user_id) = array[called, english]
        from public.email_broadcast_audience_page('benefits-viewers:' || first_campaign, 2, 1) page)
      and (select array_agg(page.user_id) = array[english]
        from public.email_broadcast_audience_page('benefits-viewers:' || first_campaign, 3, 1) page),
    'the reminder audience pages like the named audiences');
  perform pg_temp.assert_true(
    pg_temp.audience_ids('benefits-viewers:db-verify-never-sent') = '{}'
      and pg_temp.audience_ids('benefits-viewers:db-verify-other-campaign') = array[not_sent],
    'the reminder audience belongs to the campaign it names');

  -- A visit older than 7 days no longer counts; a call inside the window does.
  update public.email_sends set visited_at = now() - interval '8 days'
    where campaign = first_campaign and user_id = clicked;
  perform pg_temp.assert_true(
    pg_temp.audience_ids('benefits-viewers:' || first_campaign) = array[called, english],
    'a visit from the email older than 7 days is outside the reminder');
  insert into public.membership_cta_events(user_id, source, created_at)
    values (old_call, 'db-verify', now() - interval '6 days 23 hours');
  perform pg_temp.assert_true(
    pg_temp.audience_ids('benefits-viewers:' || first_campaign) = array[called, old_call, english],
    'a membership call inside the 7 days is in the reminder');

  foreach v_bad in array array['benefits-viewers:', 'benefits-viewers:DB-Verify', 'benefits-viewers:a b',
    'benefits-viewers:-black', 'benefits-viewers:' || repeat('a', 121), 'benefits-viewer:db-verify-black-pt',
    'benefits-viewers:x'' or true --'] loop
    begin
      perform count(*) from public.email_broadcast_audience_page(v_bad, 1, 500);
      perform pg_temp.assert_true(false, 'invalid reminder audience accepted: ' || v_bad);
    exception when sqlstate '22000' then
      perform pg_temp.assert_true(sqlerrm = 'invalid-email-broadcast-audience', 'invalid reminder audience error: ' || v_bad);
    end;
  end loop;
  perform count(*) from public.email_broadcast_audience_page('benefits-viewers:' || repeat('a', 120), 1, 500);
end; $$;

rollback;
\echo 'All email broadcast audience assertions passed.'
