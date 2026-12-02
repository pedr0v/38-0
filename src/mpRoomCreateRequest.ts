// The record of a room the player asked mp-api for and may have (Phase 3 client, the gate of the
// screen wiring: workers/README.md, "The client of a room").
//
// createMpRoom (src/mpRoomApi.ts) makes a retry with the same request id find the room of the first
// try, and never lets a legacy create follow an answer that may have made a room. Its memory is the
// page's: a reload, a closed app or 64 newer ids forget it, and a new request id after that could go
// legacy while the first room exists on mp-api. This module is the record that outlives the page:
//   - kept in IndexedDB (indexedDbMpRoomCreateStore), one row per request. A request is written in
//     a transaction that has COMMITTED before the first send (a reload or a closed tab in the middle
//     of the request is the same as a lost answer), with the settings of the room, so a retry sends
//     the same body (mp-api refuses another body for a reservation: `room-request-mismatch`). A
//     committed row is what every tab and process of the browser reads from then on: there is no
//     copy per process that reaches the others later (as local storage does), so no wait;
//   - per account: every row carries the user id, a row is read only for its own account and its
//     request is sent only with that account's token (a session of another account sends nothing).
//     A sign-out leaves the row, out of the active context, and the account finds it again when it
//     signs back in;
//   - a request read back is sent with `recovery`: for it, the switch off, no session, 404 and 401
//     prove nothing (`uncertain`), as for an id the page remembers;
//   - while a request may have a room, a new one is not started (`pending`): the screen retries it
//     (retryMpRoomCreate, the same id and settings) or the player gives it up (dropMpRoomCreate);
//   - it goes when mp-api answers the room (`created`), when mp-api certainly made none (`legacy`, a
//     refusal with `noRoom`), when the player gives it up, and a day after it started: a room is long
//     over by then (a lobby starts by itself after 5 minutes), so a new one is no second live room.
//     A write or a removal touches only its own row: no call ever drops another tab's request;
//   - tabs: every call (startMpRoomCreate, retryMpRoomCreate, dropMpRoomCreate) runs whole under one
//     Web Lock per account (`navigator.locks`), from the first read to the removal after mp-api's
//     answer, the request on the wire included. Two tabs never interleave, even in two processes:
//     the second one answers `pending` (the first one's request is on record: it committed before
//     the send) or sends only after the first one is done. The lock goes when the call ends or the
//     tab goes, and a call has a bound: every wait inside it has its deadline (the store
//     MP_ROOM_CREATE_STORE_TIMEOUT_MS, the session MP_ROOM_CREATE_SESSION_TIMEOUT_MS, mp-api its
//     timeout per try), so a holder lets the lock go within MP_ROOM_CREATE_HOLD_MAX_MS, and the next
//     one waits at most MP_ROOM_CREATE_LOCK_WAIT_MS, longer than that. An answer that comes after its
//     deadline does nothing: a late session sends nothing, a late store answer is not read (a write
//     the store could still abort is aborted). Without Web Locks the record cannot be guarded: no DO
//     create starts (`legacy`, `no-lock`, when the account has no request on record), a request on
//     record is not sent again (`uncertain`, `no-lock`: never a legacy create), and the player can
//     still give it up. A lock that fails or does not come in time sends nothing
//     (`storage-lock-failed`: a refusal of a new room, `uncertain` for a retry).
// The store fails closed: a request that was certainly not recorded is not sent (`legacy`,
// `no-storage`, as a browser without IndexedDB, where nothing can be on record); a store that cannot
// be read, or a write that may have landed without an answer, sends nothing and allows no legacy
// create (`refused`, `storage-failed`): a request on record may have a room. Only a browser with no
// IndexedDB at all (`indexedDB` not defined) has no record: an IndexedDB that does not open, whatever
// the error (a lost connection, a quota, a refusal, a newer version), may hold a committed request,
// so it is a store that fails, never an empty one (no send, no removal, no legacy create; a later
// call opens it again and finds the request).
// Nothing secret is stored (no token, no ticket) and nothing is logged.
import {
  MP_API_REQUEST_TIMEOUT_MS,
  MP_API_RETRY_DELAYS_MS,
  createMpRoom,
  mpRoomCreateAllowed,
  type MpApiDeps,
  type MpRoomCreateInput,
  type MpRoomCreateResult,
} from './mpRoomApi'
import { scopedStorageKey } from './storageScope'

