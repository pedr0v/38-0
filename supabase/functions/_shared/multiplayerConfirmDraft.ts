// The check of a draft confirm, shared by the two room runtimes: the legacy Edge Function
// (multiplayer-room/index.ts confirmDraft) and the Durable Object room (RoomDO, workers/mp-rooms,
// through RoomDeps.verifyDraft of mpCore/room.ts). One implementation of: the replay of the
// confirm's trace on the room's pool (the bundle's verifyMultiplayerDraftTrace, with the stored
// trace as a prefix), the judge of a mismatch on the pool the room started on (judgeOnRecordedPool)
// and the XI a confirm keeps when the replay cannot decide (fail-open, AGENTS.md).
//
// The engine comes in as a parameter, as in multiplayerAutoDrafts.ts and multiplayerLiveRound.ts:
// this module imports neither the bundle nor anything outside Deno-clean files, and runs unchanged
// in Deno, workerd and Node.
import type { RoomDraftVerdict, RoomDraftVerifyInput } from './mpCore/room.ts'
import { safeXI, type ReplayPoolFile, type RoomReplayPool } from './multiplayerAutoDrafts.ts'
import { judgeOnRecordedPool } from './replayPoolHash.ts'
import { record, type Row } from './rowValues.ts'

// What the check takes from the engine bundle (engineBundle.d.ts): the bundle module itself
// satisfies it.
export interface ConfirmDraftEngine {
  verifyMultiplayerDraftTrace(
    room: Row,
    player: Row,
    trace: unknown,
    xi: unknown,
    paidEntitled: boolean,
    pools: ReplayPoolFile,
    storedOps?: unknown,
  ): { status: 'match'; xi: Row[] } | { status: 'mismatch' | 'indeterminate'; reason: string }
}

// The reason of a confirm checked with no pool at hand.
export const CONFIRM_DRAFT_NO_POOL = 'pool-unavailable'

// `mismatch` is the only refusal: the replay on the pool the room started on proves the trace is
// not a draft of this seat, or gives another XI than the confirm's. Anything else is
// `indeterminate`, with the XI the seat may confirm with: the confirm's own, else the one the seat
// already has (safeXI of each); null when neither has the shape of an XI.
export type ConfirmDraftCheck =
  | { status: 'match'; xi: Row[] }
  | { status: 'mismatch'; reason: string }
  | { status: 'indeterminate'; reason: string; fallbackXi: Row[] | null }

export interface ConfirmDraftClaim {
  // The whole trace and the XI the confirm carries.
  trace: unknown
  xi: unknown
  // The seat's trace as the room stored it (draft_ops): a prefix of `trace`, or a mismatch.
  storedOps: unknown
  // The XI the seat already has (the fallback XI of the start of the draft).
  savedXi: unknown
}

// `room` and `player` are rows as the bundle reads them (multiplayer_rooms with replay_pool_hash,
// multiplayer_players with slot_number and formation_id).
export function checkConfirmDraft(
  engine: ConfirmDraftEngine,
  room: Row,
  player: Row,
  claim: ConfirmDraftClaim,
  paidEntitled: boolean,
  pool: RoomReplayPool | null,
): ConfirmDraftCheck {
  const fallbackXi = () => safeXI(claim.xi) ?? safeXI(claim.savedXi)
  if (!pool) return { status: 'indeterminate', reason: CONFIRM_DRAFT_NO_POOL, fallbackXi: fallbackXi() }
  // A mismatch refuses only on the pool the room was started on (replay_pool_hash, recorded by the
  // start of the draft): on another pool, or in a room with no recorded pool, it is indeterminate.
  const verification = judgeOnRecordedPool(
    engine.verifyMultiplayerDraftTrace(room, player, claim.trace, claim.xi, paidEntitled, pool, claim.storedOps),
    room.replay_pool_hash,
    pool.contentHash,
  )
  if (verification.status === 'mismatch') return { status: 'mismatch', reason: verification.reason }
  if (verification.status === 'match' && 'xi' in verification) return { status: 'match', xi: verification.xi.map(record) }
  return { status: 'indeterminate', reason: verification.reason ?? 'indeterminate', fallbackXi: fallbackXi() }
}

// The rows the bundle reads, from the Durable Object room's input. A weekend room is not here:
// mp-api does not create one on the Durable Object (workers/mp-api/src/roomCreate.ts).
export function roomConfirmDraftRows(input: RoomDraftVerifyInput): { room: Row; player: Row } {
  return {
    room: {
      seed: input.room.seed,
      competition: input.room.competition,
      league: input.room.league,
      mode: input.room.mode,
      engine_version: input.room.engineVersion,
      settings: { stars: input.room.stars },
      replay_pool_hash: input.room.replayPoolHash,
    },
    player: {
      id: input.seat.seatId,
      slot_number: input.seat.slot,
      formation_id: input.seat.formationId,
    },
  }
}

// RoomDeps.verifyDraft of the Durable Object room: checkConfirmDraft over the reducer's input. The
// seat's own XI is the reducer's last fallback, so it is not handed in here.
export function buildRoomDraftVerdict(
  input: RoomDraftVerifyInput,
  engine: ConfirmDraftEngine,
  pool: RoomReplayPool | null,
): RoomDraftVerdict {
  const rows = roomConfirmDraftRows(input)
  const check = checkConfirmDraft(engine, rows.room, rows.player, {
    trace: input.trace,
    xi: input.xi,
    storedOps: input.storedOps,
    savedXi: null,
  }, input.paidEntitled, pool)
  if (check.status === 'match') return { verdict: 'match', xi: check.xi }
  if (check.status === 'mismatch') return { verdict: 'mismatch', reason: check.reason }
  return { verdict: 'indeterminate', reason: check.reason, xi: check.fallbackXi }
}
