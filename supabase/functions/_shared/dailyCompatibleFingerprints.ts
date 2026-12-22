// Engine fingerprints, other than this bundle's own, whose clients play and replay the Daily exactly
// as this bundle does. daily-challenge-submit answers such a client with the client's own
// fingerprint, because src/dailyClientGate.ts keeps a client out of the ranked Daily when the server
// names another one, and it replays that client's run instead of skipping the replay.
//
// Judged for the Daily only: the rooms have their own list (src/engine/engineCompatibility.ts). An
// entry needs the same draft, trace and match seed. Remove it once that build is no longer in use.
//
// Outside the engine graph, so an edit here does not change the fingerprint. No Deno API: vitest
// imports this module too.
const DAILY_COMPATIBLE_ENGINE_FINGERPRINTS: readonly string[] = [
  // The build of main at db15858. After it the engine changed only how the Daily verifier counts the
  // re-rolls of a trace: that client drafts and plays the same campaign.
  '6d244caeb8d2d35d807c21b825b45a20d2fc84f1a4e53536145ecce43dfc8abd',
]

export function dailyCompatibleFingerprint(fingerprint: unknown): fingerprint is string {
  return typeof fingerprint === 'string' && DAILY_COMPATIBLE_ENGINE_FINGERPRINTS.includes(fingerprint)
}
