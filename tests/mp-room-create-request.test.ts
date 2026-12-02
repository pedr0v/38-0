// @vitest-environment jsdom
// The record of a room asked from mp-api that may exist (src/mpRoomCreateRequest.ts): committed per
// account before the first send, read back after a reload as a recovery (no legacy create while
// the room may exist), never sent with another account's token, gone only on a proof, guarded
// across tabs by the account's Web Lock, and every wait inside the lock has its deadline.
// The IndexedDB store itself: tests/mp-room-create-store.test.ts.
import './dom-setup'
import { IDBFactory, forceCloseDatabase } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MP_API_REQUEST_TIMEOUT_MS, MP_API_RETRY_DELAYS_MS, resetMpRoomCreatesForTests } from '../src/mpRoomApi'
import {
  MP_ROOM_CREATE_HOLD_MAX_MS,
  MP_ROOM_CREATE_LOCK_WAIT_MS,
  MP_ROOM_CREATE_PENDING_KEY,
  MP_ROOM_CREATE_PENDING_MAX_AGE_MS,
  MP_ROOM_CREATE_SESSION_TIMEOUT_MS,
  MP_ROOM_CREATE_STORE_TIMEOUT_MS,
  MpRoomCreateStoreError,
  dropMpRoomCreate,
  indexedDbMpRoomCreateStore,
  loadMpRoomCreatePending,
  mpRoomCreateLockName,
  resetMpRoomCreateStoreForTests,
  retryMpRoomCreate,
  startMpRoomCreate,
  type MpRoomCreateLocks,
  type MpRoomCreatePending,
  type MpRoomCreateRequestDeps,
  type MpRoomCreateRequestResult,
  type MpRoomCreateSession,
  type MpRoomCreateSettings,
  type MpRoomCreateStore,
  type MpRoomCreateStoreFailure,
} from '../src/mpRoomCreateRequest'

const ANA = '11111111-1111-4111-8111-111111111111'
const BIA = '22222222-2222-4222-8222-222222222222'
const TOKEN_ANA = 'test-access-token_ana'
const TOKEN_BIA = 'test-access-token_bia'
const TICKET = { ticket: 'test-ticket_0123.sig-ABC_xyz', expiresAt: '2026-11-28T12:00:00.000Z' }
const SETTINGS: MpRoomCreateSettings = { competition: 'brasileirao', visibility: 'public', capacity: 20, formationId: '4-3-3', speed: 'fast', stars: true }
const NOW = Date.parse('2026-11-27T21:00:00.000Z')
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const created = (code = 'XYZ2345', first = true) => json(200, { ok: true, code, created: first, ...TICKET })
const lostCall = () => Array.from({ length: MP_API_RETRY_DELAYS_MS.length + 1 }, () => new Error('offline'))
const request = (id: string, over: Partial<MpRoomCreatePending> = {}): MpRoomCreatePending => ({ userId: ANA, clientRequestId: id, settings: SETTINGS, startedAt: NOW, ...over })
// One step of a store call that answers just before this module's deadline over it.
const STORE_DEADLINE_MS = MP_ROOM_CREATE_STORE_TIMEOUT_MS + 250

// Web Locks as the browser grants them: one holder per name at a time, in the order asked, across
// every tab that shares the object; a waiter whose signal aborts leaves the queue.
class FakeLocks implements MpRoomCreateLocks {
  readonly names: string[] = []
  // Requests from this one on are refused (a browser that fails the lock).
  failFrom = Number.POSITIVE_INFINITY
  inside = 0
  maxInside = 0
  #tails = new Map<string, Promise<void>>()
  request<T>(name: string, options: { mode: 'exclusive'; signal: AbortSignal }, callback: () => Promise<T>): Promise<T> {
    this.names.push(name)
    if (this.names.length > this.failFrom) return Promise.reject(new DOMException('lock refused', 'InvalidStateError'))
    const before = this.#tails.get(name) ?? Promise.resolve()
    let release!: () => void
    const mine = new Promise<void>((resolve) => { release = resolve })
    this.#tails.set(name, before.then(() => mine))
    return new Promise<T>((resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'))
        release()
      })
      void before.then(async () => {
        if (options.signal.aborted) return
        this.inside += 1
        this.maxInside = Math.max(this.maxInside, this.inside)
        try {
          resolve(await callback())
        } catch (error) {
          reject(error)
        } finally {
          this.inside -= 1
          release()
        }
      })
    })
  }
}

type Op = 'list' | 'put' | 'remove'
// What a store call does: answer, fail with a failure, or 'park' (no answer until `land()`, as a
// store that hangs; landing applies the call then, as a transaction that commits late).
type Behaviour = 'ok' | MpRoomCreateStoreFailure | 'park'

// The record as a store with committed rows: a call that resolves has changed the rows.
class MemoryStore implements MpRoomCreateStore {
  readonly rows = new Map<string, unknown>()
  readonly log: { op: Op; inside: number }[] = []
  readonly parked: { op: Op; land: () => void }[] = []
  behaviour: Partial<Record<Op, Behaviour>> = {}
  readonly locks: FakeLocks | null
  constructor(locks: FakeLocks | null = null) {
    this.locks = locks
  }
  static key(userId: string, clientRequestId: string): string {
    return `${userId}|${clientRequestId}`
  }
  ids(userId = ANA): string[] {
    return [...this.rows.values()]
      .filter((row) => (row as MpRoomCreatePending).userId === userId)
      .map((row) => (row as MpRoomCreatePending).clientRequestId)
  }
  set(row: Record<string, unknown>): void {
    this.rows.set(MemoryStore.key(String(row.userId), String(row.clientRequestId)), JSON.parse(JSON.stringify(row)))
  }
  #call<T>(op: Op, apply: () => T): Promise<T> {
    this.log.push({ op, inside: this.locks?.inside ?? -1 })
    const behaviour = this.behaviour[op] ?? 'ok'
    if (behaviour === 'park') {
      return new Promise<T>((resolve) => this.parked.push({ op, land: () => resolve(apply()) }))
    }
    if (behaviour !== 'ok') return Promise.reject(new MpRoomCreateStoreError(behaviour))
    return Promise.resolve(apply())
  }
  list(userId: string): Promise<unknown[]> {
    return this.#call('list', () => [...this.rows.values()].filter((row) => (row as { userId?: unknown }).userId === userId).map((row) => JSON.parse(JSON.stringify(row)) as unknown))
  }
  put(pending: MpRoomCreatePending): Promise<void> {
    return this.#call('put', () => { this.set({ ...pending }) })
  }
  remove(userId: string, clientRequestId: string): Promise<void> {
    return this.#call('remove', () => { this.rows.delete(MemoryStore.key(userId, clientRequestId)) })
  }
}

interface Call {
  body: Record<string, unknown>
  authorization: string
  // The account's committed rows at the moment the request left, and the holders of the lock.
  stored: string[]
  inside: number
}