// The prefix of the name of the account's Web Lock (mpRoomCreateLockName).
export const MP_ROOM_CREATE_PENDING_KEY = '38-0:mp-room-create:v1'
// The IndexedDB database of the record, and its store (one row per request, keyed by account and id).
export const MP_ROOM_CREATE_DB_NAME = '38-0-mp-room-create'
export const MP_ROOM_CREATE_DB_STORE = 'requests'
const MP_ROOM_CREATE_DB_VERSION = 1
// Past this, a request no longer blocks a new room (see above).
export const MP_ROOM_CREATE_PENDING_MAX_AGE_MS = 24 * 60 * 60_000
// The longest a store call (open included) may take before it counts as failed.
export const MP_ROOM_CREATE_STORE_TIMEOUT_MS = 3_000
// This module's own deadline over a store call, a little later than the store's (which aborts what
// it can first): a store that never answers still ends the call.
const STORE_DEADLINE_MS = MP_ROOM_CREATE_STORE_TIMEOUT_MS + 250
// The longest wait for the session inside the lock.
export const MP_ROOM_CREATE_SESSION_TIMEOUT_MS = 5_000
// The longest a call holds the account's lock: four store calls (the read, the clean-up of day-old
// rows, the write, the removal), the session twice (a start reads it before the write, and again
// for the token), and createMpRoom's tries with the delays between them.
export const MP_ROOM_CREATE_HOLD_MAX_MS =
  4 * STORE_DEADLINE_MS +
  2 * MP_ROOM_CREATE_SESSION_TIMEOUT_MS +
  (MP_API_RETRY_DELAYS_MS.length + 1) * MP_API_REQUEST_TIMEOUT_MS +
  MP_API_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
// The longest wait for the account's lock: more than a holder's whole call.
export const MP_ROOM_CREATE_LOCK_WAIT_MS = 60_000

const CLIENT_REQUEST_ID = /^[a-z0-9:_-]{8,96}$/

export type MpRoomCreateSettings = Omit<MpRoomCreateInput, 'clientRequestId'>

export interface MpRoomCreatePending {
  userId: string
  clientRequestId: string
  settings: MpRoomCreateSettings
  startedAt: number
}

export interface MpRoomCreateSession {
  userId: string
  accessToken: string
}

// Why a store call failed (a browser without a store has none: see storeOf):
//   - `failed`: the call certainly changed nothing (an open that failed, an error, a full disk, a
//     read or an aborted write without an answer in time). It proves nothing of the rows already
//     there: a read that failed is never an empty record;
//   - `unknown`: a write without an answer in time that the store could no longer abort: it may
//     have landed.
export type MpRoomCreateStoreFailure = 'failed' | 'unknown'

export class MpRoomCreateStoreError extends Error {
  readonly failure: MpRoomCreateStoreFailure
  constructor(failure: MpRoomCreateStoreFailure) {
    super(`mp-room-create-store-${failure}`)
    this.name = 'MpRoomCreateStoreError'
    this.failure = failure
  }
}

// The record's storage. Every call rejects with an MpRoomCreateStoreError when it fails.
export interface MpRoomCreateStore {
  // The account's rows, as stored (the module checks them).
  list(userId: string): Promise<unknown[]>
  // Writes one request; resolves only once it is committed (every tab reads it from then on).
  put(pending: MpRoomCreatePending): Promise<void>
  // Removes one request of the account (none there: resolves too).
  remove(userId: string, clientRequestId: string): Promise<void>
}

// The part of the Web Locks API (navigator.locks) this module uses.
export interface MpRoomCreateLocks {
  request<T>(name: string, options: { mode: 'exclusive'; signal: AbortSignal }, callback: () => Promise<T>): Promise<T>
}

export interface MpRoomCreateRequestDeps extends Omit<MpApiDeps, 'accessToken'> {
  // The account signed in now and its access token, or null.
  session: () => Promise<MpRoomCreateSession | null>
  // The browser's IndexedDB by default; null: a browser without a store.
  store?: MpRoomCreateStore | null
  // navigator.locks by default; null: a browser without Web Locks.
  locks?: MpRoomCreateLocks | null
  now?: () => number
  newRequestId?: () => string
}

