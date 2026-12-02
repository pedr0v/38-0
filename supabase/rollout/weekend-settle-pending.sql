-- Weekend editions still to be paid, and what each one waits for. Read-only operator query for
-- the read switch (issue #1, Phase 1; migration 0244). NOT a migration; it writes nothing (the
-- transaction is read only) and prints no player: no user id, name or e-mail, only counts, ages
-- and room ids.
--
-- When: before the push of 0244 (its gate refuses the push while an edition below has
-- players_missing with results older than 10 minutes), and after it, when one of the two signals
-- below shows, or when an edition is not paid some minutes after its end. It runs the same before
-- and after 0244: it reads only tables of 0139 and 0166.
--
-- After 0244, settle_weekend_league pays the champion of an edition from weekend_league_standings,
-- and waits (returns false, maintain_weekend_league tries again every minute) while
--   * a room of the edition is still being played (rooms_in_play), or
--   * a player of the edition has results that the standings do not count (players_missing): the
--     same rule as public.weekend_league_standings_gaps of 0244, from the results, so a room that
--     prune_multiplayer_rooms already deleted, or one written without a settlement row, still counts.
--
-- The settlement sweeper (the multiplayer-settlement function, every 2 minutes, up to `limit`
-- = 20 rooms per step and run) tries to close the gaps in three steps:
--   1. a settled room whose standings did not apply: it applies them (rooms_pending_standings);
--   2. a finished room with no settlement row that is still in multiplayer_rooms: it settles it
--      (rooms_awaiting_sweeper);
--   3. a room with no settlement row whose results are 5 minutes old, of a player with a gap in an
--      edition still to be paid (enabled, started, not paid): it applies its standings, with or
--      without a row in multiplayer_rooms (rooms_out_of_reach, and the rooms of 2 that it could
--      could not settle). A private cursor in 0244 advances before trying each bounded batch,
--      even if the writer fails or leaves the gap unchanged. After the end it wraps to the oldest
--      candidates, so those still eligible get another turn. `weekendRoomsApplied` counts writer
--      calls that returned, not closed gaps; use the gap census for progress.
--      Selection excludes paid or disabled editions at that instant; it does not lock their state
--      through the apply. The usual writer recomputes global keys (e.g. season) for the selected
--      room's players. If a player is shared, it can also freeze the full results of another room,
--      including one in a paid or disabled edition. This does not apply that other room's Weekend
--      standings or pay its prize. No fictitious settlement row is written by this step.
-- So a room written the legacy way (transaction 1 of the writer failed and the room function wrote
-- the results itself) can be recovered automatically on the next sweep after its results are 5
-- minutes old, provided it fits in the batch and the apply succeeds.
--
-- Signals, both without any player in them:
--   * Edge Function log of multiplayer-settlement, `mp-settlement-weekend-gaps-left` with
--     {editions, players, results, oldest_minutes, event_ids}: written by every sweep (every 2
--     minutes) that ends with a player of an edition to be paid whose newest result is older than
--     10 minutes and whose standings still miss a result. One line already means that a sweep did
--     not close a gap of 10 minutes. Threshold: act (step 3 below) when the line is still there
--     after 10 minutes (5 sweeps in a row) and `players` is not falling. A backlog larger than the
--     limit, as after a sweeper that was stopped, shows as lines whose `players` falls from one
--     sweep to the next; that one needs nothing.
--     `mp-settlement-sweep-weekend-room-failed` (a room id and the error) and
--     `mp-settlement-sweep-weekend-gaps-failed` (the step could not read the gaps) say why.
--   * Postgres log, `weekend-settle-waits-for-standings: <edition> (<n> players)`: written by the
--     Weekend cron every minute while an edition that has ended waits. It does not depend on the
--     sweeper, so it is the signal left when the sweeper is stopped. Threshold: more than 10
--     minutes after the end of the edition's last room.
--   The sweeper logs nothing while it is stopped or MP_STANDINGS_WRITE is off: the `alert` column
--   below and the Postgres line cover that case.
--
-- One row per edition that is enabled, started and not paid, with results or rooms in play:
--   unpaid_for                  time since the end (null while the edition is open)
--   rooms_in_play               rooms of the edition not finished, or finished with no results yet
--   players_ranked              players weekend_league_ranking ranks
--   players_missing             players whose standings miss some result; results_missing = how many
--   oldest_missing_result_age   age of the oldest newest-result among those players
--   rooms_pending_standings     rooms with a settlement row and no standings: the sweeper retries them
--                               (multiplayer_room_settlements.last_error says why it fails)
--   rooms_awaiting_sweeper      rooms with no settlement row that the sweeper can still settle
--                               (finished, tournament complete, last update in the last 24 hours)
--   rooms_out_of_reach          rooms with no settlement row that the sweeper cannot settle (deleted
--                               by the prune, or older than 24 hours). Its third step applies their
--                               standings, so one that stays here for more than two sweeps means the
--                               sweeper is stopped, failing, behind (more rooms than its limit) or
--                               not deployed yet (before the rollout of 0244 it has no third step)
--   players_without_room        players missing results whose rooms all have their standings applied:
--                               a standings row the writer did not replace (another formula_version).
--                               The sweeper cannot close this one
--   rooms_to_apply              every room of the players missing results whose standings were not
--                               applied, oldest result first: the input of the recovery below. It
--                               can hold rooms the Weekend standings already count: the gap is a
--                               count per player (results_counted against the number of results),
--                               which does not say which result is missing, and a room counted for
--                               the Weekend can still be missing from the day and competition
--                               boards. Rooms too many do no harm: the recovery recomputes from the
--                               stored results under the guard that never moves a row back, so
--                               applying a room already counted writes nothing
--   status                      the first that applies: needs recovery | rooms in play |
--                               waiting for the sweeper | ready to pay | open
--   alert                       true for needs recovery, and for an edition with results unpaid for
--                               more than alert_after (2 hours: an edition normally pays within minutes
--                               of its end, or of the end of its last room)
--
-- The age of a gap is the age of the newest result of the player in the edition
-- (latest_result_at), not of the result that is missing. The gate of 0244 (10 minutes), the
-- sweeper's `mp-settlement-weekend-gaps-left` (10 minutes) and oldest_missing_result_age read that
-- same instant. So a player with an old result out of the standings who played again in the last
-- 10 minutes does not block this part of the gate and is not in the scheduled report yet. The room
-- just played is being settled, and its transaction 2 reads every result of the player in the edition again, the
-- old one included, and closes the gap. When it does not, the newest result gets older than 10
-- minutes and the gate, the signal and this query show the player. It cannot pay the wrong player
-- either way: settle_weekend_league does not read the age, it waits while any player has any gap.
--
-- Diagnosis and recovery (none of it pays anyone; settle_weekend_league pays on its own, once the
-- standings are complete):
--   1. Run this file. Nothing to do while every row is open, rooms in play or waiting for the
--      sweeper and alert is false. A row in needs recovery that leaves it within two sweeps (4
--      minutes) was the sweeper's third step at work.
--   2. rooms_pending_standings > 0 for more than a few minutes: read last_error of those rooms in
--      multiplayer_room_settlements and the logs of the multiplayer-settlement function (sweeper),
--      fix the cause; the sweeper applies them on its next run.
--   3. needs recovery that stays (or the gate of 0244 refusing the push, when the sweeper has no
--      third step yet): check that the sweeper runs (its `mp-settlement-sweep` log line every 2
--      minutes, with weekendRoomsApplied and weekendGapPlayers; MP_STANDINGS_WRITE is shadow or
--      on) and what its failure lines say. To apply the rooms by hand, use the settlement writer's
--      own procedure on rooms_to_apply, first as a dry run, which reads only:
--        MP_SETTLEMENT_DB_URL=... deno run --allow-net --allow-env --allow-read --allow-import \
--          scripts/mp-refactor/standings-recover-rooms.ts --rooms <rooms_to_apply, comma separated>
--      then the same with --apply. It recomputes the standings of the players of each room from
--      their stored results (season, Arena, day, competition and Weekend), under the guard that never
--      moves a standings row back; running it twice writes nothing new, also next to the sweeper.
--   4. players_without_room > 0: the standings rows of those players hold another formula_version;
--      follow the rescore of scripts/mp-refactor/standings-backfill.ts (--rescore N).
--   5. Run this file again: players_missing is 0 and status is ready to pay; within a minute
--      maintain_weekend_league pays the edition and it leaves this list. Before 0244, the gate of the
--      migration passes again on this point.
-- Never insert or edit standings, rewards, medals or settled_at by hand.
begin transaction read only;

