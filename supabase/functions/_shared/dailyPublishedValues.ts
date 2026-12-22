// The values a Daily submission declares about the build that played it, and whether the server
// published them.
//
// A submission says which engine content played the run (`engineFingerprint`) and which agenda of
// the day it played (`agendaEtag`). Both are client input. When one differs from the server's, the
// run may come from an older build that the current bundle or the current agenda cannot replay, so
// the submission is accepted without replay (verified = null). Taken from any value, that was a way
// out of the replay with no end: any 64 hex digits did it, on any day.
//
// The rule (owner's decision of 22/11/2026, which narrows the fail-open doctrine of AGENTS.md): a
// declared value that differs from the server's counts as indeterminate only while it is a value
// the server itself published, up to DAILY_PUBLISHED_VALUE_WINDOW_DAYS days after the server
// replaced it. Any other value is replayed on what the server publishes now (the current bundle,
// the published agenda), and the only refusal is the one of the replay (`replay-mismatch`).
//
// A fingerprint of _shared/dailyCompatibleFingerprints.ts never gets here: its build plays the Daily
// as the current bundle does, so its runs are always replayed.
//
// The server keeps what it published (migration daily_published_values):
// - daily_engine_fingerprints: daily-challenge-submit writes the fingerprint of its own bundle when
//   an instance starts (publish_daily_engine_fingerprint). A deploy with another bundle replaces the
//   one before, at that moment. Nobody keeps this list by hand.
// - daily_agenda_etags: a trigger on daily_agenda keeps every etag a day and slot had.
//
// When the history cannot be read (the database does not answer, the migration is not applied yet)
// the standing is `unavailable` and the submission is accepted as before, with a line in the log:
// that outcome is the server's, never something a client can cause.
//
// No Deno API and no bundle import: vitest imports this module too.

type RpcResult = { data: unknown; error: { message: string } | null }
export interface PublishedValuesRpc {
  rpc(fn: 'publish_daily_engine_fingerprint', args: { p_fingerprint: string }): PromiseLike<RpcResult>
  rpc(
    fn: 'daily_agenda_etag_history',
    args: { p_challenge_date: string; p_slot: string; p_etag: string },
  ): PromiseLike<RpcResult>
}

/** Days a value keeps counting as published after the server replaced it. */
export const DAILY_PUBLISHED_VALUE_WINDOW_DAYS = 7
const WINDOW_MS = DAILY_PUBLISHED_VALUE_WINDOW_DAYS * 24 * 60 * 60 * 1000

export type PublishedStanding =
  /** The server publishes it now, or replaced it less than the window ago. */
  | 'published'
  /** Never published, or replaced longer ago than the window. */
  | 'not-published'
  /** The history could not be read. */
  | 'unavailable'

/** `replacedAtMs`: when the server replaced the value, null while it is the one it publishes. */
export function publishedRecently(replacedAtMs: number | null, now: number): boolean {
  return replacedAtMs === null || now < replacedAtMs + WINDOW_MS
}

// A timestamptz as PostgREST writes it, or null. Anything else is a malformed answer.
function replacedAtMsFrom(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN
  if (!Number.isFinite(ms)) throw new Error('malformed replaced_at')
  return ms
}

const HEX_64 = /^[0-9a-f]{64}$/

/** The answer of publish_daily_engine_fingerprint: every fingerprint of the recent history. */
export function publishedFingerprintsFrom(data: unknown): Map<string, number | null> {
  if (!Array.isArray(data)) throw new Error('malformed answer')
  const fingerprints = new Map<string, number | null>()
  for (const value of data) {
    const row = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    if (typeof row.fingerprint !== 'string' || !HEX_64.test(row.fingerprint)) throw new Error('malformed fingerprint')
    fingerprints.set(row.fingerprint, replacedAtMsFrom(row.replaced_at))
  }
  return fingerprints
}

export function fingerprintStanding(
  fingerprints: ReadonlyMap<string, number | null> | null,
  fingerprint: string,
  now: number,
): PublishedStanding {
  if (!fingerprints) return 'unavailable'
  const replacedAtMs = fingerprints.get(fingerprint)
  if (replacedAtMs === undefined) return 'not-published'
  return publishedRecently(replacedAtMs, now) ? 'published' : 'not-published'
}

const FRESH_MS = 5 * 60_000
const RETRY_AFTER_FAILURE_MS = 60_000

let fingerprints: Map<string, number | null> | null = null
let nextCheckAt = Number.NEGATIVE_INFINITY
let inflight: Promise<void> | null = null

/**
 * Writes the fingerprint of this instance's bundle as the one the server publishes, and reads the
 * recent history. Once per instance and then every few minutes (a rollback of the function brings
 * an older bundle back). Never throws; after a failure the last good answer stays.
 */
export function refreshPublishedEngineFingerprints(
  db: PublishedValuesRpc,
  ownFingerprint: string,
  now: number = Date.now(),
): Promise<void> {
  if (now < nextCheckAt) return Promise.resolve()
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const { data, error } = await db.rpc('publish_daily_engine_fingerprint', { p_fingerprint: ownFingerprint })
      if (error) throw new Error(error.message)
      fingerprints = publishedFingerprintsFrom(data)
      nextCheckAt = now + FRESH_MS
    } catch (error) {
      console.warn('[daily-published-values] engine fingerprint history unavailable', error instanceof Error ? error.message : String(error))
      nextCheckAt = now + RETRY_AFTER_FAILURE_MS
    } finally {
      inflight = null
    }
  })()
  return inflight
}

/** The standing of a fingerprint a submission declares, other than the one of this bundle. */
export function engineFingerprintStanding(fingerprint: string, now: number = Date.now()): PublishedStanding {
  return fingerprintStanding(fingerprints, fingerprint, now)
}

/** The answer of daily_agenda_etag_history for one day, slot and etag. */
export function agendaEtagStandingFrom(data: unknown, now: number): PublishedStanding {
  const row = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null
  if (!row || typeof row.published !== 'boolean') throw new Error('malformed answer')
  if (!row.published) return 'not-published'
  return publishedRecently(replacedAtMsFrom(row.replaced_at), now) ? 'published' : 'not-published'
}

/**
 * The standing of an agenda etag a submission declares, other than the one published for that day
 * and slot. One read per such submission: they are rare (the agenda of a day changes only before
 * the day opens). Never throws.
 */
export async function agendaEtagStanding(
  db: PublishedValuesRpc,
  challengeDate: string,
  slot: 'main' | 'extra',
  etag: string,
  now: number = Date.now(),
): Promise<PublishedStanding> {
  try {
    const { data, error } = await db.rpc('daily_agenda_etag_history', {
      p_challenge_date: challengeDate,
      p_slot: slot,
      p_etag: etag,
    })
    if (error) throw new Error(error.message)
    return agendaEtagStandingFrom(data, now)
  } catch (error) {
    console.warn('[daily-published-values] agenda etag history unavailable', error instanceof Error ? error.message : String(error))
    return 'unavailable'
  }
}

export function resetPublishedValuesForTests(): void {
  fingerprints = null
  nextCheckAt = Number.NEGATIVE_INFINITY
  inflight = null
}
