// The client's fold of a Durable Object room (src/mpRoomView.ts) against the reducer
// (supabase/functions/_shared/mpCore/room.ts): rooms driven by seeded random inputs, watched by
// sockets that open at random moments (a welcome of that moment), and after every input each
// socket's view, folded from the events that came over the wire, must be the reducer's own
// snapshot for that viewer, but for what the header of mpRoomView.ts lists.
import { describe, expect, it } from 'vitest'
import type { MpCmdArgs } from '../supabase/functions/_shared/mpCore/protocol.ts'
import {
  ROOM_DRAFT_SWEEP_MS,
  roomChatHistory,
  roomSeatOfUser,
  roomSnapshot,
  type RoomInput,
  type RoomOutput,
} from '../supabase/functions/_shared/mpCore/room.ts'
import {
  MP_ROOM_VIEW_CHAT_MAX,
  foldMpRoomEvent,
  mpRoomViewFrom,
  mpRoomViewWithOwnXi,
  mpRoomViewWithSeat,
  type MpRoomView,
} from '../src/mpRoomView'
import { Room, T0, U, fakeRound, xi, type Who } from './mpRoomHarness'

type Row = Record<string, unknown>

const PEOPLE: Who[] = ['creator', 'ana', 'bia', 'carla', 'mod']

function lcg(seed: number) {
  let value = seed >>> 0
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0
    return value / 2 ** 32
  }
}

// What a socket gets at its welcome, at this moment of the room.
function welcome(room: Room, who: Who | null): MpRoomView {
  const seat = who ? roomSeatOfUser(room.state, U[who]) : null
  const wire = JSON.parse(JSON.stringify({
    seq: room.state.seq,
    playerId: seat?.id ?? null,
    snapshot: roomSnapshot(room.state, seat?.id ?? null, room.now),
    chat: roomChatHistory(room.state),
  }))
  return mpRoomViewFrom(wire)
}

// The fields the fold does not claim (mpRoomView.ts, header).
// `ownXiKnown`: the viewer confirmed its own draft and set the XI it sent (mpRoomViewWithOwnXi).
// Otherwise its XI while the room drafts is the one of the last snapshot: the fallback XI of the
// start is shown to it only there (and a seat given up keeps it as a CPU).
function comparable(snapshot: { room: Row; players: Row[] }, viewerId: string | null, ownXiKnown: boolean): unknown {
  const copy = JSON.parse(JSON.stringify(snapshot)) as { room: Row; players: Row[] }
  delete copy.room.updated_at
  for (const player of copy.players) {
    if (player.presence_connected === true) delete player.last_seen_at
    if (viewerId != null && player.id === viewerId) {
      delete player.draft_ops
      if (copy.room.status === 'drafting' && !ownXiKnown) {
        delete player.xi
        delete player.average
      }
    }
  }
  return copy
}

interface Watcher {
  who: Who | null
  view: MpRoomView
  events: number
  ownXiKnown: boolean
}

// Folds the events of an output into the watcher's view; answers the lines the folds took back.
function foldAll(watcher: Watcher, out: RoomOutput): number {
  let taken = 0
  for (const event of out.events) {
    const wire = JSON.parse(JSON.stringify({ seq: event.seq, event: event.event, data: event.data }))
    const fold = foldMpRoomEvent(watcher.view, wire)
    if (fold.kind !== 'applied') throw new Error(`${watcher.who ?? 'spectator'}: ${fold.kind} at ${event.seq} (${event.event})`)
    // What the fold says it took back: the lines the event names that this view held, and no other.
    const named = new Set<unknown>(event.event === 'chat' && Array.isArray(event.data.removed) ? event.data.removed : [])
    expect(fold.removed).toEqual(watcher.view.chat.filter((line) => named.has(line.id)).map((line) => line.id))
    taken += fold.removed.length
    watcher.view = fold.view
    watcher.events += 1
  }
  return taken
}

