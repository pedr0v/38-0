// The IndexedDB store of the room-create record (indexedDbMpRoomCreateStore, src/mpRoomCreateRequest.ts):
// one row per request keyed by account and id, a write that resolves only once committed (another
// connection reads it from then on), and every call answers in time: a write it can still abort is
// aborted (`failed`, nothing written), one it cannot is `unknown`. Real IndexedDB semantics from
// fake-indexeddb (transactions on the same store run one after the other).
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MP_ROOM_CREATE_DB_NAME,
  MP_ROOM_CREATE_DB_STORE,
  MP_ROOM_CREATE_STORE_TIMEOUT_MS,
  MpRoomCreateStoreError,
  indexedDbMpRoomCreateStore,
  type MpRoomCreatePending,
  type MpRoomCreateStore,
} from '../src/mpRoomCreateRequest'

const ANA = '11111111-1111-4111-8111-111111111111'
const BIA = '22222222-2222-4222-8222-222222222222'
const NOW = Date.parse('2026-11-27T21:00:00.000Z')
const request = (userId: string, id: string): MpRoomCreatePending => ({ userId, clientRequestId: id, settings: { competition: 'brasileirao', visibility: 'public', capacity: 20 }, startedAt: NOW })

function storeOf(factory: IDBFactory, timeoutMs?: number): MpRoomCreateStore {
  const store = indexedDbMpRoomCreateStore(factory, timeoutMs)
  if (!store) throw new Error('no store')
  return store
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
    return 'resolved'
  } catch (error) {
    return error instanceof MpRoomCreateStoreError ? error.failure : `other: ${String(error)}`
  }
}

// Holds a read-write transaction on the store open (a request after another) until `release()`:
// every other write on the store waits behind it, as behind a slow commit.
async function blockWrites(factory: IDBFactory): Promise<() => Promise<void>> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = factory.open(MP_ROOM_CREATE_DB_NAME, 1)
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  const tx = db.transaction(MP_ROOM_CREATE_DB_STORE, 'readwrite')
  const store = tx.objectStore(MP_ROOM_CREATE_DB_STORE)
  let holding = true
  const spin = () => {
    const get = store.get([ANA, 'room:none0000'])
    get.onsuccess = () => {
      if (holding) spin()
    }
  }
  spin()
  const done = new Promise<void>((resolve) => { tx.oncomplete = () => resolve() })
  return async () => {
    holding = false
    await done
    db.close()
  }
}

