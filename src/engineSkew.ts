// What the server says its engine is, learned by piggyback rather than by probing.
//
// Daily and multiplayer responses carry {engineVersion, engineFingerprint, clientBuildId}.
// multiplayer-room also carries acceptedClientBuildIds, the builds it still accepts.
// The client learns the server identity before it starts another game. Deliberately mirrors
// src/serverClock.ts: module state, a note*/read*/reset* trio, and no React coupling.
//
// The fingerprint is the finer signal. ENGINE_VERSION is a hand-typed integer, so two builds can
// share a version and still simulate differently; the fingerprint is a content hash and cannot.
// clientBuildId separately covers frontend-only behavior that is outside the engine graph.

import { ENGINE_FINGERPRINT } from './engine/engineFingerprint.generated'
import { multiplayerRolloutFingerprintCompatible } from './engine/engineCompatibility'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from './engine/engineVersion'
import { noteServerEngineSchedule } from './engineSchedule'
import { acceptedClientBuildIdsFromServer, serverAcceptsThisClientBuild, validClientBuildId } from './clientBuild'

export type EngineSkew =
  // The client is provably older: the server plays a version above this build's ENGINE_VERSION.
  | 'client-behind'
  // The client is provably newer. Happens mid-deploy or during a rollback, never permanently.
  | 'client-ahead'
  // Same version, different engine content. Direction is genuinely unknowable from the numbers
  // alone, so the copy must not claim one.
  | 'content-drift'
  // The authoritative server does not accept this frontend build. Unlike the engine fingerprint,
  // this catches UI-only releases whose simulation inputs did not change.
  | 'client-build-stale'

let serverEngineVersion: number | null = null
let serverEngineFingerprint: string | null = null
let serverClientBuildId: string | null = null
let serverAcceptedClientBuildIds: string[] | null = null

export function noteServerEngine(
  version: unknown,
  fingerprint: unknown,
  clientBuildId?: unknown,
  acceptedClientBuildIds?: unknown,
  engineSchedule?: unknown,
): void {
  noteServerEngineSchedule(engineSchedule)
  // A response that omits the fields is an older deployed function, not a skewed one. Holding the
  // last known values keeps a single legacy reply from erasing a real signal.
  if (typeof version === 'number' && Number.isInteger(version) && version > 0) {
    serverEngineVersion = version
  }
  if (typeof fingerprint === 'string' && /^[0-9a-f]{64}$/.test(fingerprint)) {
    serverEngineFingerprint = fingerprint
  }
  if (validClientBuildId(clientBuildId)) {
    const accepted = acceptedClientBuildIdsFromServer(clientBuildId, acceptedClientBuildIds)
    // A reply with the same stamp and no list (Daily, which publishes none) keeps the list the
    // multiplayer server sent. A new stamp without a list means a server that accepts only itself.
    if (accepted) serverAcceptedClientBuildIds = accepted
    else if (clientBuildId !== serverClientBuildId) serverAcceptedClientBuildIds = null
    serverClientBuildId = clientBuildId
  }
}

/** null means "no opinion": nothing was ever reported, or everything reported agrees. */
export function engineSkew(): EngineSkew | null {
  if (serverClientBuildId !== null && !serverAcceptsThisClientBuild(serverClientBuildId, serverAcceptedClientBuildIds)) {
    return 'client-build-stale'
  }
  // The server stamps the version of the room or Daily it answers about, else the version live now
  // (responseEngineVersion in supabase/functions/_shared/engineSchedule.ts). This build plays
  // PREVIOUS_ENGINE_VERSION and ENGINE_VERSION (engineSchedule.ts), so both agree with it; the
  // fingerprint below still has to.
  if (serverEngineVersion !== null && serverEngineVersion > ENGINE_VERSION) return 'client-behind'
  if (serverEngineVersion !== null && serverEngineVersion < PREVIOUS_ENGINE_VERSION) return 'client-ahead'
  // Only meaningful once versions agree; a version difference already explained the skew above.
  if (
    serverEngineFingerprint !== null
    && ENGINE_FINGERPRINT !== ''
    && serverEngineFingerprint !== ENGINE_FINGERPRINT
    && !multiplayerRolloutFingerprintCompatible(serverEngineFingerprint)
  ) {
    return 'content-drift'
  }
  return null
}

export function serverEngineIdentity(): {
  version: number | null
  fingerprint: string | null
  clientBuildId: string | null
  acceptedClientBuildIds: string[] | null
} {
  return {
    version: serverEngineVersion,
    fingerprint: serverEngineFingerprint,
    clientBuildId: serverClientBuildId,
    acceptedClientBuildIds: serverAcceptedClientBuildIds ? [...serverAcceptedClientBuildIds] : null,
  }
}

export function resetEngineSkew(): void {
  serverEngineVersion = null
  serverEngineFingerprint = null
  serverClientBuildId = null
  serverAcceptedClientBuildIds = null
}
