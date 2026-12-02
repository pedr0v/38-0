import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import type { BillingDbClient } from '../supabase/functions/_shared/billing'
import {
  announceRoomGift,
  normalizeGiftRoomCode,
  publicRoomGiftEvents,
  resolveGiftRoomContext,
  roomGiftAccountIds,
  roomGiftAttemptKey,
  roomGiftSeatNames,
  ROOM_GIFT_EVENT_LIMIT,
  ROOM_GIFT_UNKNOWN_NAME,
} from '../supabase/functions/_shared/roomGift'
import { wooviAttemptIdFromKey, wooviCorrelationId } from '../supabase/functions/_shared/woovi'
import { processWooviPayment } from '../supabase/functions/_shared/wooviBilling'

type Row = Record<string, unknown>

// The shared GA4 helper reads Deno secrets. Without them it returns before any network call.
;(globalThis as typeof globalThis & { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const payerId = '00000000-0000-4000-8000-00000000a001'
const friendId = '00000000-0000-4000-8000-00000000a002'
const roomId = '10000000-0000-4000-8000-00000000a100'
const attemptId = '00000000-0000-4000-8000-00000000a003'
const correlationID = wooviCorrelationId(payerId, attemptId)

// A read-only fake for the two lookups of resolveGiftRoomContext. Filters use strict equality.
// The directory answer (mp_room_gift_room, 0254) comes from `directory`; the default directory has
// no room.
type RpcAnswer = { data: unknown; error: unknown }
const emptyDirectory = (): RpcAnswer => ({ data: { ok: false, reason: 'room-not-found' }, error: null })
function fakeRoomDb(
  rooms: Row[],
  seats: Row[],
  failRead = false,
  directory: (args: Row) => RpcAnswer | Promise<RpcAnswer> = emptyDirectory,
): BillingDbClient {
  const from = vi.fn((table: string) => ({
    select: () => {
      const filters: [string, unknown][] = []
      const rows = () => (table === 'multiplayer_rooms' ? rooms : seats)
        .filter((row) => filters.every(([column, value]) => row[column] === value))
      const error = failRead ? { code: '57014', message: 'timeout' } : null
      const query = {
        eq: (column: string, value: unknown) => { filters.push([column, value]); return query },
        order: () => query,
        limit: () => query,
        maybeSingle: async () => ({ data: failRead ? null : rows()[0] ?? null, error }),
        then: (done: (value: { data: Row[] | null; error: unknown }) => unknown) =>
          Promise.resolve({ data: failRead ? null : rows(), error }).then(done),
      }
      return query
    },
  }))
  const rpc = vi.fn(async (name: string, args: Row) => {
    expect(name).toBe('mp_room_gift_room')
    return directory(args)
  })
  return { from, rpc } as unknown as BillingDbClient
}

type Filter = [string, unknown]

// A small in-memory billing_attempts table for processWooviPayment. It applies eq filters, order
// and limit like PostgREST, and every write gets a newer updated_at. A read that picks the wrong
// row fails here the same way it fails in production.
function fakeBillingDb(checkoutRow: Row, options: {
  grants?: boolean[]
  roomGift?: Array<{ data: unknown; error: unknown }>
} = {}) {
  const grants = [...(options.grants ?? [true])]
  const roomGift = [...(options.roomGift ?? [])]
  let clock = Date.parse('2026-09-23T12:00:00.000Z')
  const stamp = () => new Date(clock += 1_000).toISOString()
  const table: Row[] = [{
    provider: 'woovi',
    attempt_key: roomGiftAttemptKey(correlationID),
    status: 'started',
    ...checkoutRow,
    updated_at: stamp(),
  }]
  const matches = (row: Row, filters: Filter[]) => filters.every(([column, value]) => row[column] === value)
  // The row that a "newest row of this checkout" read returns when the announcement runs.
  const newestAtAnnouncement: string[] = []

  const select = vi.fn(() => {
    const filters: Filter[] = []
    let descending: string | null = null
    let max = Number.POSITIVE_INFINITY
    const rows = () => {
      const found = table.filter((row) => matches(row, filters))
      if (descending) {
        const column = descending
        found.sort((a, b) => String(b[column]).localeCompare(String(a[column])))
      }
      return found.slice(0, max)
    }
    const query = {
      eq: (column: string, value: unknown) => { filters.push([column, value]); return query },
      order: (column: string, orderOptions?: { ascending?: boolean }) => {
        descending = orderOptions?.ascending === false ? column : null
        return query
      },
      limit: (count: number) => { max = count; return query },
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (done: (value: { data: Row[]; error: null }) => unknown) =>
        Promise.resolve({ data: rows(), error: null }).then(done),
    }
    return query
  })
  const upsert = vi.fn(async (row: Row) => {
    const index = table.findIndex((existing) =>
      existing.provider === row.provider && existing.attempt_key === row.attempt_key)
    const next = { ...(index >= 0 ? table[index] : {}), ...row, updated_at: stamp() }
    if (index >= 0) table[index] = next
    else table.push(next)
    return { error: null }
  })
  const update = vi.fn((patch: Row) => {
    const filters: Filter[] = []
    const chain = {
      eq: (column: string, value: unknown) => { filters.push([column, value]); return chain },
      then: (done: (value: { error: null }) => unknown) => {
        for (const row of table) if (matches(row, filters)) Object.assign(row, patch, { updated_at: stamp() })
        return Promise.resolve({ error: null }).then(done)
      },
    }
    return chain
  })
  const rpc = vi.fn(async (name: string, args: Row) => {
    if (name === 'grant_billing_entitlement') return { data: grants.shift() ?? false, error: null }
    if (name === 'record_multiplayer_room_gift' || name === 'mp_room_gift_record') {
      expect(args.p_room_id).toBeTypeOf('string')
      const newest = table
        .filter((row) => row.checkout_id === correlationID)
        .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0]
      newestAtAnnouncement.push(String(newest?.attempt_key))
      return roomGift.shift() ?? { data: { recorded: false, reason: 'duplicate' }, error: null }
    }
    return { data: true, error: null }
  })
  const db = { from: vi.fn(() => ({ select, upsert, update })), rpc }
  return { db: db as unknown as BillingDbClient, rpc, table, newestAtAnnouncement }
}

function paidGiftCharge(value = 1200, globalID = 'charge_room_gift'): Row {
  return {
    event: 'OPENPIX:CHARGE_COMPLETED',
    charge: { status: 'COMPLETED', value, correlationID, globalID, paidAt: '2026-09-23T12:00:00Z' },
  }
}

const giftAttempt = (extra: Row = {}): Row => ({
  user_id: payerId,
  checkout_id: correlationID,
  plan: 'gift-pix',
  tier: 'member',
  lifetime: false,
  beneficiary_user_id: friendId,
  email: 'payer@example.com',
  ...extra,
})

const roomCalls = (rpc: ReturnType<typeof vi.fn>, name = 'record_multiplayer_room_gift') =>
  rpc.mock.calls.filter((call) => call[0] === name).map((call) => call[1] as Row)
const doRoomCalls = (rpc: ReturnType<typeof vi.fn>) => roomCalls(rpc, 'mp_room_gift_record')

describe('gift room context at checkout', () => {
  const openRoom = { id: roomId, code: 'ABC123', status: 'live' }
  const seat = { id: 'seat-1', room_id: roomId, auth_user_id: payerId, draft_status: 'confirmed', is_cpu: false }

  it('accepts no context: the gift then has no room announcement', async () => {
    await expect(resolveGiftRoomContext(fakeRoomDb([], []), payerId, undefined))
      .resolves.toEqual({ ok: true, context: null })
  })

  it('stores the room id and code when the payer sits in the open room', async () => {
    await expect(resolveGiftRoomContext(fakeRoomDb([openRoom], [seat]), payerId, { roomCode: ' abc123 ' }))
      .resolves.toEqual({ ok: true, context: { room_id: roomId, room_code: 'ABC123' } })
  })

  it('rejects an unknown room', async () => {
    const db = fakeRoomDb([openRoom], [seat])
    await expect(resolveGiftRoomContext(db, payerId, { roomCode: 'ZZZ999' }))
      .resolves.toEqual({ ok: false, reason: 'room-not-found' })
    // Neither a legacy room nor a directory room has the code.
    expect(db.rpc).toHaveBeenCalledWith('mp_room_gift_room', { p_code: 'ZZZ999', p_payer_user_id: payerId })
  })

  it('rejects a payer without an active human seat in the room', async () => {
    const leftSeat = { ...seat, draft_status: 'left' }
    const otherSeat = { ...seat, auth_user_id: friendId }
    for (const seats of [[], [leftSeat], [otherSeat], [{ ...seat, is_cpu: true }]]) {
      await expect(resolveGiftRoomContext(fakeRoomDb([openRoom], seats), payerId, { roomCode: 'ABC123' }))
        .resolves.toEqual({ ok: false, reason: 'payer-seat-missing' })
    }
  })

  it('rejects a finished room, a malformed code and a failed read', async () => {
    await expect(resolveGiftRoomContext(fakeRoomDb([{ ...openRoom, status: 'finished' }], [seat]), payerId, { roomCode: 'ABC123' }))
      .resolves.toEqual({ ok: false, reason: 'room-finished' })
    for (const context of [{ roomCode: 'AB' }, { roomCode: 'ABC-12345' }, { roomCode: 42 }, 'ABC123']) {
      await expect(resolveGiftRoomContext(fakeRoomDb([openRoom], [seat]), payerId, context))
        .resolves.toEqual({ ok: false, reason: 'invalid-room-code' })
    }
    await expect(resolveGiftRoomContext(fakeRoomDb([openRoom], [seat], true), payerId, { roomCode: 'ABC123' }))
      .resolves.toEqual({ ok: false, reason: 'room-read-failed' })
    expect(normalizeGiftRoomCode('qalive')).toBe('QALIVE')
  })

  describe('a code that names a Durable Object room (directory, 0254)', () => {
    const doRoomId = '20000000-0000-4000-8000-00000000d100'
    const answer = (data: unknown, error: unknown = null) => () => ({ data, error })

    it('keeps the legacy room first: a legacy hit never asks the directory', async () => {
      const directory = vi.fn(answer({ ok: true, roomId: doRoomId, code: 'ABC123' }))
      const db = fakeRoomDb([openRoom], [seat], false, directory)
      await expect(resolveGiftRoomContext(db, payerId, { roomCode: 'abc123' }))
        .resolves.toEqual({ ok: true, context: { room_id: roomId, room_code: 'ABC123' } })
      expect(directory).not.toHaveBeenCalled()
      // A finished legacy room or a payer with no legacy seat is the legacy answer too.
      await expect(resolveGiftRoomContext(fakeRoomDb([{ ...openRoom, status: 'finished' }], [seat], false, directory), payerId, { roomCode: 'ABC123' }))
        .resolves.toEqual({ ok: false, reason: 'room-finished' })
      await expect(resolveGiftRoomContext(fakeRoomDb([openRoom], [], false, directory), payerId, { roomCode: 'ABC123' }))
        .resolves.toEqual({ ok: false, reason: 'payer-seat-missing' })
      // A failed legacy read never falls through to the directory.
      await expect(resolveGiftRoomContext(fakeRoomDb([openRoom], [seat], true, directory), payerId, { roomCode: 'ABC123' }))
        .resolves.toEqual({ ok: false, reason: 'room-read-failed' })
      expect(directory).not.toHaveBeenCalled()
    })

    it('asks the directory with the upper-case code and the payer, and stores the room with runtime do', async () => {
      const directory = vi.fn(answer({ ok: true, roomId: doRoomId, code: 'DOROOM7' }))
      const db = fakeRoomDb([openRoom], [seat], false, directory)
      await expect(resolveGiftRoomContext(db, payerId, { roomCode: ' doroom7 ' }))
        .resolves.toEqual({ ok: true, context: { room_id: doRoomId, room_code: 'DOROOM7', runtime: 'do' } })
      expect(db.rpc).toHaveBeenCalledTimes(1)
      expect(db.rpc).toHaveBeenCalledWith('mp_room_gift_room', { p_code: 'DOROOM7', p_payer_user_id: payerId })
    })

    it('gives each refusal of the directory as it is', async () => {
      for (const reason of ['room-not-found', 'room-finished', 'payer-seat-missing'] as const) {
        await expect(resolveGiftRoomContext(fakeRoomDb([], [], false, answer({ ok: false, reason })), payerId, { roomCode: 'DOROOM7' }))
          .resolves.toEqual({ ok: false, reason })
      }
    })

    it('answers room-not-found while the function is not deployed, and room-read-failed on any other failure', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const resolve = (directory: (args: Row) => RpcAnswer | Promise<RpcAnswer>) =>
        resolveGiftRoomContext(fakeRoomDb([], [], false, directory), payerId, { roomCode: 'DOROOM7' })
      await expect(resolve(answer(null, { code: 'PGRST202', message: 'Could not find the function' })))
        .resolves.toEqual({ ok: false, reason: 'room-not-found' })
      await expect(resolve(answer(null, { code: '57014', message: 'timeout' })))
        .resolves.toEqual({ ok: false, reason: 'room-read-failed' })
      await expect(resolve(answer(null, { message: 'no code' })))
        .resolves.toEqual({ ok: false, reason: 'room-read-failed' })
      for (const data of [
        null, 'ok', [], { ok: true }, { ok: true, roomId: 'not-a-uuid' }, { ok: true, roomId: 42 },
        { ok: false }, { ok: false, reason: 'room-gone' }, { ok: 'true', roomId: doRoomId },
      ]) {
        await expect(resolve(answer(data))).resolves.toEqual({ ok: false, reason: 'room-read-failed' })
      }
      await expect(resolve(() => { throw new Error('network') })).resolves.toEqual({ ok: false, reason: 'room-read-failed' })
      await expect(resolve(async () => { throw new Error('network') })).resolves.toEqual({ ok: false, reason: 'room-read-failed' })
      // Codes only: no room code and no account in a log line.
      const logged = JSON.stringify(warn.mock.calls)
      for (const secret of ['DOROOM7', payerId]) expect(logged).not.toContain(secret)
      expect(warn).toHaveBeenCalledWith('[room-gift] directory room read failed', '57014')
      warn.mockRestore()
    })
  })

  it('checks the context only for gift plans and never blocks the gift on a bad room', () => {
    const checkout = read('supabase/functions/woovi-checkout/index.ts')
    expect(checkout).toContain('const roomContext = plan.gift')
    expect(checkout).toContain('resolveGiftRoomContext(asBillingDbClient(admin), user.id, input.context)')
    expect(checkout).toContain("console.warn('[woovi-checkout] gift room context dropped', roomContext.reason)")
    expect(checkout).toContain('.update({ context: roomContext.ok ? roomContext.context : null })')
    // The context lands on the attempt that the claim created, before any charge exists.
    const claim = checkout.indexOf("admin.rpc('claim_woovi_checkout_attempt'")
    const contextWrite = checkout.indexOf('.update({ context:')
    const charge = checkout.indexOf("'/api/v1/charge?return_existing=true'")
    expect(claim).toBeGreaterThan(-1)
    expect(contextWrite).toBeGreaterThan(claim)
    expect(contextWrite).toBeLessThan(charge)
    expect(checkout).not.toMatch(/roomContext[^\n]*return json/)
  })
})

