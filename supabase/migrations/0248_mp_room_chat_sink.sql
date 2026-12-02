-- Multiplayer Phase 3 (issue #1, refactor plan 3.3; 4/7, effect sink part 3): the chat effects of a
-- Durable Object room, `chat_report` and `chat_moderate`, written by mp-api
-- (workers/mp-api/src/roomChat.ts) as mp_api_writer (0246).
--
-- In a Durable Object room the chat lives in the room (the last 200 lines): the room sends the
-- reported line, or the moderator's action, with the context lines the legacy path reads from
-- multiplayer_chat_messages. What stays in Postgres is what an admin needs, as today:
--   * a report: one row of multiplayer_chat_reports (0059/0060), as reportChatMessage writes it
--     (multiplayer-room/index.ts);
--   * a moderator's ban or unban: the row of multiplayer_chat_bans (0058) and one row of
--     multiplayer_chat_moderation_log (0161), in one transaction, as multiplayer_chat_moderator_ban
--     (0161) does;
--   * an admin's ban or unban: the row of multiplayer_chat_bans alone, as updateChatBan
--     (_shared/chatBan.ts) does for the admin today (no log row).
-- A change of multiplayer_chat_bans raises the target's authorization version (trigger of 0245), so
-- every room of the account learns the ban through its periodic check.
--
-- mp_api_writer gets EXECUTE on two SECURITY DEFINER functions and nothing else: no grant on the
-- three chat tables, on multiplayer_chat_moderators, on profiles or on auth.users, and no policy
-- on any live table (so no ACCESS EXCLUSIVE lock on one; CREATE FUNCTION locks no table). The
-- functions decide everything from Postgres and the arguments, never from a role the room claims:
--   * the room must have a row in multiplayer_room_directory (0246/0247): the legacy rooms keep
--     their own path (the Edge Function, as service_role);
--   * `admin` is the account whose e-mail is the admin e-mail, the rule of mp_room_auth_state
--     (0245); `moderator` is a row of multiplayer_chat_moderators read in the transaction that
--     writes the ban, so a removed moderator loses the power at once (0161);
--   * a moderator must hold a seat in the room (a member row, 0246), and cannot touch himself, any
--     moderator or the admin (0161:116-128); the target must be a member of the room. The seat is
--     more than the legacy path asks (a moderator row is enough there);
--   * the names and the e-mail of the log are read here (profiles, auth.users), never taken from
--     the room (refactor plan 3.3, "PII in the effect and the outbox").
-- Two more functions, for service_role only, keep the order of the decisions below: the dashboard's
-- unban (mp_room_chat_ban_lift, new) and the legacy moderator path (multiplayer_chat_moderator_ban,
-- re-created from 0161 with a lock and a version raise; CREATE OR REPLACE FUNCTION locks no table).
--
-- Idempotency. A room sends an effect again until mp-api answers, so a call may repeat after a lost
-- answer, a timeout or a restart, and two may run at once:
--   * a report is unique on (reporter, message), as the table already is: a repeat files nothing;
--   * a moderation keeps its answer in mp_room_chat_moderations, keyed by the effect id: a repeat
--     gives the stored answer and writes nothing (no second log row, no ban moved again). Every
--     decision of one target is taken under one advisory lock, so two calls never both decide.
--
-- Order. The room's outbox does not hold a later effect behind a failing one, and a moderation may
-- wait up to an hour in it, so a ban may arrive after a newer decision about the same account: an
-- unban in the same room or in another, a ban or unban on the dashboard or in a legacy room. The
-- newer decision wins. The effect carries `at`, when the room took the command, and the function
-- refuses it (`superseded`, stored) when a decision about the target is newer:
--   * the clock is mp_room_auth_versions (0245) of the target: its trigger raises the version, in
--     the same statement, on every write of multiplayer_chat_bans from any path, with `updated_at`
--     = now(). This function writes the decision time instead (`at`, not later than now()), so two
--     rooms' late effects are ordered by when the rooms took them, not by when they arrived;
--   * an unban with no ban row writes no row and fires no trigger: this function raises the
--     version itself, and so do the dashboard's unban (mp_room_chat_ban_lift below, called by
--     updateChatBan, _shared/chatBan.ts) and the legacy moderator path (0161, re-created below);
--   * concurrent writes: the version is read first; the ban is then written in the order every
--     writer of a ban takes its locks (the ban row, then the version row through the trigger), and
--     the version is read again under its lock. A version that moved by more than this write did
--     means another decision committed in between: the write is rolled back (savepoint) and the
--     answer is `superseded`. A decision that commits after this one is newer and wins anyway.
--   * a ban runs from `at` (0161 counts it from p_now, the time of the command); a ban whose end
--     is already past when it arrives is not written (`expired`, stored): it answers the ban that
--     stands, if any, so the room never starts it again.
-- What it refuses more than it needs to, on purpose (a moderation is not a game step):
--   * a change of the target's moderator row raises the version too;
--   * the delete of an expired ban row (0237, the target writing in a legacy room) raises it too.
-- Before 0248 is applied, updateChatBan falls back to the plain delete (PostgREST answers PGRST202
-- for a function it does not know), which records no unban with no row.
--
-- Answers that are not a decision (no directory row yet, a member row still on its way) write
-- nothing and keep no receipt: mp-api answers the room `retry`.

