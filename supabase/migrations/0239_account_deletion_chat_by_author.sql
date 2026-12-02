-- Account deletion: the chat messages that go are the ones the account wrote.
--
-- prepare_account_deletion_internal (0036) deleted the chat messages of the seat rows the account
-- held (player_id). A lobby seat row goes to the next player once its owner leaves
-- (claim_multiplayer_room_seat, 0075, keeps the id), so the row of Z can hold messages X and Y
-- wrote before Z took it: deleting Z took them too. And a message Z wrote in a row that is someone
-- else's now stayed.
--
-- Since 0237 a message carries the account that sent it (author_auth_user_id, with on delete
-- cascade). The function now deletes by that column, in every room, and no longer by seat row.
--
-- A message without an author (null) is kept, also in a row Z holds. 0237 gave every message sent
-- by the holder of its row since they took it to that holder, and the send writes the author from
-- then on, so a null message in Z's row was sent before Z took the row: it belongs to an earlier
-- occupant (or to nobody known). Deleting it is the bug this file fixes. The rooms of Z still end
-- here (status finished), and prune_multiplayer_rooms deletes a finished room with its chat a few
-- minutes later.
--
-- Only the body of the function changes. The file deletes nothing when it is applied and can be
-- applied again.

-- Previous definition: 0036 (0114 changed only the two callers). The only change is the chat line.
create or replace function public.prepare_account_deletion_internal(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_email text;
  v_checkout_ids text[];
  v_customer_ids text[];
  v_subscription_ids text[];
  v_payment_ids text[];
  v_grant_keys text[];
  v_player_ids uuid[];
  v_room_ids uuid[];
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  select email into v_email from auth.users where id = p_user_id;
  if v_profile.discord_id is not null then
    insert into public.discord_role_outbox (user_id, discord_id, action, status, next_attempt_at, updated_at)
    values (p_user_id, v_profile.discord_id, 'remove', 'pending', now(), now())
    on conflict (discord_id) do update set
      user_id = excluded.user_id, action = excluded.action, status = 'pending',
      generation = public.discord_role_outbox.generation + 1, attempts = 0,
      next_attempt_at = now(), last_error = null, updated_at = now();
  end if;

  v_checkout_ids := array_remove(array[
    v_profile.asaas_checkout_id, v_profile.abacatepay_checkout_id
  ]::text[], null);
  v_customer_ids := array_remove(array[
    v_profile.asaas_customer_id, v_profile.abacatepay_customer_id,
    v_profile.stripe_customer_id
  ]::text[], null);
  v_subscription_ids := array_remove(array[
    v_profile.asaas_subscription_id, v_profile.abacatepay_subscription_id,
    v_profile.apple_original_transaction_id, v_profile.google_purchase_token
  ]::text[], null);
  v_payment_ids := array_remove(array[
    v_profile.apple_transaction_id, v_profile.google_order_id
  ]::text[], null);
  select coalesce(array_agg(item), '{}'::text[]) into v_grant_keys
  from (
    select 'checkout:' || value as item from unnest(v_checkout_ids) value
    union all select 'payment:' || value from unnest(v_payment_ids) value
    union all select 'subscription:' || value from unnest(v_subscription_ids) value
  ) keys;

  delete from public.billing_attempts attempt
  where attempt.user_id = p_user_id
     or (v_email is not null and attempt.email = v_email)
     or attempt.checkout_id = any(v_checkout_ids)
     or attempt.customer_id = any(v_customer_ids)
     or attempt.subscription_id = any(v_subscription_ids)
     or attempt.payment_id = any(v_payment_ids);
  delete from public.billing_webhook_events event
  where event.user_id = p_user_id or event.grant_key = any(v_grant_keys);
  delete from public.asaas_checkout_sessions where user_id = p_user_id;

  -- The messages the account wrote, in whatever room and seat row (0237). Not the messages of the
  -- seat rows it holds: other players wrote some of them before it took the row.
  delete from public.multiplayer_chat_messages where author_auth_user_id = p_user_id;

  select coalesce(array_agg(id), '{}'::uuid[]), coalesce(array_agg(distinct room_id), '{}'::uuid[])
  into v_player_ids, v_room_ids
  from public.multiplayer_players where auth_user_id = p_user_id;

  if cardinality(v_room_ids) > 0 then
    -- Ending affected ephemeral rooms is preferable to retaining a deleted user's roster or leaving
    -- a structurally invalid tournament after its participant disappears.
    update public.multiplayer_rooms set
      status = 'finished', host_player_id = null, live_state = null,
      settings = '{}'::jsonb, updated_at = now()
    where id = any(v_room_ids);
    delete from public.multiplayer_presence where player_id = any(v_player_ids);
    update public.multiplayer_players set
      auth_user_id = null,
      display_name = 'Deleted player',
      guest_token_hash = 'deleted:' || id::text,
      draft_status = 'left',
      picks_count = 0,
      average = null,
      xi = null,
      confirmed_at = null,
      is_member = false,
      is_admin = false,
      last_seen_at = now()
    where id = any(v_player_ids);
  end if;
end;
$$;

revoke execute on function public.prepare_account_deletion_internal(uuid) from public, anon, authenticated;
