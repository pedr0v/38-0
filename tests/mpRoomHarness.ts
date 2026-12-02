// The driver of the pure room reducer (supabase/functions/_shared/mpCore/room.ts) shared by its
// test files: accounts, fake dependencies, and a room that keeps its state, outputs and clock.
import { expect } from 'vitest'
import type { MpCmdArgs, MpOp } from '../supabase/functions/_shared/mpCore/protocol.ts'
import {
  createRoom,
  reduceRoom,
  type RoomActor,
  type RoomAutoDraftInput,
  type RoomAutoDraftResult,
  type RoomDeps,
  type RoomDraftVerdict,
  type RoomDraftVerifyInput,
  type RoomEffect,
  type RoomInit,
  type RoomInput,
  type RoomLiveRoundInput,
  type RoomLiveRoundResult,
  type RoomOutput,
  type RoomState,
} from '../supabase/functions/_shared/mpCore/room.ts'

export const T0 = 1_795_000_000_000
export const ROOM_ID = '11111111-1111-4111-8111-111111111111'
// Accounts: a creator, three players, a moderator, the admin.
export const U = {
  creator: '22222222-2222-4222-8222-222222222201',
  ana: '22222222-2222-4222-8222-222222222202',
  bia: '22222222-2222-4222-8222-222222222203',
  mod: '22222222-2222-4222-8222-222222222204',
  admin: '22222222-2222-4222-8222-222222222205',
  carla: '22222222-2222-4222-8222-222222222206',
} as const
export type Who = keyof typeof U

export function actor(who: Who | null, extra: Partial<RoomActor> = {}): RoomActor {
  if (who == null) {
    return { socketId: 'socket-spectator', userId: null, userKey: null, displayName: null, isMember: false, isAdmin: false, isModerator: false, chatBan: null, ticketIssuedAt: null, ...extra }
  }
  return {
    socketId: `socket-${who}`,
    userId: U[who],
    userKey: `key-${who}`,
    displayName: who[0].toUpperCase() + who.slice(1),
    isMember: who === 'creator',
    isAdmin: who === 'admin',
    isModerator: who === 'mod',
    chatBan: null,
    ticketIssuedAt: null,
    ...extra,
  }
}

export function xi(tag: string) {
  return Array.from({ length: 11 }, (_, index) => ({ pos: 'MEI', name: `${tag} ${index + 1}`, overall: 70 + index }))
}

// A confirm for the reducer tests, whose verifier is the harness's: the shape of the protocol (a
// trace and an XI of 11), the content decided by `verifyResult`.
export const CONFIRM: MpCmdArgs['confirm_draft'] = { ops: [['p', 0, 0]], xi: xi('Confirmada') }

export interface Harness {
  deps: RoomDeps
  draftCalls: RoomAutoDraftInput[]
  verifyCalls: RoomDraftVerifyInput[]
  liveCalls: RoomLiveRoundInput[]
  allowChat: (body: string) => boolean
  draftResult: ((input: RoomAutoDraftInput) => RoomAutoDraftResult) | null
  verifyResult: (input: RoomDraftVerifyInput) => RoomDraftVerdict
  liveResult: (input: RoomLiveRoundInput) => RoomLiveRoundResult
  // Rounds of the fake competition of fakeRound.
  rounds: number
}

// A round of a fake competition: one fixture per pair of confirmed seats, `h.rounds` rounds, the
// lowest slot champion. The real builder runs in the shell (tests of the engine bundle).
export function fakeRound(h: Harness, input: RoomLiveRoundInput): RoomLiveRoundResult {
  const players = input.players.filter((player) => player.draftStatus === 'confirmed' && player.xi)
  const roundNumber = input.room.currentRound + 1
  if (players.length < 2 || roundNumber > h.rounds) return { ok: false, error: 'invalid-live-round' }
  const fixtures = []
  for (let index = 0; index + 1 < players.length; index += 2) {
    fixtures.push({ id: `m${index / 2 + 1}`, homePlayerId: players[index].id, awayPlayerId: players[index + 1].id, homeGoals: 1, awayGoals: 0, duration: 90, events: [] })
  }
  const complete = roundNumber === h.rounds
  return {
    ok: true,
    liveState: {
      roundNumber,
      label: `Rodada ${roundNumber}`,
      createdAt: '2000-01-01T00:00:00.000Z',
      status: 'complete',
      phase: complete ? 'finished' : 'league',
      speed: 'normal',
      fixtures,
      readyPlayerIds: ['stale-ready-id'],
      holdMs: 1300,
      tournamentComplete: complete,
      championPlayerId: complete ? players[0].id : null,
      table: players.map((player) => ({ playerId: player.id, played: roundNumber, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0 })),
    },
  }
}