function check(room: Room, watcher: Watcher, step: string): void {
  const viewerId = watcher.view.playerId
  expect(watcher.view.seq, step).toBe(room.state.seq)
  expect(comparable(watcher.view.snapshot as unknown as { room: Row; players: Row[] }, viewerId, watcher.ownXiKnown), `${step} (${watcher.who ?? 'spectator'})`).toEqual(
    comparable(roomSnapshot(room.state, viewerId, room.now), viewerId, watcher.ownXiKnown),
  )
  const history = roomChatHistory(room.state)
  const shown = Math.min(history.length, watcher.view.chat.length)
  expect(JSON.parse(JSON.stringify(watcher.view.chat.slice(-shown))), step).toEqual(history.slice(-shown))
}

interface Run {
  ownXiSets: number
  events: number
  statuses: Set<string>
  finished: boolean
  // Name resets that renamed chat lines the watchers held (a `chat` event with `renamed`).
  renames: number
  // Gift lists the watchers folded (a `gift` event).
  gifts: number
  // Account deletions whose lines left the chat the watchers held (a `chat` event with `removed`).
  deletions: number
  // Account deletions that renamed the round the watchers held (a `round` event again).
  roundRenames: number
  // Lines the folds said they took back from the chat a watcher held (`removed` of the fold).
  linesTaken: number
}

