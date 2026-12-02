// @vitest-environment jsdom
// The HTTPS side of Durable Object rooms in the client (src/mpRoomApi.ts): which origin, which
// codes, the switch, and how each answer of mp-api's create and ticket routes is read.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MP_API_PRODUCTION_ORIGIN,
  MP_API_RETRY_DELAYS_MS,
  UNCERTAIN_CREATES_MAX,
  createMpRoom,
  isMpRoomCode,
  mpApiOrigin,
  mpRoomCreateAllowed,
  mpRoomCreateUncertain,
  mpRoomSocketUrl,
  mpRoomTicketSource,
  requestMpRoomTicket,
  resetMpRoomCreatesForTests,
  type MpApiDeps,
  type MpRoomCreateInput,
} from '../src/mpRoomApi'
import { MpRoomFatalError } from '../src/mpRoomSocket'
import { REMOTE_FLAGS_OVERRIDE_KEY, resetRemoteFlagsForTests } from '../src/remoteFlags'

const TOKEN = 'test-access-token_0123'
const TICKET = { ticket: 'test-ticket_0123.sig-ABC_xyz', expiresAt: '2026-11-28T12:00:00.000Z' }
const INPUT: MpRoomCreateInput = { competition: 'brasileirao', visibility: 'public', capacity: 20, clientRequestId: 'room:abcdef12', formationId: '4-3-3', speed: 'fast' }

interface Call {
  url: string
  init: RequestInit
}

