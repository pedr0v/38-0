// The deletion queue of the Durable Object rooms (Phase 3, 5/7; migration 0255): what mp-api's
// cron does with it. When an account is deleted, Postgres queues (room, account) for every
// directory room the account has a member row in, hosts or subscribes to (trigger on auth.users, before
// cascade), and the effect sink queues the pair a room's late seat effect finds gone
// (roomEffects.ts, `account-gone`). Each minute the cron (index.ts, `scheduled`) claims the due
// rows and tells each room through the ROOMS binding (RoomDO.accountDeleted, by the room's code,
// as the room routes reach it): the room forgets the account and keeps it out
// (mpCore/room.ts deleteAccount, mp-rooms roomRuntime.ts accountDeleted).
//
//   - `true`: the room took it (or the object never held a room): the row is done and goes.
//   - anything else (`false`: the room could not commit it; a throw; no answer in
//     ROOM_DELETION_CALL_MS; an answer that is not a boolean): the row stays, and the claim already
//     moved its next attempt back (1 min, doubling, at most 1 h). A row is never dropped for its
//     attempts: past ROOM_DELETION_STUCK_ATTEMPTS each failure is an error line.
// A room told twice finds nothing left to change (deleteAccount, `repeat`), so a lost `done`, an
// overlapping cron or a second queue row of one pair only costs a call.
//
// No flag is read: a room created under MP_ROOM_RUNTIME must still forget a deleted account after
// the flag goes back to `edge`. Without the writer binding (HYPERDRIVE_WRITER) or the ROOMS binding
// nothing is claimed, and the line says which.
//
// Logs: one JSON line per run with counts, and error classes only. Never an account id, a room id,
// a code or a database message.
//
// Deno-clean (tests/deno/mpRoomAccountDeletionDb.ts runs it against the db:verify database):
// relative imports only, no Worker, Node or npm import.
import type { EffectDb } from './roomEffects.ts'
import { ROOM_CODE, UUID, errorClass, sqlState } from './effectValues.ts'
import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'

/** Rows one run claims (the function takes at most 100). */
export const ROOM_DELETION_BATCH = 50
/** Concurrent room waits; leave headroom for the writer connection. */
export const ROOM_DELETION_PARALLEL = 4
/** How long one room has to answer. */
export const ROOM_DELETION_CALL_MS = 5_000
/** From this many attempts on, a failed delivery is an error line, not a warning. */
export const ROOM_DELETION_STUCK_ATTEMPTS = 10

export const ROOM_DELETION_CLAIM_SQL = `
  select claimed.room_id::text as room_id, claimed.code, claimed.user_id::text as user_id, claimed.attempts
  from public.mp_room_account_deletion_claim($1::text::integer) claimed`

export const ROOM_DELETION_DONE_SQL = `select public.mp_room_account_deletion_done($1::text::uuid, $2::text::uuid) as done`

export type RoomSubscription = 'subscribed' | 'account-deleted' | 'room-not-in-directory'

const SUBSCRIBE_ROOM = 'select public.mp_room_account_subscribe($1::text::uuid, $2::text::uuid) as outcome'

// A writer, not a cached auth read: this linearizes admission of new reports with account deletion.
export async function subscribeRoomAccount(sql: Pick<EffectDb['sql'], 'unsafe'>, roomId: string, userId: string): Promise<RoomSubscription> {
  if (!UUID.test(userId) || !UUID.test(roomId)) throw new Error('room-subscribe: invalid input')
  const rows = await sql.unsafe(SUBSCRIBE_ROOM, [roomId, userId])
  const outcome = rows[0]?.outcome
  if (rows.length !== 1 || (outcome !== 'subscribed' && outcome !== 'account-deleted' && outcome !== 'room-not-in-directory')) {
    throw new Error('room-subscribe: invalid answer')
  }
  return outcome
}

/** The part of RoomDO the cron calls (workers/mp-rooms/src/index.ts). */
export interface RoomDeletionStub {
  accountDeleted(userId: string): Promise<unknown>
}

export interface RoomDeletionDeps {
  /** A writer client for this run, or null when the deploy has no writer binding. */
  openDb: () => EffectDb | null
  /** The room of a code; null when the deploy has no ROOMS binding. */
  room: ((code: string) => RoomDeletionStub) | null
  log: (line: Record<string, unknown>) => void
  waitUntil?: (promise: Promise<unknown>) => void
  callMs?: number
}

export type RoomDeletionRun = {
  outcome: 'delivered' | 'idle' | 'db-unavailable' | 'rooms-unavailable' | 'queue-missing' | 'db-error'
  claimed: number
  delivered: number
  failed: number
}

type Claimed = { roomId: string; code: string; userId: string; attempts: number }

