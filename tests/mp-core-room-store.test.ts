// The storage rows of a room (supabase/functions/_shared/mpCore/roomStore.ts), Phase 3 (3/7): an
// input writes only the rows it changed, a reload gives back a room that plays the same game, and
// the worst room (48 humans through a World Cup 2026, every list at its bound) stays under the
// row and input budgets the Durable Object enforces.
import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../src/engine/rng'
import { buildMultiplayerLiveRound } from '../src/multiplayerLive'
import {
  ROOM_CHAT_BUFFER_MAX,
  ROOM_CHAT_UNBANS_MAX,
  ROOM_NAME_RESETS_MAX,
  ROOM_CMD_IDS_MAX,
  ROOM_EVENT_LOG_BYTES_MAX,
  ROOM_GIFT_SYNC_MIN_MS,
  ROOM_GIFTS_MAX,
  ROOM_REPORTS_MAX,
  reduceRoom,
  type RoomState,
} from '../supabase/functions/_shared/mpCore/room.ts'
import {
  ROOM_STORE_INPUT_BYTES_BUDGET,
  ROOM_STORE_PARTS,
  ROOM_STORE_ROW_BYTES_BUDGET,
  roomStoreEmptyIndex,
  roomStoreLoad,
  roomStoreWrites,
  type RoomStoreIndex,
  type RoomStorePart,
  type RoomStoreRow,
  type RoomStoreWrite,
} from '../supabase/functions/_shared/mpCore/roomStore.ts'
import { Room, T0, U, confirmAll, lobbyOfThree } from './mpRoomHarness'
import { COPA_DO_BRASIL, FullRoom, WORLD_CUP_2026, type FullRoomKind, type FullRoomStep, type LegacyRoundBuilder } from './mpRoomFull'

const realBuilder = buildMultiplayerLiveRound as unknown as LegacyRoundBuilder

// Storage as roomStorage.ts keeps it: rows in the order they were appended. A write that storage
// could not run (an update or a delete of a row that is not there, an append of one that is) fails
// the test.
class Table {
  rows: RoomStoreRow[] = []

  apply(writes: readonly RoomStoreWrite[]): void {
    for (const write of writes) {
      const at = this.rows.findIndex((row) => row.part === write.part && row.key === write.key)
      if (write.op === 'append') {
        if (at !== -1) throw new Error(`append of a stored row: ${write.part} ${write.key}`)
        this.rows.push({ part: write.part, key: write.key, value: write.value })
      } else {
        if (at === -1) throw new Error(`${write.op} of a missing row: ${write.part} ${write.key}`)
        if (write.op === 'delete') this.rows.splice(at, 1)
        else this.rows[at] = { ...this.rows[at], value: write.value }
      }
    }
  }

  bytes(): number {
    return this.rows.reduce((sum, row) => sum + Buffer.byteLength(row.value), 0)
  }
}

function writeBytes(writes: readonly RoomStoreWrite[]): { total: number; largest: number } {
  let total = 0
  let largest = 0
  for (const write of writes) {
    if (write.op === 'delete') continue
    const bytes = Buffer.byteLength(write.value)
    total += bytes
    largest = Math.max(largest, bytes)
  }
  return { total, largest }
}

// A state as JSON with sorted object keys, so two states compare whatever order their fields have.
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (entry == null || typeof entry !== 'object' || Array.isArray(entry)) return entry
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(entry).sort()) sorted[key] = (entry as Record<string, unknown>)[key]
    return sorted
  })
}

function stored(state: RoomState): { table: Table; index: RoomStoreIndex } {
  const table = new Table()
  const first = roomStoreWrites(roomStoreEmptyIndex(), state)
  table.apply(first.writes)
  return { table, index: first.index }
}

function opsOf(writes: readonly RoomStoreWrite[]): string[] {
  return writes.map((write) => `${write.op} ${write.part} ${write.key}`)
}

