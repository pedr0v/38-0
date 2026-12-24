\set ON_ERROR_STOP on
-- 0271: friend_dm_summaries answers for every accepted friend in one call what the friends function
-- asked for one friend at a time (kept here as pg_temp.previous_summary).
--   1. The same last message, time and unread count for: no message, only mine, only the friend's,
--      read in part, never read, read to the end, ids and times in opposite orders, a tie in time.
--      The account is the lower id of some pairs and the higher id of others.
--   2. Only accepted friends are in the answer: no pending request, no former friend, no other pair.
--   3. Only service_role can execute it.
begin;

create function pg_temp.assert_true(condition boolean, message text)
returns void language plpgsql as $$
begin
  if condition is distinct from true then
    raise exception 'db:verify assertion failed: %', message;
  end if;
end $$;

create function pg_temp.account(n integer) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000271' || lpad(n::text, 2, '0'))::uuid
$$;

-- The two queries of friendDmSummary before 0271, for one friend.
create function pg_temp.previous_summary(p_actor uuid, p_friend uuid)
returns table (unread bigint, last_message_id bigint, last_message_at timestamptz)
language sql stable as $$
  select
    (
      select count(*) from public.direct_messages
      where user_a_id = least(p_actor, p_friend) and user_b_id = greatest(p_actor, p_friend)
        and sender_id = p_friend
        and id > coalesce((
          select last_read_message_id from public.dm_reads
          where user_id = p_actor and other_user_id = p_friend
        ), 0)
    ),
    newest.id,
    newest.created_at
  from (values (1)) as one(n)
  left join lateral (
    select id, created_at from public.direct_messages
    where user_a_id = least(p_actor, p_friend) and user_b_id = greatest(p_actor, p_friend)
    order by created_at desc, id desc
    limit 1
  ) newest on true
$$;

insert into auth.users (id, email)
select pg_temp.account(n), 'dm-0271-' || n || '@example.invalid' from generate_series(1, 20) n;

-- Account 10 is the higher id of its pairs with 1 to 9 and the lower id of its pairs with 11 to 20.
-- Both sides hold the same eight cases: 1/11 no message, 2/12 only mine, 3/13 only the friend's and
-- never read, 4/14 read in part, 5/15 read to the end, 6/16 the higher id is the older message,
-- 7/17 two messages at the same time, 8/18 a pending request. 9 is a former friend, 19 and 20 are
-- friends of each other, and 20 has a request from the account.
insert into public.friendships (user_a_id, user_b_id, status, requested_by)
select least(pg_temp.account(10), pg_temp.account(n)), greatest(pg_temp.account(10), pg_temp.account(n)),
  case when n in (8, 18, 20) then 'pending' else 'accepted' end, pg_temp.account(10)
from unnest(array[1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15, 16, 17, 18, 20]) n;
insert into public.friendships (user_a_id, user_b_id, status, requested_by)
values (pg_temp.account(19), pg_temp.account(20), 'accepted', pg_temp.account(19));

create function pg_temp.send(p_from integer, p_to integer, p_minute integer)
returns bigint language sql as $$
  insert into public.direct_messages (user_a_id, user_b_id, sender_id, body, created_at)
  values (
    least(pg_temp.account(p_from), pg_temp.account(p_to)),
    greatest(pg_temp.account(p_from), pg_temp.account(p_to)),
    pg_temp.account(p_from), 'message', timestamptz '2026-01-01 00:00:00.123+00' + p_minute * interval '1 minute'
  )
  returning id
$$;

do $$
declare
  side integer;
  read_until bigint;