function world(options: { session?: MpRoomCreateSession | null; allowed?: boolean } = {}) {
  const locks = new FakeLocks()
  const store = new MemoryStore(locks)
  const calls: Call[] = []
  const queue: (Response | Error | 'hang')[] = []
  let session: MpRoomCreateSession | null = options.session === undefined ? { userId: ANA, accessToken: TOKEN_ANA } : options.session
  let allowed = options.allowed ?? true
  let now = NOW
  let ids = 0
  let duringSend: (() => void) | null = null
  const slept: number[] = []
  const deps: MpRoomCreateRequestDeps = {
    session: async () => session,
    allowed: () => allowed,
    origin: 'https://mp-staging.38zero.com.br',
    sleep: async (ms) => { slept.push(ms) },
    store,
    locks,
    now: () => now,
    newRequestId: () => `room:req${String(++ids).padStart(5, '0')}`,
    fetch: vi.fn<typeof fetch>(async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      calls.push({ body: JSON.parse(String(init?.body)) as Record<string, unknown>, authorization: headers.authorization, stored: store.ids(ANA), inside: locks.inside })
      duringSend?.()
      duringSend = null
      const next = queue.shift() ?? new Error('no answer')
      if (next === 'hang') {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
      }
      if (next instanceof Error) throw next
      return next
    }),
  }
  return {
    store,
    locks,
    calls,
    deps,
    slept,
    answer: (...list: (Response | Error | 'hang')[]) => { queue.push(...list) },
    signIn: (next: MpRoomCreateSession | null) => { session = next },
    switchTo: (value: boolean) => { allowed = value },
    advance: (ms: number) => { now += ms },
    // A reload: the memory of the page goes, the store stays.
    reload: () => resetMpRoomCreatesForTests(),
    // Something another tab does while the next request is on the wire.
    whileSending: (action: () => void) => { duringSend = action },
    writes: () => store.log.filter((entry) => entry.op !== 'list').length,
  }
}

