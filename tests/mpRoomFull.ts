// A full room for the tests that measure the room at its size limit: every seat a human (48 through
// a World Cup 2026, or 64 through a Copa do Brasil, the largest room there is), with long names,
// the longest draft traces, chat, a report, an admin ban, idle and dropped sockets. The caller
// gives the round builder (the engine's, mapped from legacy rows) and may replace the reducer
// call, to put storage between two inputs.
import type { MpCmdArgs, MpDraftOp, MpOp } from '../supabase/functions/_shared/mpCore/protocol.ts'
import { MP_CHAT_BODY_MAX, MP_DRAFT_OPS_MAX } from '../supabase/functions/_shared/mpCore/protocol.ts'
import {
  ROOM_ROUND_START_TIMEOUT_MS,
  createRoom,
  reduceRoom,
  type RoomActor,
  type RoomDeps,
  type RoomEffect,
  type RoomInput,
  type RoomOutput,
  type RoomState,
} from '../supabase/functions/_shared/mpCore/room.ts'
import { buildRoomLiveRound, type LiveRoundEngine } from '../supabase/functions/_shared/multiplayerLiveRound.ts'
import { roomEngine } from '../workers/mp-rooms/src/roomDeps.ts'
import { CONFIRM, ROOM_ID, T0 } from './mpRoomHarness'

// competition, league, mode (multiplayerCompetitionConfig, src/multiplayer.ts:480-487) and the
// one room size of each (MULTIPLAYER_ROOM_SIZES, src/multiplayer.ts:229-250).
export interface FullRoomKind {
  competition: string
  league: string
  mode: string
  capacity: number
}
export const WORLD_CUP_2026: FullRoomKind = { competition: 'worldcup2026', league: 'wc2026', mode: 'worldcup', capacity: 48 }
// The room with the most seats.
export const COPA_DO_BRASIL: FullRoomKind = { competition: 'copadobrasil', league: 'brasileirao', mode: 'copadobrasil', capacity: 64 }

const POSITIONS = ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'PE', 'CA']

// The engine's round builder over the legacy rows (buildMultiplayerLiveRound, src/multiplayerLive.ts,
// or the bundle's buildAuthoritativeMultiplayerLiveRound). The room gets it through the round shell
// RoomDO runs (buildRoomLiveRound, _shared/multiplayerLiveRound.ts).
export type LegacyRoundBuilder = LiveRoundEngine['buildAuthoritativeMultiplayerLiveRound']

export interface FullRoomStep {
  label: string
  input: RoomInput
  now: number
  out: RoomOutput
}

export interface FullRoomOptions {
  kind?: FullRoomKind
  buildLiveRound: LegacyRoundBuilder
  // Defaults to reduceRoom.
  reduce?: (state: RoomState, input: RoomInput, now: number, deps: RoomDeps) => RoomOutput
  // After every input, with the state already replaced.
  onStep?: (step: FullRoomStep) => void
}

export class FullRoom {
  readonly kind: FullRoomKind
  readonly deps: RoomDeps
  readonly actors: RoomActor[]
  readonly admin: RoomActor
  state: RoomState
  now = T0
  steps = 0
  private next = 0
  private readonly reduce: NonNullable<FullRoomOptions['reduce']>
  private readonly onStep: FullRoomOptions['onStep']

  constructor(options: FullRoomOptions) {
    this.kind = options.kind ?? WORLD_CUP_2026
    this.reduce = options.reduce ?? reduceRoom
    this.onStep = options.onStep
    // XIs with names at the 40-character cut of cleanXIEntry.
    const xiOf = (slot: number) => POSITIONS.map((pos, index) => ({ pos, name: `${'Jogadorinho'.repeat(4)} ${slot}-${index}`.slice(0, 40), overall: 70 + ((slot + index) % 25) }))
    this.deps = {
      newId: () => this.uuid('00000000'),
      chatTextAllowed: () => true,
      buildAutoDrafts: (input) => {
        const bySlot: Record<number, { xi: Record<string, unknown>[]; average: number; displayName: string; displayNames: Record<string, string> }> = {}
        for (let slot = 1; slot <= input.room.capacity; slot += 1) {
          bySlot[slot] = { xi: xiOf(slot), average: 80, displayName: `Seleção ${slot}`, displayNames: { pt: `Seleção ${slot}`, en: `Team ${slot}`, es: `Selección ${slot}` } }
        }
        return { ok: true, bySlot, poolHash: 'f'.repeat(64) }
      },
      verifyDraft: (input) => ({ verdict: 'match', xi: xiOf(input.seat.slot) }),
      buildLiveRound: (input) => buildRoomLiveRound(input, { ...roomEngine, buildAuthoritativeMultiplayerLiveRound: options.buildLiveRound }),
    }
    const big = (index: number, extra: Partial<RoomActor> = {}): RoomActor => ({
      socketId: this.uuid('5555aaaa'),
      userId: `66666666-6666-4666-8666-${String(index).padStart(12, '0')}`,
      userKey: 'f'.repeat(64),
      displayName: '\u{1F600}'.repeat(24),
      isMember: true,
      isAdmin: false,
      isModerator: false,
      chatBan: null,
      ticketIssuedAt: null,
      ...extra,
    })
    this.actors = Array.from({ length: this.kind.capacity }, (_, index) => big(index))
    // The admin watches without a seat.
    this.admin = big(900, { isAdmin: true })
    const out = createRoom(
      { id: ROOM_ID, code: 'ABC2345', visibility: 'public', ...this.kind, seed: 20261126, engineVersion: 8, settings: {}, creator: this.actors[0] },
      this.now,
      this.deps,
    )
    this.state = out.state
  }

