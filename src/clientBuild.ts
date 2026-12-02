// Browser/runtime compatibility identity for server-authoritative multiplayer and Daily gates.
//
// This is intentionally separate from ENGINE_VERSION and ENGINE_FINGERPRINT: a frontend-only
// behavior change (for example, hiding draft information) can require every participant to run
// the same UI while leaving the simulation engine byte-for-byte unchanged.
//
// Bump this value for every coordinated frontend release that changes a server-gated flow. The
// Edge Functions import this exact module and stamp their value on responses, so the deployed
// server decides which legitimate client build is current.
//
// This is compatibility signalling, not tamper resistance. A modified client can lie about the
// value it sends; authoritative game rules and validation must remain on the server.
export const CLIENT_BUILD_ID = '2026-10-02.1'

export const CLIENT_BUILD_STALE_ERROR = 'client-build-stale'

// Builds the multiplayer server accepts (issue #1, Phase 0). It starts with the current build only,
// which is what the exact-match gate accepted before. The multiplayer-room function stamps this
// list on every response, next to CLIENT_BUILD_ID, and both sides apply the same rule
// (`clientBuildCompatible`): the server gates actions with it, and the client checks its own id
// against the list the server sent. To roll out a new build, add the new id and keep the previous
// one until the `mp-request` logs show its traffic is gone (`OTA_RELEASE.md`, "Client build
// allow-list").
// CLIENT_BUILD_ID must always be in this list.
export const ACCEPTED_CLIENT_BUILD_IDS: readonly string[] = Object.freeze([
  CLIENT_BUILD_ID,
])

// Shape of a build id on the wire. Anything else is never compatible.
const CLIENT_BUILD_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i
// A server never needs more than a handful of ids in rotation. A longer list is malformed.
const MAX_ACCEPTED_CLIENT_BUILD_IDS = 16

export function validClientBuildId(value: unknown): value is string {
  return typeof value === 'string' && CLIENT_BUILD_ID_PATTERN.test(value)
}

// The single compatibility rule: a client build is compatible with a server when the build is in
// the set of ids that server accepts.
export function clientBuildCompatible(clientBuildId: unknown, acceptedIds: readonly unknown[]): clientBuildId is string {
  return validClientBuildId(clientBuildId) && acceptedIds.includes(clientBuildId)
}

// Reads the accepted list a server stamped on a response. It must be a short list of valid ids and
// include the server's own build, otherwise it is ignored (null) and the stamp alone is the set.
export function acceptedClientBuildIdsFromServer(stamp: unknown, value: unknown): string[] | null {
  if (!validClientBuildId(stamp) || !Array.isArray(value)) return null
  if (value.length === 0 || value.length > MAX_ACCEPTED_CLIENT_BUILD_IDS) return null
  if (!value.every(validClientBuildId) || !value.includes(stamp)) return null
  return [...value]
}

// Client side of the rule. A server that publishes no list (daily-challenge-submit, or a
// multiplayer-room deployed before the list existed) accepts exactly its own stamp.
export function serverAcceptsThisClientBuild(serverStamp: unknown, serverAcceptedIds?: readonly string[] | null): boolean {
  if (!validClientBuildId(serverStamp)) return false
  return clientBuildCompatible(CLIENT_BUILD_ID, serverAcceptedIds ?? [serverStamp])
}

const CURRENT_BUILD_REQUIRED_ACTIONS = new Set([
  'create_room',
  'enter_daily',
  'enter_weekend',
  'enter_quick',
  'join_room',
  'start_draft',
  'draft_progress',
  'confirm_draft',
  'set_speed',
  'start_live_round',
  'mark_live_ready',
  // Changes game state like draft_progress. A stale tab can keep a live-draft seat across an OTA
  // (plan, open decision 14).
  'live_draft_act',
])

// Server side of the rule: does this server accept the build a request sent?
export function clientBuildAccepted(value: unknown): value is string {
  return clientBuildCompatible(value, ACCEPTED_CLIENT_BUILD_IDS)
}

export function actionRequiresCurrentClientBuild(action: unknown): boolean {
  return typeof action === 'string' && CURRENT_BUILD_REQUIRED_ACTIONS.has(action)
}

// Read/spectator actions, heartbeat, chat, and leave/recovery stay fail-open. They do not execute
// a build-sensitive game transition and must remain available so a stale tab can observe, retain,
// or release its seat while the user reloads.
export function clientBuildAllowsAction(action: unknown, clientBuildId: unknown): boolean {
  return !actionRequiresCurrentClientBuild(action) || clientBuildAccepted(clientBuildId)
}