// A promise that the test settles by hand (a session that hangs, then answers late).
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('the record of a DO room create (src/mpRoomCreateRequest.ts)', () => {
  beforeEach(() => {
    resetMpRoomCreatesForTests()
    resetMpRoomCreateStoreForTests()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('commits the request in the account\'s record BEFORE the first send, with the settings, and drops it when mp-api answers the room', async () => {
    const w = world()
    w.answer(created())
    const result = await startMpRoomCreate(ANA, SETTINGS, w.deps)
    expect(result).toEqual({ kind: 'created', code: 'XYZ2345', created: true, ticket: TICKET, pending: null })
    expect(w.calls).toHaveLength(1)
    expect(w.calls[0].body).toEqual({ ...SETTINGS, clientRequestId: 'room:req00001' })
    expect(w.calls[0].authorization).toBe(`Bearer ${TOKEN_ANA}`)
    expect(w.calls[0].stored).toEqual(['room:req00001'])
    expect(w.store.log.map((entry) => entry.op)).toEqual(['list', 'put', 'remove'])
    expect(w.store.ids()).toEqual([])
    // No wait of any kind before the first read: the only sleeps are mp-api's retry delays.
    expect(w.slept).toEqual([])
  })

  it('sends and records nothing with the switch off, without a session, or with another account signed in', async () => {
    const off = world({ allowed: false })
    expect(await startMpRoomCreate(ANA, SETTINGS, off.deps)).toEqual({ kind: 'legacy', reason: 'flag-off', pending: null })
    const none = world({ session: null })
    expect(await startMpRoomCreate(ANA, SETTINGS, none.deps)).toEqual({ kind: 'legacy', reason: 'no-session', pending: null })
    const other = world({ session: { userId: BIA, accessToken: TOKEN_BIA } })
    expect(await startMpRoomCreate(ANA, SETTINGS, other.deps)).toEqual({ kind: 'account-changed', pending: null })
    for (const w of [off, none, other]) {
      expect(w.calls).toHaveLength(0)
      expect(w.writes()).toBe(0)
    }
  })

  it('a request certainly not recorded is not sent (legacy, no-storage); one that may have been recorded is not sent and gets no legacy create either', async () => {
    // The read before it, under the lock, found nothing: nothing is on record.
    const w = world()
    w.store.behaviour.put = 'failed'
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'legacy', reason: 'no-storage', pending: null })
    expect(w.calls).toHaveLength(0)
    // A browser without a store: nothing can be on record.
    const none = world()
    none.deps.store = null
    expect(await startMpRoomCreate(ANA, SETTINGS, none.deps)).toEqual({ kind: 'legacy', reason: 'no-storage', pending: null })
    expect(none.calls).toHaveLength(0)

    // A write that may have landed (no answer the store could still abort).
    const maybe = world()
    maybe.store.behaviour.put = 'unknown'
    expect(await startMpRoomCreate(ANA, SETTINGS, maybe.deps)).toEqual({ kind: 'refused', error: 'storage-failed', pending: null })
    expect(maybe.calls).toHaveLength(0)
  })

  it('a store that cannot be read sends nothing and allows no legacy create (a request on record may have a room); a store that is not there holds nothing', async () => {
    const w = world()
    w.store.set({ ...request('room:old00001') })
    w.store.behaviour.list = 'failed'
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'refused', error: 'storage-failed', pending: null })
    w.switchTo(false)
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'refused', error: 'storage-failed', pending: null })
    w.switchTo(true)
    expect(await retryMpRoomCreate(ANA, w.deps)).toEqual({ kind: 'uncertain', error: 'storage-failed', pending: null })
    expect(await loadMpRoomCreatePending(ANA, w.deps)).toBeNull()
    expect(w.calls).toHaveLength(0)
    expect(w.store.ids()).toEqual(['room:old00001'])
  })

  it('an IndexedDB that does not open (UnknownError, AbortError...) with a request committed: no send, no removal, no legacy create; opened again, the same id is recovered', async () => {
    for (const name of ['UnknownError', 'AbortError', 'InvalidStateError', 'SecurityError', 'QuotaExceededError']) {
      resetMpRoomCreatesForTests()
      const real = new IDBFactory()
      let failing = false
      const flaky = {
        open: (dbName: string, version: number) => {
          if (!failing) return real.open(dbName, version)
          const failed = {} as IDBOpenDBRequest
          Object.defineProperty(failed, 'error', { value: new DOMException('open failed', name) })
          setTimeout(() => failed.onerror?.(new Event('error')))
          return failed
        },
      } as unknown as IDBFactory
      const w = world()
      w.deps.store = indexedDbMpRoomCreateStore(flaky)
      w.answer(...lostCall())
      expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toMatchObject({ kind: 'uncertain', pending: { clientRequestId: 'room:req00001' } })
      const firstBody = w.calls[0].body
      const sent = w.calls.length
      // A reload, and this page's IndexedDB does not open now.
      w.reload()
      failing = true
      w.deps.store = indexedDbMpRoomCreateStore(flaky)
      expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'refused', error: 'storage-failed', pending: null })
      w.switchTo(false)
      expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'refused', error: 'storage-failed', pending: null })
      w.switchTo(true)
      expect(await retryMpRoomCreate(ANA, w.deps)).toEqual({ kind: 'uncertain', error: 'storage-failed', pending: null })
      expect(await dropMpRoomCreate(ANA, 'room:req00001', w.deps)).toBe(false)
      expect(await loadMpRoomCreatePending(ANA, w.deps)).toBeNull()
      expect(w.calls).toHaveLength(sent)
      // Without Web Locks the same: nothing is sent, nothing is given up.
      w.deps.locks = null
      expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'refused', error: 'storage-failed', pending: null })
      expect(await retryMpRoomCreate(ANA, w.deps)).toEqual({ kind: 'uncertain', error: 'no-lock', pending: null })
      expect(await dropMpRoomCreate(ANA, 'room:req00001', w.deps)).toBe(false)
      w.deps.locks = w.locks
      expect(w.calls).toHaveLength(sent)
      expect(await indexedDbMpRoomCreateStore(real)!.list(ANA)).toEqual([request('room:req00001')])
      // It opens again: the same page's store reads the request and asks for it as a recovery.
      failing = false
      w.answer(json(404, { ok: false, error: 'room-runtime-off' }))
      expect(await retryMpRoomCreate(ANA, w.deps)).toMatchObject({ kind: 'uncertain', error: 'room-runtime-off', pending: { clientRequestId: 'room:req00001' } })
      w.answer(created('XYZ2345', false))
      expect(await retryMpRoomCreate(ANA, w.deps)).toEqual({ kind: 'created', code: 'XYZ2345', created: false, ticket: TICKET, pending: null })
      // The same request and settings, marked as the recovery of an uncertain id.
      expect(w.calls.slice(sent).map((call) => call.body)).toEqual([{ ...firstBody, recovery: true }, { ...firstBody, recovery: true }])
      expect(await indexedDbMpRoomCreateStore(real)!.list(ANA)).toEqual([])
    }
  })

  it('a connection lost before the removal after a first legacy answer (the open fails again): the request stays, no legacy create, and the retry is a recovery', async () => {
    const real = new IDBFactory()
    let failing = false
    let db: IDBDatabase | null = null
    const flaky = {
      open: (dbName: string, version: number) => {
        if (failing) {
          const failed = {} as IDBOpenDBRequest
          Object.defineProperty(failed, 'error', { value: new DOMException('connection lost', 'UnknownError') })
          setTimeout(() => failed.onerror?.(new Event('error')))
          return failed
        }
        const opening = real.open(dbName, version)
        opening.addEventListener('success', () => { db = opening.result })
        return opening
      },
    } as unknown as IDBFactory
    const w = world()
    w.deps.store = indexedDbMpRoomCreateStore(flaky)
    w.answer(json(404, { ok: false, error: 'room-runtime-off' }))
    // While the request is on the wire, the browser drops the connection and cannot open it again.
    w.whileSending(() => {
      failing = true
      if (db) forceCloseDatabase(db as never)
    })
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toMatchObject({ kind: 'uncertain', error: 'storage-failed', pending: { clientRequestId: 'room:req00001' } })
    expect(await indexedDbMpRoomCreateStore(real)!.list(ANA)).toEqual([request('room:req00001')])
    failing = false
    w.reload()
    w.answer(json(404, { ok: false, error: 'room-runtime-off' }))
    expect(await retryMpRoomCreate(ANA, w.deps)).toMatchObject({ kind: 'uncertain', error: 'room-runtime-off', pending: { clientRequestId: 'room:req00001' } })
    expect(w.calls).toHaveLength(2)
  })

  it('after an uncertain create and a reload, the retry is a recovery: 404, 401, the switch off and no session never go legacy; the room found clears it', async () => {
    const w = world()
    w.answer(...lostCall())
    const first = await startMpRoomCreate(ANA, SETTINGS, w.deps)
    expect(first).toMatchObject({ kind: 'uncertain', error: 'network', pending: { clientRequestId: 'room:req00001' } })
    const firstBody = w.calls[0].body
    w.reload()
    expect(await loadMpRoomCreatePending(ANA, w.deps)).toEqual(request('room:req00001'))

    for (const [status, error] of [[404, 'room-runtime-off'], [401, 'token-expired'], [401, 'invalid-token']] as const) {
      w.reload()
      w.answer(json(status, { ok: false, error }))
      expect(await retryMpRoomCreate(ANA, w.deps)).toMatchObject({ kind: 'uncertain', error, pending: { clientRequestId: 'room:req00001' } })
      // The same request and settings, marked as the recovery of an uncertain id.
      expect(w.calls.at(-1)?.body).toEqual({ ...firstBody, recovery: true })
    }
    const sent = w.calls.length
    w.reload()
    w.switchTo(false)
    expect(await retryMpRoomCreate(ANA, w.deps)).toMatchObject({ kind: 'uncertain', error: 'flag-off' })
    w.switchTo(true)
    w.signIn(null)
    w.reload()
    expect(await retryMpRoomCreate(ANA, w.deps)).toMatchObject({ kind: 'uncertain', error: 'no-session' })
    expect(w.calls).toHaveLength(sent)
    expect((await loadMpRoomCreatePending(ANA, w.deps))?.clientRequestId).toBe('room:req00001')

    w.signIn({ userId: ANA, accessToken: TOKEN_ANA })
    w.reload()
    w.answer(created('XYZ2345', false))
    expect(await retryMpRoomCreate(ANA, w.deps)).toEqual({ kind: 'created', code: 'XYZ2345', created: false, ticket: TICKET, pending: null })
    expect(w.calls.at(-1)?.body).toEqual({ ...firstBody, recovery: true })
    expect(w.store.ids()).toEqual([])
    expect(await retryMpRoomCreate(ANA, w.deps)).toBeNull()
  })

  it('while a request may have a room, a new room is not started (pending), even with the switch off; the player gives it up to start another', async () => {
    const w = world()
    w.answer(json(503, {}), json(503, {}), json(503, {}))
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toMatchObject({ kind: 'uncertain' })
    const sent = w.calls.length
    w.reload()
    const other = { ...SETTINGS, competition: 'worldcup2026', capacity: 48 }
    expect(await startMpRoomCreate(ANA, other, w.deps)).toEqual({ kind: 'pending', pending: request('room:req00001') })
    w.switchTo(false)
    expect(await startMpRoomCreate(ANA, other, w.deps)).toMatchObject({ kind: 'pending' })
    expect(w.calls).toHaveLength(sent)

    expect(await dropMpRoomCreate(ANA, 'room:req00001', w.deps)).toBe(true)
    expect(w.store.ids()).toEqual([])
    expect(await startMpRoomCreate(ANA, other, w.deps)).toEqual({ kind: 'legacy', reason: 'flag-off', pending: null })
    // A give-up the store cannot apply: the request stays.
    w.store.set({ ...request('room:old00001') })
    w.store.behaviour.remove = 'failed'
    expect(await dropMpRoomCreate(ANA, 'room:old00001', w.deps)).toBe(false)
    w.store.behaviour.remove = 'unknown'
    expect(await dropMpRoomCreate(ANA, 'room:old00001', w.deps)).toBe(false)
    expect(w.store.ids()).toEqual(['room:old00001'])
  })

  it('drops the request on a proof that mp-api made no room: a first legacy answer, a refusal with noRoom', async () => {
    const w = world()
    w.answer(json(404, { ok: false, error: 'room-runtime-off' }))
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'legacy', reason: 'room-runtime-off', pending: null })
    expect(w.store.ids()).toEqual([])
    w.answer(json(403, { ok: false, error: 'member-required' }))
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'refused', error: 'member-required', noRoom: true, pending: null })
    expect(w.store.ids()).toEqual([])
    // A lost try then a refusal: the refusal is shown and the request kept (the lost try may have
    // reserved the room).
    w.answer(json(503, {}), json(403, { ok: false, error: 'member-required' }))
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toMatchObject({ kind: 'refused', error: 'member-required', pending: { clientRequestId: 'room:req00003' } })
    expect((await loadMpRoomCreatePending(ANA, w.deps))?.clientRequestId).toBe('room:req00003')
    // And a refusal of a recovery keeps it too.
    w.reload()
    w.answer(json(409, { ok: false, error: 'create-limit-active' }))
    expect(await retryMpRoomCreate(ANA, w.deps)).toMatchObject({ kind: 'refused', error: 'create-limit-active', pending: { clientRequestId: 'room:req00003' } })
    expect((await loadMpRoomCreatePending(ANA, w.deps))?.clientRequestId).toBe('room:req00003')
  })

  it('a request belongs to its account: never read, retried or sent for another one; a sign-out keeps it for the account\'s return', async () => {
    const w = world()
    w.answer(...lostCall())
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toMatchObject({ kind: 'uncertain' })
    const sent = w.calls.length

    // Bia signs in on the same device: she sees nothing of Ana's and starts her own request.
    w.signIn({ userId: BIA, accessToken: TOKEN_BIA })
    w.reload()
    expect(await loadMpRoomCreatePending(BIA, w.deps)).toBeNull()
    expect(await loadMpRoomCreatePending(null, w.deps)).toBeNull()
    // Ana's request with Bia's session: nothing leaves, Ana's record stays.
    expect(await retryMpRoomCreate(ANA, w.deps)).toMatchObject({ kind: 'uncertain', error: 'no-session' })
    expect(w.calls).toHaveLength(sent)
    w.answer(created('BIA2345'))
    expect(await startMpRoomCreate(BIA, SETTINGS, w.deps)).toMatchObject({ kind: 'created', code: 'BIA2345' })
    const biaCall = w.calls.at(-1)
    expect(biaCall?.authorization).toBe(`Bearer ${TOKEN_BIA}`)
    expect(biaCall?.body.clientRequestId).toBe('room:req00002')
    expect(w.store.ids(BIA)).toEqual([])

    // Signed out, then Ana again: her request is still there, with its id.
    w.signIn(null)
    w.signIn({ userId: ANA, accessToken: TOKEN_ANA })
    w.reload()
    expect((await loadMpRoomCreatePending(ANA, w.deps))?.clientRequestId).toBe('room:req00001')
    w.answer(created('ANA2345', false))
    expect(await retryMpRoomCreate(ANA, w.deps)).toMatchObject({ kind: 'created', code: 'ANA2345' })
    expect(w.calls.at(-1)?.authorization).toBe(`Bearer ${TOKEN_ANA}`)
    expect(w.calls.at(-1)?.body.clientRequestId).toBe('room:req00001')
  })

  it('an account that changes during a fresh request sends nothing and gets no legacy create', async () => {
    const w = world()
    let reads = 0
    w.deps.session = async () => (++reads === 1 ? { userId: ANA, accessToken: TOKEN_ANA } : { userId: BIA, accessToken: TOKEN_BIA })
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'account-changed', pending: null })
    expect(w.calls).toHaveLength(0)
    expect(w.store.ids()).toEqual([])
  })

  it('a row of another account, or an unreadable one, is not read; a day-old one no longer blocks a room and is cleaned up', async () => {
    const w = world()
    const row = (over: Record<string, unknown>) => ({ ...request('room:old00001'), ...over })
    for (const bad of [
      row({ clientRequestId: 'BAD ID' }),
      row({ startedAt: 'x' }),
      row({ settings: { competition: 'brasileirao', visibility: 'secret', capacity: 20 } }),
      row({ startedAt: NOW - MP_ROOM_CREATE_PENDING_MAX_AGE_MS }),
    ]) {
      w.store.rows.clear()
      w.store.set(bad)
      expect(await loadMpRoomCreatePending(ANA, w.deps)).toBeNull()
    }
    // A store that hands back a row of another account under this one: not read.
    w.store.rows.clear()
    w.deps.store = { ...w.store, list: async () => [row({ userId: BIA })], put: (pending) => w.store.put(pending), remove: (userId, id) => w.store.remove(userId, id) }
    expect(await loadMpRoomCreatePending(ANA, w.deps)).toBeNull()
    w.deps.store = w.store

    w.store.set(row({ startedAt: NOW - MP_ROOM_CREATE_PENDING_MAX_AGE_MS + 1 }))
    expect((await loadMpRoomCreatePending(ANA, w.deps))?.clientRequestId).toBe('room:old00001')
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toMatchObject({ kind: 'pending' })
    w.advance(1)
    expect(await loadMpRoomCreatePending(ANA, w.deps)).toBeNull()
    w.answer(created())
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toMatchObject({ kind: 'created' })
    // The day-old row went on the way.
    expect(w.store.ids()).toEqual([])
  })

  it('a write or a removal touches only its own row: another tab\'s requests stay, and a retry asks for the one it is asked for', async () => {
    const w = world()
    w.answer(...lostCall())
    const otherTab = request('room:tab00002', { settings: { ...SETTINGS, capacity: 10 } })
    // Another tab's request lands while this one is on the wire.
    w.whileSending(() => w.store.set({ ...otherTab }))
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toMatchObject({ kind: 'uncertain' })
    expect(w.store.ids().sort()).toEqual(['room:req00001', 'room:tab00002'])
    w.answer(created('TAB2345', false))
    expect(await retryMpRoomCreate(ANA, w.deps, 'room:tab00002')).toMatchObject({ kind: 'created', code: 'TAB2345', pending: null })
    expect(w.calls.at(-1)?.body).toEqual({ ...SETTINGS, capacity: 10, clientRequestId: 'room:tab00002', recovery: true })
    expect(w.store.ids()).toEqual(['room:req00001'])
    expect(await retryMpRoomCreate(ANA, w.deps, 'room:nope0001')).toBeNull()

    // However many the other tabs wrote, a room answered removes only its own.
    const many = world()
    const others = Array.from({ length: 12 }, (_, index) => request(`room:tab${String(index).padStart(5, '0')}`, { startedAt: NOW - 1 }))
    many.answer(created())
    many.whileSending(() => { for (const item of others) many.store.set({ ...item }) })
    expect(await startMpRoomCreate(ANA, SETTINGS, many.deps)).toMatchObject({ kind: 'created', pending: null })
    expect(many.store.ids().sort()).toEqual(others.map((item) => item.clientRequestId))
  })

  it('with several requests on record, the newest is the one shown, blocking and retried (whatever order the store gives them)', async () => {
    const w = world()
    const newer = request('room:new00001', { settings: { ...SETTINGS, capacity: 12 } })
    const older = request('room:old00001', { startedAt: NOW - 5_000 })
    w.store.set({ ...newer })
    w.store.set({ ...older })
    expect(await loadMpRoomCreatePending(ANA, w.deps)).toEqual(newer)
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'pending', pending: newer })
    w.answer(created('NEW2345', false))
    expect(await retryMpRoomCreate(ANA, w.deps)).toMatchObject({ kind: 'created', code: 'NEW2345', pending: null })
    expect(w.calls.at(-1)?.body).toEqual({ ...SETTINGS, capacity: 12, clientRequestId: 'room:new00001', recovery: true })
    expect(await loadMpRoomCreatePending(ANA, w.deps)).toEqual(older)
  })

  it('stores no token and no ticket, and sends exactly what a reload reads back', async () => {
    const w = world()
    w.answer(...lostCall())
    await startMpRoomCreate(ANA, { ...SETTINGS, extra: 'x' } as MpRoomCreateSettings, w.deps)
    const raw = JSON.stringify([...w.store.rows.values()])
    for (const secret of [TOKEN_ANA, TICKET.ticket, 'Bearer']) expect(raw).not.toContain(secret)
    expect(w.calls[0].body).toEqual({ ...SETTINGS, clientRequestId: 'room:req00001' })
    expect(w.calls[0].body).not.toHaveProperty('extra')
    expect(await loadMpRoomCreatePending(ANA, w.deps)).toEqual(request('room:req00001'))
    expect(await startMpRoomCreate(ANA, { ...SETTINGS, visibility: 'secret' } as unknown as MpRoomCreateSettings, world().deps)).toEqual({ kind: 'refused', error: 'invalid-room', noRoom: true, pending: null })
  })

  it('uses the browser\'s IndexedDB by default: the request is committed there before the send, and another page reads it', async () => {
    const factory = new IDBFactory()
    vi.stubGlobal('indexedDB', factory)
    try {
      const w = world()
      delete w.deps.store
      let seenOnSend: (MpRoomCreatePending | null) | undefined
      const otherPage = indexedDbMpRoomCreateStore(factory)
      w.answer(...lostCall())
      w.whileSending(() => {
        void loadMpRoomCreatePending(ANA, { store: otherPage, now: () => NOW }).then((pending) => { seenOnSend = pending })
      })
      expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toMatchObject({ kind: 'uncertain' })
      await vi.waitFor(() => expect(seenOnSend).toEqual(request('room:req00001')))
      expect(await loadMpRoomCreatePending(ANA, { now: () => NOW })).toEqual(request('room:req00001'))
      expect(await dropMpRoomCreate(ANA, 'room:req00001', { locks: w.locks })).toBe(true)
      expect(await loadMpRoomCreatePending(ANA, { store: otherPage, now: () => NOW })).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('each call runs whole under the account\'s lock: the reads, the writes and the request on the wire', async () => {
    const w = world()
    w.answer(...lostCall())
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toMatchObject({ kind: 'uncertain' })
    expect(w.locks.names).toEqual([mpRoomCreateLockName(ANA)])
    expect(mpRoomCreateLockName(ANA)).toBe(`${MP_ROOM_CREATE_PENDING_KEY}:user:${ANA}:lock`)
    // Only mp-api's retry delays: no settle.
    expect(w.slept).toEqual([...MP_API_RETRY_DELAYS_MS])
    w.answer(created('XYZ2345', false))
    await retryMpRoomCreate(ANA, w.deps)
    w.store.set({ ...request('room:old00001') })
    expect(await dropMpRoomCreate(ANA, 'room:old00001', w.deps)).toBe(true)
    expect(w.locks.names).toEqual(Array(3).fill(mpRoomCreateLockName(ANA)))
    expect(w.store.log.length).toBeGreaterThan(0)
    expect(w.store.log.every((entry) => entry.inside === 1)).toBe(true)
    expect(w.calls.every((call) => call.inside === 1)).toBe(true)
    expect(w.locks.maxInside).toBe(1)
    // Another account's lock is another name.
    expect(mpRoomCreateLockName(BIA)).not.toBe(mpRoomCreateLockName(ANA))
  })

  it('reads navigator.locks by default; a browser without Web Locks starts no DO create and sends no request on record again', async () => {
    const w = world()
    delete w.deps.locks
    const fake = new FakeLocks()
    Object.defineProperty(navigator, 'locks', { value: fake, configurable: true })
    try {
      w.answer(created())
      expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toMatchObject({ kind: 'created' })
      expect(fake.names).toEqual([mpRoomCreateLockName(ANA)])
    } finally {
      delete (navigator as unknown as Record<string, unknown>).locks
    }
    expect('locks' in navigator).toBe(false)
    const sent = w.calls.length
    w.answer(created())
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'legacy', reason: 'no-lock', pending: null })
    w.switchTo(false)
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'legacy', reason: 'flag-off', pending: null })
    w.switchTo(true)
    expect(w.calls).toHaveLength(sent)
    expect(w.store.ids()).toEqual([])

    // A request on record from before: still blocks a new room, is never sent again here (never a
    // legacy create), and the player can give it up.
    const onRecord = request('room:old00001')
    w.store.set({ ...onRecord })
    w.deps.locks = null
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'pending', pending: onRecord })
    expect(await retryMpRoomCreate(ANA, w.deps)).toEqual({ kind: 'uncertain', error: 'no-lock', pending: onRecord })
    expect(w.calls).toHaveLength(sent)
    expect(await loadMpRoomCreatePending(ANA, w.deps)).toEqual(onRecord)
    expect(await dropMpRoomCreate(ANA, 'room:old00001', w.deps)).toBe(true)
    expect(w.store.ids()).toEqual([])
    expect(await retryMpRoomCreate(ANA, w.deps)).toBeNull()
    // Without the lock and with a store that cannot be read: nothing, and no legacy create.
    w.store.behaviour.list = 'failed'
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'refused', error: 'storage-failed', pending: null })
    expect(await retryMpRoomCreate(ANA, w.deps)).toEqual({ kind: 'uncertain', error: 'no-lock', pending: null })
  })

  it('a lock that fails or does not come sends nothing and erases nothing', async () => {
    const w = world()
    w.locks.failFrom = 0
    w.answer(created())
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'refused', error: 'storage-lock-failed', pending: null })
    expect(w.calls).toHaveLength(0)
    expect(w.writes()).toBe(0)
    const onRecord = request('room:old00001')
    w.store.set({ ...onRecord })
    expect(await retryMpRoomCreate(ANA, w.deps)).toEqual({ kind: 'uncertain', error: 'storage-lock-failed', pending: onRecord })
    expect(await dropMpRoomCreate(ANA, 'room:old00001', w.deps)).toBe(false)
    expect(w.calls).toHaveLength(0)
    expect(await loadMpRoomCreatePending(ANA, w.deps)).toEqual(onRecord)

    // The lock taken by a tab that never lets it go: the wait ends, nothing is sent or written.
    const held = world()
    let letGo!: () => void
    void held.locks.request(mpRoomCreateLockName(ANA), { mode: 'exclusive', signal: new AbortController().signal }, () => new Promise<void>((resolve) => { letGo = resolve }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const waiting = startMpRoomCreate(ANA, SETTINGS, held.deps)
    await vi.advanceTimersByTimeAsync(MP_ROOM_CREATE_LOCK_WAIT_MS - 1)
    let done = false
    void waiting.then(() => { done = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await waiting).toEqual({ kind: 'refused', error: 'storage-lock-failed', pending: null })
    vi.useRealTimers()
    expect(held.calls).toHaveLength(0)
    expect(held.writes()).toBe(0)
    // The next one waits its turn behind the holder and gets the lock when it goes.
    letGo()
    held.answer(created())
    expect(await startMpRoomCreate(ANA, SETTINGS, held.deps)).toMatchObject({ kind: 'created' })
  })

  it('a first legacy answer whose request cannot be taken off the record is no legacy create: uncertain, and the retry stays a recovery', async () => {
    for (const failure of ['failed', 'unknown'] as const) {
      resetMpRoomCreatesForTests()
      const w = world()
      w.store.behaviour.remove = failure
      w.answer(json(404, { ok: false, error: 'room-runtime-off' }))
      expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toMatchObject({ kind: 'uncertain', error: 'storage-failed', pending: { clientRequestId: 'room:req00001' } })
      expect((await loadMpRoomCreatePending(ANA, w.deps))?.clientRequestId).toBe('room:req00001')
      w.reload()
      w.answer(json(404, { ok: false, error: 'room-runtime-off' }))
      expect(await retryMpRoomCreate(ANA, w.deps)).toMatchObject({ kind: 'uncertain', error: 'room-runtime-off', pending: { clientRequestId: 'room:req00001' } })
    }
    // A created room whose record cannot be dropped is still the room (a retry finds it again).
    const proof = world()
    proof.store.behaviour.remove = 'failed'
    proof.answer(created())
    expect(await startMpRoomCreate(ANA, SETTINGS, proof.deps)).toMatchObject({ kind: 'created', code: 'XYZ2345', pending: { clientRequestId: 'room:req00001' } })
  })
})