describe('room gift announcement after the grant', () => {
  it('reads the context from the checkout row, not from the newer audit row of the payment', async () => {
    const gift = fakeBillingDb(giftAttempt({ context: { room_id: roomId, room_code: 'ABC123' } }), {
      roomGift: [{ data: { recorded: true, eventId: 'x', seats: 1 }, error: null }],
    })
    await expect(processWooviPayment(gift.db, paidGiftCharge())).resolves.toMatchObject({
      state: 'paid', beneficiaryUserId: friendId, gift: true,
    })
    // The grant wrote the payment audit row first. A newest-row read by checkout_id finds that row,
    // and it has no context. The room id below proves the announcement read the checkout row.
    expect(gift.newestAtAnnouncement).toEqual(['payment:charge_room_gift'])
    expect(gift.table.find((row) => row.attempt_key === 'payment:charge_room_gift')).not.toHaveProperty('context')
    expect(roomCalls(gift.rpc)).toEqual([{
      p_room_id: roomId,
      p_grant_key: 'charge:charge_room_gift',
      p_payer_user_id: payerId,
      p_recipient_user_id: friendId,
      p_tier: 'member',
    }])
    // The announcement runs after the grant and after the gift row.
    const order = gift.rpc.mock.calls.map((call) => call[0])
    expect(order.indexOf('record_multiplayer_room_gift')).toBeGreaterThan(order.indexOf('grant_billing_entitlement'))
    expect(order.indexOf('record_multiplayer_room_gift')).toBeGreaterThan(order.indexOf('record_membership_gift'))
  })

  it('repeats the same grant key on a replay, so the RPC can keep one event', async () => {
    const gift = fakeBillingDb(giftAttempt({ plan: 'gift-patron-pix', tier: 'patron', context: { room_id: roomId } }), {
      grants: [true, false],
      roomGift: [
        { data: { recorded: true }, error: null },
        { data: { recorded: false, reason: 'duplicate' }, error: null },
      ],
    })
    await expect(processWooviPayment(gift.db, paidGiftCharge(3600))).resolves.toMatchObject({ state: 'paid' })
    await expect(processWooviPayment(gift.db, paidGiftCharge(3600))).resolves.toMatchObject({ state: 'duplicate' })
    const calls = roomCalls(gift.rpc)
    expect(calls).toHaveLength(2)
    expect(calls[0]).toEqual(calls[1])
    expect(calls[0]).toMatchObject({ p_grant_key: 'charge:charge_room_gift', p_tier: 'patron' })
  })

  it('skips the room when the checkout had no room context', async () => {
    const gift = fakeBillingDb(giftAttempt())
    await expect(processWooviPayment(gift.db, paidGiftCharge())).resolves.toMatchObject({ state: 'paid' })
    expect(roomCalls(gift.rpc)).toHaveLength(0)
  })

  it('keeps the grant when the announcement fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const gift = fakeBillingDb(giftAttempt({ context: { room_id: roomId } }), {
      roomGift: [{ data: null, error: { code: '40P01', message: 'deadlock detected' } }],
    })
    await expect(processWooviPayment(gift.db, paidGiftCharge())).resolves.toMatchObject({ state: 'paid' })
    expect(roomCalls(gift.rpc)).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith('[room-gift] announcement failed', '40P01')
    warn.mockRestore()
  })

  it('uses the key format that woovi-checkout writes for the checkout row', () => {
    expect(roomGiftAttemptKey(correlationID)).toBe(`attempt:${payerId}:${attemptId}`)
    expect(wooviAttemptIdFromKey(roomGiftAttemptKey(correlationID), payerId)).toBe(attemptId)
    const checkout = read('supabase/functions/woovi-checkout/index.ts')
    expect(checkout).toContain('const attemptKey = `attempt:${user.id}:${attemptId}`')
    expect(checkout).toContain('const correlationID = wooviCorrelationId(user.id, attemptId)')
  })

  it('never announces a purchase for the payer', async () => {
    const own = fakeBillingDb({
      user_id: payerId, checkout_id: correlationID, plan: 'pix', tier: 'member', lifetime: false,
      context: { room_id: roomId },
    })
    await expect(processWooviPayment(own.db, paidGiftCharge(1200, 'charge_own'))).resolves.toMatchObject({ state: 'paid' })
    expect(roomCalls(own.rpc)).toHaveLength(0)
  })

  it('reports each RPC outcome without throwing', async () => {
    const outcome = async (result: { data: unknown; error: unknown }, context: unknown = { room_id: roomId }) => {
      const gift = fakeBillingDb(giftAttempt({ context }), { roomGift: [result] })
      return announceRoomGift(gift.db, {
        correlationId: correlationID, grantKey: 'charge:x', payerUserId: payerId, recipientUserId: friendId, tier: 'member',
      })
    }
    await expect(outcome({ data: { recorded: true }, error: null })).resolves.toBe('recorded')
    await expect(outcome({ data: { recorded: false, reason: 'duplicate' }, error: null })).resolves.toBe('duplicate')
    await expect(outcome({ data: { recorded: false, reason: 'room-finished' }, error: null })).resolves.toBe('room-finished')
    await expect(outcome({ data: { recorded: true }, error: null }, { room_id: 'not-a-uuid' })).resolves.toBe('no-context')
    await expect(outcome({ data: { recorded: true }, error: null }, null)).resolves.toBe('no-context')
  })

  describe('a gift from a Durable Object room (context runtime do)', () => {
    const doRoomId = '20000000-0000-4000-8000-00000000d100'
    const doContext = { room_id: doRoomId, room_code: 'DOROOM7', runtime: 'do' }

    it('records the event with mp_room_gift_record and never with the legacy RPC', async () => {
      const gift = fakeBillingDb(giftAttempt({ plan: 'gift-patron-pix', tier: 'patron', context: doContext }), {
        roomGift: [{ data: { recorded: true, reason: null, eventId: 'x' }, error: null }],
      })
      await expect(processWooviPayment(gift.db, paidGiftCharge(3600))).resolves.toMatchObject({ state: 'paid', gift: true })
      expect(doRoomCalls(gift.rpc)).toEqual([{
        p_room_id: doRoomId,
        p_grant_key: 'charge:charge_room_gift',
        p_payer_user_id: payerId,
        p_recipient_user_id: friendId,
        p_tier: 'patron',
      }])
      expect(roomCalls(gift.rpc)).toHaveLength(0)
      expect(gift.newestAtAnnouncement).toEqual(['payment:charge_room_gift'])
    })

    it('keeps a legacy context on the legacy RPC', async () => {
      for (const context of [{ room_id: roomId, room_code: 'ABC123' }, { room_id: roomId, runtime: 'legacy' }, { room_id: roomId, runtime: 'DO' }]) {
        const gift = fakeBillingDb(giftAttempt({ context }), { roomGift: [{ data: { recorded: true }, error: null }] })
        await expect(announceRoomGift(gift.db, {
          correlationId: correlationID, grantKey: 'charge:x', payerUserId: payerId, recipientUserId: friendId, tier: 'member',
        })).resolves.toBe('recorded')
        expect(roomCalls(gift.rpc)).toHaveLength(1)
        expect(doRoomCalls(gift.rpc)).toHaveLength(0)
      }
    })

    it('maps each answer like the legacy RPC and never throws', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const outcome = async (result: { data: unknown; error: unknown }, context: unknown = doContext) => {
        const gift = fakeBillingDb(giftAttempt({ context }), { roomGift: [result] })
        const answer = await announceRoomGift(gift.db, {
          correlationId: correlationID, grantKey: 'charge:x', payerUserId: payerId, recipientUserId: friendId, tier: 'member',
        })
        expect(roomCalls(gift.rpc)).toHaveLength(0)
        return answer
      }
      await expect(outcome({ data: { recorded: true, reason: null }, error: null })).resolves.toBe('recorded')
      await expect(outcome({ data: { recorded: false, reason: 'duplicate' }, error: null })).resolves.toBe('duplicate')
      await expect(outcome({ data: { recorded: false, reason: 'room-not-found' }, error: null })).resolves.toBe('room-not-found')
      await expect(outcome({ data: { recorded: false, reason: 'room-finished' }, error: null })).resolves.toBe('room-finished')
      await expect(outcome({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })).resolves.toBe('failed')
      expect(warn).toHaveBeenLastCalledWith('[room-gift] announcement failed', 'PGRST202')
      await expect(outcome({ data: null, error: { code: '40P01', message: 'deadlock detected' } })).resolves.toBe('failed')
      expect(warn).toHaveBeenLastCalledWith('[room-gift] announcement failed', '40P01')
      await expect(outcome({ data: { recorded: true }, error: null }, { ...doContext, room_id: 'not-a-uuid' })).resolves.toBe('no-context')
      expect(JSON.stringify(warn.mock.calls)).not.toContain(doRoomId)
      warn.mockRestore()
    })
  })
})