function claimedOf(row: Record<string, unknown>): Claimed | null {
  const roomId = typeof row.room_id === 'string' ? row.room_id.toLowerCase() : ''
  const userId = typeof row.user_id === 'string' ? row.user_id.toLowerCase() : ''
  const code = typeof row.code === 'string' ? row.code : ''
  const attempts = Number(row.attempts)
  if (!UUID.test(roomId) || !UUID.test(userId) || !ROOM_CODE.test(code) || !Number.isSafeInteger(attempts)) return null
  return { roomId, code, userId, attempts }
}

type CallResult = 'taken' | 'refused' | 'timeout' | 'bad-answer' | string

async function tellRoom(stub: RoomDeletionStub, userId: string, callMs: number): Promise<CallResult> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<'timeout'>((done) => {
    timer = setTimeout(() => done('timeout'), callMs)
  })
  try {
    const answer = await Promise.race([stub.accountDeleted(userId), timeout])
    if (answer === 'timeout') return 'timeout'
    if (answer === true) return 'taken'
    return answer === false ? 'refused' : 'bad-answer'
  } catch (error) {
    return `throw:${errorClass(error)}`
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/** One run of the cron: claim, tell the rooms, mark done. Never throws. */
export async function deliverAccountDeletions(deps: RoomDeletionDeps): Promise<RoomDeletionRun> {
  const base = { evt: 'mp-room-account-deletions' }
  const finish = (run: RoomDeletionRun, level: 'info' | 'warn' | 'error', extra: Record<string, unknown> = {}): RoomDeletionRun => {
    // An empty run says nothing: the cron runs every minute.
    if (run.outcome !== 'idle') deps.log({ ...base, level, ...run, ...extra })
    return run
  }
  const none = { claimed: 0, delivered: 0, failed: 0 }
  let db: EffectDb | null
  try {
    db = deps.openDb()
  } catch (error) {
    return finish({ outcome: 'db-error', ...none }, 'error', { errorClass: errorClass(error) })
  }
  if (!db) return finish({ outcome: 'db-unavailable', ...none }, 'warn')
  try {
    // The rooms are checked before the claim: a claim pushes the rows' next attempt back.
    const room = deps.room
    if (!room) return finish({ outcome: 'rooms-unavailable', ...none }, 'warn')
    let rows: Record<string, unknown>[]
    try {
      rows = await db.sql.unsafe(ROOM_DELETION_CLAIM_SQL, [String(ROOM_DELETION_BATCH)])
    } catch (error) {
      // 42883: the function is not there (0255 not applied yet).
      if (sqlState(error) === '42883') return finish({ outcome: 'queue-missing', ...none }, 'warn')
      return finish({ outcome: 'db-error', ...none }, 'error', { errorClass: errorClass(error) })
    }
    const claimed: Claimed[] = []
    let unreadable = 0
    for (const row of rows) {
      const entry = claimedOf(row)
      if (entry) claimed.push(entry)
      else unreadable += 1
    }
    if (rows.length === 0) return finish({ outcome: 'idle', ...none }, 'info')

    const client = db
    const errors: Record<string, number> = {}
    let delivered = 0
    let stuck = 0
    let next = 0
    const callMs = deps.callMs ?? ROOM_DELETION_CALL_MS
    const worker = async () => {
      while (next < claimed.length) {
        const entry = claimed[next]
        next += 1
        let result: CallResult
        try {
          result = await tellRoom(room(entry.code), entry.userId, callMs)
        } catch (error) {
          result = `throw:${errorClass(error)}`
        }
        if (result === 'taken') {
          try {
            await client.sql.unsafe(ROOM_DELETION_DONE_SQL, [entry.roomId, entry.userId])
            delivered += 1
            continue
          } catch (error) {
            // The room took it; the row comes back at its next attempt and the room finds nothing left.
            const key = `done:${errorClass(error)}`
            errors[key] = (errors[key] ?? 0) + 1
            continue
          }
        }
        errors[result] = (errors[result] ?? 0) + 1
        if (entry.attempts >= ROOM_DELETION_STUCK_ATTEMPTS) stuck += 1
      }
    }
    await Promise.all(Array.from({ length: Math.min(ROOM_DELETION_PARALLEL, claimed.length) }, worker))
    const failed = claimed.length - delivered + unreadable
    const level = stuck > 0 || unreadable > 0 ? 'error' : failed > 0 ? 'warn' : 'info'
    return finish({ outcome: 'delivered', claimed: rows.length, delivered, failed }, level, {
      ...(failed > 0 ? { errors } : {}),
      ...(stuck > 0 ? { stuck } : {}),
      ...(unreadable > 0 ? { unreadable } : {}),
    })
  } finally {
    const closing = db.close().catch((error: unknown) => {
      console.warn(JSON.stringify({ evt: 'mp-api-db-close-error', error: errorName(error) }))
    })
    if (deps.waitUntil) deps.waitUntil(closing)
    else await closing
  }
}
