-- Recount of the multiplayer career counters, part A: the column, the competition -> career key
-- map, the recount function and the guard that keeps the column server-only. This migration writes
-- no data. The first recount (v1) is a later migration that calls the function once the room-key
-- dedupe of the trophy room (PR #46) is out on every client.
--
-- Why a column and not a rewrite of the career: old clients counted a reopened multiplayer room
-- again, so the multiplayer keys of trophy_room.career.byComp hold more rooms than the account
-- played. Every client pushes its local career last-writer-wins, and old clients rebuild the career
-- from the fields they know, so a rewritten counter would be undone by the next push and leave a
-- value nobody can tell apart from a raw one. The server writes a versioned correction instead:
--
--   career_recount = { "version": 1, "at": "<UTC time>", "byComp": { "multiplayer|<league>|<mode>":
--                      { "played": { "base": B, "fix": F }, "titles": { "base": B, "fix": F } } } }
--
-- base is the raw counter the cloud held when the server recounted it and fix the right value at
-- that moment (0 <= fix <= base). The client (src/records.ts) keeps merging the raw counters by MAX,
-- keeps the copy of the record with the higher version, and shows fix + max(0, raw - base) only on
-- the trophy room screen: what the raw counter gained after the recount is new rooms. Campaigns and
-- titles drop by what the keys dropped, so All = Solo + Multiplayer still holds. Clients read the
-- column through daily_home_snapshot (to_jsonb of the whole row) and never send it: their upsert
-- sets only the payload columns (src/cloud.ts), and the trigger below keeps the column for every
-- role but service_role and postgres anyway.
--
-- Rollback (through a migration): give every row that holds a record an empty record of a higher
-- version, {"version": N+1, "at": ..., "byComp": {}}; for one player, that row only. Never null the
-- column: devices keep the newest version they saw. A newer run of the function also empties the
-- record of every row that no longer needs a fix.

alter table public.trophy_room add column if not exists career_recount jsonb;

comment on column public.trophy_room.career_recount is
  'Server-written correction of the multiplayer career counters: {version, at, byComp: {key: {played: {base, fix}, titles: {base, fix}}}} (0176). Only service_role and postgres write it (trigger trophy_room_keep_career_recount); clients read it.';

-- The career key (after 'multiplayer|') a room of each multiplayer competition is counted under:
-- the room's league and mode (multiplayer_rooms_check; multiplayerCompetitionConfig in
-- src/multiplayer.ts). Weekend League rooms are Copa do Brasil rooms. An unknown competition maps to
-- null, which stops the recount. tests/trophy-career-recount.test.ts keeps this map equal to the
-- client's, and supabase/tests/trophy-career-recount.sql to the room constraint.
create function public.trophy_room_mp_career_key(p_competition text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case p_competition
    when 'worldcup' then 'selecoes|worldcup'
    when 'worldcup2026' then 'wc2026|worldcup'
    when 'brasileirao' then 'brasileirao|roundRobin'
    when 'brasileirao_knockout' then 'brasileirao|knockout2002'
    when 'copadobrasil' then 'brasileirao|copadobrasil'
    when 'brasileirao2026' then 'brasileirao2026|roundRobin'
    when 'english' then 'english|roundRobin'
    when 'champions' then 'champions|champions'
    when 'libertadores' then 'libertadores|libertadores'
    when 'euro' then 'euro|euro'
    when 'copaamerica' then 'copaamerica|copaamerica'
    when 'clubworldcup' then 'clubworldcup|clubworldcup'
    when 'weekend' then 'brasileirao|copadobrasil'
  end
$$;

revoke all on function public.trophy_room_mp_career_key(text) from public, anon, authenticated;
grant execute on function public.trophy_room_mp_career_key(text) to service_role;

-- Recounts the multiplayer keys of every career and returns aggregate counts, never a user id.
-- p_dry_run (the default) only reads, so it also runs in a read-only transaction; false writes
-- career_recount and nothing else (career and records are only read).
--
-- Per user and multiplayer career key:
--   ceiling   = the account's rooms in multiplayer_results (one row per room and user) plus the
--               multiplayer cards on its wall whose room code has no row for the account (rooms
--               from before the table, rooms closed by SQL, seats under another account), one per
--               code however many cards repeat it;
--   fix played = least(raw played, ceiling);
--   title excess = at most the played excess (a repeated room adds at most one title). A gap in
--               titles alone is the final_rank vs client champion tie-break, not a repeat, and stays.
-- Guards (the key keeps its raw value):
--   G1 a user with no multiplayer_results row at all;
--   G2 an early player (a wall card up to 2026-07-03, or a first row before 2026-07-04 00:00 -03)
--      with a full multiplayer wall (20 rooms), on the keys that existed before the table: rooms of
--      01-03/07 may have left the wall;
--   G3 a key with ceiling 0.
-- Writes: users with a fixed key get {version, at, byComp}; users whose record has an older version
-- and need no fix any more get {version, at, byComp: {}} (the client keeps the newest version it
-- saw, so only a newer record undoes an older one). A row that already has p_version or a newer one
-- is never written, so running a version again writes 0 rows.
--
-- Buckets returned (users, keys, campaigns, titles):
--   fix                      what the recount takes away;
--   skip_g1_no_results, skip_g2_early_full_wall, skip_g3_no_evidence
--                            the excess each guard keeps;
--   keep_title_only          keys with a title gap and no played excess (left as they are);
--   tombstone                users that get the empty record;
--   rows_to_write            rows below p_version that get a record (fix + tombstone);
--   rows_written             rows this call wrote (0 in a dry run).
create function public.recount_trophy_room_multiplayer(p_version integer, p_dry_run boolean default true)
returns table (bucket text, users bigint, keys bigint, campaigns numeric, titles numeric)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_dry_run constant boolean := coalesce(p_dry_run, true);
  v_at constant text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  v_unmapped text;
  v_keys jsonb;
  v_writes jsonb;
  v_written bigint := 0;
begin
  if p_version is null or p_version < 1 then
    raise exception 'recount-invalid-version' using errcode = '22023';
  end if;

  -- A competition without a career key would leave its rooms out of every ceiling. Stop instead.
  select string_agg(c.competition, ', ' order by c.competition)
    into v_unmapped
    from (select distinct r.competition from public.multiplayer_results r) c
   where public.trophy_room_mp_career_key(c.competition) is null;
  if v_unmapped is not null then
    raise exception 'recount-unmapped-competition: %', v_unmapped using errcode = '22023';
  end if;

  -- Every (user, multiplayer key) with a played excess or a title gap, with its guard.
  with comp_keys as materialized (
    select c.competition, 'multiplayer|' || public.trophy_room_mp_career_key(c.competition) as career_key
      from (select distinct r.competition from public.multiplayer_results r) c
  ),
  -- The raw counters, read as the client's sanitizeCareer reads them: a value that is not a number,
  -- or is below 0, counts 0.
  career_keys as (
    select t.user_id, e.key as career_key,
      case when jsonb_typeof(e.value->'played') = 'number'
        then greatest((e.value->>'played')::numeric, 0) else 0 end as raw_played,
      case when jsonb_typeof(e.value->'titles') = 'number'
        then greatest((e.value->>'titles')::numeric, 0) else 0 end as raw_titles
      from public.trophy_room t
     cross join lateral jsonb_each(
       case when jsonb_typeof(t.career->'byComp') = 'object' then t.career->'byComp' else '{}'::jsonb end
     ) as e(key, value)
     where e.key like 'multiplayer|%' and jsonb_typeof(e.value) = 'object'
  ),
  result_rooms as (
    select r.user_id, upper(r.room_code) as room_code, k.career_key, r.final_rank = 1 as title, r.created_at
      from public.multiplayer_results r
      join comp_keys k on k.competition = r.competition
  ),
  -- The key and title of a card are the client's (compKey and TITLE_OUTCOMES in src/records.ts).
  wall_rooms as (
    select t.user_id, upper(c.value->>'roomCode') as room_code,
      min('multiplayer|' || coalesce(c.value->>'league', 'brasileirao') || '|' || (c.value->>'mode')) as career_key,
      bool_or(c.value->>'outcome' in ('PERFEITO', 'CAMPEÃO INVICTO', 'CAMPEÃO')) as title,
      min(c.value->>'date') as card_date
      from public.trophy_room t
     cross join lateral jsonb_array_elements(
       case when jsonb_typeof(t.records) = 'array' then t.records else '[]'::jsonb end
     ) as c(value)
     where jsonb_typeof(c.value) = 'object'
       and c.value->>'kind' = 'multiplayer'
       and coalesce(c.value->>'roomCode', '') <> ''
     group by t.user_id, upper(c.value->>'roomCode')
  ),
  result_codes as (
    select distinct rr.user_id, rr.room_code from result_rooms rr
  ),
  wall_only_rooms as (
    select w.user_id, w.career_key, w.title
      from wall_rooms w
      left join result_codes rc on rc.user_id = w.user_id and rc.room_code = w.room_code
     where rc.user_id is null
  ),
  ceiling as (
    select x.user_id, x.career_key, count(*) as ceil_played, count(*) filter (where x.title) as ceil_titles
      from (
        select rr.user_id, rr.career_key, rr.title from result_rooms rr
        union all
        select wo.user_id, wo.career_key, wo.title from wall_only_rooms wo
      ) x
     group by x.user_id, x.career_key
  ),
  user_results as (
    select rr.user_id, count(*) as result_rows, min(rr.created_at) as first_result
      from result_rooms rr
     group by rr.user_id
  ),
  user_wall as (
    select w.user_id, count(*) as wall_cards, min(w.card_date) as first_card
      from wall_rooms w
     group by w.user_id
  ),
  guarded as (
    select ck.user_id, ck.career_key, ck.raw_played, ck.raw_titles,
      coalesce(ce.ceil_played, 0) as ceil_played,
      coalesce(ce.ceil_titles, 0) as ceil_titles,
      case
        when coalesce(ur.result_rows, 0) = 0 then 'skip_g1_no_results'
        when coalesce(uw.wall_cards, 0) >= 20
          and (coalesce(uw.first_card, '9999') <= '2026-07-03'
            or coalesce(ur.first_result, 'infinity') < timestamptz '2026-07-04 03:00+00')
          and ck.career_key in (
            'multiplayer|selecoes|worldcup', 'multiplayer|brasileirao|roundRobin', 'multiplayer|champions|champions')
          then 'skip_g2_early_full_wall'
        when coalesce(ce.ceil_played, 0) = 0 then 'skip_g3_no_evidence'
        else 'fix'
      end as guard
      from career_keys ck
      left join ceiling ce on ce.user_id = ck.user_id and ce.career_key = ck.career_key
      left join user_results ur on ur.user_id = ck.user_id
      left join user_wall uw on uw.user_id = ck.user_id
  ),
  fixed as (
    select g.*, least(g.raw_played, g.ceil_played) as fix_played
      from guarded g
  ),
  excess as (
    select f.*, f.raw_played - f.fix_played as ex_played,
      least(greatest(f.raw_titles - f.ceil_titles, f.raw_titles - f.fix_played, 0), f.raw_played - f.fix_played) as ex_titles,
      greatest(f.raw_titles - f.ceil_titles, 0) as title_gap
      from fixed f
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'user_id', x.user_id, 'career_key', x.career_key, 'guard', x.guard,
      'raw_played', x.raw_played, 'raw_titles', x.raw_titles,
      'fix_played', x.fix_played, 'fix_titles', x.raw_titles - x.ex_titles,
      'ex_played', x.ex_played, 'ex_titles', x.ex_titles, 'title_gap', x.title_gap)), '[]'::jsonb)
    into v_keys
    from excess x
   where x.ex_played > 0 or x.title_gap > 0;

  -- The records to write: rows below p_version only.
  with fixes as (
    select k.user_id,
      jsonb_build_object('version', p_version, 'at', v_at, 'byComp', jsonb_object_agg(k.career_key, jsonb_build_object(
        'played', jsonb_build_object('base', k.raw_played, 'fix', k.fix_played),
        'titles', jsonb_build_object('base', k.raw_titles, 'fix', k.fix_titles)))) as record
      from jsonb_to_recordset(v_keys) as k(
        user_id uuid, career_key text, guard text, raw_played numeric, raw_titles numeric,
        fix_played numeric, fix_titles numeric, ex_played numeric)
     where k.guard = 'fix' and k.ex_played > 0
     group by k.user_id
  ),
  tombstones as (
    select t.user_id, jsonb_build_object('version', p_version, 'at', v_at, 'byComp', '{}'::jsonb) as record
      from public.trophy_room t
     where t.career_recount is not null
       and not exists (select 1 from fixes f where f.user_id = t.user_id)
  ),
  candidates as (
    select f.user_id, f.record, 'fix' as kind from fixes f
    union all
    select tb.user_id, tb.record, 'tombstone' as kind from tombstones tb
  )
  select coalesce(jsonb_agg(jsonb_build_object('user_id', c.user_id, 'record', c.record, 'kind', c.kind)), '[]'::jsonb)
    into v_writes
    from candidates c
    join public.trophy_room t on t.user_id = c.user_id
   where case when jsonb_typeof(t.career_recount->'version') = 'number'
           then (t.career_recount->>'version')::numeric else 0 end < p_version;

  if not v_dry_run then
    update public.trophy_room t
       set career_recount = w.record
      from jsonb_to_recordset(v_writes) as w(user_id uuid, record jsonb)
     where t.user_id = w.user_id
       and case when jsonb_typeof(t.career_recount->'version') = 'number'
             then (t.career_recount->>'version')::numeric else 0 end < p_version;
    get diagnostics v_written = row_count;
  end if;

  return query
  with key_rows as (
    select * from jsonb_to_recordset(v_keys) as k(
      user_id uuid, guard text, ex_played numeric, ex_titles numeric, title_gap numeric)
  ),
  write_rows as (
    select * from jsonb_to_recordset(v_writes) as w(user_id uuid, kind text)
  ),
  totals as (
    select kr.guard as name, count(distinct kr.user_id) as n_users, count(*) as n_keys,
      sum(kr.ex_played) as n_campaigns, sum(kr.ex_titles) as n_titles
      from key_rows kr
     where kr.ex_played > 0
     group by kr.guard
    union all
    select 'keep_title_only', count(distinct kr.user_id), count(*), 0, sum(kr.title_gap)
      from key_rows kr
     where kr.ex_played = 0 and kr.title_gap > 0
    union all
    select 'tombstone', count(*), 0, 0, 0 from write_rows wr where wr.kind = 'tombstone'
    union all
    select 'rows_to_write', count(*), 0, 0, 0 from write_rows wr
    union all
    select 'rows_written', v_written, 0, 0, 0
  )
  select b.name, coalesce(tt.n_users, 0)::bigint, coalesce(tt.n_keys, 0)::bigint,
    coalesce(tt.n_campaigns, 0)::numeric, coalesce(tt.n_titles, 0)::numeric
    from (values
      (1, 'fix'), (2, 'skip_g1_no_results'), (3, 'skip_g2_early_full_wall'), (4, 'skip_g3_no_evidence'),
      (5, 'keep_title_only'), (6, 'tombstone'), (7, 'rows_to_write'), (8, 'rows_written')
    ) as b(ord, name)
    left join totals tt on tt.name = b.name
   order by b.ord;
end;
$$;

revoke all on function public.recount_trophy_room_multiplayer(integer, boolean) from public, anon, authenticated;
grant execute on function public.recount_trophy_room_multiplayer(integer, boolean) to service_role;

-- Only the server writes career_recount, and the guard is an allowlist, so a role added later is
-- closed by default. The two writers are service_role and postgres: postgres owns the table and the
-- recount function (a security definer, so it runs as postgres) and is the role the migrations run
-- as. Any other role, anon and authenticated (the browser, through PostgREST) included, has its
-- INSERT start the column empty and its UPDATE (an upsert included) keep the stored value, silently,
-- so a push that carries the column still saves everything else.
create function public.trophy_room_keep_career_recount()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('service_role', 'postgres') then
    if tg_op = 'INSERT' then
      new.career_recount := null;
    else
      new.career_recount := old.career_recount;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.trophy_room_keep_career_recount() from public, anon, authenticated;

create trigger trophy_room_keep_career_recount
  before insert or update on public.trophy_room
  for each row execute function public.trophy_room_keep_career_recount();