describe('every wait inside the account\'s lock has its deadline (src/mpRoomCreateRequest.ts)', () => {
  beforeEach(() => {
    resetMpRoomCreatesForTests()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('a session that hangs before the write: the start ends in time with nothing written or sent, the lock goes, and the late session does nothing', async () => {
    const w = world()
    const late = deferred<MpRoomCreateSession | null>()
    const session = w.deps.session
    w.deps.session = () => late.promise
    const first = startMpRoomCreate(ANA, SETTINGS, w.deps)
    await vi.advanceTimersByTimeAsync(MP_ROOM_CREATE_SESSION_TIMEOUT_MS - 1)
    let done = false
    void first.then(() => { done = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await first).toEqual({ kind: 'refused', error: 'session-timeout', noRoom: true, pending: null })
    expect(w.writes()).toBe(0)
    // The lock went: the next start runs at once.
    w.deps.session = session
    w.answer(...lostCall())
    const second = await startMpRoomCreate(ANA, SETTINGS, w.deps)
    expect(second).toMatchObject({ kind: 'uncertain', pending: { clientRequestId: 'room:req00001' } })
    const sent = w.calls.length
    const writes = w.writes()
    // The session of the first start answers now: nothing leaves, nothing changes on record.
    late.resolve({ userId: ANA, accessToken: TOKEN_ANA })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(w.calls).toHaveLength(sent)
    expect(w.writes()).toBe(writes)
    expect(w.store.ids()).toEqual(['room:req00001'])
  })

  it('a session that hangs after the write (the token read): nothing is sent, the request goes off the record, and no legacy create', async () => {
    const w = world()
    const late = deferred<MpRoomCreateSession | null>()
    let reads = 0
    w.deps.session = () => (++reads === 1 ? Promise.resolve({ userId: ANA, accessToken: TOKEN_ANA }) : late.promise)
    const start = startMpRoomCreate(ANA, SETTINGS, w.deps)
    await vi.advanceTimersByTimeAsync(MP_ROOM_CREATE_SESSION_TIMEOUT_MS)
    expect(await start).toEqual({ kind: 'refused', error: 'session-timeout', noRoom: true, pending: null })
    expect(w.calls).toHaveLength(0)
    expect(w.store.ids()).toEqual([])
    late.resolve({ userId: ANA, accessToken: TOKEN_ANA })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(w.calls).toHaveLength(0)
  })

  it('a session that hangs on a retry: uncertain, the request stays on record, nothing is sent, also when the session answers late', async () => {
    const w = world()
    const onRecord = request('room:old00001')
    w.store.set({ ...onRecord })
    const late = deferred<MpRoomCreateSession | null>()
    w.deps.session = () => late.promise
    const retry = retryMpRoomCreate(ANA, w.deps)
    await vi.advanceTimersByTimeAsync(MP_ROOM_CREATE_SESSION_TIMEOUT_MS)
    expect(await retry).toEqual({ kind: 'uncertain', error: 'session-timeout', pending: onRecord })
    late.resolve({ userId: ANA, accessToken: TOKEN_ANA })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(w.calls).toHaveLength(0)
    expect(w.store.ids()).toEqual(['room:old00001'])
    expect(w.writes()).toBe(0)
  })

  it('a store that does not answer the write: nothing is sent and no legacy create; if the write lands late, the request is on record and a retry asks for it as a recovery', async () => {
    const w = world()
    w.store.behaviour.put = 'park'
    const start = startMpRoomCreate(ANA, SETTINGS, w.deps)
    await vi.advanceTimersByTimeAsync(STORE_DEADLINE_MS)
    expect(await start).toEqual({ kind: 'refused', error: 'storage-failed', pending: null })
    expect(w.calls).toHaveLength(0)
    // The write commits now, after its call gave up.
    w.store.parked.shift()?.land()
    w.store.behaviour.put = 'ok'
    w.reload()
    expect(await startMpRoomCreate(ANA, SETTINGS, w.deps)).toEqual({ kind: 'pending', pending: request('room:req00001') })
    w.answer(json(404, { ok: false, error: 'room-runtime-off' }))
    expect(await retryMpRoomCreate(ANA, w.deps)).toMatchObject({ kind: 'uncertain', error: 'room-runtime-off' })
  })

  it('a store that does not answer the read or the removal ends the call in time, sends nothing more, and erases nothing', async () => {
    const w = world()
    w.store.set({ ...request('room:old00001') })
    w.store.behaviour.list = 'park'
    const start = startMpRoomCreate(ANA, SETTINGS, w.deps)
    await vi.advanceTimersByTimeAsync(STORE_DEADLINE_MS)
    expect(await start).toEqual({ kind: 'refused', error: 'storage-failed', pending: null })
    const retry = retryMpRoomCreate(ANA, w.deps)
    await vi.advanceTimersByTimeAsync(STORE_DEADLINE_MS)
    expect(await retry).toEqual({ kind: 'uncertain', error: 'storage-failed', pending: null })
    expect(w.calls).toHaveLength(0)
    expect(w.store.ids()).toEqual(['room:old00001'])

    const proof = world()
    proof.store.behaviour.remove = 'park'
    proof.answer(json(404, { ok: false, error: 'room-runtime-off' }))
    const legacy = startMpRoomCreate(ANA, SETTINGS, proof.deps)
    await vi.advanceTimersByTimeAsync(STORE_DEADLINE_MS)
    expect(await legacy).toMatchObject({ kind: 'uncertain', error: 'storage-failed', pending: { clientRequestId: 'room:req00001' } })
  })

  it('a holder lets the lock go within MP_ROOM_CREATE_HOLD_MAX_MS, shorter than the next one\'s wait, even when every step takes its whole deadline', async () => {
    expect(MP_ROOM_CREATE_HOLD_MAX_MS).toBeLessThan(MP_ROOM_CREATE_LOCK_WAIT_MS)
    const w = world()
    const slow = <T>(ms: number, value: () => T) => new Promise<T>((resolve) => setTimeout(() => resolve(value()), ms))
    const store = w.store
    const STEP = STORE_DEADLINE_MS - 1
    // Every step answers just before its deadline: the read, the clean-up of a day-old row, the
    // write, the removal, the session (twice), and mp-api's three tries that each run to its timeout.
    store.set({ ...request('room:old00001', { startedAt: NOW - MP_ROOM_CREATE_PENDING_MAX_AGE_MS }) })
    w.deps.store = {
      list: (userId) => slow(STEP, () => null).then(() => store.list(userId)),
      put: (pending) => slow(STEP, () => null).then(() => store.put(pending)),
      remove: (userId, id) => slow(STEP, () => null).then(() => store.remove(userId, id)),
    }
    w.deps.session = () => slow(MP_ROOM_CREATE_SESSION_TIMEOUT_MS - 1, () => ({ userId: ANA, accessToken: TOKEN_ANA }))
    w.deps.sleep = (ms) => slow(ms, () => undefined)
    w.answer('hang', 'hang', 'hang', created('XYZ2345', false))
    const startedAt = Date.now()
    let endedAt = 0
    const first = startMpRoomCreate(ANA, SETTINGS, w.deps).then((result) => {
      endedAt = Date.now()
      return result
    })
    // A second tab of the account asks right after: it gets the lock when the first lets it go.
    const second = retryMpRoomCreate(ANA, { ...w.deps, store, session: async () => ({ userId: ANA, accessToken: TOKEN_ANA }), sleep: async () => {} })
    await vi.advanceTimersByTimeAsync(MP_ROOM_CREATE_HOLD_MAX_MS)
    expect(await first).toMatchObject({ kind: 'uncertain', error: 'network', pending: { clientRequestId: 'room:req00001' } })
    expect(endedAt - startedAt).toBeLessThanOrEqual(MP_ROOM_CREATE_HOLD_MAX_MS)
    expect(endedAt - startedAt).toBeGreaterThan((MP_API_RETRY_DELAYS_MS.length + 1) * MP_API_REQUEST_TIMEOUT_MS)
    expect(await second).toMatchObject({ kind: 'created', pending: null })
    expect(store.ids()).toEqual([])
    expect(w.locks.maxInside).toBe(1)
  })
})

// Two tabs of one account in two processes. The store is the browser's IndexedDB: one committed
// copy every tab reads, and a write resolves only once it has committed (`commitMs` later). A
// tab that is closed or reloaded before its write commits wrote nothing and sent nothing (its code
// never runs again). The Web Locks are the browser's: one holder per name at a time, in the order
// asked, across both tabs, and a closed tab's locks go with it. Time is fake.
class Backend {
  readonly rows = new Map<string, MpRoomCreatePending>()
  readonly commitMs: number
  constructor(commitMs: number) {
    this.commitMs = commitMs
  }
  ids(): string[] {
    return [...this.rows.values()].map((row) => row.clientRequestId)
  }
  open(): TabStore {
    return new TabStore(this)
  }
}

class TabStore implements MpRoomCreateStore {
  readonly backend: Backend
  closed = false
  onWrite: (() => void) | null = null
  constructor(backend: Backend) {
    this.backend = backend
  }
  #commit(apply: () => void): Promise<void> {
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        // A tab gone before the commit: the transaction aborted, and nobody is there to answer.
        if (this.closed) return
        apply()
        resolve()
      }, this.backend.commitMs)
    })
  }
  async list(userId: string): Promise<unknown[]> {
    return [...this.backend.rows.values()].filter((row) => row.userId === userId).map((row) => ({ ...row }))
  }
  put(pending: MpRoomCreatePending): Promise<void> {
    this.onWrite?.()
    return this.#commit(() => { this.backend.rows.set(MemoryStore.key(pending.userId, pending.clientRequestId), { ...pending }) })
  }
  remove(userId: string, clientRequestId: string): Promise<void> {
    return this.#commit(() => { this.backend.rows.delete(MemoryStore.key(userId, clientRequestId)) })
  }
}

