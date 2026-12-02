// GET /v1/probe: which client build and engine this deploy of mp-api speaks.
//
// The release gate (scripts/productionCompatibility.mjs) compares the answer with the build it is
// about to publish, as it does with the `engine_probe` action of the multiplayer-room Edge
// Function. The fields have the same names and the same meaning as that function's response stamp.
import { ACCEPTED_CLIENT_BUILD_IDS, CLIENT_BUILD_ID } from '../../../src/clientBuild.ts'
import { multiplayerRolloutFingerprintCompatible } from '../../../src/engine/engineCompatibility.ts'
import { ENGINE_FINGERPRINT } from '../../../src/engine/engineFingerprint.generated.ts'
import { engineScheduleStamp, liveEngineVersion } from '../../../supabase/functions/_shared/engineSchedule.ts'
import type { Env } from './env.ts'

const FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/

/**
 * The fingerprint this server reports to a caller. During a server-first rollout the previous
 * client build is still compatible, and it reads its own fingerprint back (the same rule as
 * `rolloutResponseFingerprint` in supabase/functions/multiplayer-room/index.ts). A caller that
 * sends none, or anything else, reads this build's.
 */
export function probeFingerprint(clientFingerprint: string | null): string {
  if (!clientFingerprint || !FINGERPRINT_PATTERN.test(clientFingerprint)) return ENGINE_FINGERPRINT
  return multiplayerRolloutFingerprintCompatible(clientFingerprint) ? clientFingerprint : ENGINE_FINGERPRINT
}

export function probeBody(url: URL, env: Env, now: number): Record<string, unknown> {
  return {
    ok: true,
    service: 'mp-api',
    env: env.MP_ENV ?? 'dev',
    serverTime: new Date(now).toISOString(),
    clientBuildId: CLIENT_BUILD_ID,
    acceptedClientBuildIds: ACCEPTED_CLIENT_BUILD_IDS,
    // The version live now. Until the database read lands with the read API, the start of
    // ENGINE_VERSION is the constant of src/engine/engineVersion.ts, which is also the fallback of
    // the Edge Functions.
    engineVersion: liveEngineVersion(now),
    engineSchedule: engineScheduleStamp(),
    engineFingerprint: probeFingerprint(url.searchParams.get('engineFingerprint')),
  }
}