function answers(...list: (Response | Error)[]) {
  const calls: Call[] = []
  const deps: MpApiDeps = {
    accessToken: async () => TOKEN,
    allowed: () => true,
    origin: 'https://mp-staging.38zero.com.br',
    sleep: async () => {},
    fetch: vi.fn<typeof fetch>(async (url, init) => {
      calls.push({ url: String(url), init: init ?? {} })
      const next = list.shift() ?? new Error('no answer')
      if (next instanceof Error) throw next
      return next
    }),
  }
  return { deps, calls }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('mp-api for rooms (src/mpRoomApi.ts)', () => {
  it('reads its origin from VITE_MP_API_URL, https only (http on the local machine), production otherwise', () => {
    expect(mpApiOrigin(undefined)).toBe(MP_API_PRODUCTION_ORIGIN)
    expect(mpApiOrigin('https://mp-staging.38zero.com.br/')).toBe('https://mp-staging.38zero.com.br')
    expect(mpApiOrigin('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787')
    for (const bad of ['http://evil.example', 'javascript:alert(1)', 'https://a.b/path', 'wss://mp.38zero.com.br', ' ']) expect(mpApiOrigin(bad)).toBe(MP_API_PRODUCTION_ORIGIN)
    expect(mpRoomSocketUrl('ABC2345', 'https://mp.38zero.com.br')).toBe('wss://mp.38zero.com.br/v1/rooms/ABC2345/ws')
    expect(mpRoomSocketUrl('ABC2345', 'http://localhost:8787')).toBe('ws://localhost:8787/v1/rooms/ABC2345/ws')
  })

  it('a room of 7 characters is a Durable Object room; legacy codes have 6 or 8', () => {
    expect(isMpRoomCode('ABC2345')).toBe(true)
    for (const code of ['ABC234', 'ABC23456', 'abc2345', 'ABC-345', '']) expect(isMpRoomCode(code)).toBe(false)
  })

  describe('the switch', () => {
    beforeEach(() => {
      localStorage.clear()
      resetRemoteFlagsForTests()
    })
    afterEach(() => {
      localStorage.clear()
      resetRemoteFlagsForTests()
    })
    it('is off by default and on for a device that turns it on', () => {
      expect(mpRoomCreateAllowed()).toBe(false)
      localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ mp_room_do: true }))
      resetRemoteFlagsForTests()
      expect(mpRoomCreateAllowed()).toBe(true)
    })
  })

  describe('create', () => {
    beforeEach(() => resetMpRoomCreatesForTests())

    it('answers the code and the creator\'s ticket, with the token in the header only', async () => {
      const { deps, calls } = answers(json(200, { ok: true, code: 'XYZ2345', created: true, ...TICKET }))
      expect(await createMpRoom(INPUT, deps)).toEqual({ kind: 'created', code: 'XYZ2345', created: true, ticket: TICKET })
      expect(calls).toHaveLength(1)
      expect(calls[0].url).toBe('https://mp-staging.38zero.com.br/v1/rooms')
      expect(calls[0].init.method).toBe('POST')
      expect(calls[0].init.headers).toEqual({ authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' })
      expect(JSON.parse(String(calls[0].init.body))).toEqual(INPUT)
      expect(String(calls[0].init.body)).not.toContain(TOKEN)
    })

    it('asks nothing while the switch is off (the default): every room is a legacy room', async () => {
      localStorage.clear()
      resetRemoteFlagsForTests()
      const { deps, calls } = answers(json(200, { ok: true, code: 'XYZ2345', created: true, ...TICKET }))
      expect(await createMpRoom(INPUT, { ...deps, allowed: undefined })).toEqual({ kind: 'legacy', reason: 'flag-off' })
      expect(await createMpRoom(INPUT, { ...deps, allowed: () => false })).toEqual({ kind: 'legacy', reason: 'flag-off' })
      expect(calls).toHaveLength(0)
      expect(deps.fetch).not.toHaveBeenCalled()
    })

    it('goes to the legacy runtime on room-runtime-off, a token mp-api does not take, or no session', async () => {
      expect(await createMpRoom(INPUT, answers(json(404, { ok: false, error: 'room-runtime-off' })).deps)).toEqual({ kind: 'legacy', reason: 'room-runtime-off' })
      expect(await createMpRoom(INPUT, answers(json(401, { ok: false, error: 'token-expired' })).deps)).toEqual({ kind: 'legacy', reason: 'token-expired' })
      const none = answers()
      expect(await createMpRoom(INPUT, { ...none.deps, accessToken: async () => null })).toEqual({ kind: 'legacy', reason: 'no-session' })
      expect(none.calls).toHaveLength(0)
    })

    it('retries what may pass with the same request and settings (one room), the tries after an unreadable one marked recovery', async () => {
      const { deps, calls } = answers(new Error('offline'), json(503, { ok: false, error: 'db-unavailable' }), json(200, { ok: true, code: 'XYZ2345', created: false, ...TICKET }))
      expect(await createMpRoom(INPUT, deps)).toMatchObject({ kind: 'created', code: 'XYZ2345', created: false })
      // The first try may have reserved the room: the next ones let the route read that reservation
      // for an account its flag no longer picks (a drain).
      expect(calls.map((call) => JSON.parse(String(call.init.body)))).toEqual([INPUT, { ...INPUT, recovery: true }, { ...INPUT, recovery: true }])
    })

    it('a new request id is sent without the recovery mark (the route answers an account it does not pick with no read)', async () => {
      const first = answers(json(404, { ok: false, error: 'room-runtime-off' }))
      expect(await createMpRoom(INPUT, first.deps)).toEqual({ kind: 'legacy', reason: 'room-runtime-off' })
      expect(JSON.parse(String(first.calls[0].init.body))).not.toHaveProperty('recovery')
      // A clean id stays clean after a first refusal: its next call is still new.
      const again = answers(json(409, { ok: false, error: 'create-limit-active' }))
      await createMpRoom(INPUT, again.deps)
      expect(JSON.parse(String(again.calls[0].init.body))).toEqual(INPUT)
    })

    it('never creates on the legacy runtime when mp-api may have the room: a lost answer, 5xx, an unreadable room, or a refusal after one of those', async () => {
      const tries = MP_API_RETRY_DELAYS_MS.length + 1
      // Every try lost (the first may have reserved and created the room on the Durable Object).
      const lost = answers(...Array.from({ length: tries }, () => new Error('offline')))
      expect(await createMpRoom(INPUT, lost.deps)).toEqual({ kind: 'uncertain', error: 'network' })
      expect(lost.calls).toHaveLength(tries)
      const down = answers(...Array.from({ length: tries }, () => json(503, { ok: false, error: 'room-runtime-unavailable' })))
      expect(await createMpRoom(INPUT, down.deps)).toEqual({ kind: 'uncertain', error: 'room-runtime-unavailable' })
      expect(await createMpRoom(INPUT, answers(json(200, { ok: true, code: 'ABC234', ...TICKET })).deps)).toEqual({ kind: 'uncertain', error: 'bad-answer' })
      expect(await createMpRoom(INPUT, answers(json(200, { ok: true, code: 'XYZ2345' })).deps)).toEqual({ kind: 'uncertain', error: 'bad-answer' })
      // A 404 or 401 that comes after a lost try of the same call is not proof that nothing was
      // made (an id with no uncertain past, to see the call's own rule).
      resetMpRoomCreatesForTests()
      expect(await createMpRoom(INPUT, answers(new Error('offline'), json(404, { ok: false, error: 'room-runtime-off' })).deps)).toEqual({ kind: 'uncertain', error: 'room-runtime-off' })
      resetMpRoomCreatesForTests()
      expect(await createMpRoom(INPUT, answers(json(502, {}), json(401, { ok: false, error: 'token-expired' })).deps)).toEqual({ kind: 'uncertain', error: 'token-expired' })
      // The next try of the player sends the same request id and gets the room mp-api kept.
      const again = answers(json(200, { ok: true, code: 'XYZ2345', created: false, ...TICKET }))
      expect(await createMpRoom(INPUT, again.deps)).toEqual({ kind: 'created', code: 'XYZ2345', created: false, ticket: TICKET })
      expect(JSON.parse(String(again.calls[0].init.body)).clientRequestId).toBe(INPUT.clientRequestId)
    })

    // Every try of a call lost: the first may have reserved and created the room.
    const lostCall = () => answers(...Array.from({ length: MP_API_RETRY_DELAYS_MS.length + 1 }, () => new Error('offline')))

    it('a later call of an uncertain request id never goes legacy: a 404 or 401 comes before the route reads the reservation', async () => {
      for (const [status, error] of [[404, 'room-runtime-off'], [401, 'token-expired'], [401, 'invalid-token']] as const) {
        resetMpRoomCreatesForTests()
        expect(await createMpRoom(INPUT, lostCall().deps)).toEqual({ kind: 'uncertain', error: 'network' })
        expect(mpRoomCreateUncertain(INPUT.clientRequestId)).toBe(true)
        const next = answers(json(status, { ok: false, error }))
        expect(await createMpRoom(INPUT, next.deps)).toEqual({ kind: 'uncertain', error })
        expect(JSON.parse(String(next.calls[0].init.body))).toEqual({ ...INPUT, recovery: true })
        // Still uncertain at the third call, and so on until mp-api answers the room.
        expect(await createMpRoom(INPUT, answers(json(status, { ok: false, error })).deps)).toEqual({ kind: 'uncertain', error })
        expect(mpRoomCreateUncertain(INPUT.clientRequestId)).toBe(true)
      }
    })

    it('a later call of an uncertain request id with the switch off or no session is uncertain too, and asks nothing', async () => {
      expect(await createMpRoom(INPUT, lostCall().deps)).toMatchObject({ kind: 'uncertain' })
      const off = answers()
      expect(await createMpRoom(INPUT, { ...off.deps, allowed: () => false })).toEqual({ kind: 'uncertain', error: 'flag-off' })
      expect(await createMpRoom(INPUT, { ...off.deps, accessToken: async () => null })).toEqual({ kind: 'uncertain', error: 'no-session' })
      expect(await createMpRoom(INPUT, { ...off.deps, accessToken: async () => { throw new Error('refresh failed') } })).toEqual({ kind: 'uncertain', error: 'no-session' })
      expect(off.calls).toHaveLength(0)
      expect(mpRoomCreateUncertain(INPUT.clientRequestId)).toBe(true)
    })

    it('recovers the room of an uncertain request id with the same id, and only then forgets its past', async () => {
      expect(await createMpRoom(INPUT, answers(json(502, {}), json(503, {}), json(503, {})).deps)).toEqual({ kind: 'uncertain', error: 'http-503' })
      expect(await createMpRoom(INPUT, answers(json(404, { ok: false, error: 'room-runtime-off' })).deps)).toMatchObject({ kind: 'uncertain' })
      // A refusal of the route after an uncertain call is shown, and is no proof either.
      expect(await createMpRoom(INPUT, answers(json(403, { ok: false, error: 'member-required' })).deps)).toEqual({ kind: 'refused', error: 'member-required' })
      expect(mpRoomCreateUncertain(INPUT.clientRequestId)).toBe(true)
      const found = answers(json(200, { ok: true, code: 'XYZ2345', created: false, ...TICKET }))
      expect(await createMpRoom(INPUT, found.deps)).toEqual({ kind: 'created', code: 'XYZ2345', created: false, ticket: TICKET })
      expect(JSON.parse(String(found.calls[0].init.body))).toEqual({ ...INPUT, recovery: true })
      expect(mpRoomCreateUncertain(INPUT.clientRequestId)).toBe(false)
    })

    it('a new request id with no uncertain past still goes legacy on a first 404/401, the switch off or no session', async () => {
      expect(await createMpRoom(INPUT, lostCall().deps)).toMatchObject({ kind: 'uncertain' })
      const fresh = { ...INPUT, clientRequestId: 'room:fresh0001' }
      expect(await createMpRoom(fresh, answers(json(404, { ok: false, error: 'room-runtime-off' })).deps)).toEqual({ kind: 'legacy', reason: 'room-runtime-off' })
      expect(await createMpRoom(fresh, answers(json(401, { ok: false, error: 'token-expired' })).deps)).toEqual({ kind: 'legacy', reason: 'token-expired' })
      expect(await createMpRoom(fresh, { ...answers().deps, allowed: () => false })).toEqual({ kind: 'legacy', reason: 'flag-off' })
      expect(await createMpRoom(fresh, { ...answers().deps, accessToken: async () => null })).toEqual({ kind: 'legacy', reason: 'no-session' })
      // A refusal of a clean id leaves it clean.
      expect(await createMpRoom(fresh, answers(json(409, { ok: false, error: 'create-limit-active' })).deps)).toEqual({ kind: 'refused', error: 'create-limit-active', noRoom: true })
      expect(mpRoomCreateUncertain(fresh.clientRequestId)).toBe(false)
      expect(mpRoomCreateUncertain(INPUT.clientRequestId)).toBe(true)
    })

    it('a refusal proves no room only as the first answer of an id with no uncertain past (noRoom)', async () => {
      // A lost try, then a refusal in the same call: the lost try may have reserved the room.
      expect(await createMpRoom(INPUT, answers(json(503, {}), json(403, { ok: false, error: 'member-required' })).deps)).toEqual({ kind: 'refused', error: 'member-required' })
      expect(await createMpRoom(INPUT, answers(new Error('offline'), json(429, { ok: false, error: 'rate-limited' })).deps)).toEqual({ kind: 'refused', error: 'rate-limited' })
      // A recovery (an id read back from storage) is never noRoom either.
      expect(await createMpRoom(INPUT, answers(json(409, { ok: false, error: 'create-limit-active' })).deps, { recovery: true })).toEqual({ kind: 'refused', error: 'create-limit-active' })
      expect(await createMpRoom(INPUT, answers(json(409, { ok: false, error: 'create-limit-active' })).deps)).toEqual({ kind: 'refused', error: 'create-limit-active', noRoom: true })
    })

    it('a recovery (an id the page does not remember, read back from storage) never goes legacy: 404, 401, the switch off or no session are uncertain', async () => {
      expect(mpRoomCreateUncertain(INPUT.clientRequestId)).toBe(false)
      for (const [status, error] of [[404, 'room-runtime-off'], [401, 'token-expired'], [401, 'invalid-token']] as const) {
        const next = answers(json(status, { ok: false, error }))
        expect(await createMpRoom(INPUT, next.deps, { recovery: true })).toEqual({ kind: 'uncertain', error })
        expect(JSON.parse(String(next.calls[0].init.body))).toEqual({ ...INPUT, recovery: true })
      }
      const off = answers()
      expect(await createMpRoom(INPUT, { ...off.deps, allowed: () => false }, { recovery: true })).toEqual({ kind: 'uncertain', error: 'flag-off' })
      expect(await createMpRoom(INPUT, { ...off.deps, accessToken: async () => null }, { recovery: true })).toEqual({ kind: 'uncertain', error: 'no-session' })
      expect(off.calls).toHaveLength(0)
      // The page now remembers it, until mp-api answers the room.
      expect(mpRoomCreateUncertain(INPUT.clientRequestId)).toBe(true)
      expect(await createMpRoom(INPUT, answers(json(200, { ok: true, code: 'XYZ2345', created: false, ...TICKET })).deps, { recovery: true })).toEqual({ kind: 'created', code: 'XYZ2345', created: false, ticket: TICKET })
      expect(mpRoomCreateUncertain(INPUT.clientRequestId)).toBe(false)
      // The same id without recovery and with no past again: a first 404 goes legacy.
      expect(await createMpRoom(INPUT, answers(json(404, { ok: false, error: 'room-runtime-off' })).deps)).toEqual({ kind: 'legacy', reason: 'room-runtime-off' })
    })

    it('two calls with the same request id at once share one request', async () => {
      const { deps, calls } = answers(json(200, { ok: true, code: 'XYZ2345', created: true, ...TICKET }))
      const [first, second] = await Promise.all([createMpRoom(INPUT, deps), createMpRoom(INPUT, deps)])
      expect(first).toEqual({ kind: 'created', code: 'XYZ2345', created: true, ticket: TICKET })
      expect(second).toBe(first)
      expect(calls).toHaveLength(1)
      // A later call is a new request.
      const again = answers(json(200, { ok: true, code: 'XYZ2345', created: false, ...TICKET }))
      expect(await createMpRoom(INPUT, again.deps)).toMatchObject({ created: false })
      expect(again.calls).toHaveLength(1)
    })

    it('remembers the most recent uncertain request ids, up to UNCERTAIN_CREATES_MAX', async () => {
      const ids = Array.from({ length: UNCERTAIN_CREATES_MAX + 1 }, (_, index) => `room:id${String(index).padStart(5, '0')}`)
      for (const clientRequestId of ids) expect(await createMpRoom({ ...INPUT, clientRequestId }, lostCall().deps)).toMatchObject({ kind: 'uncertain' })
      expect(mpRoomCreateUncertain(ids[0])).toBe(false)
      for (const id of ids.slice(1)) expect(mpRoomCreateUncertain(id)).toBe(true)
    })

    it('shows the refusals as the legacy function names them, and asks nothing with a bad request id', async () => {
      for (const [status, error] of [[403, 'member-required'], [403, 'patron-required'], [409, 'create-limit-active'], [409, 'room-request-mismatch'], [429, 'rate-limited']] as const) {
        expect(await createMpRoom(INPUT, answers(json(status, { ok: false, error })).deps)).toEqual({ kind: 'refused', error, noRoom: true })
      }
      // An error code is read only in its own shape.
      expect(await createMpRoom(INPUT, answers(json(400, { ok: false, error: '<b>x</b>' })).deps)).toEqual({ kind: 'refused', error: 'http-400', noRoom: true })
      const bad = answers()
      expect(await createMpRoom({ ...INPUT, clientRequestId: 'short' }, bad.deps)).toEqual({ kind: 'refused', error: 'bad-request', noRoom: true })
      expect(bad.calls).toHaveLength(0)
    })
  })

  describe('ticket', () => {
    it('answers a ticket, or none for who has no session or a token mp-api does not take', async () => {
      const { deps, calls } = answers(json(200, { ok: true, ...TICKET }))
      expect(await requestMpRoomTicket('ABC2345', deps, '4-4-2')).toEqual({ kind: 'ticket', ticket: TICKET })
      expect(calls[0].url).toBe('https://mp-staging.38zero.com.br/v1/rooms/ABC2345/ticket')
      expect(JSON.parse(String(calls[0].init.body))).toEqual({ formationId: '4-4-2' })
      expect(await requestMpRoomTicket('ABC2345', { ...deps, accessToken: async () => null })).toEqual({ kind: 'spectator' })
      expect(await requestMpRoomTicket('ABC2345', answers(json(401, { ok: false, error: 'invalid-token' })).deps)).toEqual({ kind: 'spectator' })
      expect(await requestMpRoomTicket('ABC234', deps)).toEqual({ kind: 'refused', error: 'room-not-found', retry: false })
    })

    it('a socket retries what may pass and stops on the rest', async () => {
      const source = (...list: Response[]) => mpRoomTicketSource('ABC2345', answers(...list).deps)
      await expect(source(json(409, { ok: false, error: 'join-limit-active' }))()).rejects.toEqual(new MpRoomFatalError('join-limit-active'))
      await expect(source(json(404, { ok: false, error: 'room-runtime-off' }))()).rejects.toBeInstanceOf(MpRoomFatalError)
      const busy = source(json(429, { ok: false, error: 'rate-limited' }))()
      await expect(busy).rejects.toThrow('rate-limited')
      await expect(busy).rejects.not.toBeInstanceOf(MpRoomFatalError)
      const down = source(...Array.from({ length: 3 }, () => json(503, { ok: false, error: 'room-runtime-unavailable' })))()
      await expect(down).rejects.not.toBeInstanceOf(MpRoomFatalError)
      expect(await source(json(200, { ok: true, ...TICKET }))()).toEqual(TICKET)
      expect(await mpRoomTicketSource('ABC2345', { ...answers().deps, accessToken: async () => null })()).toBeNull()
    })
  })
})