describe('the IndexedDB store of the room-create record', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps one row per request of each account, reads only the account\'s own, and removes one row at a time', async () => {
    const factory = new IDBFactory()
    const store = storeOf(factory)
    await store.put(request(ANA, 'room:ana00001'))
    await store.put(request(ANA, 'room:ana00002'))
    await store.put(request(BIA, 'room:bia00001'))
    // The same request written again is the same row.
    await store.put(request(ANA, 'room:ana00001'))
    expect(await store.list(ANA)).toEqual([request(ANA, 'room:ana00001'), request(ANA, 'room:ana00002')])
    expect(await store.list(BIA)).toEqual([request(BIA, 'room:bia00001')])
    await store.remove(ANA, 'room:ana00001')
    // Removing a row that is not there, or another account's id under this one, changes nothing.
    await store.remove(ANA, 'room:bia00001')
    await store.remove(ANA, 'room:none0000')
    expect(await store.list(ANA)).toEqual([request(ANA, 'room:ana00002')])
    expect(await store.list(BIA)).toEqual([request(BIA, 'room:bia00001')])
  })

  it('a write resolves once committed: another connection (another tab) reads it right then, and a removal the same way', async () => {
    const factory = new IDBFactory()
    const tab = storeOf(factory)
    const otherTab = storeOf(factory)
    await tab.put(request(ANA, 'room:ana00001'))
    expect(await otherTab.list(ANA)).toEqual([request(ANA, 'room:ana00001')])
    await otherTab.remove(ANA, 'room:ana00001')
    expect(await tab.list(ANA)).toEqual([])
  })

  it('asks for strict durability on its writes (on disk before they complete), not on its reads', async () => {
    const factory = new IDBFactory()
    const store = storeOf(factory)
    await store.list(ANA)
    const db = await new Promise<IDBDatabase>((resolve) => {
      const open = factory.open(MP_ROOM_CREATE_DB_NAME, 1)
      open.onsuccess = () => resolve(open.result)
    })
    const proto = Object.getPrototypeOf(db) as IDBDatabase
    db.close()
    const spy = vi.spyOn(proto, 'transaction')
    try {
      await store.put(request(ANA, 'room:ana00001'))
      await store.list(ANA)
      await store.remove(ANA, 'room:ana00001')
      expect(spy.mock.calls.map((call) => [call[1], call[2]])).toEqual([
        ['readwrite', { durability: 'strict' }],
        ['readonly', undefined],
        ['readwrite', { durability: 'strict' }],
      ])
    } finally {
      spy.mockRestore()
    }
  })

  it('no IndexedDB at all: no store; an IndexedDB that does not open is never an empty record: `failed` for every call, whatever the error', async () => {
    expect(indexedDbMpRoomCreateStore(null)).toBeNull()
    // A refusal at once, as a browser that blocks storage after the database was written.
    for (const name of ['SecurityError', 'InvalidStateError', 'UnknownError']) {
      const throwing = { open: () => { throw new DOMException('denied', name) } } as unknown as IDBFactory
      const store = storeOf(throwing)
      expect(await failure(store.list(ANA))).toBe('failed')
      expect(await failure(store.put(request(ANA, 'room:ana00001')))).toBe('failed')
      expect(await failure(store.remove(ANA, 'room:ana00001'))).toBe('failed')
    }
    // An error event of the open (a lost connection, an abort, a quota, a refusal, a newer version).
    for (const name of ['UnknownError', 'AbortError', 'QuotaExceededError', 'InvalidStateError', 'SecurityError', 'VersionError', undefined]) {
      const erroring = {
        open: () => {
          const request = {} as IDBOpenDBRequest
          Object.defineProperty(request, 'error', { value: name ? new DOMException('open failed', name) : null })
          setTimeout(() => request.onerror?.(new Event('error')))
          return request
        },
      } as unknown as IDBFactory
      const store = storeOf(erroring)
      expect(await failure(store.list(ANA))).toBe('failed')
      expect(await failure(store.put(request(ANA, 'room:ana00001')))).toBe('failed')
      expect(await failure(store.remove(ANA, 'room:ana00001'))).toBe('failed')
    }
  })

  it('a database that holds a committed request and then fails to open: the read fails (never `[]`), the row stays, and the next call opens again and reads it', async () => {
    const real = new IDBFactory()
    await storeOf(real).put(request(ANA, 'room:ana00001'))
    let failWith: string | null = 'UnknownError'
    let opens = 0
    const flaky = {
      open: (name: string, version: number) => {
        opens += 1
        if (!failWith) return real.open(name, version)
        const request = {} as IDBOpenDBRequest
        Object.defineProperty(request, 'error', { value: new DOMException('connection lost', failWith) })
        setTimeout(() => request.onerror?.(new Event('error')))
        return request
      },
    } as unknown as IDBFactory
    const store = storeOf(flaky)
    for (const name of ['UnknownError', 'AbortError']) {
      failWith = name
      expect(await failure(store.list(ANA))).toBe('failed')
      expect(await failure(store.remove(ANA, 'room:ana00001'))).toBe('failed')
    }
    failWith = null
    expect(await store.list(ANA)).toEqual([request(ANA, 'room:ana00001')])
    expect(opens).toBe(5)
  })

  it('the browser\'s IndexedDB that throws when it is read (storage blocked) is a store whose every call fails, not a browser without one', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, get: () => { throw new DOMException('blocked', 'SecurityError') } })
    try {
      const store = indexedDbMpRoomCreateStore()
      expect(store).not.toBeNull()
      expect(await failure(store!.list(ANA))).toBe('failed')
      expect(await failure(store!.put(request(ANA, 'room:ana00001')))).toBe('failed')
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'indexedDB', descriptor)
      else delete (globalThis as { indexedDB?: unknown }).indexedDB
    }
    if (typeof indexedDB === 'undefined') expect(indexedDbMpRoomCreateStore()).toBeNull()
  })

  it('a write that fails aborts its transaction and writes nothing (`failed`)', async () => {
    const factory = new IDBFactory()
    const store = storeOf(factory)
    // A row without its key (as a write the browser refuses): the request throws, nothing lands.
    expect(await failure(store.put({ ...request(ANA, 'room:ana00001'), clientRequestId: undefined } as unknown as MpRoomCreatePending))).toBe('failed')
    expect(await store.list(ANA)).toEqual([])
  })

  it('a write that does not commit in time is aborted: `failed`, and it never lands (the transaction behind a slow one)', async () => {
    const factory = new IDBFactory()
    const store = storeOf(factory, 50)
    await store.list(ANA)
    const release = await blockWrites(factory)
    expect(await failure(store.put(request(ANA, 'room:ana00001')))).toBe('failed')
    expect(await failure(store.remove(ANA, 'room:ana00001'))).toBe('failed')
    await release()
    expect(await storeOf(factory).list(ANA)).toEqual([])
  })

  it('an open that does not answer in time is `failed` for every call, and a late open starts no transaction for a call that gave up', async () => {
    const real = new IDBFactory()
    let pending: IDBOpenDBRequest | null = null
    const slow = {
      open: (name: string, version: number) => {
        const request = {} as IDBOpenDBRequest
        pending = request
        // The real open, answered only when the test says so.
        const inner = real.open(name, version)
        inner.onupgradeneeded = () => {
          Object.defineProperty(request, 'result', { value: inner.result, configurable: true })
          request.onupgradeneeded?.(new Event('upgradeneeded') as IDBVersionChangeEvent)
        }
        inner.onsuccess = () => {
          Object.defineProperty(request, 'result', { value: inner.result, configurable: true })
          ;(request as unknown as { answer: () => void }).answer = () => request.onsuccess?.(new Event('success'))
        }
        return request
      },
    } as unknown as IDBFactory
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const store = storeOf(slow)
    const put = failure(store.put(request(ANA, 'room:ana00001')))
    await vi.advanceTimersByTimeAsync(MP_ROOM_CREATE_STORE_TIMEOUT_MS)
    expect(await put).toBe('failed')
    vi.useRealTimers()
    // The open answers now: the call that gave up writes nothing, and the next call uses the
    // connection.
    await vi.waitFor(() => expect((pending as unknown as { answer?: () => void }).answer).toBeTypeOf('function'))
    ;(pending as unknown as { answer: () => void }).answer()
    expect(await store.list(ANA)).toEqual([])
    await store.put(request(ANA, 'room:ana00002'))
    expect(await storeOf(real).list(ANA)).toEqual([request(ANA, 'room:ana00002')])
  })

  it('a write it can no longer abort when its time is up (committing) is `unknown`: it may have landed', async () => {
    const tx = {
      objectStore: () => ({ put: () => ({}) }),
      abort: () => { throw new DOMException('committing', 'InvalidStateError') },
      oncomplete: null,
      onabort: null,
    }
    const db = { transaction: () => tx, objectStoreNames: { contains: () => true } }
    const factory = {
      open: () => {
        const request = { result: db } as unknown as IDBOpenDBRequest
        setTimeout(() => request.onsuccess?.(new Event('success')))
        return request
      },
    } as unknown as IDBFactory
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const store = storeOf(factory)
    const put = failure(store.put(request(ANA, 'room:ana00001')))
    const list = failure(store.list(ANA))
    await vi.advanceTimersByTimeAsync(MP_ROOM_CREATE_STORE_TIMEOUT_MS)
    expect(await put).toBe('unknown')
    // A read changes nothing: `failed`.
    expect(await list).toBe('failed')
  })

  it('another page that upgrades the database closes this connection; this older page then reads nothing and writes nothing (`failed`)', async () => {
    const factory = new IDBFactory()
    const store = storeOf(factory)
    await store.put(request(ANA, 'room:ana00001'))
    // A newer page opens version 2: this page lets its connection go instead of blocking it.
    await new Promise<void>((resolve, reject) => {
      const open = factory.open(MP_ROOM_CREATE_DB_NAME, 2)
      open.onsuccess = () => {
        open.result.close()
        resolve()
      }
      open.onerror = () => reject(open.error)
      open.onblocked = () => reject(new Error('blocked'))
    })
    // This page's version is now older than the database's: it cannot read the rows, which may
    // hold a request with a room (`failed`, never an empty record, which would allow a legacy create).
    expect(await failure(store.list(ANA))).toBe('failed')
    expect(await failure(store.put(request(ANA, 'room:ana00002')))).toBe('failed')
  })
})