begin
  foreach side in array array[0, 10] loop
    perform pg_temp.send(10, side + 2, 1), pg_temp.send(10, side + 2, 2);

    perform pg_temp.send(side + 3, 10, 1), pg_temp.send(side + 3, 10, 2), pg_temp.send(side + 3, 10, 3);

    perform pg_temp.send(side + 4, 10, 1);
    read_until := pg_temp.send(side + 4, 10, 2);
    perform pg_temp.send(10, side + 4, 3);
    perform pg_temp.send(side + 4, 10, 4);
    perform pg_temp.send(side + 4, 10, 5);
    insert into public.dm_reads (user_id, other_user_id, last_read_message_id)
    values (pg_temp.account(10), pg_temp.account(side + 4), read_until);
    -- The friend's own marker is ahead and must not count as the account's.
    insert into public.dm_reads (user_id, other_user_id, last_read_message_id)
    values (pg_temp.account(side + 4), pg_temp.account(10), read_until + 1000);

    perform pg_temp.send(10, side + 5, 1);
    read_until := pg_temp.send(side + 5, 10, 2);
    insert into public.dm_reads (user_id, other_user_id, last_read_message_id)
    values (pg_temp.account(10), pg_temp.account(side + 5), read_until);

    perform pg_temp.send(side + 6, 10, 9);
    perform pg_temp.send(10, side + 6, 8);

    perform pg_temp.send(side + 7, 10, 4);
    perform pg_temp.send(10, side + 7, 4);
  end loop;
  perform pg_temp.send(9, 10, 1), pg_temp.send(19, 20, 1), pg_temp.send(20, 19, 2);
end $$;

create temporary table answer as select * from public.friend_dm_summaries(pg_temp.account(10));

select pg_temp.assert_true(
  (select array_agg(friend_id order by friend_id) from answer)
    = (select array_agg(pg_temp.account(n) order by n) from unnest(array[1, 2, 3, 4, 5, 6, 7, 11, 12, 13, 14, 15, 16, 17]) n),
  'one row for each accepted friend and for nobody else'
);

select pg_temp.assert_true(
  (select array_agg(unread order by friend_id) from answer)
    = array[0, 0, 3, 2, 0, 1, 1, 0, 0, 3, 2, 0, 1, 1]::bigint[],
  'the unread counts are the ones of the eight cases on both sides of the pair'
);

select pg_temp.assert_true(
  not exists (
    select 1 from answer
    cross join lateral pg_temp.previous_summary(pg_temp.account(10), answer.friend_id) previous
    where (answer.unread, answer.last_message_id, answer.last_message_at)
      is distinct from (previous.unread, previous.last_message_id, previous.last_message_at)
  ),
  'every friend has the unread count, last message and time of the two previous queries'
);

select pg_temp.assert_true(
  (select count(*) from answer where last_message_id is null and last_message_at is null and unread = 0) = 2,
  'a friend with no message has a row with nulls and zero'
);

select pg_temp.assert_true(
  (
    select bool_and(answer.last_message_id = (
      select min(message.id) from public.direct_messages message
      where answer.friend_id in (message.user_a_id, message.user_b_id)
    ))
    from answer where friend_id in (pg_temp.account(6), pg_temp.account(16))
  ),
  'the last message is the newest by time, not the one with the highest id'
);

select pg_temp.assert_true(
  (select unread from public.friend_dm_summaries(pg_temp.account(20))) = 1
    and (select unread from public.friend_dm_summaries(pg_temp.account(4))) = 0,
  'another account reads its own marker and its own friends'
);

select pg_temp.assert_true(
  not exists (select 1 from public.friend_dm_summaries(pg_temp.account(9)))
    and not exists (select 1 from public.friend_dm_summaries(null)),
  'an account without friends and a null account get no row'
);

select pg_temp.assert_true(
  not has_function_privilege('anon', 'public.friend_dm_summaries(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.friend_dm_summaries(uuid)', 'execute')
    and has_function_privilege('service_role', 'public.friend_dm_summaries(uuid)', 'execute'),
  'only service_role executes friend_dm_summaries'
);

create function pg_temp.refused(p_role text) returns boolean language plpgsql as $$
begin
  execute format('set local role %I', p_role);
  perform * from public.friend_dm_summaries('00000000-0000-4000-8000-000000027110');
  reset role;
  return false;
exception when insufficient_privilege then
  reset role;
  return true;
end $$;
select pg_temp.assert_true(pg_temp.refused('anon'), 'anon is refused');
select pg_temp.assert_true(pg_temp.refused('authenticated'), 'authenticated is refused');
select pg_temp.assert_true(not pg_temp.refused('service_role'), 'service_role is answered');

set local role service_role;
select count(*) = 14 as service_role_reads_all from public.friend_dm_summaries('00000000-0000-4000-8000-000000027110') \gset
reset role;
select pg_temp.assert_true(:'service_role_reads_all', 'service_role reads every friend through row level security');

rollback;
