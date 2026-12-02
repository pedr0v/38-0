// What the screen does with a new custom room while `mp_room_do` is on, or while the account has a
// request on record (src/mpRoomRoute.ts, mpRoomCreateUsesRecord). Loaded only then: with the switch
// off and no mark, src/screens/Multiplayer.tsx creates on the legacy function exactly as before.
//
// Every create goes through the record (src/mpRoomCreateRequest.ts), never createMpRoom alone, and
// its answer becomes one of the outcomes below, which say what the screen may do:
//   - `legacy`: mp-api certainly holds no room of this request (the switch off with nothing on
//     record, no session, no store at all, a first `room-runtime-off`/401): the legacy create runs,
//     as before. Nothing else ever allows it: a request that may have been sent, or a record that
//     could not be read or written for sure, never ends in a legacy create;
//   - `created`: the room is on mp-api; its socket opens with the creator's ticket and the screen
//     joins it as any room (join_room through src/mpRoomTransport.ts);
//   - `refused`: a refusal to show (member-required, create-limit-active...); nothing is on record;
//   - `blocked`: nothing was sent and nothing may be created now (the record could not be read or
//     written for sure, the lock did not come, the session did not come in time, another account is
//     signed in): a clear message and "try again", which starts over;
//   - `pending`: a request on record may have a room (an answer that did not come, or one asked
//     before): the screen shows it with "try again" (the same request id and settings: the room
//     of the first try, if mp-api has it) and "give it up" (the player decides it is not wanted;
//     the next create is a new request). `error` says why the last try did not end it.
import { mpRoomCreateAllowed } from './mpRoomApi'
import {
  dropMpRoomCreate,
  loadMpRoomCreatePending,
  retryMpRoomCreate,
  startMpRoomCreate,
  type MpRoomCreatePending,
  type MpRoomCreateRequestDeps,
  type MpRoomCreateRequestResult,
  type MpRoomCreateSettings,
} from './mpRoomCreateRequest'
import { markMpRoomCreateAsked } from './mpRoomRoute'
import { mpRoomAccountSession, primeMpRoomSocket } from './mpRoomTransport'
import { isNativeApp, nativePlatform } from './native'
import { nativeBinaryVersion } from './nativeBinary'

// Why nothing was sent (see `blocked`).
export const MP_ROOM_CREATE_BLOCKS = ['storage-failed', 'storage-lock-failed', 'session-timeout', 'account-changed'] as const
export type MpRoomCreateBlock = (typeof MP_ROOM_CREATE_BLOCKS)[number]

export type MpRoomCreateOutcome =
  | { kind: 'legacy' }
  | { kind: 'created'; code: string }
  | { kind: 'refused'; error: string }
  | { kind: 'blocked'; error: MpRoomCreateBlock }
  | { kind: 'pending'; pending: MpRoomCreatePending; error: string | null }

function isBlock(error: string): error is MpRoomCreateBlock {
  return (MP_ROOM_CREATE_BLOCKS as readonly string[]).includes(error)
}

// The outcome of an answer of the record (pure: the screen's rules in one place).
export function mpRoomCreateOutcome(result: MpRoomCreateRequestResult): MpRoomCreateOutcome {
  switch (result.kind) {
    case 'created':
      return { kind: 'created', code: result.code }
    case 'legacy':
      // A legacy answer whose request is still on record is no proof (mpRoomCreateRequest gives it
      // as `uncertain`); kept here too, so no reading of a result can create beside a record.
      return result.pending ? { kind: 'pending', pending: result.pending, error: result.reason } : { kind: 'legacy' }
    case 'pending':
      return { kind: 'pending', pending: result.pending, error: null }
    case 'account-changed':
      return result.pending ? { kind: 'pending', pending: result.pending, error: 'account-changed' } : { kind: 'blocked', error: 'account-changed' }
    case 'refused':
    case 'uncertain':
      if (result.pending) return { kind: 'pending', pending: result.pending, error: result.error }
      if (isBlock(result.error)) return { kind: 'blocked', error: result.error }
      // An uncertain answer always keeps its request; without one nothing was read (blocked above).
      return result.kind === 'refused' ? { kind: 'refused', error: result.error } : { kind: 'blocked', error: 'storage-failed' }
  }
}

function requestDeps(overrides: Partial<MpRoomCreateRequestDeps>): MpRoomCreateRequestDeps {
  return { session: mpRoomAccountSession, ...overrides }
}

async function settle(result: MpRoomCreateRequestResult, formationId: string | undefined): Promise<MpRoomCreateOutcome> {
  const outcome = mpRoomCreateOutcome(result)
  // The create route answered the creator's ticket: the room's socket opens with it.
  if (result.kind === 'created') await primeMpRoomSocket(result.code, result.ticket, formationId)
  return outcome
}

// A new room of this account (the screen calls it only when mpRoomCreateUsesRecord says so).
export async function startRoomCreate(
  userId: string,
  settings: MpRoomCreateSettings,
  overrides: Partial<MpRoomCreateRequestDeps> = {},
): Promise<MpRoomCreateOutcome> {
  const deps = requestDeps(overrides)
  // The mark comes before anything can be written to the record (src/mpRoomRoute.ts).
  if ((deps.allowed ?? mpRoomCreateAllowed)()) markMpRoomCreateAsked(userId)
  // mp-api reads the platform and the store binary as the legacy create_room does.
  const platform = nativePlatform()
  const storeVersion = isNativeApp() ? nativeBinaryVersion() : null
  const sent: MpRoomCreateSettings = { ...settings, clientPlatform: platform, ...(storeVersion ? { clientStoreVersion: storeVersion } : {}) }
  return settle(await startMpRoomCreate(userId, sent, deps), settings.formationId)
}

// "Try again" on a request on record: its own id and settings. null: nothing on record any more.
export async function retryRoomCreate(
  userId: string,
  clientRequestId: string,
  overrides: Partial<MpRoomCreateRequestDeps> = {},
): Promise<MpRoomCreateOutcome | null> {
  const result = await retryMpRoomCreate(userId, requestDeps(overrides), clientRequestId)
  if (!result) return null
  const formationId = result.pending?.settings.formationId
  return settle(result, formationId)
}

// "Give it up": whether the request is off the record (false: it stays, the player tries again).
export function giveUpRoomCreate(userId: string, clientRequestId: string, overrides: Partial<MpRoomCreateRequestDeps> = {}): Promise<boolean> {
  return dropMpRoomCreate(userId, clientRequestId, overrides)
}

// The request on record of this account, if any (the screen shows it after a reload).
export function pendingRoomCreate(userId: string, overrides: Partial<MpRoomCreateRequestDeps> = {}): Promise<MpRoomCreatePending | null> {
  return loadMpRoomCreatePending(userId, overrides)
}