// One room from its creation, `steps` random inputs, watched by sockets that come and go.
function run(seed: number, steps: number): Run {
  const random = lcg(seed)
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]
  const room = new Room(4)
  room.h.rounds = 3
  // The room keeps the XI the client confirmed (a replay that matched).
  room.h.verifyResult = (input) => ({ verdict: 'match', xi: input.xi })
  // Rounds that name their seats, as the real builder's fixtures do: a deletion renames them.
  room.h.liveResult = (input) => {
    const result = fakeRound(room.h, input)
    if (!result.ok) return result
    const names = new Map<string, string>(input.players.map((player) => [player.id, player.displayName]))
    const fixtures = (result.liveState.fixtures as Row[]).map((fixture) => ({ ...fixture, homeName: names.get(fixture.homePlayerId as string), awayName: names.get(fixture.awayPlayerId as string) }))
    return { ok: true, liveState: { ...result.liveState, fixtures } }
  }
  const watchers: Watcher[] = []
  const statuses = new Set<string>()
  const confirms = new Map<Who, MpCmdArgs['confirm_draft']>()
  let events = 0
  let clock = 0
  let messages = 0
  // Commands come from open sockets only, as on RoomDO: a command touches its seat, and only an open
  // socket's seat is shown as seen now.
  const connected = new Set<Who>()
  let ownXiSets = 0
  let renames = 0
  let gifts = 0
  let deletions = 0
  let roundRenames = 0
  let linesTaken = 0
  let liveDeleted = false
  // Accounts deleted in this run: RoomDO closed their sockets and refuses their tickets, so they
  // come back as spectators only.
  const deleted = new Set<Who>()

  const apply = (out: RoomOutput, step: string, by?: Who) => {
    for (const watcher of watchers) linesTaken += foldAll(watcher, out)
    // The client's own changes on an ok ack: a seat taken, the XI it confirmed.
    for (const ackOut of out.acks) {
      if (!ackOut.ok || !by) continue
      for (const watcher of watchers.filter((entry) => entry.who === by)) {
        if (typeof ackOut.result?.playerId === 'string') watcher.view = mpRoomViewWithSeat(watcher.view, ackOut.result.playerId)
        const confirmed = confirms.get(by)
        const own = roomSeatOfUser(room.state, U[by])
        if (confirmed && own && own.draftStatus === 'confirmed' && own.id === watcher.view.playerId) {
          const next = mpRoomViewWithOwnXi(watcher.view, confirmed.xi as never, own.average)
          if (next !== watcher.view) {
            watcher.view = next
            watcher.ownXiKnown = true
            ownXiSets += 1
          }
        }
      }
    }
    statuses.add(room.state.status)
    for (const watcher of watchers) check(room, watcher, step)
  }

  for (let step = 0; step < steps; step += 1) {
    clock += Math.floor(random() * 25_000)
    room.at(clock)
    const roll = random()
    let out: RoomOutput
    let label: string
    if (roll < 0.1 || connected.size === 0) {
      // A socket opens: a welcome of this moment (the connect's events are in it on RoomDO; here
      // they come right after it, which is the same view).
      const drawn = random() < 0.2 ? null : pick(PEOPLE)
      const viewer = drawn && deleted.has(drawn) ? null : drawn
      watchers.push({ who: viewer, view: welcome(room, viewer), events: 0, ownXiKnown: false })
      if (viewer && !connected.has(viewer)) {
        connected.add(viewer)
        out = room.connect(viewer)
        label = `${step} connect ${viewer}`
        apply(out, label, viewer)
      }
      continue
    }
    const who = pick([...connected])
    if (roll < 0.16) {
      connected.delete(who)
      out = room.disconnect(who)
      label = `${step} disconnect ${who}`
    } else if (roll < 0.26) {
      out = room.cmd(who, 'join_seat', {})
      label = `${step} join ${who}`
    } else if (roll < 0.29) {
      out = room.cmd(who, 'leave', {})
      label = `${step} leave ${who}`
    } else if (roll < 0.39) {
      messages += 1
      out = room.cmd(who, 'chat_send', { clientMessageId: `msg-${seed}-${messages}`, body: `oi ${messages}` })
      label = `${step} chat ${who}`
    } else if (roll < 0.45) {
      out = room.cmd(who, 'presence', { idle: random() < 0.5 })
      label = `${step} presence ${who}`
    } else if (roll < 0.52) {
      out = room.cmd(who, 'start_draft', {})
      label = `${step} start ${who}`
    } else if (roll < 0.58) {
      out = room.cmd(who, 'draft_ops', { fromIndex: 0, ops: [['p', 0, 0], ['r']] })
      label = `${step} ops ${who}`
    } else if (roll < 0.68) {
      const confirm: MpCmdArgs['confirm_draft'] = { ops: [['p', 0, 0], ['r'], ['p', 1, 1]], xi: xi(`${who}-${step}`) }
      confirms.set(who, confirm)
      out = room.cmd(who, 'confirm_draft', confirm)
      label = `${step} confirm ${who}`
    } else if (roll < 0.8) {
      out = room.cmd(who, 'ready', { round: room.state.currentRound + (room.state.status === 'ready' ? 1 : 0) })
      label = `${step} ready ${who}`
    } else if (roll < 0.83) {
      out = room.cmd(who, 'set_speed', { speed: random() < 0.5 ? 'fast' : 'normal' })
      label = `${step} speed ${who}`
    } else if (roll < 0.86) {
      out = room.cmd(who, 'resync', {})
      label = `${step} resync ${who}`
    } else {
      // Time: a jump to the next deadline now and then.
      if (random() < 0.3) {
        clock += room.state.status === 'drafting' ? ROOM_DRAFT_SWEEP_MS : 60_000
        room.at(clock)
      }
      out = room.alarm()
      label = `${step} alarm`
    }
    apply(out, label, who)
    // mp-api answers the results of a finished room with its points.
    for (const effect of out.effects) {
      if (effect.kind !== 'room_results') continue
      const points: Record<string, number> = {}
      for (const player of effect.players) points[player.seatId] = 10 + player.slot
      apply(room.input({ type: 'effect_result', effectId: effect.id, ok: true, result: { rankingPointsByPlayerId: points } } as RoomInput), `${step} points`)
    }
    // Every 23rd step the admin (no seat, no socket: it touches nothing) resets the name of the
    // author of the newest line, and mp-api answers at once. No random draw: the runs above stay
    // the rooms they were.
    const author = step % 23 === 22 ? room.state.chat.at(-1)?.seatId : undefined
    if (author) {
      const reset = room.cmd('admin', 'name_reset', { targetPlayerId: author, kind: 'display_name' })
      apply(reset, `${step} name reset`)
      const effect = reset.effects.find((entry) => entry.kind === 'name_reset')
      if (effect) {
        const done = room.input({ type: 'effect_result', effectId: effect.id, ok: true, result: { changed: true, displayName: `Jogador${String(step).padStart(16, '0')}` } })
        if (done.events.some((event) => event.event === 'chat') && watchers.length > 0) renames += 1
        apply(done, `${step} name reset answered`)
      }
    }
    // Every 17th step a connected seat asks for the gifts and mp-api answers a new one, from that
    // account to the next person (seated or not). No random draw either.
    const payer = step % 17 === 16 ? [...connected].find((entry) => roomSeatOfUser(room.state, U[entry])) : undefined
    if (payer) {
      const asked = room.cmd(payer, 'gift_sync', {})
      apply(asked, `${step} gift sync`, payer)
      const effect = asked.effects.find((entry) => entry.kind === 'gift_sync')
      if (effect) {
        const recipient = PEOPLE[(step + 1) % PEOPLE.length]
        const given = { id: step.toString(16).padStart(32, '0'), at: T0 + clock, payerUserId: U[payer], recipientUserId: deleted.has(recipient) ? null : U[recipient], tier: step % 2 ? 'patron' : 'member' }
        const done = room.input({ type: 'effect_result', effectId: effect.id, ok: true, result: { gifts: [...room.state.gifts, given] } })
        if (done.events.some((event) => event.event === 'gift') && watchers.length > 0) gifts += 1
        apply(done, `${step} gifts answered`)
      }
    }
    // At step 201 the account that wrote the newest line is deleted (mp-api brings it from the
    // deletion queue): its sockets close, and the others fold the scrub. And once per run, the first
    // time the room holds a round after step 60, a player of a seat other than the creator. No
    // random draw either.
    const lastAuthor = step === 201 ? room.state.chat.at(-1)?.authorUserId : undefined
    const byLine = lastAuthor ? PEOPLE.find((entry) => U[entry] === lastAuthor) : undefined
    const inRound = !liveDeleted && step >= 60 && room.state.live
      ? PEOPLE.find((entry) => entry !== 'creator' && room.state.seats.some((seat) => seat.userId === U[entry] || seat.formerUserId === U[entry]))
      : undefined
    for (const gone of [byLine, inRound]) {
      if (!gone || deleted.has(gone)) continue
      if (gone === inRound) liveDeleted = true
      deleted.add(gone)
      connected.delete(gone)
      for (let index = watchers.length - 1; index >= 0; index -= 1) if (watchers[index].who === gone) watchers.splice(index, 1)
      const out = room.input({ type: 'account_deleted', userId: U[gone] })
      if (out.events.some((event) => event.event === 'chat' && Array.isArray(event.data.removed)) && watchers.length > 0) deletions += 1
      if (out.events.some((event) => event.event === 'round') && watchers.length > 0) roundRenames += 1
      apply(out, `${step} account deleted ${gone}`)
      expect(JSON.stringify(room.state)).not.toContain(U[gone])
    }
  }
  for (const watcher of watchers) events += watcher.events
  return { events, statuses, finished: room.state.status === 'finished', ownXiSets, renames, gifts, deletions, roundRenames, linesTaken }
}

