-- The friends list asked for the last message and the unread count of every friend in two queries
-- each. This function answers for all the accepted friends of an account in one call.
--
-- The newest message is the first by (created_at desc, id desc), the order of the conversation
-- itself: the Edge Function sets created_at, so two messages sent at the same time can have their
-- ids the other way around. direct_messages_pair_id_idx (0088) cannot give that order.
create index if not exists direct_messages_pair_created_idx
  on public.direct_messages (user_a_id, user_b_id, created_at desc, id desc);

create or replace function public.friend_dm_summaries(p_user_id uuid)
returns table (
  friend_id uuid,
  unread bigint,
  last_message_id bigint,
  last_message_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select
    friend.friend_id,
    unread.messages,
    newest.id,
    newest.created_at
  from (
    select
      friendship.user_a_id,
      friendship.user_b_id,
      case
        when friendship.user_a_id = p_user_id then friendship.user_b_id
        else friendship.user_a_id
      end as friend_id
    from public.friendships friendship
    where friendship.status = 'accepted'
      and (friendship.user_a_id = p_user_id or friendship.user_b_id = p_user_id)
  ) friend
  left join public.dm_reads seen
    on seen.user_id = p_user_id and seen.other_user_id = friend.friend_id
  left join lateral (
    select message.id, message.created_at
    from public.direct_messages message
    where message.user_a_id = friend.user_a_id
      and message.user_b_id = friend.user_b_id
    order by message.created_at desc, message.id desc
    limit 1
  ) newest on true
  cross join lateral (
    select count(*) as messages
    from public.direct_messages message
    where message.user_a_id = friend.user_a_id
      and message.user_b_id = friend.user_b_id
      and message.sender_id = friend.friend_id
      and message.id > coalesce(seen.last_read_message_id, 0)
  ) unread;
$$;

revoke all on function public.friend_dm_summaries(uuid) from public, anon, authenticated;
grant execute on function public.friend_dm_summaries(uuid) to service_role;