export type MpRoomCreateRequestResult =
  // createMpRoom's answer, and the request still on record after it (null: none left).
  | (MpRoomCreateResult & { pending: MpRoomCreatePending | null })
  // A new room was asked while an earlier request may have one: nothing was sent.
  | { kind: 'pending'; pending: MpRoomCreatePending }
  // Another account is signed in than the one that asked: nothing was sent.
  | { kind: 'account-changed'; pending: MpRoomCreatePending | null }

export function mpRoomCreatePendingKey(userId: string): string {
  return scopedStorageKey(MP_ROOM_CREATE_PENDING_KEY, userId)
}

// The name of the account's Web Lock.
export function mpRoomCreateLockName(userId: string): string {
  return `${mpRoomCreatePendingKey(userId)}:lock`
}

function storeError(error: unknown, fallback: MpRoomCreateStoreFailure): MpRoomCreateStoreError {
  return error instanceof MpRoomCreateStoreError ? error : new MpRoomCreateStoreError(fallback)
}

// The record in IndexedDB. Every call opens (once per page) and runs one transaction, and answers
// within `timeoutMs`: past it, a write still running is aborted (`failed`: it wrote nothing), or
// counts as `unknown` when it can no longer be aborted (it is committing). A write asks for strict
// durability (on disk before it completes) where the browser supports it.
export function indexedDbMpRoomCreateStore(
  factory: IDBFactory | null | undefined = defaultIndexedDb(),
  timeoutMs = MP_ROOM_CREATE_STORE_TIMEOUT_MS,
): MpRoomCreateStore | null {
  if (!factory) return null
  let opening: Promise<IDBDatabase> | null = null
  const open = (): Promise<IDBDatabase> => {
    if (opening) return opening
    const attempt = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest
      try {
        request = factory.open(MP_ROOM_CREATE_DB_NAME, MP_ROOM_CREATE_DB_VERSION)
      } catch {
        // Even a refusal at once (a SecurityError, an InvalidStateError) can come to a browser that
        // holds the database (storage blocked after it was written): it proves no empty record.
        reject(new MpRoomCreateStoreError('failed'))
        return
      }
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(MP_ROOM_CREATE_DB_STORE)) {
          db.createObjectStore(MP_ROOM_CREATE_DB_STORE, { keyPath: ['userId', 'clientRequestId'] }).createIndex('userId', 'userId')
        }
      }
      request.onsuccess = () => {
        const db = request.result
        const forget = () => {
          if (opening === attempt) opening = null
        }
        // Another page upgrades the database: let it, and open again next time.
        db.onversionchange = () => {
          db.close()
          forget()
        }
        db.onclose = forget
        // An open that answers after its call gave up is still the page's connection.
        resolve(db)
      }
      // An open that fails (a newer version, a lost connection, a quota, an abort...) opened
      // nothing and wrote nothing, and the database may hold rows: `failed`. The next call opens
      // again.
      request.onerror = () => reject(new MpRoomCreateStoreError('failed'))
    })
    opening = attempt
    attempt.catch(() => {
      if (opening === attempt) opening = null
    })
    return attempt
  }

  const run = <T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest | null, read: (request: IDBRequest | null) => T): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      let settled = false
      let tx: IDBTransaction | null = null
      const finish = (done: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        done()
      }
      const timer = setTimeout(() => {
        // No answer in time. A transaction that never started, a read, or a write that can still be
        // aborted changed nothing; a write that cannot be aborted any more is committing.
        let failure: MpRoomCreateStoreFailure = 'failed'
        if (tx && mode === 'readwrite') {
          try {
            tx.abort()
          } catch {
            failure = 'unknown'
          }
        }
        finish(() => reject(new MpRoomCreateStoreError(failure)))
      }, timeoutMs)
      open().then(
        (db) => {
          // A call that already gave up starts no transaction.
          if (settled) return
          let request: IDBRequest | null
          try {
            tx = mode === 'readwrite' ? db.transaction(MP_ROOM_CREATE_DB_STORE, mode, { durability: 'strict' }) : db.transaction(MP_ROOM_CREATE_DB_STORE, mode)
            request = act(tx.objectStore(MP_ROOM_CREATE_DB_STORE))
          } catch {
            try {
              tx?.abort()
            } catch {
              // Already over: it wrote nothing (no request was made in it).
            }
            finish(() => reject(new MpRoomCreateStoreError('failed')))
            return
          }
          tx.oncomplete = () => finish(() => resolve(read(request)))
          // A failed request aborts its transaction (and a full disk aborts the commit).
          tx.onabort = () => finish(() => reject(new MpRoomCreateStoreError('failed')))
        },
        (error) => finish(() => reject(storeError(error, 'failed'))),
      )
    })

  return {
    list: (userId) => run('readonly', (store) => store.index('userId').getAll(userId), (request) => {
      const rows: unknown = request?.result
      return Array.isArray(rows) ? rows : []
    }),
    put: (pending) => run('readwrite', (store) => store.put(pending), () => undefined),
    remove: (userId, clientRequestId) => run('readwrite', (store) => store.delete([userId, clientRequestId]), () => undefined),
  }
}