describe('mp room store: the rows of a state', () => {
  it('writes a new room as appends only, one core row, and loads it back', () => {
    const room = lobbyOfThree()
    const { writes, index } = roomStoreWrites(roomStoreEmptyIndex(), room.state)
    expect(writes.every((write) => write.op === 'append')).toBe(true)
    expect(writes.filter((write) => write.part === 'core')).toHaveLength(1)
    expect(writes.filter((write) => write.part === 'seat').map((write) => write.key)).toEqual(room.state.seats.map((seat) => seat.id))
    expect(writes.filter((write) => write.part === 'liveState')).toEqual([])
    const table = new Table()
    table.apply(writes)
    const loaded = roomStoreLoad(table.rows)
    expect(loaded?.state).toEqual(room.state)
    expect(canonical(loaded?.state)).toBe(canonical(room.state))
    expect(loaded?.index).toEqual(index)
    // The same state again writes nothing.
    expect(roomStoreWrites(index, room.state).writes).toEqual([])
    expect(roomStoreWrites(loaded!.index, loaded!.state).writes).toEqual([])
  })

  it('keeps the lists out of the core row, and the round on the air in a row of its own', () => {
    const room = lobbyOfThree()
    confirmAll(room, ['creator', 'ana', 'bia'])
    room.cmd('creator', 'ready', { round: 1 })
    expect(room.state.status).toBe('live')
    const { table } = stored(room.state)
    const core = JSON.parse(table.rows.find((row) => row.part === 'core')!.value) as Record<string, unknown>
    for (const field of ['seats', 'connections', 'chat', 'chatBans', 'chatUnbans', 'nameResets', 'gifts', 'reports', 'events', 'cmds']) expect(core).not.toHaveProperty(field)
    expect(core.live).toMatchObject({ round: 1, state: null })
    // Every field of the state is in a row: the core holds all that is not a list.
    expect(Object.keys(core).sort()).toEqual(Object.keys(room.state).filter((field) => !Array.isArray(room.state[field as keyof RoomState])).sort())
    expect(JSON.parse(table.rows.find((row) => row.part === 'liveState')!.value)).toEqual(room.state.live!.state)
    expect(roomStoreLoad(table.rows)?.state).toEqual(room.state)
  })

  it('writes one chat line as its row, its event, its command id and the core', () => {
    const room = lobbyOfThree()
    const { table, index } = stored(room.state)
    const out = room.cmd('ana', 'chat_send', { clientMessageId: 'msg-store-0001', body: 'boa' })
    const { writes } = roomStoreWrites(index, out.state)
    expect(opsOf(writes)).toEqual([
      'update core ',
      `append chat ${out.state.chat[0].id}`,
      `append event ${out.state.seq}`,
      `append cmd ${out.state.cmds.at(-1)!.id}`,
    ])
    table.apply(writes)
    expect(roomStoreLoad(table.rows)?.state).toEqual(out.state)
  })

  it('updates in place the seat a draft trace grows on, and nothing of the other seats', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    const { table, index } = stored(room.state)
    const out = room.cmd('ana', 'draft_ops', { fromIndex: 0, ops: [['p', 4, 2]] })
    const { writes } = roomStoreWrites(index, out.state)
    expect(opsOf(writes).filter((op) => op.includes(' seat '))).toEqual([`update seat ${room.seat('ana')!.id}`])
    const before = table.rows.map((row) => `${row.part} ${row.key}`)
    table.apply(writes)
    // An update keeps the row where it was.
    expect(table.rows.map((row) => `${row.part} ${row.key}`).slice(0, before.length)).toEqual(before)
    expect(roomStoreLoad(table.rows)?.state).toEqual(out.state)
  })

  it('writes the round on the air at the kickoff only: a ready mark leaves it alone', () => {
    const room = lobbyOfThree()
    confirmAll(room, ['creator', 'ana', 'bia'])
    const { table, index } = stored(room.state)
    const kickoff = roomStoreWrites(index, room.cmd('creator', 'ready', { round: 1 }).state)
    expect(opsOf(kickoff.writes)).toContain('append liveState ')
    table.apply(kickoff.writes)
    room.now = room.state.live!.startedAt + room.state.live!.durationMs
    const ready = roomStoreWrites(kickoff.index, room.cmd('ana', 'ready', { round: 1 }).state)
    expect(room.state.live!.ready).toHaveLength(1)
    expect(opsOf(ready.writes).filter((op) => op.includes('liveState'))).toEqual([])
    table.apply(ready.writes)
    expect(roomStoreLoad(table.rows)?.state).toEqual(room.state)
  })

  it('answers a command that waited for mp-api by updating its row in place', () => {
    const room = lobbyOfThree()
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-store-0002', body: 'oi' })
    const report = room.cmd('bia', 'chat_report', { messageId: room.state.chat[0].id, reason: 'spam' })
    const { table, index } = stored(room.state)
    const effect = report.effects.find((entry) => entry.kind === 'chat_report')!
    const out = room.input({ type: 'effect_result', effectId: effect.id, ok: true })
    const { writes } = roomStoreWrites(index, out.state)
    expect(opsOf(writes)).toContain(`update cmd ${room.state.cmds.at(-1)!.id}`)
    expect(opsOf(writes).filter((op) => op.startsWith('append cmd') || op.startsWith('delete cmd'))).toEqual([])
    table.apply(writes)
    expect(roomStoreLoad(table.rows)?.state).toEqual(out.state)
  })

  it('updates in place the chat lines a name reset renames, so a reload reads the new name', () => {
    const room = lobbyOfThree()
    room.connect('mod')
    room.cmd('mod', 'join_seat', {})
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-store-0101', body: 'oi' })
    room.cmd('bia', 'chat_send', { clientMessageId: 'msg-store-0102', body: 'ola' })
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-store-0103', body: 'tudo bem' })
    room.cmd('mod', 'name_reset', { targetPlayerId: room.seat('ana')!.id, kind: 'display_name' })
    const effect = room.allEffects().find((entry) => entry.kind === 'name_reset')!
    const { table, index } = stored(room.state)
    const out = room.input({ type: 'effect_result', effectId: effect.id, ok: true, result: { displayName: 'Jogador 0123456789abcdef' } })
    const { writes } = roomStoreWrites(index, out.state)
    const [first, , third] = out.state.chat
    // The two lines of the account, where they are; the other line and the order stay.
    expect(opsOf(writes).filter((op) => op.includes(' chat '))).toEqual([`update chat ${first.id}`, `update chat ${third.id}`])
    table.apply(writes)
    const loaded = roomStoreLoad(table.rows)!
    expect(loaded.state).toEqual(out.state)
    expect(loaded.state.chat.map((line) => line.displayName)).toEqual(['Jogador 0123456789abcdef', 'Bia', 'Jogador 0123456789abcdef'])
    expect(roomStoreWrites(loaded.index, loaded.state).writes).toEqual([])
  })

  it('appends each gift as a row of its own, drops the oldest past the bound, and loads a room stored before gifts', () => {
    const room = lobbyOfThree()
    const id = (n: number) => n.toString(16).padStart(32, '0')
    const gift = (n: number) => ({ id: id(n), at: T0 + n, payerUserId: U.ana, recipientUserId: U.bia, tier: 'member' })
    const first = room.cmd('ana', 'gift_sync', {}).effects[0]
    const { table, index } = stored(room.state)
    const out = room.input({ type: 'effect_result', effectId: first.id, ok: true, result: { gifts: Array.from({ length: ROOM_GIFTS_MAX }, (_, n) => gift(n + 1)) } })
    const written = roomStoreWrites(index, out.state)
    expect(opsOf(written.writes).filter((op) => op.includes(' gift '))).toEqual(Array.from({ length: ROOM_GIFTS_MAX }, (_, n) => `append gift ${id(n + 1)}`))
    table.apply(written.writes)
    expect(roomStoreLoad(table.rows)?.state).toEqual(out.state)
    // One more: the oldest row goes, the new one is appended, nothing else of the part is written.
    const second = room.at(ROOM_GIFT_SYNC_MIN_MS).cmd('ana', 'gift_sync', {}).effects[0]
    const more = room.input({ type: 'effect_result', effectId: second.id, ok: true, result: { gifts: [gift(99)] } })
    const next = roomStoreWrites(written.index, more.state)
    expect(opsOf(next.writes).filter((op) => op.includes(' gift '))).toEqual([`delete gift ${id(1)}`, `append gift ${id(99)}`])
    table.apply(next.writes)
    expect(roomStoreLoad(table.rows)?.state).toEqual(more.state)
    // The rows of a room from before gifts: no gift part and no giftSync in the core.
    const old = table.rows.filter((row) => row.part !== 'gift').map((row) => {
      if (row.part !== 'core') return row
      const core = JSON.parse(row.value) as Record<string, unknown>
      delete core.giftSync
      return { ...row, value: JSON.stringify(core) }
    })
    const loaded = roomStoreLoad(old)!.state
    expect(loaded.gifts).toEqual([])
    expect(loaded.giftSync).toBeNull()
  })

  it('keeps two reports of one reporter as two rows, and drops the row of a report mp-api refused', () => {
    const room = lobbyOfThree()
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-store-0003', body: 'um' })
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-store-0004', body: 'dois' })
    const { table, index: start } = stored(room.state)
    let index = start
    const persist = (state: RoomState) => {
      const result = roomStoreWrites(index, state)
      table.apply(result.writes)
      index = result.index
      expect(roomStoreLoad(table.rows)?.state).toEqual(state)
      return opsOf(result.writes).filter((op) => op.includes(' report '))
    }
    const reporter = room.seat('bia')!.userId
    const [first, second] = room.state.chat.map((line) => line.id)
    expect(persist(room.cmd('bia', 'chat_report', { messageId: first, reason: 'spam' }).state)).toEqual([`append report ${reporter}:${first}`])
    const report = room.cmd('bia', 'chat_report', { messageId: second, reason: 'hate' })
    expect(persist(report.state)).toEqual([`append report ${reporter}:${second}`])
    const effect = report.effects.find((entry) => entry.kind === 'chat_report')!
    expect(persist(room.input({ type: 'effect_result', effectId: effect.id, ok: false, error: 'report-failed' }).state)).toEqual([`delete report ${reporter}:${second}`])
    expect(table.rows.filter((row) => row.part === 'report')).toHaveLength(1)
  })

  it('refuses a state with two rows under one key', () => {
    const room = lobbyOfThree()
    const state = structuredClone(room.state)
    state.seats.push(structuredClone(state.seats[0]))
    expect(() => roomStoreWrites(roomStoreEmptyIndex(), state)).toThrow('mp-room-store: duplicate key in seat')
  })
})