-- The decided moderations of the directory rooms: what a repeated effect is answered. One small row
-- per ban or unban a moderator or the admin asks in a Durable Object room.
create table public.mp_room_chat_moderations (
  effect_id text primary key check (effect_id ~ '^[0-9a-f-]{36}:[1-9][0-9]{0,15}$'),
  room_id uuid not null references public.multiplayer_room_directory (room_id) on delete cascade,
  seq bigint not null check (seq > 0),
  target_user_id uuid not null,
  outcome text not null check (outcome in ('banned', 'unbanned', 'expired', 'forbidden', 'protected-target', 'invalid-target', 'superseded')),
  banned_until timestamptz,
  created_at timestamptz not null default now()
);

create index mp_room_chat_moderations_target_idx
  on public.mp_room_chat_moderations (room_id, target_user_id, seq desc);

alter table public.mp_room_chat_moderations enable row level security;
-- No policy: only the definer function below and service_role touch it.
revoke all on table public.mp_room_chat_moderations from public, anon, authenticated, mp_api_writer;
grant all on table public.mp_room_chat_moderations to service_role;

-- A report of a line of a Durable Object room. Answers:
--   filed                  the row was written;
--   repeated               this account already reported this line (nothing written);
--   rate-limited           10 reports of the account in the last hour, every room counted
--                          (CHAT_REPORT_RATE_LIMIT_MAX, multiplayer-room/index.ts);
--   room-not-in-directory  no directory row (nothing written; mp-api retries).
-- The reporter needs no seat (any signed-in socket may report, mpCore/room.ts chatReport). The
-- reporter's name is the profile's; the line, its author and the context are the room's (the
-- legacy path reads them from its own chat table).
create function public.mp_room_chat_report(
  p_room_id uuid,
  p_reporter_user_id uuid,
  p_message_id uuid,
  p_author_user_id uuid,
  p_author_seat_id uuid,
  p_author_name text,
  p_body text,
  p_message_created_at timestamptz,
  p_context jsonb,
  p_reason text,
  p_reason_detail text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text;
  v_recent integer;
  v_written integer;
begin
  if p_room_id is null or p_reporter_user_id is null or p_message_id is null or p_author_seat_id is null
     or p_author_name is null or p_body is null
     or p_reason is null or p_reason not in ('hate', 'harassment', 'spam', 'impersonation', 'other')
     or char_length(p_author_name) > 64 or char_length(p_body) > 180
     or char_length(coalesce(p_reason_detail, '')) > 120
     or p_context is null or jsonb_typeof(p_context) <> 'array' or jsonb_array_length(p_context) > 20 then
    raise exception 'invalid-chat-report' using errcode = '22023';
  end if;

  select d.code into v_code from public.multiplayer_room_directory d where d.room_id = p_room_id;
  if not found then
    return 'room-not-in-directory';
  end if;

  -- One report of an account at a time: the count and the insert see each other.
  perform pg_advisory_xact_lock(hashtextextended('mp_room_chat_report:' || p_reporter_user_id::text, 0));

  if exists (
    select 1 from public.multiplayer_chat_reports r
    where r.reporter_auth_user_id = p_reporter_user_id and r.message_id = p_message_id
  ) then
    return 'repeated';
  end if;

  select count(*)::integer into v_recent
  from public.multiplayer_chat_reports r
  where r.reporter_auth_user_id = p_reporter_user_id and r.created_at >= now() - interval '1 hour';
  if v_recent >= 10 then
    return 'rate-limited';
  end if;

  insert into public.multiplayer_chat_reports (
    reporter_auth_user_id, reporter_name, room_id, room_code, message_id,
    author_auth_user_id, author_player_id, author_name, body, message_created_at,
    context, reason, reason_detail, created_at
  )
  select
    p_reporter_user_id,
    (select profile.display_name from public.profiles profile where profile.id = p_reporter_user_id),
    p_room_id, v_code, p_message_id,
    p_author_user_id, p_author_seat_id::text, p_author_name, p_body, p_message_created_at,
    p_context, p_reason, p_reason_detail, now()
  on conflict (reporter_auth_user_id, message_id) do nothing;
  get diagnostics v_written = row_count;
  return case when v_written > 0 then 'filed' else 'repeated' end;
end;
$$;

revoke all on function public.mp_room_chat_report(uuid, uuid, uuid, uuid, uuid, text, text, timestamptz, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function public.mp_room_chat_report(uuid, uuid, uuid, uuid, uuid, text, text, timestamptz, jsonb, text, text)
  to service_role, mp_api_writer;

-- A ban or unban asked in a Durable Object room by its admin or a seated moderator. Answers, with
-- the end of the ban in epoch milliseconds (null: permanent, or no ban):
--   banned / unbanned      applied (stored);
--   expired                a ban whose end (`at` + hours) is past when it arrives: nothing written
--                          to the ban, the decision recorded; answers the end of the ban that stands
--                          (null: permanent), or its own past end with none (stored);
--   forbidden              the account is not the admin, or not a moderator, or holds no seat (stored);
--   protected-target       a moderator against himself, a moderator or the admin (stored);
--   invalid-target         the target account no longer exists (stored);
--   superseded             a newer decision about the target, from any path, or one committed while
--                          this one was written (stored; see "Order" at the top);
--   room-not-in-directory  no directory row (nothing written, no receipt; mp-api retries);
--   member-pending         the seat of the moderator or of the target has no member row yet (the
--                          room delivers seat effects first; nothing written, no receipt).
-- A repeated effect id answers what was stored the first time, whatever the arguments say.
--
-- A moderator must hold a seat in the room when the room took the command (a member row active, or
-- one that left after it). The legacy path asks less: a moderator row and a target seated in the room
-- (0161); in a Durable Object room the reducer only takes the command from a seated moderator
-- (mpCore/room.ts chatModerate), and this repeats it.
create function public.mp_room_chat_moderate(
  p_effect_id text,
  p_room_id uuid,
  p_seq bigint,
  p_at timestamptz,
  p_actor_user_id uuid,
  p_actor_role text,
  p_target_user_id uuid,
  p_target_seat_id uuid,
  p_action text,
  p_ban_hours numeric,
  p_ban_permanent boolean,
  p_reason text,
  p_context jsonb
)
returns table (outcome text, banned_until_ms text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_code text;
  v_stored public.mp_room_chat_moderations%rowtype;
  v_actor_email text;
  v_actor_email_stored text;
  v_target_email text;
  v_target_name text;
  v_member public.multiplayer_room_members%rowtype;
  v_previous public.multiplayer_chat_bans%rowtype;
  v_had_previous boolean := false;
  v_previous_ban jsonb;
  v_version bigint;
  v_decided_at timestamptz;
  v_after bigint;
  v_written integer;
  v_decision timestamptz;
  v_until timestamptz;
  v_answer_until timestamptz;
  v_reason text;
  v_outcome text;
begin
  if p_effect_id is null or p_effect_id !~ '^[0-9a-f-]{36}:[1-9][0-9]{0,15}$'
     or p_room_id is null or p_seq is null or p_seq <= 0
     or p_effect_id <> p_room_id::text || ':' || p_seq::text
     -- mp-api takes `at` within an hour and a minute ago and a minute ahead (roomChat.ts); this
     -- bounds what any caller may write as a decision time.
     or p_at is null or not isfinite(p_at) or p_at < now() - interval '2 hours' or p_at > now() + interval '2 minutes'
     or p_actor_user_id is null or p_target_user_id is null or p_target_seat_id is null
     or p_actor_role is null or p_actor_role not in ('admin', 'moderator')
     or p_action is null or p_action not in ('ban', 'unban')
     or char_length(coalesce(p_reason, '')) > 200
     or p_context is null or jsonb_typeof(p_context) <> 'array' or jsonb_array_length(p_context) > 40 then
    raise exception 'invalid-chat-moderation' using errcode = '22023';
  end if;
  -- An unban carries no length; a ban exactly one of hours and permanent (0161:96-104).
  if p_action = 'unban' and (p_ban_hours is not null or coalesce(p_ban_permanent, false)) then
    raise exception 'invalid-chat-moderation' using errcode = '22023';
  end if;
  if p_action = 'ban' and ((p_ban_hours is not null)::integer + coalesce(p_ban_permanent, false)::integer <> 1
     or (p_ban_hours is not null and (p_ban_hours = 'NaN'::numeric or p_ban_hours <= 0 or p_ban_hours > 87600))) then
    raise exception 'invalid-chat-moderation' using errcode = '22023';
  end if;

  select d.code into v_code from public.multiplayer_room_directory d where d.room_id = p_room_id;
  if not found then
    return query select 'room-not-in-directory'::text, null::text;
    return;
  end if;

  -- Every decision about one target, from any room and any effect, one at a time: a repeat waits
  -- for the first call and then reads its receipt. The dashboard's unban (mp_room_chat_ban_lift) and
  -- the legacy moderator path (multiplayer_chat_moderator_ban) take the same lock.
  perform pg_advisory_xact_lock(hashtextextended('mp_room_chat_moderate:' || p_target_user_id::text, 0));

  select * into v_stored from public.mp_room_chat_moderations m where m.effect_id = p_effect_id;
  if found then
    return query select v_stored.outcome,
      case when v_stored.banned_until is null or not isfinite(v_stored.banned_until) then null
        else ceil(extract(epoch from v_stored.banned_until) * 1000)::bigint::text end;
    return;
  end if;

  select lower(btrim(u.email)), u.email into v_actor_email, v_actor_email_stored
  from auth.users u where u.id = p_actor_user_id;
  if p_actor_role = 'admin' then
    -- The admin of mp_room_auth_state (0245): no e-mail, no admin.
    if coalesce(v_actor_email, '') <> 'admin@example.invalid' then
      v_outcome := 'forbidden';
    end if;
  else
    if not exists (select 1 from public.multiplayer_chat_moderators m where m.auth_user_id = p_actor_user_id) then
      v_outcome := 'forbidden';
    else
      select * into v_member from public.multiplayer_room_members m
      where m.room_id = p_room_id and m.user_id = p_actor_user_id;
      if not found then
        return query select 'member-pending'::text, null::text;
        return;
      end if;
      -- Seated when the room took the command: still active, or it left after (a newer sequence).
      if not (v_member.active or v_member.seq > p_seq) then
        v_outcome := 'forbidden';
      end if;
    end if;
  end if;

  if v_outcome is null then
    select lower(btrim(u.email)) into v_target_email from auth.users u where u.id = p_target_user_id;
    if not found then
      v_outcome := 'invalid-target';
    elsif not exists (
      select 1 from public.multiplayer_room_members m where m.room_id = p_room_id and m.user_id = p_target_user_id
    ) then
      return query select 'member-pending'::text, null::text;
      return;
    elsif p_actor_role = 'moderator' and (
      p_target_user_id = p_actor_user_id
      or exists (select 1 from public.multiplayer_chat_moderators m where m.auth_user_id = p_target_user_id)
      or coalesce(v_target_email, '') = 'admin@example.invalid'
    ) then
      v_outcome := 'protected-target';
    end if;
  end if;

  if v_outcome is null then
    -- The newest decision about the target, from any path ("Order" at the top). No row: none since
    -- 0245. A newer moderation of this room is newer too (same `at`, two commands in one ms).
    select a.version, a.updated_at into v_version, v_decided_at
    from public.mp_room_auth_versions a where a.user_id = p_target_user_id;
    v_version := coalesce(v_version, 0);
    if v_decided_at > p_at or exists (
      select 1 from public.mp_room_chat_moderations m
      where m.room_id = p_room_id and m.target_user_id = p_target_user_id and m.seq > p_seq
        and m.outcome in ('banned', 'unbanned', 'expired')
    ) then
      v_outcome := 'superseded';
    end if;
  end if;

  if v_outcome is null then
    v_decision := least(p_at, now());
    begin
      -- The ban row first, then the version row (through the trigger, or below): the order of every
      -- writer of a ban (0161, the dashboard's upsert), so none of them waits on the other in a cycle.
      select * into v_previous from public.multiplayer_chat_bans b where b.auth_user_id = p_target_user_id for update;
      v_had_previous := found;
      if v_had_previous then
        v_previous_ban := jsonb_build_object(
          'banned_until', v_previous.banned_until,
          'reason', v_previous.reason,
          'created_at', v_previous.created_at,
          'created_by', v_previous.created_by
        );
      end if;
      v_reason := left(nullif(regexp_replace(btrim(coalesce(p_reason, '')), '\s+', ' ', 'g'), ''), 200);

      if p_action = 'unban' then
        v_outcome := 'unbanned';
        delete from public.multiplayer_chat_bans b where b.auth_user_id = p_target_user_id;
        get diagnostics v_written = row_count;
      else
        -- From the command, as 0161 counts it from p_now.
        v_until := case
          when coalesce(p_ban_permanent, false) then null
          else p_at + make_interval(secs => (p_ban_hours * 3600)::double precision)
        end;
        if v_until is not null and v_until <= now() then
          -- Ran out on its way: never written again. The room hears the ban that stands.
          v_outcome := 'expired';
          v_written := 0;
          v_answer_until := case when v_had_previous then v_previous.banned_until else v_until end;
        else
          v_outcome := 'banned';
          insert into public.multiplayer_chat_bans (auth_user_id, banned_until, reason, created_at, created_by)
          values (p_target_user_id, v_until, v_reason, v_decision, coalesce(nullif(btrim(v_actor_email_stored), ''), p_actor_user_id::text))
          on conflict (auth_user_id) do update set
            banned_until = excluded.banned_until,
            reason = excluded.reason,
            created_at = excluded.created_at,
            created_by = excluded.created_by;
          v_written := 1;
          v_answer_until := v_until;
        end if;
      end if;

      -- A decision that wrote no ban row still moves the clock, as mp_room_chat_ban_lift does.
      if v_written = 0 then
        insert into public.mp_room_auth_versions (user_id, version, updated_at)
        values (p_target_user_id, 1, now())
        on conflict (user_id) do update
          set version = public.mp_room_auth_versions.version + 1,
              updated_at = now();
      end if;
      -- Under the version row's lock: exactly this decision since the first read, or another one
      -- committed in between and this one is older.
      select a.version into v_after from public.mp_room_auth_versions a where a.user_id = p_target_user_id for update;
      if v_after is distinct from v_version + 1 then
        raise exception 'mp-room-chat-moderation-superseded' using errcode = 'MP001';
      end if;
      update public.mp_room_auth_versions a set updated_at = v_decision where a.user_id = p_target_user_id;
    exception when sqlstate 'MP001' then
      v_outcome := 'superseded';
      v_until := null;
      v_answer_until := null;
    end;

    -- The moderator's audit row (0161), also for a ban that ran out on its way. The admin writes
    -- none, as updateChatBan today.
    if p_actor_role = 'moderator' and v_outcome in ('banned', 'unbanned', 'expired') then
      select profile.display_name into v_target_name from public.profiles profile where profile.id = p_target_user_id;
      insert into public.multiplayer_chat_moderation_log (
        created_at, actor_auth_user_id, actor_email, actor_name, action,
        target_auth_user_id, target_player_id, target_name, room_id, room_code,
        banned_until, ban_permanent, reason, previous_ban, context
      ) values (
        now(), p_actor_user_id, v_actor_email_stored,
        (select profile.display_name from public.profiles profile where profile.id = p_actor_user_id),
        case when p_action = 'unban' then 'unban' else 'ban' end,
        p_target_user_id, p_target_seat_id, v_target_name, p_room_id, v_code,
        v_until, p_action = 'ban' and coalesce(p_ban_permanent, false), v_reason, v_previous_ban, p_context
      );
    end if;
  end if;

  insert into public.mp_room_chat_moderations (effect_id, room_id, seq, target_user_id, outcome, banned_until)
  values (p_effect_id, p_room_id, p_seq, p_target_user_id, v_outcome, v_answer_until);

  return query select v_outcome,
    case when v_answer_until is null or not isfinite(v_answer_until) then null
      else ceil(extract(epoch from v_answer_until) * 1000)::bigint::text end;
end;
$$;

revoke all on function public.mp_room_chat_moderate(text, uuid, bigint, timestamptz, uuid, text, uuid, uuid, text, numeric, boolean, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.mp_room_chat_moderate(text, uuid, bigint, timestamptz, uuid, text, uuid, uuid, text, numeric, boolean, text, jsonb)
  to service_role, mp_api_writer;

-- The time of the newest decision about the account's chat ban, read by mp_room_chat_moderate.
comment on column public.mp_room_auth_versions.updated_at is
  'When the newest change of the account''s roles or chat ban was decided: now() of the writing transaction (0245 trigger), or the time a Durable Object room took the moderation (mp_room_chat_moderate, 0248).';

-- The dashboard's unban (updateChatBan, _shared/chatBan.ts, for admin-members and the admin in a
-- legacy room): the delete of the ban row and, with no row, a raise of the version, in one
-- transaction under the lock of mp_room_chat_moderate. An unban of an account with no ban is still
-- a decision: a Durable Object room's older ban that arrives later is refused (`superseded`).
-- Answers whether a row was deleted. service_role only.
create function public.mp_room_chat_ban_lift(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  if p_user_id is null then
    raise exception 'invalid-chat-ban-target' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('mp_room_chat_moderate:' || p_user_id::text, 0));
  delete from public.multiplayer_chat_bans b where b.auth_user_id = p_user_id;
  get diagnostics v_deleted = row_count;
  if v_deleted = 0 then
    insert into public.mp_room_auth_versions (user_id, version, updated_at)
    values (p_user_id, 1, now())
    on conflict (user_id) do update
      set version = public.mp_room_auth_versions.version + 1,
          updated_at = now();
  end if;
  return v_deleted > 0;
end;
$$;

revoke all on function public.mp_room_chat_ban_lift(uuid) from public, anon, authenticated;
grant execute on function public.mp_room_chat_ban_lift(uuid) to service_role;

-- The legacy moderator path (0161), as it was, with the two things the order above needs: the lock
-- of mp_room_chat_moderate before the ban row, and a raise of the version for an unban that finds
-- no ban row. Nothing else changes (the body is 0161:55-239).
create or replace function public.multiplayer_chat_moderator_ban(
  p_actor_user_id uuid,
  p_admin_email text,
  p_room_id uuid,
  p_target_player_id uuid,
  p_ban_hours numeric,
  p_ban_permanent boolean,
  p_unban boolean,
  p_reason text,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin_email text := lower(trim(coalesce(p_admin_email, '')));
  v_target public.multiplayer_players%rowtype;
  v_target_email text;
  v_actor_email text;
  v_actor_name text;
  v_room_code text;
  v_previous public.multiplayer_chat_bans%rowtype;
  v_previous_ban jsonb;
  v_action text;
  v_banned_until timestamptz;
  v_reason text;
  v_context jsonb;
  v_log_id uuid;
  v_deleted integer;
begin
  if p_actor_user_id is null or p_room_id is null or p_target_player_id is null or p_now is null then
    raise exception 'invalid-chat-ban' using errcode = '22023';
  end if;
  -- Fail closed: without the admin e-mail the function cannot protect the admin.
  if v_admin_email = '' then
    raise exception 'invalid-admin-email' using errcode = '22023';
  end if;

  -- Read the moderator row on each call. A removed moderator loses the power at once.
  perform 1 from public.multiplayer_chat_moderators where auth_user_id = p_actor_user_id;
  if not found then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if (p_ban_hours is not null)::integer
     + coalesce(p_ban_permanent, false)::integer
     + coalesce(p_unban, false)::integer <> 1 then
    raise exception 'invalid-chat-ban' using errcode = '22023';
  end if;
  if p_ban_hours is not null and (p_ban_hours = 'NaN'::numeric or p_ban_hours <= 0 or p_ban_hours > 87600) then
    raise exception 'invalid-chat-ban' using errcode = '22023';
  end if;

  select * into v_target
  from public.multiplayer_players
  where id = p_target_player_id and room_id = p_room_id;
  if not found or v_target.is_cpu or v_target.auth_user_id is null then
    raise exception 'invalid-chat-ban-target' using errcode = '22023';
  end if;

  -- Protected targets: the moderator himself, any moderator and the admin.
  select lower(trim(coalesce(users.email, ''))) into v_target_email
  from auth.users users
  where users.id = v_target.auth_user_id;
  if v_target.auth_user_id = p_actor_user_id
     or exists (
       select 1 from public.multiplayer_chat_moderators
       where auth_user_id = v_target.auth_user_id
     )
     or coalesce(v_target.is_admin, false)
     or coalesce(v_target_email, '') = v_admin_email then
    raise exception 'chat-moderation-protected-target' using errcode = '42501';
  end if;

  -- 0248: one decision about the account at a time, with the Durable Object rooms' moderations and
  -- the dashboard's unban (the same key as mp_room_chat_moderate and mp_room_chat_ban_lift).
  perform pg_advisory_xact_lock(hashtextextended('mp_room_chat_moderate:' || v_target.auth_user_id::text, 0));

  select * into v_previous
  from public.multiplayer_chat_bans
  where auth_user_id = v_target.auth_user_id
  for update;
  if found then
    v_previous_ban := jsonb_build_object(
      'banned_until', v_previous.banned_until,
      'reason', v_previous.reason,
      'created_at', v_previous.created_at,
      'created_by', v_previous.created_by
    );
  end if;

  select users.email into v_actor_email from auth.users users where users.id = p_actor_user_id;
  select profiles.display_name into v_actor_name from public.profiles profiles where profiles.id = p_actor_user_id;
  select rooms.code into v_room_code from public.multiplayer_rooms rooms where rooms.id = p_room_id;
  v_reason := left(nullif(regexp_replace(trim(coalesce(p_reason, '')), '\s+', ' ', 'g'), ''), 200);

  if coalesce(p_unban, false) then
    v_action := 'unban';
    delete from public.multiplayer_chat_bans where auth_user_id = v_target.auth_user_id;
    get diagnostics v_deleted = row_count;
    -- 0248: an unban with no ban row is still a decision; a Durable Object room's older ban that
    -- arrives later must not undo it (mp_room_chat_moderate reads this version).
    if v_deleted = 0 then
      insert into public.mp_room_auth_versions (user_id, version, updated_at)
      values (v_target.auth_user_id, 1, now())
      on conflict (user_id) do update
        set version = public.mp_room_auth_versions.version + 1,
            updated_at = now();
    end if;
  else
    v_action := 'ban';
    v_banned_until := case
      when coalesce(p_ban_permanent, false) then null
      else p_now + make_interval(secs => (p_ban_hours * 3600)::double precision)
    end;
    insert into public.multiplayer_chat_bans (auth_user_id, banned_until, reason, created_at, created_by)
    values (
      v_target.auth_user_id,
      v_banned_until,
      v_reason,
      p_now,
      coalesce(nullif(trim(v_actor_email), ''), p_actor_user_id::text)
    )
    on conflict (auth_user_id) do update set
      banned_until = excluded.banned_until,
      reason = excluded.reason,
      created_at = excluded.created_at,
      created_by = excluded.created_by;
  end if;

  -- Keep the last 30 room messages and the last 10 target messages in this room.
  select coalesce(jsonb_agg(jsonb_build_object(
      'display_name', chat.display_name,
      'body', chat.body,
      'created_at', chat.created_at,
      'is_target', chat.player_id = v_target.id
    ) order by chat.created_at, chat.id), '[]'::jsonb)
  into v_context
  from (
    (
      select message.id, message.player_id, message.display_name, message.body, message.created_at
      from public.multiplayer_chat_messages message
      where message.room_id = p_room_id
      order by message.created_at desc, message.id desc
      limit 30
    )
    union
    (
      select message.id, message.player_id, message.display_name, message.body, message.created_at
      from public.multiplayer_chat_messages message
      where message.room_id = p_room_id and message.player_id = v_target.id
      order by message.created_at desc, message.id desc
      limit 10
    )
  ) chat;

  insert into public.multiplayer_chat_moderation_log (
    created_at,
    actor_auth_user_id,
    actor_email,
    actor_name,
    action,
    target_auth_user_id,
    target_player_id,
    target_name,
    room_id,
    room_code,
    banned_until,
    ban_permanent,
    reason,
    previous_ban,
    context
  ) values (
    p_now,
    p_actor_user_id,
    v_actor_email,
    v_actor_name,
    v_action,
    v_target.auth_user_id,
    v_target.id,
    v_target.display_name,
    p_room_id,
    v_room_code,
    v_banned_until,
    v_action = 'ban' and coalesce(p_ban_permanent, false),
    v_reason,
    v_previous_ban,
    v_context
  )
  returning id into v_log_id;

  return jsonb_build_object(
    'action', v_action,
    'banned_until', v_banned_until,
    'log_id', v_log_id
  );
end;
$$;

revoke all on function public.multiplayer_chat_moderator_ban(uuid, text, uuid, uuid, numeric, boolean, boolean, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.multiplayer_chat_moderator_ban(uuid, text, uuid, uuid, numeric, boolean, boolean, text, timestamptz)
  to service_role;