// The browser's IndexedDB; null only when it has none at all. One that throws when it is read
// (storage blocked) may still hold the database: a factory whose every open fails (`failed`).
function defaultIndexedDb(): IDBFactory | null {
  try {
    return typeof indexedDB === 'undefined' ? null : indexedDB
  } catch {
    return BLOCKED_INDEXED_DB
  }
}

const BLOCKED_INDEXED_DB = {
  open: () => {
    throw new DOMException('indexedDB blocked', 'SecurityError')
  },
} as unknown as IDBFactory

let pageStore: MpRoomCreateStore | null | undefined

function storeOf(deps: Pick<MpRoomCreateRequestDeps, 'store'>): MpRoomCreateStore | null {
  if (deps.store !== undefined) return deps.store
  if (pageStore === undefined) pageStore = indexedDbMpRoomCreateStore()
  return pageStore
}

function defaultRequestId(): string {
  return `room:${crypto.randomUUID()}`
}

function defaultLocks(): MpRoomCreateLocks | null {
  try {
    return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null
  } catch {
    return null
  }
}

// `promise`'s outcome, or `late`'s (its value, or what it throws) when it does not come within `ms`;
// what `promise` gives after that is dropped.
function within<T, L>(promise: Promise<T>, ms: number, late: () => L): Promise<T | L> {
  return new Promise<T | L>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      settled = true
      try {
        resolve(late())
      } catch (error) {
        reject(error)
      }
    }, ms)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

// A store call within this module's deadline: no answer in time is `failed` for a read and `unknown`
// for a write (it may land later).
function storeCall<T>(call: () => Promise<T>, write: boolean): Promise<T> {
  const lateFailure: MpRoomCreateStoreFailure = write ? 'unknown' : 'failed'
  let promise: Promise<T>
  try {
    promise = call()
  } catch (error) {
    return Promise.reject(storeError(error, write ? 'unknown' : 'failed'))
  }
  return within(promise, STORE_DEADLINE_MS, () => {
    throw new MpRoomCreateStoreError(lateFailure)
  }).then(
    (value) => value as T,
    (error: unknown) => {
      throw storeError(error, write ? 'unknown' : 'failed')
    },
  )
}

const SESSION_TIMED_OUT = Symbol('session-timed-out')

// The session within its deadline: SESSION_TIMED_OUT when it does not come in time (a late one is
// dropped), null when there is none or it fails.
function sessionWithin(deps: Pick<MpRoomCreateRequestDeps, 'session'>): Promise<MpRoomCreateSession | null | typeof SESSION_TIMED_OUT> {
  let promise: Promise<MpRoomCreateSession | null>
  try {
    promise = deps.session().catch(() => null)
  } catch {
    return Promise.resolve(null)
  }
  return within(promise, MP_ROOM_CREATE_SESSION_TIMEOUT_MS, () => SESSION_TIMED_OUT)
}

function own(row: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(row, key) ? row[key] : undefined
}

