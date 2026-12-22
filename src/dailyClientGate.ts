import { CLIENT_BUILD_ID, serverAcceptsThisClientBuild, validClientBuildId } from './clientBuild'
import { ENGINE_FINGERPRINT } from './engine/engineFingerprint.generated'
import { isSupportedEngineVersion } from './engine/engineVersion'
import { activeEngineVersion, noteServerEngineSchedule } from './engineSchedule'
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

/** After this long without an answer the gate has no opinion and the run starts. */
const PROBE_TIMEOUT_MS = 5_000

async function probeDailyServer(): Promise<DailyClientGateResult> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return { status: 'unavailable', error: 'client-identity-unavailable' }
    const probe: InvokeAnswer = await supabase.functions.invoke('daily-challenge-submit', {
      body: {
        action: 'client_probe',
        clientBuildId: CLIENT_BUILD_ID,
        engineVersion: activeEngineVersion(),
        engineFingerprint: ENGINE_FINGERPRINT,
      },
      timeout: PROBE_TIMEOUT_MS,
    })
    const { data, error } = probe
    if (error) return { status: 'unavailable', error: error.message }

    const response = data && typeof data === 'object' ? data as Record<string, unknown> : {}
    if (response.ok !== true) return { status: 'unavailable', error: 'invalid-client-identity' }
    const {
      clientBuildId: serverClientBuildId,
      engineVersion: serverEngineVersion,
      engineFingerprint: serverEngineFingerprint,
    } = response
    if (
      !validClientBuildId(serverClientBuildId) ||
      typeof serverEngineVersion !== 'number' || !Number.isInteger(serverEngineVersion) || serverEngineVersion < 1 ||
      !validFingerprint(serverEngineFingerprint)
    ) {
      return { status: 'unavailable', error: 'invalid-client-identity' }
    }
    noteServerEngineSchedule(response.engineSchedule)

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

/**
 * Asks daily-challenge-submit which engine it runs before a new run consumes an attempt.
 *
 * Always the Daily's own answer, never the identity of engineSkew.ts: multiplayer-room gives an
 * older build its own fingerprint back while the rooms still take it, and the Daily takes fewer
 * builds than the rooms do. The answer stays out of engineSkew.ts for the same reason: it would
 * close the rooms to a build they take.
 *
 * This is a compatibility signal for legitimate stale clients, not tamper resistance: modified
 * JavaScript can spoof every request field. Score validation and replay verification remain
 * server-authoritative and independent from this preflight.
 *
 * The limit is around the whole probe because the `timeout` of `invoke` only aborts the function
 * request: before it, supabase-js refreshes an expired session over the network with no limit.
 */
export async function checkDailyClientCurrent(): Promise<DailyClientGateResult> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<DailyClientGateResult>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'unavailable', error: 'client-identity-timeout' }), PROBE_TIMEOUT_MS)
  })
  try {
    return await Promise.race([probeDailyServer(), timeout])
  } finally {
    clearTimeout(timer)
  }
}
