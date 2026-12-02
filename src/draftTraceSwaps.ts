// How many moves of a signed player ("drag to swap", `['s', from, to]`) the draft screen records in
// one draft trace. Every server check caps a trace at 80 ops (DRAFT_TRACE_OPS_MAX in
// src/multiplayerDraft.ts) and a draft spends 15 of them at most on signings and re-rolls
// (11 signings, 4 re-rolls of a member). At this count the screen refuses the move and says why
// (`swapLimitReached` of src/screens/Draft.tsx), so a trace it wrote never reaches the cap and the
// servers need no rule of their own.
//
// No imports on purpose: the Daily trace helpers (src/dailyLeaderboard.ts), the room screen and the
// room client all read it.
export const DRAFT_TRACE_SWAPS_MAX = 40

/** How many moves the screen may still record in a trace (the ops of one draft). */
export function draftTraceSwapsLeft(ops: readonly (readonly [string, ...number[]])[] | null | undefined): number {
  const used = ops ? ops.reduce((count, op) => count + (op[0] === 's' ? 1 : 0), 0) : 0
  return Math.max(0, DRAFT_TRACE_SWAPS_MAX - used)
}

// Whether the room server replays a move. Every multiplayer-room answer of a server that does says
// so (`draftTraceSwap`, which the function reads from its own engine bundle). A server from before
// the op reads a trace with a move as malformed and refuses the whole draft at its confirmation, so
// the room offers the move only after an answer that carried the field: an older deploy or a
// rollback takes the move away, whatever the order the function and the front end go out in.
// (A Daily run needs no such answer: it starts only against a server on this build's own engine,
// src/dailyClientGate.ts.)
let serverReplaysSwap = false

/**
 * Records what a multiplayer-room answer said. Call it only with a real answer of the function
 * (one with `serverTime`), never after a network failure: an answer without the field is a server
 * that does not know the move.
 */
export function noteServerDraftTraceSwap(value: unknown): void {
  serverReplaysSwap = value === 1
}

/** The room server of the last answer replays the move of a signed player. */
export function serverReplaysDraftTraceSwap(): boolean {
  return serverReplaysSwap
}

export function resetServerDraftTraceSwapForTests(): void {
  serverReplaysSwap = false
}
