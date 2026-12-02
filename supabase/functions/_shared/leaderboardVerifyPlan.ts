// Pure decision logic for the leaderboard-verify cron.
//
// Given the stored replay trace (if any) and the score row's existing audit note, decide
// whether the verifier may act on the row. Invariant: an informative `indeterminate:*`
// audit note is never downgraded to a less specific note (e.g. `missing-trace`) — it is
// only replaced by a real verified = true/false verdict from replaying a trace that was
// recorded by the same engine version as the running bundle.

export interface StoredTraceRecord {
  engineVersion: number | null
  trace: unknown
}

export interface VerificationScoreRow {
  challenge_key: string
  user_id: string
  verify_note: string | null
}

export interface VerificationTraceRow {
  challenge_key: string
  user_id: string
  engine_version: number | null
  trace: unknown
}

export interface VerificationProfileRow {
  id: string
  [key: string]: unknown
}

export type VerificationVerdict<Row extends VerificationScoreRow = VerificationScoreRow> =
  | { action: 'replay'; row: Row; trace: unknown; profile: VerificationProfileRow | undefined }
  | { action: 'apply'; row: Row; verified: null; verifyNote: 'missing-trace' }
  | { action: 'leave'; row: Row; reason: Extract<TraceVerificationPlan, { action: 'leave' }>['reason'] }

// Written by daily-challenge-submit when the client's ENGINE_FINGERPRINT differs from the bundle's
// at the same ENGINE_VERSION. Shared here because the cron must recognise the exact string.
export const ENGINE_FINGERPRINT_NOTE = 'indeterminate:engine-fingerprint'

// Written when the client echoed an agenda etag the server no longer publishes for that day: it
// played a descriptor from an older build. Same fail-open reasoning as the fingerprint note.
export const AGENDA_SKEW_NOTE = 'indeterminate:agenda-etag'

export type TraceVerificationPlan =
  | { action: 'verify'; trace: unknown }
  | { action: 'leave'; reason: 'engine-version-mismatch' | 'engine-fingerprint-mismatch' | 'agenda-skew' | 'informative-note' }
  | { action: 'mark-missing-trace' }

export function isInformativeIndeterminateNote(note: string | null | undefined): boolean {
  return typeof note === 'string' && note.startsWith('indeterminate:')
}

export function planTraceVerification(
  storedTrace: StoredTraceRecord | undefined,
  existingNote: string | null,
  currentEngineVersion: number,
): TraceVerificationPlan {
  // Checked before the trace, because a fingerprint-skewed row DOES carry a replayable trace at
  // the current ENGINE_VERSION — the engine *content* is what differed. Falling through would let
  // the cron replay it and stamp verified = false on a score the submit deliberately accepted.
  if (existingNote === ENGINE_FINGERPRINT_NOTE) {
    return { action: 'leave', reason: 'engine-fingerprint-mismatch' }
  }
  // Same shape of problem, different axis: the row was played against an agenda the server has
  // since replaced, so replaying it here would compare against the wrong challenge entirely.
  if (existingNote === AGENDA_SKEW_NOTE) {
    return { action: 'leave', reason: 'agenda-skew' }
  }
  if (storedTrace) {
    if (storedTrace.engineVersion === currentEngineVersion) {
      return { action: 'verify', trace: storedTrace.trace }
    }
    // The trace exists but was recorded by a different engine build, so the current bundle
    // cannot replay it. Leave the row exactly as it is: its `indeterminate:engine-version-N`
    // note is the accurate diagnosis, and stamping `missing-trace` over it would destroy the
    // audit trail while the trace is right there in daily_challenge_traces.
    return { action: 'leave', reason: 'engine-version-mismatch' }
  }
  if (isInformativeIndeterminateNote(existingNote)) {
    // No trace, but the row already carries a specific audit note from submission time.
    // Never overwrite it with the less specific `missing-trace`.
    return { action: 'leave', reason: 'informative-note' }
  }
  return { action: 'mark-missing-trace' }
}

export function planVerificationBatch<Row extends VerificationScoreRow>(
  rows: readonly Row[],
  traces: readonly VerificationTraceRow[],
  profiles: readonly VerificationProfileRow[],
  currentEngineVersion: number,
): VerificationVerdict<Row>[] {
  const tracesByScore = new Map<string, StoredTraceRecord>()
  for (const trace of traces) {
    const key = `${trace.challenge_key}:${trace.user_id}`
    const stored = { engineVersion: trace.engine_version, trace: trace.trace }
    const current = tracesByScore.get(key)
    if (!current || (stored.engineVersion === currentEngineVersion && current.engineVersion !== currentEngineVersion)) {
      tracesByScore.set(key, stored)
    }
  }
  const profilesByUser = new Map(profiles.map((profile) => [profile.id, profile]))

  return rows.map((row): VerificationVerdict<Row> => {
    const plan = planTraceVerification(
      tracesByScore.get(`${row.challenge_key}:${row.user_id}`),
      row.verify_note,
      currentEngineVersion,
    )
    if (plan.action === 'verify') {
      return { action: 'replay', row, trace: plan.trace, profile: profilesByUser.get(row.user_id) }
    }
    if (plan.action === 'mark-missing-trace') {
      return { action: 'apply', row, verified: null, verifyNote: 'missing-trace' }
    }
    return { action: 'leave', row, reason: plan.reason }
  })
}