export function harness(): Harness {
  let next = 0
  const h: Harness = {
    draftCalls: [],
    verifyCalls: [],
    liveCalls: [],
    allowChat: (body) => !/palavrao/.test(body),
    draftResult: null,
    verifyResult: (input) => ({ verdict: 'match', xi: xi(`V${input.seat.slot}`) }),
    liveResult: (input) => fakeRound(h, input),
    rounds: 2,
    deps: {
      newId: () => {
        next += 1
        return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`
      },
      chatTextAllowed: (body) => h.allowChat(body),
      buildAutoDrafts: (input) => {
        h.draftCalls.push(input)
        if (h.draftResult) return h.draftResult(input)
        const bySlot: Record<number, { xi: ReturnType<typeof xi>; average: number; displayName: string; displayNames: Record<string, string> | null }> = {}
        for (let slot = 1; slot <= input.room.capacity; slot += 1) {
          bySlot[slot] = { xi: xi(`S${slot}`), average: 75, displayName: `CPU ${String(slot).padStart(2, '0')}`, displayNames: { pt: `CPU ${slot}`, en: `CPU ${slot}`, es: `CPU ${slot}` } }
        }
        return { ok: true, bySlot, poolHash: 'pool-hash-1' }
      },
      verifyDraft: (input) => {
        h.verifyCalls.push(input)
        return h.verifyResult(input)
      },
      buildLiveRound: (input) => {
        h.liveCalls.push(input)
        return h.liveResult(input)
      },
    },
  }
  return h
}

// A room driver: keeps the state and every output, with a clock.
export class Room {
  h = harness()
  state: RoomState
  now = T0
  outputs: RoomOutput[] = []
  cmdCount = 0

  constructor(capacity = 4, creatorExtra: Partial<RoomActor> = {}, init: Partial<RoomInit> = {}) {
    const out = createRoom(
      {
        id: ROOM_ID,
        code: 'ABC2345',
        visibility: 'public',
        competition: 'brasileirao',
        league: 'brasileirao',
        mode: 'roundRobin',
        capacity,
        seed: 12345,
        engineVersion: 8,
        settings: {},
        creator: actor('creator', creatorExtra),
        ...init,
      },
      this.now,
      this.h.deps,
    )
    this.state = out.state
    this.outputs.push(out)
  }

  input(input: RoomInput): RoomOutput {
    const out = reduceRoom(this.state, input, this.now, this.h.deps)
    this.state = out.state
    this.outputs.push(out)
    return out
  }

  cmd<O extends MpOp>(who: Who | null, op: O, args: MpCmdArgs[O], options: { id?: string; actor?: Partial<RoomActor> } = {}): RoomOutput {
    this.cmdCount += 1
    const id = options.id ?? `aaaaaaaa-aaaa-4aaa-8aaa-${String(this.cmdCount).padStart(12, '0')}`
    return this.input({ type: 'cmd', actor: actor(who, options.actor), id, op, args } as RoomInput)
  }

  connect(who: Who | null, extra: Partial<RoomActor> = {}): RoomOutput {
    return this.input({ type: 'connect', actor: actor(who, extra) })
  }

  disconnect(who: Who): RoomOutput {
    return this.input({ type: 'disconnect', socketId: `socket-${who}` })
  }

  at(ms: number): this {
    this.now = T0 + ms
    return this
  }

  alarm(): RoomOutput {
    return this.input({ type: 'alarm' })
  }

  seat(who: Who) {
    return this.state.seats.find((seat) => seat.userId === U[who] && seat.draftStatus !== 'left')
  }

  allEvents() {
    return this.outputs.flatMap((out) => out.events)
  }

  allEffects(): RoomEffect[] {
    return this.outputs.flatMap((out) => out.effects)
  }
}

export function ack(out: RoomOutput) {
  expect(out.acks).toHaveLength(1)
  return out.acks[0]
}

// Starts the draft (when still in the lobby) and confirms the given seats.
export function confirmAll(room: Room, who: Who[]): void {
  if (room.state.status === 'lobby') room.cmd('creator', 'start_draft', {})
  for (const name of who) room.cmd(name, 'confirm_draft', CONFIRM)
}

// Three humans seated and online in a 4-seat room.
export function lobbyOfThree(): Room {
  const room = new Room(4)
  room.connect('creator')
  room.connect('ana')
  room.cmd('ana', 'join_seat', {})
  room.connect('bia')
  room.cmd('bia', 'join_seat', {})
  return room
}