interface Holder { tab: TabStore; name: string; grant: () => void; leave: () => void }

class BrowserLocks {
  inside = 0
  maxInside = 0
  #holders = new Map<string, Holder>()
  #queue: Holder[] = []
  of(tab: TabStore): MpRoomCreateLocks {
    return {
      request: <T>(name: string, options: { mode: 'exclusive'; signal: AbortSignal }, callback: () => Promise<T>) => new Promise<T>((resolve, reject) => {
        let gone = false
        const holder: Holder = {
          tab,
          name,
          grant: () => {
            this.#holders.set(name, holder)
            this.inside += 1
            this.maxInside = Math.max(this.maxInside, this.inside)
            callback().then(resolve, reject).finally(() => holder.leave())
          },
          leave: () => {
            if (gone) return
            gone = true
            if (this.#holders.get(name) === holder) {
              this.#holders.delete(name)
              this.inside -= 1
            } else {
              this.#queue = this.#queue.filter((item) => item !== holder)
            }
            this.#next(name)
          },
        }
        options.signal.addEventListener('abort', () => {
          if (gone || this.#holders.get(name) === holder) return
          holder.leave()
          reject(new DOMException('aborted', 'AbortError'))
        })
        this.#queue.push(holder)
        this.#next(name)
      }),
    }
  }
  // A closed or reloaded tab: the browser lets its locks go (its code never runs again).
  close(tab: TabStore): void {
    for (const holder of [...this.#holders.values(), ...this.#queue]) if (holder.tab === tab) holder.leave()
  }
  #next(name: string): void {
    if (this.#holders.has(name)) return
    const next = this.#queue.find((item) => item.name === name)
    if (!next) return
    this.#queue = this.#queue.filter((item) => item !== next)
    next.grant()
  }
}

// Every call runs at once, side by side: what the account's calls do without the lock.
const NO_EXCLUSION: MpRoomCreateLocks = { request: (_name, _options, callback) => callback() }

type Net = { after: number; answer: Response | Error } | 'hang'
interface Wire { tab: string; id: string; from: number; to: number | null }

// Tab `a` asks first, tab `b` in the same instant. Each tab answers its tries from its own script.
// `closeAAfter`: tab `a` is closed (or reloaded) that many ms after its first send; `closeAAtWrite`:
// that many ms after its write started (before it commits when shorter than commitMs).
// Watches, every 10 ms, that a request which was sent and has no room proven (no `created`) is in
// the committed record (what a reload reads), with no grace: it committed before it left.
async function race(options: { exclusive: boolean; commitMs: number; a: Net[]; b: Net[]; closeAAfter?: number; closeAAtWrite?: number }) {
  const backend = new Backend(options.commitMs)
  const locks = new BrowserLocks()
  const wire: Wire[] = []
  const sentAt = new Map<string, number>()
  const proven = new Set<string>()
  const lost = new Set<string>()
  const results: Record<string, MpRoomCreateRequestResult> = {}
  let aWriteAt: number | null = null
  const clock = () => Date.now()
  const tab = (name: 'a' | 'b'): { store: TabStore; deps: MpRoomCreateRequestDeps } => {
    const store = backend.open()
    if (name === 'a') store.onWrite = () => { aWriteAt = clock() }
    const script = [...options[name]]
    const deps: MpRoomCreateRequestDeps = {
      session: async () => ({ userId: ANA, accessToken: TOKEN_ANA }),
      allowed: () => true,
      origin: 'https://mp-staging.38zero.com.br',
      store,
      locks: options.exclusive ? locks.of(store) : NO_EXCLUSION,
      now: () => NOW,
      newRequestId: () => `room:tab_${name}:00001`,
      fetch: vi.fn<typeof fetch>((_url, init) => {
        const id = String((JSON.parse(String(init?.body)) as Record<string, unknown>).clientRequestId)
        if (!sentAt.has(id)) sentAt.set(id, clock())
        const entry: Wire = { tab: name, id, from: clock(), to: null }
        wire.push(entry)
        const step = script.shift() ?? { after: 0, answer: new Error('no answer') }
        return new Promise<Response>((resolve, reject) => {
          if (step === 'hang') return
          const timer = setTimeout(() => {
            entry.to = clock()
            if (store.closed) return
            if (step.answer instanceof Error) {
              reject(step.answer)
              return
            }
            if (step.answer.status === 200) proven.add(id)
            resolve(step.answer)
          }, step.after)
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            entry.to = clock()
            if (!store.closed) reject(new DOMException('aborted', 'AbortError'))
          })
        })
      }),
    }
    return { store, deps }
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  try {
    const a = tab('a')
    const b = tab('b')
    void startMpRoomCreate(ANA, SETTINGS, a.deps).then((result) => { results.a = result })
    void startMpRoomCreate(ANA, { ...SETTINGS, capacity: 10 }, b.deps).then((result) => { results.b = result })
    const start = clock()
    let closed = false
    const closeA = () => {
      closed = true
      a.store.closed = true
      locks.close(a.store)
    }
    for (let step = 0; step < 12_000; step += 1) {
      await vi.advanceTimersByTimeAsync(10)
      const aSentAt = sentAt.get('room:tab_a:00001')
      if (options.closeAAfter != null && !closed && aSentAt != null && clock() - aSentAt >= options.closeAAfter) closeA()
      if (options.closeAAtWrite != null && !closed && aWriteAt != null && clock() - aWriteAt >= options.closeAAtWrite) closeA()
      for (const id of sentAt.keys()) {
        if (!proven.has(id) && !backend.ids().includes(id)) lost.add(id)
      }
      if ((results.a || closed) && results.b && clock() - start > (options.closeAAfter ?? 0) + 2 * options.commitMs + 1_000) break
    }
    // A page opened after it all (tab `a` reloaded): what it finds on record.
    const reloaded = await loadMpRoomCreatePending(ANA, { store: backend.open(), now: () => NOW })
    const unproven = [...sentAt.keys()].filter((id) => !proven.has(id))
    // Two different requests on the wire at the same time.
    const overlap = wire.some((one) => wire.some((other) => other.id !== one.id && other.from < (one.to ?? Infinity) && one.from < (other.to ?? Infinity)))
    return { results, record: backend.ids(), unproven, lost: [...lost], overlap, reloaded, maxInside: locks.maxInside, sent: [...sentAt.keys()] }
  } finally {
    vi.useRealTimers()
  }
}

// mp-api's answer for one try, `after` ms after the send.
const lostTries = (after: number): Net[] => Array.from({ length: MP_API_RETRY_DELAYS_MS.length + 1 }, () => ({ after, answer: new Error('offline') }))
const createdTry = (after: number): Net[] => [{ after, answer: created() }]

describe('two tabs of one account in two processes (src/mpRoomCreateRequest.ts, Web Locks + IndexedDB)', () => {
  beforeEach(() => resetMpRoomCreatesForTests())
  afterEach(() => resetMpRoomCreatesForTests())

  // QA of #320: on dba5736b both tabs read an empty record and both sent; on 70da93db a tab closed
  // right after its local-storage write relied on a 300 ms settle for the next holder to read it.
  // Here the commit takes 0 ms, 250 ms, 1 s (past the old settle) or 2.5 s.
  const COMMITS = [0, 250, 1_000, 2_500]

  it.each(COMMITS)('both start in the same instant and lose the answer (commit after %i ms): one request on the wire, always on record; the other tab answers pending', async (commitMs) => {
    const run = await race({ exclusive: true, commitMs, a: lostTries(400), b: lostTries(400) })
    expect(run.sent).toEqual(['room:tab_a:00001'])
    expect(run.results.a).toMatchObject({ kind: 'uncertain', pending: { clientRequestId: 'room:tab_a:00001' } })
    expect(run.results.b).toEqual({ kind: 'pending', pending: request('room:tab_a:00001') })
    expect(run.lost).toEqual([])
    expect(run.record).toEqual(['room:tab_a:00001'])
    expect(run.reloaded?.clientRequestId).toBe('room:tab_a:00001')
    expect(run.overlap).toBe(false)
    expect(run.maxInside).toBe(1)
  })

  it.each(COMMITS)('one tab gets its room, the other loses the answer (commit after %i ms): the room\'s removal never erases the other request, which stays on record', async (commitMs) => {
    const run = await race({ exclusive: true, commitMs, a: createdTry(0), b: lostTries(400) })
    expect(run.results.a).toMatchObject({ kind: 'created', pending: null })
    expect(run.overlap).toBe(false)
    expect(run.lost).toEqual([])
    expect(run.results.b).toMatchObject({ kind: 'uncertain', pending: { clientRequestId: 'room:tab_b:00001' } })
    expect(run.record).toEqual(['room:tab_b:00001'])
    expect(run.reloaded?.clientRequestId).toBe('room:tab_b:00001')
  })

  it.each(COMMITS)('a tab reloaded before its answer (commit after %i ms): its lock goes with it, the other tab answers pending, and the reloaded page finds the same request', async (commitMs) => {
    const run = await race({ exclusive: true, commitMs, a: ['hang'], b: createdTry(0), closeAAfter: 2_000 })
    expect(run.sent).toEqual(['room:tab_a:00001'])
    expect(run.results.b).toMatchObject({ kind: 'pending', pending: { clientRequestId: 'room:tab_a:00001' } })
    expect(run.lost).toEqual([])
    expect(run.reloaded?.clientRequestId).toBe('room:tab_a:00001')
  })

  it.each(COMMITS)('a tab closed the instant it sent, right after its write (commit after %i ms): the next holder reads the request at once, with no wait', async (commitMs) => {
    const run = await race({ exclusive: true, commitMs, a: ['hang'], b: createdTry(0), closeAAfter: 0 })
    expect(run.sent).toEqual(['room:tab_a:00001'])
    expect(run.results.b).toMatchObject({ kind: 'pending', pending: { clientRequestId: 'room:tab_a:00001' } })
    expect(run.lost).toEqual([])
    expect(run.reloaded?.clientRequestId).toBe('room:tab_a:00001')
  })

  it.each(COMMITS.filter((commitMs) => commitMs > 0))('a tab closed while its write commits (commit after %i ms): it sent nothing, so nothing of it can have a room, and the other tab creates its own', async (commitMs) => {
    const run = await race({ exclusive: true, commitMs, a: ['hang'], b: createdTry(0), closeAAtWrite: commitMs / 2 })
    expect(run.sent).toEqual(['room:tab_b:00001'])
    expect(run.results.b).toMatchObject({ kind: 'created', pending: null })
    expect(run.lost).toEqual([])
    expect(run.record).toEqual([])
  })

  // The harness finds the double send when the calls run side by side (what the module does
  // without the lock): both tabs read an empty record and both ask for a room.
  it.each(COMMITS)('without the lock both tabs send (commit after %i ms)', async (commitMs) => {
    const both = await race({ exclusive: false, commitMs, a: lostTries(400), b: lostTries(400) })
    expect(both.sent).toEqual(['room:tab_a:00001', 'room:tab_b:00001'])
    expect(both.overlap).toBe(true)
  })

  it('a give-up and a retry of the same request from two tabs: one after the other, and the record ends as the last holder left it', async () => {
    const backend = new Backend(250)
    const locks = new BrowserLocks()
    backend.rows.set(MemoryStore.key(ANA, 'room:old00001'), request('room:old00001'))
    const a = backend.open()
    const b = backend.open()
    const fetchB = vi.fn<typeof fetch>(async () => created('OLD2345', false))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const dropped = dropMpRoomCreate(ANA, 'room:old00001', { store: a, locks: locks.of(a) })
      const retried = retryMpRoomCreate(ANA, {
        session: async () => ({ userId: ANA, accessToken: TOKEN_ANA }),
        allowed: () => true,
        origin: 'https://mp-staging.38zero.com.br',
        store: b,
        locks: locks.of(b),
        now: () => NOW,
        fetch: fetchB,
      })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await dropped).toBe(true)
      // The give-up came first in the lock queue and committed before B read.
      expect(await retried).toBeNull()
    } finally {
      vi.useRealTimers()
    }
    expect(fetchB).not.toHaveBeenCalled()
    expect(backend.ids()).toEqual([])
    expect(locks.maxInside).toBe(1)
  })
})
