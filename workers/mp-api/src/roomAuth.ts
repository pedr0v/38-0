// What a room asks mp-api about the accounts of its ticket sockets (RoomAuth, index.ts): their
// authorization version, roles and chat ban, from public.mp_room_auth_state (migration 0245)
// through roomTicketClaims.ts. RoomDO asks every 30 s while it has ticket sockets, and before it
// admits a ticket that waited (workers/mp-rooms/src/roomSockets.ts).
//
// It throws when it cannot answer (no database, a database error, a malformed list): the room
// logs the failure, keeps the game going and lets the elevated roles of its sockets lapse after
// ROOM_AUTH_VALID_MS without an answer. It never answers a guess. Logs carry the error class and
// the count of accounts, never an account id.
import { openReadDb } from './db.ts'
import type { ReadDb } from './db.ts'
import type { Env } from './env.ts'
import { readRoomAuthStates, ROOM_AUTH_STATE_MAX } from './roomTicketClaims.ts'
import type { RoomAccountAuth } from '../../../supabase/functions/_shared/mpCore/roomTicket.ts'
import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'

export type RoomAuthDeps = {
  openDb?: (env: Env) => ReadDb | null
  waitUntil?: (promise: Promise<unknown>) => void
}

// A room asks about the accounts of its ticket sockets: at most 512 sockets, so far fewer
// accounts than the function's own cap.
export const ROOM_AUTH_ACCOUNTS_MAX = 512

export async function roomAccountAuth(env: Env, userIds: unknown, deps: RoomAuthDeps = {}): Promise<RoomAccountAuth[]> {
  if (!Array.isArray(userIds) || userIds.length > Math.min(ROOM_AUTH_ACCOUNTS_MAX, ROOM_AUTH_STATE_MAX)) {
    console.error(JSON.stringify({ evt: 'mp-api-room-auth-error', error: 'bad-request' }))
    throw new Error('room-auth: bad request')
  }
  if (userIds.length === 0) return []
  const db = (deps.openDb ?? openReadDb)(env)
  if (!db) {
    console.error(JSON.stringify({ evt: 'mp-api-room-auth-error', error: 'db-unavailable', accounts: userIds.length }))
    throw new Error('room-auth: db unavailable')
  }
  try {
    return await readRoomAuthStates(db.sql, userIds as string[])
  } catch (error) {
    // The error class only: a database message may quote an account id.
    console.error(JSON.stringify({ evt: 'mp-api-room-auth-error', error: errorName(error), accounts: userIds.length }))
    throw new Error('room-auth: failed', { cause: error })
  } finally {
    const closing = db.close()
    if (deps.waitUntil) deps.waitUntil(closing)
    else await closing
  }
}