describe('room gift events in the snapshot', () => {
  const event = (index: number): Row => ({
    id: `gift-${index}`,
    at: `2026-09-23T12:${String(index).padStart(2, '0')}:00.000Z`,
    payerName: 'Ana',
    recipientName: 'Bia',
    tier: index % 2 ? 'patron' : 'member',
  })

  it('keeps the newest well-formed events and drops everything else', () => {
    const noisy = [
      ...Array.from({ length: 22 }, (_, index) => event(index)),
      { ...event(40), tier: 'owner' },
      { ...event(41), at: 'yesterday' },
      { ...event(42), payerName: '' },
      'not-an-object',
    ]
    const events = publicRoomGiftEvents(noisy)
    expect(events).toHaveLength(ROOM_GIFT_EVENT_LIMIT)
    expect(events[0]).toEqual(event(2))
    expect(events.at(-1)).toEqual(event(21))
    expect(publicRoomGiftEvents(undefined)).toEqual([])
    expect(publicRoomGiftEvents({ id: 'x' })).toEqual([])
  })

  it('exposes the list through the room snapshot and nothing else in the room function', () => {
    const room = read('supabase/functions/multiplayer-room/index.ts')
    expect(room).toMatch(/const giftEvents = publicRoomGiftEvents\(\s*settings\.giftEvents,/)
    expect(room).not.toContain('record_multiplayer_room_gift')
    // Both reads of a room name the gift accounts the same way: the version the client compares
    // is made of the settings the snapshot sends.
    expect(room.match(/shapeSnapshot\(data, await readGiftProfileNames\(admin, data\)\)/g)).toHaveLength(2)
    expect(room.match(/shapeSnapshot\(/g)).toHaveLength(3)
  })

  // Migration 0238: an event names its two accounts, and the snapshot shows their names of now.
  describe('the names of an event that names its accounts', () => {
    const seatOf = (account: string, name: string, extra: Row = {}): Row => ({
      auth_user_id: account, display_name: name, is_cpu: false, draft_status: 'joined',
      joined_at: '2026-11-25T10:00:00.000Z', ...extra,
    })
    const stored = (extra: Row = {}): Row => ({
      ...event(1), payerName: 'Nome Antigo', recipientName: 'Amiga Antiga',
      payerUserId: payerId, recipientUserId: friendId, ...extra,
    })
    const names = (entries: Record<string, string>) => (account: string) => entries[account]

    it('shows the name each account has now, for the payer and for the recipient on their own', () => {
      // Nobody was reset: the names of the seats.
      expect(publicRoomGiftEvents([stored()], names({ [payerId]: 'Nome Antigo', [friendId]: 'Amiga Antiga' }))[0])
        .toMatchObject({ payerName: 'Nome Antigo', recipientName: 'Amiga Antiga' })
      // The payer was reset.
      expect(publicRoomGiftEvents([stored()], names({ [payerId]: 'Jogador0A1B2C3D4E5F6A7B', [friendId]: 'Amiga Antiga' }))[0])
        .toMatchObject({ payerName: 'Jogador0A1B2C3D4E5F6A7B', recipientName: 'Amiga Antiga' })
      // The recipient was reset.
      expect(publicRoomGiftEvents([stored()], names({ [payerId]: 'Nome Antigo', [friendId]: 'Jogador9F8E7D6C5B4A3F2E' }))[0])
        .toMatchObject({ payerName: 'Nome Antigo', recipientName: 'Jogador9F8E7D6C5B4A3F2E' })
    })

    it('never falls back to the name the event holds for a side that names its account', () => {
      for (const nameOf of [undefined, () => undefined, () => null, () => '  ']) {
        const [shown] = publicRoomGiftEvents([stored()], nameOf)
        expect(shown).toMatchObject({ payerName: ROOM_GIFT_UNKNOWN_NAME, recipientName: ROOM_GIFT_UNKNOWN_NAME })
      }
      // An event of a later function that holds no name at all still shows.
      const bare = stored()
      delete bare.payerName
      delete bare.recipientName
      expect(publicRoomGiftEvents([bare], names({ [payerId]: 'Ana', [friendId]: 'Bia' }))[0])
        .toMatchObject({ payerName: 'Ana', recipientName: 'Bia' })
    })

    it('keeps showing an event from before the migration with the names it holds', () => {
      const old = event(3)
      const everyone = () => 'Outro Nome'
      expect(publicRoomGiftEvents([old], everyone)).toEqual([old])
      // One side with an account (the payer account of the purchase was deleted): each side on its own.
      const half = { ...event(4), recipientUserId: friendId }
      expect(publicRoomGiftEvents([half], names({ [friendId]: 'Jogador9F8E7D6C5B4A3F2E' }))[0])
        .toMatchObject({ payerName: 'Ana', recipientName: 'Jogador9F8E7D6C5B4A3F2E' })
      // A text that is not an account id is not one: the stored name answers.
      expect(publicRoomGiftEvents([{ ...event(5), payerUserId: 'seat-1', recipientUserId: 7 }], everyone)[0])
        .toMatchObject({ payerName: 'Ana', recipientName: 'Bia' })
    })

    it('sends names, time and tier only: no account id leaves the server', () => {
      const [shown] = publicRoomGiftEvents([stored({ secret: 'x' })], names({ [payerId]: 'Ana', [friendId]: 'Bia' }))
      expect(Object.keys(shown).sort()).toEqual(['at', 'id', 'payerName', 'recipientName', 'tier'])
      expect(JSON.stringify(shown)).not.toContain(payerId)
      expect(JSON.stringify(shown)).not.toContain(friendId)
      expect(publicRoomGiftEvents([stored()], names({ [payerId]: 'N'.repeat(40), [friendId]: 'Bia' }))[0].payerName).toHaveLength(24)
    })

    it('lists each account of the stored events once', () => {
      expect(roomGiftAccountIds([stored(), stored({ id: 'gift-2', payerUserId: friendId.toUpperCase() }), event(3), 'x', null]))
        .toEqual([payerId, friendId])
      expect(roomGiftAccountIds(undefined)).toEqual([])
      expect(roomGiftAccountIds([{ payerUserId: 'not-an-id' }])).toEqual([])
    })

    it('reads the name of an account from its own seat row, never from the row itself', () => {
      const other = '00000000-0000-4000-8000-00000000a009'
      // The payer left the lobby and the next player got the row: another account, another name.
      const reused = [seatOf(other, 'Novo Ocupante'), seatOf(friendId, 'Amiga')]
      const seats = roomGiftSeatNames(reused)
      expect(seats.get(payerId)).toBeUndefined()
      expect(seats.get(other)).toBe('Novo Ocupante')
      const [shown] = publicRoomGiftEvents([stored()], (account) => seats.get(account))
      expect(shown).toMatchObject({ payerName: ROOM_GIFT_UNKNOWN_NAME, recipientName: 'Amiga' })
      expect(JSON.stringify(shown)).not.toContain('Novo Ocupante')
    })

    it('prefers the seat the account still holds, then the newest row, and skips CPU and nameless rows', () => {
      const seats = roomGiftSeatNames([
        seatOf(payerId, 'Saiu Depois', { draft_status: 'left', joined_at: '2026-11-25T12:00:00.000Z' }),
        seatOf(payerId, 'Sentado', { joined_at: '2026-11-25T09:00:00.000Z' }),
        seatOf(friendId, 'Mais Antiga', { draft_status: 'left', joined_at: '2026-11-25T09:00:00.000Z' }),
        seatOf(friendId.toUpperCase(), 'Mais Nova', { draft_status: 'left', joined_at: '2026-11-25T11:00:00.000Z' }),
        seatOf('00000000-0000-4000-8000-00000000a00c', 'CPU 03', { is_cpu: true }),
        seatOf('00000000-0000-4000-8000-00000000a00d', '   '),
        { display_name: 'Sem conta', is_cpu: false },
        null,
      ])
      expect([...seats]).toEqual([[payerId, 'Sentado'], [friendId, 'Mais Nova']])
      expect(roomGiftSeatNames(undefined).size).toBe(0)
      expect(roomGiftSeatNames([seatOf(payerId, 'N'.repeat(40))]).get(payerId)).toHaveLength(24)
    })
  })

  it('writes the two accounts on the event and gives them to the events a room already has', () => {
    const sql = read('supabase/migrations/0238_room_gift_event_accounts.sql')
    expect(sql).toContain('create or replace function public.record_multiplayer_room_gift(')
    expect(sql).toContain("'payerUserId', p_payer_user_id,")
    expect(sql).toContain("'recipientUserId', p_recipient_user_id,")
    expect(sql).toContain('md5(btrim(purchase.grant_key)) = gift.item ->> \'id\'')
    expect(sql).toMatch(/grant execute on function public\.record_multiplayer_room_gift\([^)]*\)\s+to service_role;/)
    // The reset function stays as it is: no stored copy is renamed.
    expect(sql).not.toMatch(/create (or replace )?function public\.admin_reset_display_name/)
    expect(sql).not.toMatch(/^\s*(begin|commit|rollback);/m)
  })

  it('keeps the announcement out of the chat table and inside one service-role RPC', () => {
    const sql = read('supabase/migrations/0126_gift_room_context.sql')
    expect(sql).toContain('add column if not exists context jsonb')
    expect(sql).toContain('create or replace function public.record_multiplayer_room_gift(')
    expect(sql).toContain("raise exception 'service-role-only'")
    expect(sql).toContain('v_event_id := md5(btrim(p_grant_key));')
    expect(sql).toContain('jsonb_array_length(v_events) - 20')
    expect(sql).toContain("if v_room.status = 'finished' then")
    expect(sql).toContain('set is_member = true')
    expect(sql).toMatch(/grant execute on function public\.record_multiplayer_room_gift\([^)]*\)\s+to service_role;/)
    expect(sql).not.toMatch(/insert into public\.multiplayer_chat_messages/)
    // A stale settings copy from the room function must not erase the list.
    expect(sql).toContain('before update of settings on public.multiplayer_rooms')
  })
})