describe('mp room store: the order of a list', () => {
  // A list of the state as the store sees one: chatUnbans, whose rows are small and can change.
  function unbans(keys: string[], at: Record<string, number> = {}): RoomState {
    const state = structuredClone(new Room(4).state)
    state.chatUnbans = keys.map((userId) => ({ userId, at: at[userId] ?? 0 }))
    return state
  }

  function step(from: string[], to: string[], at: Record<string, number> = {}): string[] {
    const { table, index } = stored(unbans(from))
    const { writes, index: after } = roomStoreWrites(index, unbans(to, at))
    table.apply(writes)
    const loaded = roomStoreLoad(table.rows)!
    expect(loaded.state.chatUnbans).toEqual(to.map((userId) => ({ userId, at: at[userId] ?? 0 })))
    expect(loaded.index).toEqual(after)
    return opsOf(writes).filter((op) => op.includes(' unban '))
  }

  it('appends at the end and trims at the front without touching the rows between', () => {
    expect(step(['a', 'b', 'c'], ['a', 'b', 'c', 'd'])).toEqual(['append unban d'])
    expect(step(['a', 'b', 'c'], ['b', 'c'])).toEqual(['delete unban a'])
    expect(step(['a', 'b', 'c'], ['c', 'd', 'e'])).toEqual(['delete unban a', 'delete unban b', 'append unban d', 'append unban e'])
    expect(step(['a', 'b', 'c'], ['a', 'c'])).toEqual(['delete unban b'])
    expect(step(['a', 'b', 'c'], [])).toEqual(['delete unban a', 'delete unban b', 'delete unban c'])
  })

  it('moves a row to the end by deleting and appending it', () => {
    expect(step(['a', 'b', 'c'], ['a', 'c', 'b'])).toEqual(['delete unban b', 'append unban b'])
    expect(step(['a', 'b', 'c'], ['b', 'c', 'a'], { a: 7 })).toEqual(['delete unban a', 'append unban a'])
  })

  it('rewrites everything after the first row that is new or came forward', () => {
    expect(step(['a', 'b', 'c'], ['x', 'a', 'b', 'c'])).toEqual(['delete unban a', 'delete unban b', 'delete unban c', 'append unban x', 'append unban a', 'append unban b', 'append unban c'])
    expect(step(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['delete unban a', 'delete unban b', 'append unban a', 'append unban b'])
  })

  it('updates a changed row where it is', () => {
    expect(step(['a', 'b', 'c'], ['a', 'b', 'c'], { b: 9 })).toEqual(['update unban b'])
    expect(step(['a', 'b', 'c'], ['b', 'c', 'd'], { c: 9 })).toEqual(['delete unban a', 'update unban c', 'append unban d'])
  })

  it('reaches any next list from any list (seeded random lists)', () => {
    const random = mulberry32(20261126)
    const pick = (max: number) => Math.floor(random() * max)
    let keys: string[] = []
    let at: Record<string, number> = {}
    let { table, index } = stored(unbans(keys))
    for (let round = 0; round < 400; round += 1) {
      const next = [...keys]
      const nextAt = { ...at }
      for (let change = pick(4); change >= 0; change -= 1) {
        const kind = pick(5)
        if (kind === 0) next.push(`k${round}-${change}`)
        else if (kind === 1 && next.length > 0) next.splice(pick(next.length), 1)
        else if (kind === 2 && next.length > 0) next.push(...next.splice(pick(next.length), 1))
        else if (kind === 3 && next.length > 0) nextAt[next[pick(next.length)]] = round + 1
        else if (kind === 4) next.splice(pick(next.length + 1), 0, `m${round}-${change}`)
      }
      const state = unbans(next, nextAt)
      const result = roomStoreWrites(index, state)
      table.apply(result.writes)
      const loaded = roomStoreLoad(table.rows)!
      expect(loaded.state.chatUnbans).toEqual(state.chatUnbans)
      expect(loaded.index).toEqual(result.index)
      keys = next
      at = nextAt
      // Half of the rounds go on from what a reload gives, as after a restart.
      index = round % 2 === 0 ? result.index : loaded.index
    }
    expect(keys.length).toBeGreaterThan(0)
    ;({ table, index } = stored(unbans(keys, at)))
    expect(roomStoreWrites(index, unbans(keys, at)).writes).toEqual([])
    expect(table.rows.filter((row) => row.part === 'unban').map((row) => row.key)).toEqual(keys)
  })
})

describe('mp room store: loading', () => {
  const rowsOf = (state: RoomState) => stored(state).table.rows

  it('answers null when storage has no row', () => {
    expect(roomStoreLoad([])).toBeNull()
  })

  it('refuses rows it did not write', () => {
    const room = lobbyOfThree()
    confirmAll(room, ['creator', 'ana', 'bia'])
    room.cmd('creator', 'ready', { round: 1 })
    const rows = rowsOf(room.state)
    expect(() => roomStoreLoad([...rows, { part: 'draft' as RoomStorePart, key: 'x', value: '{}' }])).toThrow('mp-room-store: unknown part')
    expect(() => roomStoreLoad(rows.filter((row) => row.part !== 'core'))).toThrow('mp-room-store: no single core row')
    expect(() => roomStoreLoad([...rows, rows.find((row) => row.part === 'core')!])).toThrow('mp-room-store: duplicate key in core')
    expect(() => roomStoreLoad(rows.filter((row) => row.part !== 'liveState'))).toThrow('mp-room-store: live round and its row do not match')
    expect(() => roomStoreLoad([...rowsOf(lobbyOfThree().state), rows.find((row) => row.part === 'liveState')!])).toThrow('mp-room-store: live round and its row do not match')
    expect(() => roomStoreLoad([...rows, rows.find((row) => row.part === 'seat')!])).toThrow('mp-room-store: duplicate key in seat')
    const other = rows.map((row) => (row.part === 'core' ? { ...row, value: JSON.stringify({ ...JSON.parse(row.value), v: 2 }) } : row))
    expect(() => roomStoreLoad(other)).toThrow('mp-room-store: unknown state version')
  })

  it('has a row part for every list of the state', () => {
    // A list added to RoomState without a part here would sit in the core row and be rewritten on
    // every input. This fails when the reducer grows one, so the store gets it too.
    const lists = Object.entries(new Room(4).state).filter(([, value]) => Array.isArray(value)).map(([field]) => field).sort()
    expect(lists).toEqual(['chat', 'chatBans', 'chatUnbans', 'cmds', 'connections', 'events', 'gifts', 'nameResets', 'reports', 'seats'])
    expect([...ROOM_STORE_PARTS].sort()).toEqual(['ban', 'chat', 'cmd', 'conn', 'core', 'event', 'gift', 'liveState', 'report', 'reset', 'seat', 'unban'])
  })
})

// The two largest rooms: the World Cup 2026 has the largest round (groups, 48 seats), the Copa do
// Brasil the most seats (64).
const FULL_ROOMS: [string, FullRoomKind, number][] = [
  ['48 humans through a World Cup 2026', WORLD_CUP_2026, 7],
  ['64 humans through a Copa do Brasil', COPA_DO_BRASIL, 6],
]

describe('mp room store: a room that keeps nothing in memory', () => {
  const kind = WORLD_CUP_2026

  it('plays the same World Cup with 48 humans when every input starts from a reload of the rows', () => {
    // The room that never leaves memory.
    const outputs: string[] = []
    const memory = new FullRoom({
      kind,
      buildLiveRound: realBuilder,
      onStep: ({ out }) => outputs.push(JSON.stringify([out.events, out.acks, out.effects, out.logs])),
    })
    // The room that keeps nothing between two inputs: it reads its rows, runs the input, writes.
    const table = new Table()
    let at = 0
    const reloaded = new FullRoom({
      kind,
      buildLiveRound: realBuilder,
      reduce: (_state, input, now, deps) => {
        const loaded = roomStoreLoad(table.rows)
        if (!loaded) throw new Error('no rows')
        const out = reduceRoom(loaded.state, input, now, deps)
        table.apply(roomStoreWrites(loaded.index, out.state).writes)
        return out
      },
      onStep: ({ label, out }) => {
        if (JSON.stringify([out.events, out.acks, out.effects, out.logs]) !== outputs[at]) throw new Error(`step ${at} (${label}) differs after a reload`)
        at += 1
      },
    })
    table.apply(roomStoreWrites(roomStoreEmptyIndex(), reloaded.state).writes)
    const play = (room: FullRoom) => {
      room.seatEveryone()
      room.draft(true)
      const rounds = room.playToTheEnd()
      room.fillChat(300)
      return rounds
    }
    expect(play(memory)).toBeGreaterThanOrEqual(7)
    play(reloaded)
    expect(at).toBe(outputs.length)
    expect(at).toBeGreaterThan(1000)
    expect(memory.state).toMatchObject({ status: 'finished', finishReason: 'complete' })
    expect(canonical(roomStoreLoad(table.rows)?.state)).toBe(canonical(memory.state))
  }, 240_000)
})

describe.each(FULL_ROOMS)('mp room store: %s with the real round builder', (name, kind, minRounds) => {

  it('writes a few KB per input, never the whole state, and stays under the row and input budgets', () => {
    const table = new Table()
    let index = roomStoreEmptyIndex()
    const perLabel = new Map<string, { inputs: number; maxBytes: number; maxRows: number; ms: number[]; eventBytes: number }>()
    let largestRow = 0
    let largestInput = 0
    let largestState = 0
    const persist = ({ label, out }: FullRoomStep) => {
      const before = performance.now()
      const result = roomStoreWrites(index, out.state)
      const ms = performance.now() - before
      table.apply(result.writes)
      index = result.index
      const { total, largest } = writeBytes(result.writes)
      const seen = perLabel.get(label) ?? { inputs: 0, maxBytes: 0, maxRows: 0, ms: [], eventBytes: 0 }
      seen.ms.push(ms)
      const eventBytes = seen.eventBytes + out.events.reduce((sum, event) => sum + Buffer.byteLength(JSON.stringify(event)), 0)
      perLabel.set(label, { inputs: seen.inputs + 1, maxBytes: Math.max(seen.maxBytes, total), maxRows: Math.max(seen.maxRows, result.writes.length), ms: seen.ms, eventBytes })
      largestRow = Math.max(largestRow, largest)
      largestInput = Math.max(largestInput, total)
    }
    const room = new FullRoom({ kind, buildLiveRound: realBuilder, onStep: persist })
    const first = roomStoreWrites(index, room.state)
    table.apply(first.writes)
    index = first.index
    const check = () => {
      // What storage holds is the state, row for row, in no more bytes than the state as one value.
      const loaded = roomStoreLoad(table.rows)!
      expect(canonical(loaded.state)).toBe(canonical(room.state))
      expect(loaded.index).toEqual(index)
      const stateBytes = Buffer.byteLength(JSON.stringify(room.state))
      expect(table.bytes()).toBeLessThanOrEqual(stateBytes)
      largestState = Math.max(largestState, stateBytes)
    }
    room.seatEveryone()
    check()
    room.draft(true)
    check()
    let rounds = 0
    while (room.state.status !== 'finished') {
      room.playRound()
      rounds += 1
      check()
    }
    expect(rounds).toBeGreaterThanOrEqual(minRounds)
    // Then the lists that only fill over a long room: the chat buffer, the event log at its byte
    // bound and the command ids.
    room.fillChat(ROOM_CMD_IDS_MAX)
    check()
    expect(room.state.chat).toHaveLength(ROOM_CHAT_BUFFER_MAX)
    expect(room.state.cmds).toHaveLength(ROOM_CMD_IDS_MAX)
    expect(room.state.eventBytes).toBeGreaterThan(ROOM_EVENT_LOG_BYTES_MAX - 4096)
    // And the two lists no room fills by playing: every report and every unban kept. Written from
    // the state, as the first write of a room is; not an input.
    const full = structuredClone(room.state)
    full.reports = Array.from({ length: ROOM_REPORTS_MAX }, () => ({ reporterUserId: room.uuid('3333aaaa'), messageId: room.uuid('3333bbbb'), at: room.now }))
    full.chatUnbans = Array.from({ length: ROOM_CHAT_UNBANS_MAX }, () => ({ userId: room.uuid('3333cccc'), at: room.now }))
    full.nameResets = Array.from({ length: ROOM_NAME_RESETS_MAX }, () => ({ userId: room.uuid('3333dddd'), displayName: '\u{1F600}'.repeat(24), at: room.now }))
    const lists = roomStoreWrites(index, full)
    table.apply(lists.writes)
    expect(canonical(roomStoreLoad(table.rows)!.state)).toBe(canonical(full))
    const fullBytes = Buffer.byteLength(JSON.stringify(full))
    expect(table.bytes()).toBeLessThanOrEqual(fullBytes)

    if (process.env.MP_ROOM_STORE_MEASURE) {
      const quantile = (values: number[], q: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))]
      const labels = Object.fromEntries([...perLabel].map(([label, seen]) => [label, { inputs: seen.inputs, maxBytes: seen.maxBytes, maxRows: seen.maxRows, msP50: quantile(seen.ms, 0.5), msP95: quantile(seen.ms, 0.95), eventBytes: seen.eventBytes }]))
      const report = { name, largestRow, largestInput, largestState, fullBytes, tableBytes: table.bytes(), rows: table.rows.length, steps: room.steps, rounds, labels }
      writeFileSync(`${process.env.MP_ROOM_STORE_MEASURE}-${kind.competition}.json`, JSON.stringify(report, null, 2))
    }

    // The budgets, with the measured sizes as a floor (a measure that stops measuring fails too).
    expect(largestRow).toBeGreaterThan(30_000)
    expect(largestRow).toBeLessThanOrEqual(ROOM_STORE_ROW_BYTES_BUDGET / 2)
    expect(largestInput).toBeGreaterThan(largestRow)
    expect(largestInput).toBeLessThanOrEqual(ROOM_STORE_INPUT_BYTES_BUDGET / 2)
    // The inputs a full room sends most write a few rows of a few KB, with the state near 1 MiB.
    const most = (label: string) => perLabel.get(label) ?? { inputs: 0, maxBytes: Infinity, maxRows: Infinity }
    expect(most('chat_send_full').inputs).toBe(ROOM_CMD_IDS_MAX)
    expect(largestState).toBeGreaterThan(40 * 16 * 1024)
    for (const label of ['chat_send', 'chat_send_full', 'presence', 'connect', 'disconnect', 'draft_ops', 'chat_report', 'join_seat']) {
      expect(most(label).maxBytes, label).toBeLessThanOrEqual(16 * 1024)
      expect(most(label).maxRows, label).toBeLessThanOrEqual(16)
    }
    // Only a kickoff writes the round on the air.
    expect(most('kickoff').maxBytes).toBe(largestInput)
  }, 240_000)
})
