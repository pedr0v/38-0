import { describe, expect, it } from 'vitest'
import {
  MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS,
  multiplayerRolloutFingerprintCompatible,
} from '../src/engine/engineCompatibility'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'

// The production build of main at c73472f. The lint cleanup after it changes only the bytes of the
// engine graph, so its clients must keep playing rooms until they update.
const MAIN_C73472F_FINGERPRINT = '357ff84a65b0bf6f944f65410134ae7a83d2f3178a26727a710944e0e8811077'

describe('multiplayer rollout bridge', () => {
  it('keeps the c73472f production fingerprint compatible with this build', () => {
    expect(MAIN_C73472F_FINGERPRINT).not.toBe(ENGINE_FINGERPRINT)
    expect(MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS).toContain(MAIN_C73472F_FINGERPRINT)
    expect(multiplayerRolloutFingerprintCompatible(MAIN_C73472F_FINGERPRINT)).toBe(true)
  })
})
