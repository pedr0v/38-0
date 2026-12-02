// The deletion queue of the Durable Object rooms, mp-api's side (workers/mp-api/src/roomDeletions.ts;
// Phase 3, 5/7; migration 0255): what one run of the cron does with each answer of a room. The SQL
// runs against Postgres in tests/deno/mpRoomAccountDeletionDb.ts (db:verify); here the database and
// the rooms are fakes that record what they were asked.
import { describe, expect, it } from 'vitest'
import {
  ROOM_DELETION_BATCH,
  ROOM_DELETION_CLAIM_SQL,
  ROOM_DELETION_DONE_SQL,
  ROOM_DELETION_PARALLEL,
  ROOM_DELETION_STUCK_ATTEMPTS,
  deliverAccountDeletions,
  type RoomDeletionDeps,
  type RoomDeletionStub,
} from '../workers/mp-api/src/roomDeletions'
import type { EffectDb } from '../workers/mp-api/src/roomEffects'

type Query = { text: string; params: unknown[] }

const ids = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-${String(n).padStart(12, '0')}`
const ROOM = (n: number) => ids(100 + n)
const USER = (n: number) => ids(900 + n)
const CODE = (n: number) => `R${String(n).padStart(6, '0')}`

function claimRow(n: number, attempts = 1): Record<string, unknown> {
  return { room_id: ROOM(n), code: CODE(n), user_id: USER(n), attempts }
}

function fakeDb(claim: () => Record<string, unknown>[] | Error, done: (params: unknown[]) => Record<string, unknown>[] | Error = () => [{ done: true }]) {
  const queries: Query[] = []
  let opened = 0
  let closed = 0
  const openDb = (): EffectDb => {
    opened += 1
    return {
      sql: {
        unsafe: async (text: string, params: unknown[] = []) => {
          queries.push({ text, params })
          const out = text === ROOM_DELETION_CLAIM_SQL ? claim() : done(params)
          if (out instanceof Error) throw out
          return out
        },
        begin: async () => { throw new Error('the cron opened a transaction') },
      },
      close: async () => {
        closed += 1
      },
    }
  }
  return { openDb, queries, counts: () => ({ opened, closed }) }
}

function pgError(code: string): Error {
  return Object.assign(new Error(`detail naming ${USER(1)}`), { name: 'PostgresError', code })
}

type Answer = (userId: string) => Promise<unknown>

function fakeRooms(answer: (code: string) => Answer) {
  const asked: Array<{ code: string; userId: string }> = []
  let live = 0
  let peak = 0
  const room = (code: string): RoomDeletionStub => ({
    accountDeleted: async (userId: string) => {
      asked.push({ code, userId })
      live += 1
      peak = Math.max(peak, live)
      try {
        return await answer(code)(userId)
      } finally {
        live -= 1
      }
    },
  })
  return { room, asked, peak: () => peak }
}

async function run(db: ReturnType<typeof fakeDb> | null, rooms: ReturnType<typeof fakeRooms> | null, extra: Partial<RoomDeletionDeps> = {}) {
  const logs: Record<string, unknown>[] = []
  const result = await deliverAccountDeletions({
    openDb: db ? db.openDb : () => null,
    room: rooms ? rooms.room : null,
    log: (line) => logs.push(line),
    ...extra,
  })
  return { result, logs }
}

const taken: Answer = async () => true

describe('mp-api deletion queue (roomDeletions.ts)', () => {
  it('tells each claimed room the deleted account by its code, and marks every room that took it done', async () => {
    const db = fakeDb(() => [claimRow(1), claimRow(2)])
    const rooms = fakeRooms(() => taken)
    const { result, logs } = await run(db, rooms)
    expect(result).toEqual({ outcome: 'delivered', claimed: 2, delivered: 2, failed: 0 })
    expect(rooms.asked).toEqual([{ code: CODE(1), userId: USER(1) }, { code: CODE(2), userId: USER(2) }])
    expect(db.queries[0]).toEqual({ text: ROOM_DELETION_CLAIM_SQL, params: [String(ROOM_DELETION_BATCH)] })
    expect(db.queries.slice(1).sort((a, b) => String(a.params[0]).localeCompare(String(b.params[0])))).toEqual([
      { text: ROOM_DELETION_DONE_SQL, params: [ROOM(1), USER(1)] },
      { text: ROOM_DELETION_DONE_SQL, params: [ROOM(2), USER(2)] },
    ])
    expect(db.counts()).toEqual({ opened: 1, closed: 1 })
    expect(logs).toEqual([{ evt: 'mp-room-account-deletions', level: 'info', outcome: 'delivered', claimed: 2, delivered: 2, failed: 0 }])
  })

  it('keeps every row a room did not take: refused, thrown, too slow, or an answer that is not true', async () => {
    const answers: Record<string, Answer> = {
      [CODE(1)]: async () => false,
      [CODE(2)]: async () => { throw new TypeError('rpc broke') },
      [CODE(3)]: () => new Promise(() => {}),
      [CODE(4)]: async () => 'true',
      [CODE(5)]: async () => undefined,
      [CODE(6)]: taken,
    }
    const db = fakeDb(() => [1, 2, 3, 4, 5, 6].map((n) => claimRow(n)))
    const rooms = fakeRooms((code) => answers[code])
    const { result, logs } = await run(db, rooms, { callMs: 20 })
    expect(result).toEqual({ outcome: 'delivered', claimed: 6, delivered: 1, failed: 5 })
    // Done only for the room that took it.
    expect(db.queries.filter((query) => query.text === ROOM_DELETION_DONE_SQL)).toEqual([{ text: ROOM_DELETION_DONE_SQL, params: [ROOM(6), USER(6)] }])
    expect(logs).toEqual([{
      evt: 'mp-room-account-deletions', level: 'warn', outcome: 'delivered', claimed: 6, delivered: 1, failed: 5,
      errors: { refused: 1, 'throw:TypeError': 1, timeout: 1, 'bad-answer': 2 },
    }])
  })

  it('a room that took it but whose done failed counts as failed: its row comes back, the room finds nothing left', async () => {
    const db = fakeDb(() => [claimRow(1)], () => pgError('57014'))
    const { result, logs } = await run(db, fakeRooms(() => taken))
    expect(result).toEqual({ outcome: 'delivered', claimed: 1, delivered: 0, failed: 1 })
    expect(logs[0]).toMatchObject({ level: 'warn', errors: { 'done:PostgresError:57014': 1 } })
  })

  it('a row past ROOM_DELETION_STUCK_ATTEMPTS that fails again is an error line, and is never dropped', async () => {
    const db = fakeDb(() => [claimRow(1, ROOM_DELETION_STUCK_ATTEMPTS), claimRow(2, ROOM_DELETION_STUCK_ATTEMPTS - 1)])
    const { result, logs } = await run(db, fakeRooms(() => async () => false))
    expect(result).toEqual({ outcome: 'delivered', claimed: 2, delivered: 0, failed: 2 })
    expect(logs[0]).toMatchObject({ level: 'error', stuck: 1, errors: { refused: 2 } })
    expect(db.queries.some((query) => query.text === ROOM_DELETION_DONE_SQL)).toBe(false)
  })

  it('a claimed row it cannot read is not sent and is an error line', async () => {
    const bad = [
      { ...claimRow(1), user_id: 'not-a-uuid' },
      { ...claimRow(2), code: 'lower1x' },
      { ...claimRow(3), room_id: null },
      { ...claimRow(4), attempts: 'x' },
    ]
    const db = fakeDb(() => [...bad, claimRow(5)])
    const rooms = fakeRooms(() => taken)
    const { result, logs } = await run(db, rooms)
    expect(rooms.asked).toEqual([{ code: CODE(5), userId: USER(5) }])
    expect(result).toEqual({ outcome: 'delivered', claimed: 5, delivered: 1, failed: 4 })
    expect(logs[0]).toMatchObject({ level: 'error', unreadable: 4 })
  })

  it('reads upper-case ids from the database as the rooms keep them, lower case', async () => {
    const db = fakeDb(() => [{ ...claimRow(1), room_id: ROOM(1).toUpperCase(), user_id: 'ABCDEF01-1111-4111-8111-000000000901' }])
    const rooms = fakeRooms(() => taken)
    await run(db, rooms)
    expect(rooms.asked).toEqual([{ code: CODE(1), userId: 'abcdef01-1111-4111-8111-000000000901' }])
    expect(db.queries[1].params).toEqual([ROOM(1), 'abcdef01-1111-4111-8111-000000000901'])
  })

  it(`calls at most ${ROOM_DELETION_PARALLEL} rooms at once and gets through the whole batch`, async () => {
    const db = fakeDb(() => Array.from({ length: ROOM_DELETION_BATCH }, (_, n) => claimRow(n + 1)))
    const rooms = fakeRooms(() => async () => {
      await new Promise((done) => setTimeout(done, 2))
      return true
    })
    const { result } = await run(db, rooms)
    expect(result).toEqual({ outcome: 'delivered', claimed: ROOM_DELETION_BATCH, delivered: ROOM_DELETION_BATCH, failed: 0 })
    expect(rooms.peak()).toBe(ROOM_DELETION_PARALLEL)
    expect(new Set(rooms.asked.map((entry) => entry.userId)).size).toBe(ROOM_DELETION_BATCH)
  })

  it('an empty queue logs nothing: the cron runs every minute', async () => {
    const db = fakeDb(() => [])
    const { result, logs } = await run(db, fakeRooms(() => taken))
    expect(result).toEqual({ outcome: 'idle', claimed: 0, delivered: 0, failed: 0 })
    expect(logs).toEqual([])
    expect(db.counts()).toEqual({ opened: 1, closed: 1 })
  })

  it('claims nothing without the writer binding or the rooms, and says which', async () => {
    const noDb = await run(null, fakeRooms(() => taken))
    expect(noDb.result.outcome).toBe('db-unavailable')
    expect(noDb.logs).toEqual([{ evt: 'mp-room-account-deletions', level: 'warn', outcome: 'db-unavailable', claimed: 0, delivered: 0, failed: 0 }])
    // No ROOMS binding: nothing is claimed, so no row's next attempt moves.
    const db = fakeDb(() => [claimRow(1)])
    const noRooms = await run(db, null)
    expect(noRooms.result.outcome).toBe('rooms-unavailable')
    expect(db.queries).toEqual([])
    expect(db.counts()).toEqual({ opened: 1, closed: 1 })
    const throwing = await run(null, null, { openDb: () => { throw new RangeError('bad connection string') } })
    expect(throwing.logs).toEqual([{ evt: 'mp-room-account-deletions', level: 'error', outcome: 'db-error', claimed: 0, delivered: 0, failed: 0, errorClass: 'RangeError' }])
  })

  it('before 0255 is applied the claim is missing: a warning, nothing sent; another database error is an error line', async () => {
    const missing = fakeDb(() => pgError('42883'))
    const rooms = fakeRooms(() => taken)
    expect((await run(missing, rooms)).logs).toEqual([{ evt: 'mp-room-account-deletions', level: 'warn', outcome: 'queue-missing', claimed: 0, delivered: 0, failed: 0 }])
    const broken = fakeDb(() => pgError('57014'))
    expect((await run(broken, rooms)).logs).toEqual([{ evt: 'mp-room-account-deletions', level: 'error', outcome: 'db-error', claimed: 0, delivered: 0, failed: 0, errorClass: 'PostgresError:57014' }])
    expect(rooms.asked).toEqual([])
    expect(broken.counts()).toEqual({ opened: 1, closed: 1 })
  })

  it('keeps the close of the client alive through waitUntil when it has one', async () => {
    const db = fakeDb(() => [claimRow(1)])
    const kept: Promise<unknown>[] = []
    await run(db, fakeRooms(() => taken), { waitUntil: (promise) => kept.push(promise) })
    expect(kept).toHaveLength(1)
    await Promise.all(kept)
    expect(db.counts()).toEqual({ opened: 1, closed: 1 })
  })

  it('never logs an account, a room id, a code or a database message', async () => {
    const db = fakeDb(() => [claimRow(1), claimRow(2), { ...claimRow(3), user_id: 'bad' }], () => pgError('57014'))
    const rooms = fakeRooms((code) => (code === CODE(1) ? taken : async () => { throw new Error(`room ${CODE(2)} of ${USER(2)}`) }))
    const { logs } = await run(db, rooms, { callMs: 20 })
    const text = JSON.stringify(logs)
    for (const secret of [USER(1), USER(2), ROOM(1), ROOM(2), CODE(1), CODE(2), CODE(3), 'detail naming', 'room R']) expect(text).not.toContain(secret)
  })
})