  uuid(prefix: string): string {
    this.next += 1
    return `${prefix}-0000-4000-8000-${String(this.next).padStart(12, '0')}`
  }

  run(label: string, input: RoomInput): RoomOutput {
    const out = this.reduce(this.state, input, this.now, this.deps)
    this.state = out.state
    this.steps += 1
    this.onStep?.({ label, input, now: this.now, out })
    return out
  }

  cmd<O extends MpOp>(who: RoomActor, op: O, args: MpCmdArgs[O], label: string = op): RoomOutput {
    return this.run(label, { type: 'cmd', actor: who, id: this.uuid('7777aaaa'), op, args } as RoomInput)
  }

  seatId(who: RoomActor): string {
    const seat = this.state.seats.find((entry) => entry.userId === who.userId && entry.draftStatus !== 'left')
    if (!seat) throw new Error('no seat')
    return seat.id
  }

  // Every account opens a socket and takes a seat; the admin only watches.
  seatEveryone(): void {
    for (const [index, entry] of this.actors.entries()) {
      this.run('connect', { type: 'connect', actor: entry })
      if (index > 0) this.cmd(entry, 'join_seat', {})
    }
    this.run('connect', { type: 'connect', actor: this.admin })
  }

  // The draft with the longest trace the protocol takes, sent in four parts. `together`: every
  // seat keeps its whole trace before the first confirm (the most the draft holds at once).
  draft(together: boolean): void {
    this.cmd(this.actors[0], 'start_draft', {})
    const trace: MpDraftOp[] = Array.from({ length: MP_DRAFT_OPS_MAX }, (_, index) => (index % 3 === 2 ? ['s', 10, 999] : ['p', 999, index % 11]))
    const send = (entry: RoomActor) => {
      for (let from = 0; from < trace.length; from += 20) this.cmd(entry, 'draft_ops', { fromIndex: from, ops: trace.slice(from, from + 20) })
    }
    if (together) {
      for (const entry of this.actors) send(entry)
      for (const entry of this.actors) this.cmd(entry, 'confirm_draft', CONFIRM)
    } else {
      for (const entry of this.actors) {
        send(entry)
        this.cmd(entry, 'confirm_draft', CONFIRM)
      }
    }
  }

  chatLine(who: RoomActor, label = 'chat_send'): RoomOutput {
    return this.cmd(who, 'chat_send', { clientMessageId: `${this.uuid('9999aaaa')}-${'c'.repeat(20)}`, body: '\u{1F600}'.repeat(MP_CHAT_BODY_MAX) }, label)
  }

  // One round: the host kicks off, the room talks during the broadcast (with a report and an admin
  // ban that mp-api answers, an idle socket and a socket that drops and comes back), then everyone
  // is ready. Returns the effects of the round.
  playRound(): RoomEffect[] {
    const effects: RoomEffect[] = []
    const keep = (out: RoomOutput) => {
      effects.push(...out.effects)
      return out
    }
    this.now += 1000
    keep(this.cmd(this.actors[0], 'ready', { round: this.state.currentRound + 1 }, 'kickoff'))
    if (this.state.status !== 'live') {
      // The host is out of the cup and may not start the round: the room's own timer does.
      this.now += ROOM_ROUND_START_TIMEOUT_MS
      keep(this.run('kickoff', { type: 'alarm' }))
    }
    const live = this.state.live
    if (this.state.status !== 'live' || !live) throw new Error('the round did not start')
    this.now += 500
    for (const entry of this.actors) keep(this.chatLine(entry))
    const reported = this.state.chat[this.state.chat.length - 1]
    const answered = [
      keep(this.cmd(this.actors[1], 'chat_report', { messageId: reported.id, reason: 'spam' })),
      keep(this.cmd(this.admin, 'chat_moderate', { targetPlayerId: this.seatId(this.actors[5 + this.state.currentRound]), banHours: 1 })),
    ]
    for (const effect of answered.flatMap((out) => out.effects)) {
      if (effect.kind === 'chat_report') keep(this.run('effect_result', { type: 'effect_result', effectId: effect.id, ok: true }))
      if (effect.kind === 'chat_moderate') keep(this.run('effect_result', { type: 'effect_result', effectId: effect.id, ok: true, result: { bannedUntil: this.now + 3_600_000 } }))
    }
    keep(this.cmd(this.actors[3], 'presence', { idle: true }))
    keep(this.run('disconnect', { type: 'disconnect', socketId: this.actors[4].socketId }))
    keep(this.run('connect', { type: 'connect', actor: this.actors[4] }))
    keep(this.cmd(this.actors[3], 'presence', { idle: false }))
    this.now = live.startedAt + live.durationMs
    for (const entry of this.actors) {
      if (this.state.status === 'live') keep(this.cmd(entry, 'ready', { round: this.state.currentRound }))
    }
    return effects
  }

  // Every round to the end, then the answer of mp-api to the results.
  playToTheEnd(): number {
    let rounds = 0
    while (this.state.status !== 'finished') {
      const effects = this.playRound()
      rounds += 1
      if (rounds > 20) throw new Error('the room does not end')
      for (const effect of effects) {
        if (effect.kind !== 'room_results') continue
        const points: Record<string, number> = {}
        for (const [index, player] of effect.players.entries()) points[player.seatId] = 100 - index
        this.run('effect_result', { type: 'effect_result', effectId: effect.id, ok: true, result: { rankingPointsByPlayerId: points } })
      }
    }
    return rounds
  }

  // `count` more chat lines, at the rate the room allows (2 per seat in 10 s).
  fillChat(count: number): void {
    for (let index = 0; index < count; index += 1) {
      if (index % (this.actors.length * 2) === 0) this.now += 10_000
      this.chatLine(this.actors[index % this.actors.length], 'chat_send_full')
    }
  }
}
