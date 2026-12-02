// @vitest-environment jsdom
// What the screen does with a new custom room through the record of mp-api requests
// (src/mpRoomCreateFlow.ts): every answer of the record becomes one outcome, and only `legacy`, a
// proof that mp-api holds no room of the request, lets the legacy create run.
import './dom-setup'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MP_API_RETRY_DELAYS_MS, resetMpRoomCreatesForTests } from '../src/mpRoomApi'
import {
  indexedDbMpRoomCreateStore,
  type MpRoomCreateLocks,
  type MpRoomCreatePending,
  type MpRoomCreateRequestDeps,
  type MpRoomCreateRequestResult,
  type MpRoomCreateSettings,
} from '../src/mpRoomCreateRequest'
import { mpRoomCreateOutcome, giveUpRoomCreate, pendingRoomCreate, retryRoomCreate, startRoomCreate } from '../src/mpRoomCreateFlow'
import { MP_ROOM_CREATE_MARK_KEY, mpRoomCreateAsked } from '../src/mpRoomRoute'
import { scopedStorageKey } from '../src/storageScope'

const transport = vi.hoisted(() => ({ primed: [] as unknown[][] }))
vi.mock('../src/mpRoomTransport', () => ({
  mpRoomAccountSession: async () => null,
  primeMpRoomSocket: async (...args: unknown[]) => { transport.primed.push(args) },
}))

const ANA = '11111111-1111-4111-8111-111111111111'
const TICKET = { ticket: 'test-ticket_0123.sig-ABC_xyz', expiresAt: '2026-11-28T12:00:00.000Z' }
const SETTINGS: MpRoomCreateSettings = { competition: 'brasileirao', visibility: 'public', capacity: 20, formationId: '4-4-2', speed: 'fast' }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const pending = (id: string): MpRoomCreatePending => ({ userId: ANA, clientRequestId: id, settings: SETTINGS, startedAt: 1 })

// One holder at a time (one tab here).
const locks: MpRoomCreateLocks = {
  request: (_name, _options, callback) => callback(),
}

let answers: (() => Response | Promise<Response>)[] = []
let bodies: unknown[] = []
let allowed = true

function deps(over: Partial<MpRoomCreateRequestDeps> = {}): Partial<MpRoomCreateRequestDeps> {
  return {
    session: async () => ({ userId: ANA, accessToken: 'test-access-token_ana' }),
    store: indexedDbMpRoomCreateStore(factory),
    locks,
    allowed: () => allowed,
    sleep: async () => {},
    fetch: (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      const next = answers.shift()
      if (!next) throw new Error('offline')
      return next()
    }) as typeof fetch,
    origin: 'https://mp.test',
    newRequestId: () => 'room:request-0001',
    ...over,
  }
}

let factory: IDBFactory

beforeEach(() => {
  factory = new IDBFactory()
  answers = []
  bodies = []
  allowed = true
  transport.primed = []
  localStorage.clear()
  resetMpRoomCreatesForTests()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the outcome of an answer of the record', () => {
  const cases: { result: MpRoomCreateRequestResult; outcome: ReturnType<typeof mpRoomCreateOutcome> }[] = [
    { result: { kind: 'created', code: 'XYZ2345', created: true, ticket: TICKET, pending: null }, outcome: { kind: 'created', code: 'XYZ2345' } },
    { result: { kind: 'legacy', reason: 'room-runtime-off', pending: null }, outcome: { kind: 'legacy' } },
    // A legacy answer whose request stays on record proves nothing.
    { result: { kind: 'legacy', reason: 'flag-off', pending: pending('room:a-000001') }, outcome: { kind: 'pending', pending: pending('room:a-000001'), error: 'flag-off' } },
    { result: { kind: 'pending', pending: pending('room:b-000001') }, outcome: { kind: 'pending', pending: pending('room:b-000001'), error: null } },
    { result: { kind: 'uncertain', error: 'network', pending: pending('room:c-000001') }, outcome: { kind: 'pending', pending: pending('room:c-000001'), error: 'network' } },
    { result: { kind: 'uncertain', error: 'storage-failed', pending: null }, outcome: { kind: 'blocked', error: 'storage-failed' } },
    { result: { kind: 'uncertain', error: 'no-lock', pending: null }, outcome: { kind: 'blocked', error: 'storage-failed' } },
    { result: { kind: 'refused', error: 'storage-failed', pending: null }, outcome: { kind: 'blocked', error: 'storage-failed' } },
    { result: { kind: 'refused', error: 'storage-lock-failed', pending: null }, outcome: { kind: 'blocked', error: 'storage-lock-failed' } },
    { result: { kind: 'refused', error: 'session-timeout', noRoom: true, pending: null }, outcome: { kind: 'blocked', error: 'session-timeout' } },
    { result: { kind: 'refused', error: 'member-required', noRoom: true, pending: null }, outcome: { kind: 'refused', error: 'member-required' } },
    // A refusal on a retry of a request that may have a room keeps it on screen.
    { result: { kind: 'refused', error: 'create-limit-active', pending: pending('room:d-000001') }, outcome: { kind: 'pending', pending: pending('room:d-000001'), error: 'create-limit-active' } },
    { result: { kind: 'account-changed', pending: null }, outcome: { kind: 'blocked', error: 'account-changed' } },
    { result: { kind: 'account-changed', pending: pending('room:e-000001') }, outcome: { kind: 'pending', pending: pending('room:e-000001'), error: 'account-changed' } },
  ]
  it.each(cases)('$result.kind ($outcome.kind)', ({ result, outcome }) => {
    expect(mpRoomCreateOutcome(result)).toEqual(outcome)
  })

  it('only a result with no request on record and a proof of no room is legacy', () => {
    for (const { result, outcome } of cases) {
      if (outcome.kind === 'legacy') expect(result.kind === 'legacy' && result.pending === null).toBe(true)
    }
  })
})

