import { CLIENT_BUILD_ID, serverAcceptsThisClientBuild, validClientBuildId } from './clientBuild'
import { ENGINE_FINGERPRINT } from './engine/engineFingerprint.generated'
import { isSupportedEngineVersion } from './engine/engineVersion'
import { activeEngineVersion } from './engineSchedule'
import { noteServerEngine, serverEngineIdentity } from './engineSkew'
import { getSupabase, type InvokeAnswer } from './lib/supabase'

export type DailyClientMismatch = 'client-build' | 'engine-version' | 'engine-fingerprint'

export type DailyClientGateResult =
  | { status: 'current' }
  | {
      status: 'stale'
      mismatches: DailyClientMismatch[]
      serverClientBuildId: string
      serverEngineVersion: number
      serverEngineFingerprint: string
    }
  | { status: 'unavailable'; error: string }

function validFingerprint(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

/**
 * Checks the recorded server identity before a new run consumes an attempt.
 *
 * This is a compatibility signal for legitimate stale clients, not tamper resistance: modified
 * JavaScript can spoof every request field. Score validation and replay verification remain
 * server-authoritative and independent from this preflight.
 */
export async function checkDailyClientCurrent(): Promise<DailyClientGateResult> {
  try {
    const recorded = serverEngineIdentity()
    const hasRecordedIdentity = recorded.version !== null
      || recorded.fingerprint !== null
      || recorded.clientBuildId !== null
    let serverClientBuildId: unknown = recorded.clientBuildId
    let serverEngineVersion: unknown = recorded.version
    let serverEngineFingerprint: unknown = recorded.fingerprint
    let probedIdentity = false
    let engineSchedule: unknown

    if (!hasRecordedIdentity) {
      const supabase = await getSupabase()
      if (!supabase) return { status: 'unavailable', error: 'client-identity-unavailable' }
      const probe: InvokeAnswer = await supabase.functions.invoke('daily-challenge-submit', {
        body: {
          action: 'client_probe',
          clientBuildId: CLIENT_BUILD_ID,
          engineVersion: activeEngineVersion(),
          engineFingerprint: ENGINE_FINGERPRINT,
        },
      })
      const { data, error } = probe
      if (error) return { status: 'unavailable', error: error.message }

      const response = data && typeof data === 'object' ? data as Record<string, unknown> : {}
      if (response.ok !== true) return { status: 'unavailable', error: 'invalid-client-identity' }
      serverClientBuildId = response.clientBuildId
      serverEngineVersion = response.engineVersion
      serverEngineFingerprint = response.engineFingerprint
      engineSchedule = response.engineSchedule
      probedIdentity = true
    }

    if (
      !validClientBuildId(serverClientBuildId) ||
      typeof serverEngineVersion !== 'number' || !Number.isInteger(serverEngineVersion) || serverEngineVersion < 1 ||
      !validFingerprint(serverEngineFingerprint)
    ) {
      return { status: 'unavailable', error: 'invalid-client-identity' }
    }
    if (probedIdentity) {
      noteServerEngine(serverEngineVersion, serverEngineFingerprint, serverClientBuildId, undefined, engineSchedule)
    }

    const mismatches: DailyClientMismatch[] = []
    // Same rule as multiplayer (clientBuildCompatible). daily-challenge-submit publishes no
    // accepted list, so its accepted set is exactly its own stamp.
    if (!serverAcceptsThisClientBuild(serverClientBuildId, null)) mismatches.push('client-build')
    // The server stamps the version live now, or the one of the room or Daily its last answer was
    // about; this build plays both of its versions.
    if (!isSupportedEngineVersion(serverEngineVersion)) mismatches.push('engine-version')
    if (serverEngineFingerprint !== ENGINE_FINGERPRINT) mismatches.push('engine-fingerprint')
    if (mismatches.length === 0) return { status: 'current' }

    return {
      status: 'stale',
      mismatches,
      serverClientBuildId,
      serverEngineVersion,
      serverEngineFingerprint,
    }
  } catch (error) {
    return {
      status: 'unavailable',
      error: error instanceof Error ? error.message : 'client-identity-failed',
    }
  }
}
