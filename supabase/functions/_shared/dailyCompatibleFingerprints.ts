// Engine fingerprints, other than this bundle's own, whose Daily runs this bundle replays to the
// score the client played. daily-challenge-submit answers such a client with the client's own
// fingerprint, because src/dailyClientGate.ts keeps a client out of the ranked Daily when the server
// names another one, and it replays that client's run instead of skipping the replay.
//
// Judged for the Daily only: the rooms have their own list (src/engine/engineCompatibility.ts). An
// entry needs the same draft and trace, and a campaign the verifier replays: this bundle's, or the
// entry-slot one (dailyTraceEntrySlotSeedKey in src/engine/dailyReplay.ts), which a run without moves
// can have too. Remove it once that build is no longer in use, and before the verifier stops
// replaying its campaign.
//
// Outside the engine graph, so an edit here does not change the fingerprint. No Deno API: vitest
// imports this module too.
const DAILY_COMPATIBLE_ENGINE_FINGERPRINTS: readonly string[] = [
  // The build of main at db15858. After it the engine changed only how the Daily verifier counts the
  // re-rolls of a trace, and the match seed and the XI order of a run.
  '6d244caeb8d2d35d807c21b825b45a20d2fc84f1a4e53536145ecce43dfc8abd',
  // The build of main at 256ba2f. After it the engine changed only the match seed and the XI order of
  // a Daily run.
  '841decc0a2138936265dff25c6c500d4adabe643c06c5b874de7cb8e251ac7a9',
  // The build of main at 9841dea. After it the engine changed only the displayed name of the Champions
  // league phase: the draft, the trace and the campaign are this bundle's.
  '913e1feca8b227e73be730c21ab57ce2af47505e619e1c9e0333ba9846c0aaf9',
  // The build of main at 1950d16. After it the engine changed only the displayed names of ten national
  // teams: the draft, the trace and the campaign are this bundle's.
  '095bcaa1626b49973558e94375ba593c78c9fb1c528ccc57c49e64fb8928615b',
]

export function dailyCompatibleFingerprint(fingerprint: unknown): fingerprint is string {
  return typeof fingerprint === 'string' && DAILY_COMPATIBLE_ENGINE_FINGERPRINTS.includes(fingerprint)
}