describe('the fold of a room\'s events (src/mpRoomView.ts) against the reducer', () => {
  it('gives every socket the reducer\'s snapshot after every input, in random rooms from the lobby to the end', () => {
    const statuses = new Set<string>()
    let events = 0
    let finished = 0
    let ownXiSets = 0
    let renames = 0
    let gifts = 0
    let deletions = 0
    let roundRenames = 0
    let linesTaken = 0
    for (let seed = 1; seed <= 40; seed += 1) {
      const result = run(seed, 260)
      events += result.events
      if (result.finished) finished += 1
      ownXiSets += result.ownXiSets
      renames += result.renames
      gifts += result.gifts
      deletions += result.deletions
      roundRenames += result.roundRenames
      linesTaken += result.linesTaken
      for (const status of result.statuses) statuses.add(status)
    }
    // The runs went through every phase of a room, many times over.
    expect([...statuses].sort()).toEqual(['drafting', 'finished', 'live', 'lobby', 'ready'])
    expect(finished).toBeGreaterThan(10)
    expect(events).toBeGreaterThan(5_000)
    // Confirms that set the viewer's own XI, compared from then on while the room drafts.
    expect(ownXiSets).toBeGreaterThan(10)
    // Name resets whose renamed lines the watchers folded (chat compared after each one).
    expect(renames).toBeGreaterThan(50)
    // Gift lists the watchers folded (the snapshot's room.settings.giftEvents compared after each).
    expect(gifts).toBeGreaterThan(50)
    // Account deletions whose removed lines the watchers folded (chat and snapshot compared after).
    expect(deletions).toBeGreaterThan(15)
    // And the folds named the lines they took back from a watcher's chat (checked at every event).
    expect(linesTaken).toBeGreaterThan(15)
    // Few random rooms reach a round with a human left to delete; the seeds are fixed (3 today).
    expect(roundRenames).toBeGreaterThanOrEqual(3)
  })

  it('reads the sequence: a duplicate is old, a jump is a gap, an unknown kind moves it on', () => {
    const room = new Room(4)
    const view = welcome(room, 'creator')
    expect(foldMpRoomEvent(view, { seq: view.seq, event: 'room', data: {} })).toEqual({ kind: 'old' })
    expect(foldMpRoomEvent(view, { seq: view.seq + 2, event: 'gift', data: {} })).toEqual({ kind: 'gap' })
    const fold = foldMpRoomEvent(view, { seq: view.seq + 1, event: 'from-a-newer-server', data: { anything: 1 } })
    expect(fold).toMatchObject({ kind: 'applied', view: { seq: view.seq + 1, snapshot: view.snapshot } })
  })

  it('asks the room again for what it cannot place: an unknown seat in the room, a round that is not the room\'s, a bad payload', () => {
    const room = new Room(4)
    const view = welcome(room, 'creator')
    const next = view.seq + 1
    const roomRow = { ...view.snapshot.room } as Row
    delete roomRow.live_state
    expect(foldMpRoomEvent(view, { seq: next, event: 'room', data: { room: roomRow, playerIds: ['someone-else'] } })).toEqual({ kind: 'gap' })
    expect(foldMpRoomEvent(view, { seq: next, event: 'room', data: { room: roomRow, playerIds: view.snapshot.players.map((player) => player.id) } }).kind).toBe('applied')
    expect(foldMpRoomEvent(view, { seq: next, event: 'round', data: { round: 5, liveState: {} } })).toEqual({ kind: 'gap' })
    expect(foldMpRoomEvent(view, { seq: next, event: 'ready', data: { round: 0, readyPlayerIds: [] } })).toEqual({ kind: 'gap' })
    expect(foldMpRoomEvent(view, { seq: next, event: 'presence', data: { playerId: 'nobody', connected: true, idle: false, lastSeenAt: 'x' } })).toEqual({ kind: 'gap' })
    expect(foldMpRoomEvent(view, { seq: next, event: 'player', data: { player: { name: 'no id' } } })).toEqual({ kind: 'gap' })
    expect(foldMpRoomEvent(view, { seq: next, event: 'chat', data: {} })).toEqual({ kind: 'gap' })
    expect(foldMpRoomEvent(view, { seq: next, event: 'player', data: null })).toEqual({ kind: 'gap' })
  })

  it('never changes the view it folds, nor holds the frame it read', () => {
    const room = new Room(4)
    room.connect('creator')
    const view = welcome(room, 'creator')
    const before = JSON.stringify(view)
    const player = { ...view.snapshot.players[0], display_name: 'Outro' }
    const data = { player }
    const fold = foldMpRoomEvent(view, { seq: view.seq + 1, event: 'player', data })
    expect(JSON.stringify(view)).toBe(before)
    if (fold.kind !== 'applied') throw new Error(fold.kind)
    player.display_name = 'Mudado depois'
    expect(fold.view.snapshot.players[0].display_name).toBe('Outro')
  })

  it('keeps the viewer\'s own XI while the room drafts, and the XI it confirmed', () => {
    const room = new Room(4)
    room.h.verifyResult = (input) => ({ verdict: 'match', xi: input.xi })
    room.connect('creator')
    room.connect('ana')
    room.cmd('ana', 'join_seat', {})
    room.cmd('creator', 'start_draft', {})
    let view = welcome(room, 'creator')
    const own = view.snapshot.players.find((player) => player.id === view.playerId)!
    // The welcome shows the viewer its own fallback XI; an event hides every XI while drafting.
    expect(own.xi).toHaveLength(11)
    const confirm: MpCmdArgs['confirm_draft'] = { ops: [['p', 0, 0]], xi: xi('Minha') }
    const out = room.cmd('creator', 'confirm_draft', confirm)
    for (const event of out.events) {
      const fold = foldMpRoomEvent(view, JSON.parse(JSON.stringify(event)))
      if (fold.kind !== 'applied') throw new Error(fold.kind)
      view = fold.view
    }
    const folded = view.snapshot.players.find((player) => player.id === view.playerId)!
    expect(folded.draft_status).toBe('confirmed')
    expect(folded.xi).toEqual(own.xi)
    view = mpRoomViewWithOwnXi(view, confirm.xi as never, 79)
    expect(view.snapshot.players.find((player) => player.id === view.playerId)).toMatchObject({ xi: confirm.xi, average: 79 })
    // Out of the draft the XI is public and comes in the events: nothing to set.
    const lobby = welcome(new Room(4), 'creator')
    expect(mpRoomViewWithOwnXi(lobby, confirm.xi as never, 79)).toBe(lobby)
  })

  it('keeps the gift notices in room.settings.giftEvents, through a room event, and drops the key for an empty list', () => {
    const room = new Room(4)
    room.connect('ana')
    room.cmd('ana', 'join_seat', {})
    const view = welcome(room, 'creator')
    const notice = { id: '0123456789abcdef0123456789abcdef', at: '2026-11-28T10:00:00.000Z', payerName: 'Ana', recipientName: 'Creator', tier: 'member' }
    const settingsOf = (folded: MpRoomView) => folded.snapshot.room.settings as unknown as Row
    const gift = foldMpRoomEvent(view, { seq: view.seq + 1, event: 'gift', data: { giftEvents: [notice] } })
    if (gift.kind !== 'applied') throw new Error(gift.kind)
    expect(settingsOf(gift.view).giftEvents).toEqual([notice])
    expect(settingsOf(gift.view).roundSpeed).toBe(settingsOf(view).roundSpeed)
    expect(settingsOf(view).giftEvents).toBeUndefined()
    // A room event carries settings without the notices: the view keeps them.
    const roomRow = { ...view.snapshot.room, settings: { roundSpeed: 'normal' } } as Row
    delete roomRow.live_state
    const moved = foldMpRoomEvent(gift.view, { seq: gift.view.seq + 1, event: 'room', data: { room: roomRow, playerIds: view.snapshot.players.map((player) => player.id) } })
    if (moved.kind !== 'applied') throw new Error(moved.kind)
    expect(settingsOf(moved.view)).toEqual({ roundSpeed: 'normal', giftEvents: [notice] })
    const empty = foldMpRoomEvent(moved.view, { seq: moved.view.seq + 1, event: 'gift', data: { giftEvents: [] } })
    if (empty.kind !== 'applied') throw new Error(empty.kind)
    expect(settingsOf(empty.view)).toEqual({ roundSpeed: 'normal' })
    // What is not a list is asked again.
    for (const data of [{}, { giftEvents: 'x' }, { giftEvents: null }]) {
      expect(foldMpRoomEvent(view, { seq: view.seq + 1, event: 'gift', data })).toEqual({ kind: 'gap' })
    }
  })

  it('places a new seat by its slot', () => {
    const room = new Room(4)
    const view = welcome(room, null)
    const creator = view.snapshot.players[0]
    const second = { ...creator, id: 'seat-3', slot_number: 3, joined_at: new Date(T0 + 5).toISOString() }
    const first = { ...creator, id: 'seat-2', slot_number: 2, joined_at: new Date(T0 + 9).toISOString() }
    let fold = foldMpRoomEvent(view, { seq: view.seq + 1, event: 'player', data: { player: second } })
    if (fold.kind !== 'applied') throw new Error(fold.kind)
    fold = foldMpRoomEvent(fold.view, { seq: view.seq + 2, event: 'player', data: { player: first } })
    if (fold.kind !== 'applied') throw new Error(fold.kind)
    expect(fold.view.snapshot.players.map((player) => player.id)).toEqual([creator.id, 'seat-2', 'seat-3'])
  })

  it('says which lines of the view a chat event took back: the ones it held, in its order, and nothing for the rest', () => {
    const room = new Room(4)
    const line = (id: string) => ({ id, room_id: 'r', player_id: 'p', display_name: 'A', body: id, created_at: new Date(0).toISOString() })
    const first = foldMpRoomEvent(welcome(room, 'creator'), { seq: room.state.seq + 1, event: 'chat', data: { messages: [line('a'), line('b'), line('c')] } })
    if (first.kind !== 'applied') throw new Error(first.kind)
    // New lines take nothing back.
    expect(first.removed).toEqual([])
    const view = first.view
    // A line that comes and lines that go in one event; `zzz` was never in this view.
    const fold = foldMpRoomEvent(view, { seq: view.seq + 1, event: 'chat', data: { messages: [line('d')], removed: ['c', 'zzz', 'a'] } })
    if (fold.kind !== 'applied') throw new Error(fold.kind)
    expect(fold.removed).toEqual(['a', 'c'])
    expect(fold.chat.map((entry) => entry.id)).toEqual(['d'])
    expect(fold.view.chat.map((entry) => entry.id)).toEqual(['b', 'd'])
    // Nothing of the view named: nothing taken back, the sequence moves on.
    const none = foldMpRoomEvent(fold.view, { seq: fold.view.seq + 1, event: 'chat', data: { messages: [], removed: ['a', 'zzz'] } })
    expect(none).toMatchObject({ kind: 'applied', removed: [], chat: [], view: { seq: fold.view.seq + 1, chat: fold.view.chat } })
    // Any other event takes no line back.
    expect(foldMpRoomEvent(view, { seq: view.seq + 1, event: 'gift', data: { giftEvents: [] } })).toMatchObject({ kind: 'applied', removed: [] })
    // What is not a list of ids is asked again.
    for (const removed of ['a', [1], null, { a: 1 }]) {
      expect(foldMpRoomEvent(view, { seq: view.seq + 1, event: 'chat', data: { messages: [], removed } })).toEqual({ kind: 'gap' })
    }
  })

  it('keeps the newest chat lines, once each', () => {
    const room = new Room(4)
    let view = welcome(room, 'creator')
    for (let index = 0; index < MP_ROOM_VIEW_CHAT_MAX + 20; index += 1) {
      const line = { id: `line-${index}`, room_id: 'r', player_id: 'p', display_name: 'A', body: `${index}`, created_at: new Date(index).toISOString() }
      const fold = foldMpRoomEvent(view, { seq: view.seq + 1, event: 'chat', data: { messages: [line, line] } })
      if (fold.kind !== 'applied') throw new Error(fold.kind)
      expect(fold.chat).toHaveLength(1)
      view = fold.view
    }
    expect(view.chat).toHaveLength(MP_ROOM_VIEW_CHAT_MAX)
    expect(view.chat.at(-1)?.id).toBe(`line-${MP_ROOM_VIEW_CHAT_MAX + 19}`)
    expect(view.chat[0].id).toBe('line-20')
    // A line already shown is not shown again.
    const again = foldMpRoomEvent(view, { seq: view.seq + 1, event: 'chat', data: { messages: [view.chat.at(-1)] } })
    expect(again.kind === 'applied' && again.chat).toEqual([])
  })
})