function settingsOf(value: unknown): MpRoomCreateSettings | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const competition = own(row, 'competition')
  const visibility = own(row, 'visibility')
  const capacity = own(row, 'capacity')
  if (typeof competition !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(competition)) return null
  if (visibility !== 'public' && visibility !== 'private') return null
  if (typeof capacity !== 'number' || !Number.isSafeInteger(capacity) || capacity < 1 || capacity > 256) return null
  const settings: MpRoomCreateSettings = { competition, visibility, capacity }
  const formationId = own(row, 'formationId')
  if (typeof formationId === 'string' && formationId.length <= 32) settings.formationId = formationId
  if (own(row, 'stars') === true) settings.stars = true
  const playStyle = own(row, 'playStyle')
  if (playStyle === 'defensive' || playStyle === 'offensive') settings.playStyle = playStyle
  const speed = own(row, 'speed')
  if (speed === 'normal' || speed === 'fast') settings.speed = speed
  if (own(row, 'encyclopedia') === true) settings.encyclopedia = true
  const clientPlatform = own(row, 'clientPlatform')
  if (typeof clientPlatform === 'string' && clientPlatform.length <= 32) settings.clientPlatform = clientPlatform
  const clientStoreVersion = own(row, 'clientStoreVersion')
  if (typeof clientStoreVersion === 'string' && clientStoreVersion.length <= 32) settings.clientStoreVersion = clientStoreVersion
  return settings
}

function pendingOf(value: unknown, userId: string): MpRoomCreatePending | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const clientRequestId = own(row, 'clientRequestId')
  const startedAt = own(row, 'startedAt')
  const settings = settingsOf(own(row, 'settings'))
  if (own(row, 'userId') !== userId) return null
  if (typeof clientRequestId !== 'string' || !CLIENT_REQUEST_ID.test(clientRequestId)) return null
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt) || !settings) return null
  return { userId, clientRequestId, settings, startedAt }
}

interface AccountRecord {
  // The account's requests that may have a room, oldest first.
  live: MpRoomCreatePending[]
  // The ids of the account's requests a day old or more.
  old: string[]
}

// The account's record. A store that is not there holds nothing; one that fails rejects (a failed
// read is never an empty record).
async function readRecord(store: MpRoomCreateStore | null, userId: string, now: number): Promise<AccountRecord> {
  if (!store) return { live: [], old: [] }
  const rows = await storeCall(() => store.list(userId), false)
  const seen = new Set<string>()
  const live: MpRoomCreatePending[] = []
  const old: string[] = []
  for (const row of rows) {
    const pending = pendingOf(row, userId)
    if (!pending || seen.has(pending.clientRequestId)) continue
    seen.add(pending.clientRequestId)
    if (now - pending.startedAt >= MP_ROOM_CREATE_PENDING_MAX_AGE_MS) old.push(pending.clientRequestId)
    else live.push(pending)
  }
  live.sort((a, b) => a.startedAt - b.startedAt)
  return { live, old }
}

function newest(list: MpRoomCreatePending[]): MpRoomCreatePending | null {
  return list.length > 0 ? list[list.length - 1] : null
}

// The newest request of the account that may have a room, or null (no account, or a store that
// cannot be read: null; a start then reads again and refuses).
export async function loadMpRoomCreatePending(
  userId: string | null,
  deps: Pick<MpRoomCreateRequestDeps, 'store' | 'now'> = {},
): Promise<MpRoomCreatePending | null> {
  if (!userId) return null
  try {
    return newest((await readRecord(storeOf(deps), userId, (deps.now ?? Date.now)())).live)
  } catch {
    return null
  }
}

type Locked<T> = { ok: true; value: T } | { ok: false; error: 'no-lock' | 'storage-lock-failed' }

// Runs `run` under the account's lock. Nothing of `run` happens outside it: the record is read,
// written, sent and updated by one holder at a time.
async function underLock<T>(deps: Pick<MpRoomCreateRequestDeps, 'locks'>, userId: string, run: () => Promise<T>): Promise<Locked<T>> {
  const locks = deps.locks !== undefined ? deps.locks : defaultLocks()
  if (!locks) return { ok: false, error: 'no-lock' }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MP_ROOM_CREATE_LOCK_WAIT_MS)
  let entered = false
  try {
    const value = await locks.request(mpRoomCreateLockName(userId), { mode: 'exclusive', signal: controller.signal }, async () => {
      entered = true
      clearTimeout(timer)
      return run()
    })
    return { ok: true, value }
  } catch (error) {
    // An error of the call itself is a bug: it goes up. A lock that failed or did not come:
    // nothing was read, written or sent.
    if (entered) throw error
    return { ok: false, error: 'storage-lock-failed' }
  } finally {
    clearTimeout(timer)
  }
}

