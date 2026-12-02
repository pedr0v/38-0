// The identity of a replay pool, and the rule that a replay proves a fake only on the pool the run
// was played on.
//
// The replay pools in Storage are keyed only by engine version (`v{N}/{group}.json`), and
// `npm run replay-pools:upload` overwrites them. The server notes the hash of the pool it used at
// the start of a multiplayer room (multiplayer_rooms.replay_pool_hash, written in the start_draft
// claim) and of a Daily day (daily_replay_pool_hashes, the first submission of the day that reaches
// the replay). Every hash here is computed by the server from the file it downloaded: no client
// value is ever compared or stored.
//
// No Deno API: vitest imports this module too.

/** A replay pool file as an edge function read it, with the hash of its content. */
export type HashedReplayPool<T> = T & { contentHash: string }

export const REPLAY_POOL_CHANGED = 'replay-pool-changed'
export const REPLAY_POOL_UNRECORDED = 'replay-pool-unrecorded'

/**
 * sha256 (hex) of the `pools` of a replay pool file. The header (`engineVersion`, `pool`,
 * `generatedAt`) is left out: an upload of the same squads gets a new `generatedAt` and must keep
 * the hash. `pools` is the object JSON.parse gave, so its keys keep the file's order.
 */
export async function replayPoolContentHash(pools: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(pools))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function withReplayPoolContentHash<T extends { pools: unknown }>(pool: T): Promise<HashedReplayPool<T>> {
  return { ...pool, contentHash: await replayPoolContentHash(pool.pools) }
}

export function isReplayPoolHash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

/**
 * A mismatch is a complete proof of a fake only when the replay ran on the pool the server recorded
 * at the start of the room or of the Daily day. On another pool (an upload in between) or with no
 * recorded pool (a room started before the hash existed, a failed record), the mismatch can come
 * from the pool itself: it counts as indeterminate (fail-open, AGENTS.md). A match stays a match:
 * the replay rebuilt the claimed result from the server's own data.
 */
export function judgeOnRecordedPool<T extends { status: string; reason?: string }>(
  verification: T,
  recordedHash: unknown,
  usedHash: string,
): T | { status: 'indeterminate'; reason: string } {
  if (verification.status !== 'mismatch') return verification
  if (!isReplayPoolHash(recordedHash)) return { status: 'indeterminate', reason: `${REPLAY_POOL_UNRECORDED}:${verification.reason ?? ''}` }
  if (recordedHash !== usedHash) return { status: 'indeterminate', reason: `${REPLAY_POOL_CHANGED}:${verification.reason ?? ''}` }
  return verification
}
