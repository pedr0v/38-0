// When the private draft of a room ends for the seats that did not confirm.
//
// The players see one deadline: `started_at` + the draft timeout. At zero the app of a player who
// is still in the room completes the unfinished XI and confirms it by itself, so that confirmation
// is always sent at or after the deadline. The server therefore waits a short grace past the
// deadline before it sweeps the unconfirmed humans (they leave and a CPU takes the slot): a
// confirmation that arrives inside it is accepted and the player keeps the seat. No screen shows
// the grace; the countdown still ends at the deadline.
//
// What the grace has to cover, on a phone network, counted from the deadline:
//   - the app notices zero on a 1 s tick: up to 1 s;
//   - a clock offset under 1.5 s is read as none (MIN_MEANINGFUL_OFFSET_MS, src/serverClock.ts),
//     so the app's zero can be that late against the server's clock: up to 1.5 s;
//   - the app sends the trace first (draft_progress, up to three tries with waits of 0.7 s and
//     1.4 s between them, src/multiplayerDraftSync.ts), then confirm_draft: two round trips when
//     nothing fails, 2.1 s of waits plus four when the trace is retried twice.
// 10 s leaves the two round trips about 3.5 s each, and still fits a retried trace on a network
// that answers within a second. A player who is not there sends nothing and leaves 10 s later
// than the clock said; every other seat waits those 10 s for the kickoff countdown.
//
// This module imports nothing: the Edge Function, the room reducer (mpCore) and the app's poll
// scheduler read it, and it must stay out of the engine bundle (its inputs feed ENGINE_FINGERPRINT).
export const MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS = 10_000

// How long after `started_at` the seats that did not confirm are swept. `draftTimeoutMs` is the
// deadline the players see for this room. A live draft room (Weekend League) gets no grace: the
// server builds every XI there and no client confirmation exists to wait for.
export function multiplayerDraftSweepAfterMs(draftTimeoutMs: number, liveDraftRoom: boolean): number {
  return liveDraftRoom ? draftTimeoutMs : draftTimeoutMs + MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS
}