// Whether the request is off the record (a store that is not there holds nothing).
async function forget(store: MpRoomCreateStore | null, userId: string, clientRequestId: string): Promise<boolean> {
  if (!store) return true
  try {
    await storeCall(() => store.remove(userId, clientRequestId), true)
    return true
  } catch {
    return false
  }
}

// The player gives up this request (the room it may have is not asked again). Whether it is off
// the record: false when the lock or the store failed (the request stays).
export async function dropMpRoomCreate(
  userId: string,
  clientRequestId: string,
  deps: Pick<MpRoomCreateRequestDeps, 'store' | 'locks'> = {},
): Promise<boolean> {
  const store = storeOf(deps)
  const locked = await underLock(deps, userId, () => forget(store, userId, clientRequestId))
  if (locked.ok) return locked.value
  // A browser without Web Locks writes no new request (see the header), and a removal touches only
  // its own row: it cannot erase another tab's.
  return locked.error === 'no-lock' ? forget(store, userId, clientRequestId) : false
}

// Sends the request and updates the record, under the call's lock. The token comes from a session
// read now, within its deadline, and only when it is the request's own account.
async function send(
  deps: MpRoomCreateRequestDeps,
  pending: MpRoomCreatePending,
  recovery: boolean,
): Promise<MpRoomCreateRequestResult> {
  const store = storeOf(deps)
  let otherAccount = false
  let timedOut = false
  const accessToken = async () => {
    const current = await sessionWithin(deps)
    if (current === SESSION_TIMED_OUT) {
      timedOut = true
      return null
    }
    if (!current) return null
    if (current.userId !== pending.userId) {
      otherAccount = true
      return null
    }
    return current.accessToken
  }
  const answer = await createMpRoom({ ...pending.settings, clientRequestId: pending.clientRequestId }, { ...deps, accessToken }, { recovery })
  // A session that did not come in time sent nothing: say so. A fresh request is refused (nothing
  // left, so no room of it anywhere, and no legacy create while the session hangs); a recovery stays
  // uncertain.
  const result: MpRoomCreateResult = !timedOut
    ? answer
    : answer.kind === 'legacy'
      ? { kind: 'refused', error: 'session-timeout', noRoom: true }
      : answer.kind === 'uncertain'
        ? { kind: 'uncertain', error: 'session-timeout' }
        : answer
  if (result.kind === 'created' || result.kind === 'legacy' || (result.kind === 'refused' && result.noRoom)) {
    const forgotten = await forget(store, pending.userId, pending.clientRequestId)
    // A fresh request that found another account signed in sent nothing: no legacy create for it.
    if (result.kind === 'legacy' && otherAccount) return { kind: 'account-changed', pending: forgotten ? null : pending }
    if (!forgotten) {
      // Still on record: a later retry would ask mp-api for this id again, which would make the
      // room. So no legacy create beside it: the player tries again (or gives the request up).
      if (result.kind === 'legacy') return { kind: 'uncertain', error: 'storage-failed', pending }
      return { ...result, pending }
    }
    return { ...result, pending: null }
  }
  return { ...result, pending }
}

// What a start does before it writes: a request on record answers `pending`; the switch off, no
// session (or none in time), another account or bad settings answer without a write; else the
// request to record.
async function prepare(
  userId: string,
  settings: MpRoomCreateSettings,
  deps: MpRoomCreateRequestDeps,
  now: number,
): Promise<{ result: MpRoomCreateRequestResult } | { pending: MpRoomCreatePending }> {
  const store = storeOf(deps)
  let record: AccountRecord
  try {
    record = await readRecord(store, userId, now)
  } catch {
    // A request on record may have a room: no DO create, no legacy create.
    return { result: { kind: 'refused', error: 'storage-failed', pending: null } }
  }
  const last = newest(record.live)
  if (last) return { result: { kind: 'pending', pending: last } }
  // Rows a day old are cleaned up on the way (a failure leaves them: they block nothing).
  if (store && record.old.length > 0) {
    await Promise.all(record.old.map((id) => forget(store, userId, id)))
  }
  if (!(deps.allowed ?? mpRoomCreateAllowed)()) return { result: { kind: 'legacy', reason: 'flag-off', pending: null } }
  const session = await sessionWithin(deps)
  if (session === SESSION_TIMED_OUT) return { result: { kind: 'refused', error: 'session-timeout', noRoom: true, pending: null } }
  if (!session) return { result: { kind: 'legacy', reason: 'no-session', pending: null } }
  if (session.userId !== userId) return { result: { kind: 'account-changed', pending: null } }
  // What is sent is what a reload reads back: the same body on every try.
  const clean = settingsOf(settings)
  if (!clean) return { result: { kind: 'refused', error: 'invalid-room', noRoom: true, pending: null } }
  return { pending: { userId, clientRequestId: (deps.newRequestId ?? defaultRequestId)(), settings: clean, startedAt: now } }
}

