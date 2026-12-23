import { describe, expect, it } from 'vitest'
import {
  MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS,
  multiplayerRolloutFingerprintCompatible,
} from '../src/engine/engineCompatibility'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'

// The production build of main at c73472f. The lint cleanup after it changes only the bytes of the
// engine graph, so its clients must keep playing rooms until they update.
const MAIN_C73472F_FINGERPRINT = '357ff84a65b0bf6f944f65410134ae7a83d2f3178a26727a710944e0e8811077'

// The build of main at db15858, before the Daily verifier counted only the re-rolls that drew a squad.
const MAIN_DB15858_FINGERPRINT = '6d244caeb8d2d35d807c21b825b45a20d2fc84f1a4e53536145ecce43dfc8abd'

// The build of main at 256ba2f, before the seed of the Daily matches read the final slot of a moved player.
const MAIN_256BA2F_FINGERPRINT = '841decc0a2138936265dff25c6c500d4adabe643c06c5b874de7cb8e251ac7a9'

// The build of main at 9841dea, before the league phase of the Champions had a translated name.
const MAIN_9841DEA_FINGERPRINT = '913e1feca8b227e73be730c21ab57ce2af47505e619e1c9e0333ba9846c0aaf9'

// The build of main at 1950d16, before ten national teams had a name in Portuguese and Spanish.
const MAIN_1950D16_FINGERPRINT = '095bcaa1626b49973558e94375ba593c78c9fb1c528ccc57c49e64fb8928615b'

describe('multiplayer rollout bridge', () => {
  it.each([
    ['c73472f', MAIN_C73472F_FINGERPRINT],
    ['db15858', MAIN_DB15858_FINGERPRINT],
    ['256ba2f', MAIN_256BA2F_FINGERPRINT],
    ['9841dea', MAIN_9841DEA_FINGERPRINT],
    ['1950d16', MAIN_1950D16_FINGERPRINT],
  ])('keeps the %s fingerprint compatible with this build', (_commit, fingerprint) => {
    expect(fingerprint).not.toBe(ENGINE_FINGERPRINT)
    expect(MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS).toContain(fingerprint)
    expect(multiplayerRolloutFingerprintCompatible(fingerprint)).toBe(true)
  })
})