with params as (
  select now() as at, interval '2 hours' as alert_after
), editions as (
  select edition.id, edition.starts_at, edition.ends_at, edition.ends_at <= params.at as closed
  from public.weekend_league_events edition
  cross join params
  where edition.enabled
    and edition.settled_at is null
    and edition.starts_at <= params.at
), edition_results as (
  select edition.id as event_id, result.room_id, result.user_id, result.created_at,
    coalesce(coalesce(moves.original_season_started_at, result.season_started_at) >= edition.starts_at
      and coalesce(moves.original_season_started_at, result.season_started_at) < edition.ends_at, false) as in_window
  from editions edition
  join public.multiplayer_results result on result.weekend_event_id = edition.id
  left join public.multiplayer_result_season_moves moves on moves.result_id = result.id
  where result.competition = 'weekend'
    and result.server_verified is true
    and result.engine_version >= 2
    and result.human_count >= 4
), players as (
  select edition_results.event_id, edition_results.user_id, count(*)::integer as results,
    max(edition_results.created_at) as latest_result_at
  from edition_results
  group by edition_results.event_id, edition_results.user_id
  having bool_or(edition_results.in_window)
), gaps as (
  select players.event_id, players.user_id, players.latest_result_at,
    players.results - coalesce(standing.results_counted, 0) as missing
  from players
  left join public.weekend_league_standings standing
    on standing.event_id = players.event_id and standing.user_id = players.user_id
  where coalesce(standing.results_counted, 0) < players.results
), gap_rooms as (
  select edition_results.event_id, edition_results.room_id, min(edition_results.created_at) as first_result_at
  from edition_results
  join gaps on gaps.event_id = edition_results.event_id and gaps.user_id = edition_results.user_id
  where not exists (
    select 1 from public.multiplayer_room_settlements settlement
    where settlement.room_id = edition_results.room_id and settlement.standings_applied_at is not null
  )
  group by edition_results.event_id, edition_results.room_id
), rooms_to_apply as (
  select gap_rooms.event_id, gap_rooms.room_id, gap_rooms.first_result_at,
    case
      when settlement.room_id is not null then 'pending'
      when room.status = 'finished' and room.live_state->>'tournamentComplete' = 'true'
        and room.updated_at > params.at - interval '24 hours' then 'sweeper'
      else 'out of reach'
    end as reach
  from gap_rooms
  cross join params
  left join public.multiplayer_room_settlements settlement on settlement.room_id = gap_rooms.room_id
  left join public.multiplayer_rooms room on room.id = gap_rooms.room_id
), in_play as (
  select editions.id as event_id, count(*)::integer as rooms
  from editions
  join public.multiplayer_rooms room on room.settings->>'weekendEventId' = editions.id
  where room.started_at < editions.ends_at
    and (room.status <> 'finished'
      or not exists (select 1 from public.multiplayer_results result where result.room_id = room.id))
  group by editions.id
), summary as (
  select editions.id as event_id, editions.closed,
    case when editions.closed then date_trunc('minute', params.at - editions.ends_at) end as unpaid_for,
    coalesce(in_play.rooms, 0) as rooms_in_play,
    (select count(*)::integer from players where players.event_id = editions.id) as players_ranked,
    (select count(*)::integer from gaps where gaps.event_id = editions.id) as players_missing,
    (select coalesce(sum(gaps.missing), 0)::integer from gaps where gaps.event_id = editions.id) as results_missing,
    (select date_trunc('minute', params.at - min(gaps.latest_result_at)) from gaps where gaps.event_id = editions.id)
      as oldest_missing_result_age,
    (select count(*)::integer from rooms_to_apply r where r.event_id = editions.id and r.reach = 'pending')
      as rooms_pending_standings,
    (select count(*)::integer from rooms_to_apply r where r.event_id = editions.id and r.reach = 'sweeper')
      as rooms_awaiting_sweeper,
    (select count(*)::integer from rooms_to_apply r where r.event_id = editions.id and r.reach = 'out of reach')
      as rooms_out_of_reach,
    (select count(*)::integer from gaps
      where gaps.event_id = editions.id
        and not exists (
          select 1 from edition_results
          join gap_rooms on gap_rooms.event_id = edition_results.event_id and gap_rooms.room_id = edition_results.room_id
          where edition_results.event_id = gaps.event_id and edition_results.user_id = gaps.user_id))
      as players_without_room,
    (select array_agg(r.room_id order by r.first_result_at, r.room_id) from rooms_to_apply r where r.event_id = editions.id)
      as rooms_to_apply,
    params.alert_after
  from editions
  cross join params
  left join in_play on in_play.event_id = editions.id
)
select summary.event_id, summary.closed, summary.unpaid_for, summary.rooms_in_play, summary.players_ranked,
  summary.players_missing, summary.results_missing, summary.oldest_missing_result_age,
  summary.rooms_pending_standings, summary.rooms_awaiting_sweeper, summary.rooms_out_of_reach,
  summary.players_without_room, summary.rooms_to_apply, status.status,
  status.status = 'needs recovery'
    or (summary.closed and summary.players_ranked > 0 and summary.unpaid_for > summary.alert_after) as alert
from summary
cross join lateral (
  select case
    when summary.rooms_out_of_reach > 0 or summary.players_without_room > 0 then 'needs recovery'
    when summary.rooms_in_play > 0 then 'rooms in play'
    when summary.players_missing > 0 then 'waiting for the sweeper'
    when summary.closed then 'ready to pay'
    else 'open'
  end as status
) status
where summary.players_ranked > 0 or summary.rooms_in_play > 0 or not summary.closed
order by summary.event_id;

rollback;