// A new room for this account. With a request on record that may have a room, nothing is sent
// (`pending`). With the switch off, no session or no store, nothing is recorded or sent (`legacy`).
export async function startMpRoomCreate(
  userId: string,
  settings: MpRoomCreateSettings,
  deps: MpRoomCreateRequestDeps,
): Promise<MpRoomCreateRequestResult> {
  const store = storeOf(deps)
  const now = (deps.now ?? Date.now)()
  // The whole start under the account's lock: no other tab reads or writes the record between this
  // check and the write, nor while the request is on the wire.
  const locked = await underLock<MpRoomCreateRequestResult>(deps, userId, async () => {
    const ready = await prepare(userId, settings, deps, now)
    if ('result' in ready) return ready.result
    if (!store) return { kind: 'legacy', reason: 'no-storage', pending: null }
    try {
      await storeCall(() => store.put(ready.pending), true)
    } catch (error) {
      // Certainly not written (an open that failed too), and the read just before, under the lock,
      // found no request: nothing is on record, so the legacy runtime creates the room.
      // Maybe written: it may be on record later, and a retry would send it: no create of any kind.
      const failure = error instanceof MpRoomCreateStoreError ? error.failure : 'unknown'
      if (failure === 'unknown') return { kind: 'refused', error: 'storage-failed', pending: null }
      return { kind: 'legacy', reason: 'no-storage', pending: null }
    }
    return send(deps, ready.pending, false)
  })
  if (locked.ok) return locked.value
  if (locked.error === 'storage-lock-failed') return { kind: 'refused', error: 'storage-lock-failed', pending: null }
  // No Web Locks: the record cannot be guarded, so no DO create starts (a request on record still
  // answers `pending`).
  let record: AccountRecord
  try {
    record = await readRecord(store, userId, now)
  } catch {
    return { kind: 'refused', error: 'storage-failed', pending: null }
  }
  const last = newest(record.live)
  if (last) return { kind: 'pending', pending: last }
  if (!(deps.allowed ?? mpRoomCreateAllowed)()) return { kind: 'legacy', reason: 'flag-off', pending: null }
  return { kind: 'legacy', reason: 'no-lock', pending: null }
}

// Asks mp-api again for the room of a request on record (the account's newest, or the one named),
// with its own id and settings, as a recovery. Nothing on record: null, nothing is sent. Without the
// lock, or with a store that cannot be read, nothing is sent either: `uncertain` (the request stays).
export async function retryMpRoomCreate(
  userId: string,
  deps: MpRoomCreateRequestDeps,
  clientRequestId?: string,
): Promise<MpRoomCreateRequestResult | null> {
  const store = storeOf(deps)
  const now = () => (deps.now ?? Date.now)()
  const pick = (list: MpRoomCreatePending[]) => (clientRequestId ? list.find((item) => item.clientRequestId === clientRequestId) : newest(list)) ?? null
  const unread: MpRoomCreateRequestResult = { kind: 'uncertain', error: 'storage-failed', pending: null }
  // The read, the send and the update under the account's lock, as a start.
  const locked = await underLock(deps, userId, async (): Promise<MpRoomCreateRequestResult | null> => {
    let record: AccountRecord
    try {
      record = await readRecord(store, userId, now())
    } catch {
      return unread
    }
    const pending = pick(record.live)
    return pending ? send(deps, pending, true) : null
  })
  if (locked.ok) return locked.value
  let record: AccountRecord
  try {
    record = await readRecord(store, userId, now())
  } catch {
    return { ...unread, error: locked.error }
  }
  const onRecord = pick(record.live)
  return onRecord ? { kind: 'uncertain', error: locked.error, pending: onRecord } : null
}

export function resetMpRoomCreateStoreForTests(): void {
  pageStore = undefined
}