describe('a create through the record', () => {
  it('created: sends the settings with the platform, opens the socket with the creator ticket, leaves nothing on record', async () => {
    answers = [() => json(200, { ok: true, code: 'XYZ2345', created: true, ...TICKET })]
    const outcome = await startRoomCreate(ANA, SETTINGS, deps())
    expect(outcome).toEqual({ kind: 'created', code: 'XYZ2345' })
    expect(bodies).toEqual([{ ...SETTINGS, clientPlatform: 'web', clientRequestId: 'room:request-0001' }])
    expect(transport.primed).toEqual([['XYZ2345', TICKET, '4-4-2']])
    expect(await pendingRoomCreate(ANA, deps())).toBeNull()
    // The account asked mp-api on this device: a switch turned off still reads its record.
    expect(mpRoomCreateAsked(ANA)).toBe(true)
    expect(localStorage.getItem(scopedStorageKey(MP_ROOM_CREATE_MARK_KEY, ANA))).toBe('1')
  })

  it('room-runtime-off on the first answer is the legacy create', async () => {
    answers = [() => json(404, { ok: false, error: 'room-runtime-off' })]
    expect(await startRoomCreate(ANA, SETTINGS, deps())).toEqual({ kind: 'legacy' })
    expect(transport.primed).toEqual([])
  })

  it('a lost answer is pending, never legacy: retry sends the same request and finds the room; a new create waits', async () => {
    const lost = Array.from({ length: MP_API_RETRY_DELAYS_MS.length + 1 }, () => () => { throw new Error('offline') })
    answers = [...lost]
    const first = await startRoomCreate(ANA, SETTINGS, deps())
    expect(first).toMatchObject({ kind: 'pending', error: 'network', pending: { clientRequestId: 'room:request-0001' } })
    // The switch off now: the request on record still blocks a new room, nothing is sent.
    allowed = false
    bodies = []
    expect(await startRoomCreate(ANA, { ...SETTINGS, capacity: 10 }, deps({ newRequestId: () => 'room:request-0002' }))).toMatchObject({ kind: 'pending', error: null })
    expect(bodies).toEqual([])
    // The switch on again: try again is the same request id and body.
    allowed = true
    answers = [() => json(200, { ok: true, code: 'XYZ2345', created: false, ...TICKET })]
    expect(await retryRoomCreate(ANA, 'room:request-0001', deps())).toEqual({ kind: 'created', code: 'XYZ2345' })
    expect(bodies).toEqual([{ ...SETTINGS, clientPlatform: 'web', clientRequestId: 'room:request-0001', recovery: true }])
    expect(await retryRoomCreate(ANA, 'room:request-0001', deps())).toBeNull()
  })

  it('a 404 on the retry of a request that was lost stays pending (no legacy create beside it)', async () => {
    answers = Array.from({ length: MP_API_RETRY_DELAYS_MS.length + 1 }, () => () => { throw new Error('offline') })
    await startRoomCreate(ANA, SETTINGS, deps())
    answers = [() => json(404, { ok: false, error: 'room-runtime-off' })]
    expect(await retryRoomCreate(ANA, 'room:request-0001', deps())).toMatchObject({ kind: 'pending', error: 'room-runtime-off' })
    expect(await pendingRoomCreate(ANA, deps())).toMatchObject({ clientRequestId: 'room:request-0001' })
  })

  it('giving up takes the request off the record; the next create is a new request', async () => {
    answers = Array.from({ length: MP_API_RETRY_DELAYS_MS.length + 1 }, () => () => { throw new Error('offline') })
    await startRoomCreate(ANA, SETTINGS, deps())
    expect(await giveUpRoomCreate(ANA, 'room:request-0001', deps())).toBe(true)
    expect(await pendingRoomCreate(ANA, deps())).toBeNull()
    answers = [() => json(404, { ok: false, error: 'room-runtime-off' })]
    expect(await startRoomCreate(ANA, SETTINGS, deps({ newRequestId: () => 'room:request-0002' }))).toEqual({ kind: 'legacy' })
  })

  it('a store that cannot be read sends nothing and creates nothing (blocked)', async () => {
    const broken = { list: async () => { throw new Error('gone') }, put: async () => {}, remove: async () => {} }
    expect(await startRoomCreate(ANA, SETTINGS, deps({ store: broken }))).toEqual({ kind: 'blocked', error: 'storage-failed' })
    expect(bodies).toEqual([])
  })

  it('with the switch off the mark is not written', async () => {
    allowed = false
    expect(await startRoomCreate(ANA, SETTINGS, deps())).toEqual({ kind: 'legacy' })
    expect(mpRoomCreateAsked(ANA)).toBe(false)
    expect(bodies).toEqual([])
  })
})
