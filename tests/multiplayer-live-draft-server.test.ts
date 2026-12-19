import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  flagLiveDraftSummaries,
  forceFinishLiveDraft,
  handleLiveDraftAct,
  handleLiveDraftState,
  initLiveDraft,
  liveDraftCsprng,
  loadLiveDraft,
  type LiveDraftCommitInput,
  type LiveDraftDb,
  weekendSummaryRoomIds,
} from '../supabase/functions/_shared/multiplayerLiveDraft'
import {
  LIVE_DRAFT_LIST_TIMING,
  LIVE_DRAFT_RULES,
  LIVE_DRAFT_WEEKEND_POOL_KEYS,
  advanceLiveDraft,
  initialLiveDraftState,
  liveDraftHash,
  type LiveDraftCore,
  type LiveDraftHeavy,
  type LiveDraftState,
} from '../src/multiplayerLiveDraft'
import { LIVE_DRAFT_STAR_SQUAD_IDS } from '../src/multiplayerLiveDraftStars'

type Row = Record<string, unknown>

const T0 = Date.parse('2026-10-23T12:00:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000
const POSITIONS = ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'CA', 'PE', 'CA', 'MEI', 'ZAG']

function squad(id: string, index: number) {
  return {
    id,
    club: `Clube ${index}`,
    year: 2000 + (index % 20),
    players: POSITIONS.map((pos, slot) => ({ name: `${id} jogador ${slot}`, pos: [pos], overall: 70 + ((index + slot) % 20) })),
  }
}

function pools(): Record<string, unknown[]> {
  const stars = LIVE_DRAFT_STAR_SQUAD_IDS.slice(0, 70).map(squad)
  return Object.fromEntries(LIVE_DRAFT_WEEKEND_POOL_KEYS.map((key, index) => [key, index === 0 ? stars : [stars[0]]]))
}

const room: Row = { id: 'room-1', code: 'LIVE01', competition: 'weekend', status: 'drafting', seed: 12345, started_at: new Date(T0).toISOString(), settings: { liveDraft: 1 } }

function humanRow(id: string, slot: number, overrides: Row = {}): Row {
  return {
    id,
    room_id: 'room-1',
    slot_number: slot,
    display_name: `Humano ${slot}`,
    formation_id: '4-3-3',
    draft_status: 'drafting',
    is_cpu: false,
    auth_user_id: `user-${id}`,
    xi: Array.from({ length: 11 }, (_, index) => ({ pos: 'MEI', name: `Fallback ${id} ${index}`, overall: 60 })),
    ...overrides,
  }
}

const players = [humanRow('p1', 1), humanRow('p2', 2), { id: 'cpu-3', slot_number: 3, is_cpu: true, draft_status: 'confirmed' }]

// The core seed that the init before decision 17 stored for this room with a salt.
const LEGACY_CORE_SEED = liveDraftHash(12345, 'server-secret')

function fakeDb() {
  let stored: Row | null = null
  let conflicts = 0
  // One entry per committed human, flattened from the batch calls.
  const calls = { heavyReads: 0, upserts: 0, writes: 0, batches: 0, commits: [] as (LiveDraftCommitInput['entries'][number] & { startedAt: string })[] }
  const db: LiveDraftDb = {
    async read(_roomId, options) {
      if (!stored) return null
      if (options.heavy) calls.heavyReads++
      const copy = structuredClone(stored)
      if (!options.heavy) delete copy.heavy
      return copy
    },
    async upsert(row) {
      calls.upserts++
      stored = structuredClone(row) as unknown as Row
    },
    async updateState(_roomId, expectedVersion, state) {
      if (!stored) return false
      if (conflicts > 0) {
        // Another writer stored a new version first.
        conflicts--
        stored = { ...stored, version: Number(stored.version) + 1 }
        return false
      }
      if (stored.version !== expectedVersion) return false
      stored = { ...stored, version: expectedVersion + 1, state: structuredClone(state) }
      calls.writes++
      return true
    },
    async commitXIs(input) {
      calls.batches++
      calls.commits.push(...input.entries.map((entry) => ({ ...entry, startedAt: input.startedAt })))
      return { committed: input.entries.length, status: 'drafting', error: null }
    },
  }
  return {
    db,
    calls,
    conflictNext(count: number) { conflicts = count },
    row: () => stored as { version: number; core: LiveDraftCore; heavy: LiveDraftHeavy; state: LiveDraftState } | null,
    setState(state: LiveDraftState) { if (stored) stored = { ...stored, state: structuredClone(state) } },
    // Turns the stored draft into a rules 1 draft: a draft that started before the rules 2 deploy.
    useRules1() {
      if (!stored) return
      const core = structuredClone(stored.core) as LiveDraftCore
      delete core.rules
      stored = { ...stored, core }
    },
    // Turns the stored draft into a draft that started before decision 17: core.seed drives the
    // random and filler draws, and heavy has no stream seeds.
    useLegacySeed(seed: number) {
      if (!stored) return
      const heavy = structuredClone(stored.heavy) as LiveDraftHeavy
      delete heavy.streams
      const core = { ...structuredClone(stored.core as LiveDraftCore), seed }
      delete core.id
      stored = { ...stored, core, heavy }
    },
    // Turns the stored draft into a rules 2 draft: a draft that started before the rules 3 deploy.
    useRules2() {
      if (!stored) return
      stored = { ...stored, core: { ...structuredClone(stored.core as LiveDraftCore), rules: 2 } as LiveDraftCore }
    },
  }
}

async function startedDraft() {
  const fake = fakeDb()
  const started = await initLiveDraft(fake.db, { room, players, pools: pools(), nowMs: T0 })
  expect(started).toBe(true)
  return fake
}

function setNow(ms: number) {
  vi.spyOn(Date, 'now').mockReturnValue(ms)
}

// The state that a draft without acts reaches. Planned times make it deterministic.
function idleDoneState(fake: ReturnType<typeof fakeDb>): LiveDraftState {
  const row = fake.row()!
  return advanceLiveDraft(row.core, row.state, row.heavy, row.core.startsAt + DAY_MS).state
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('live draft server flow', () => {
  it('stores version 0 with the room humans and no CPU', async () => {
    const fake = await startedDraft()
    const row = fake.row()!
    expect(row.version).toBe(0)
    expect(row.core.startsAt).toBe(T0 + 5_000)
    expect(row.core.humans.map((human) => human.playerId).sort()).toEqual(['p1', 'p2'])
    // A new draft starts with the current rules and keeps them until the end.
    expect(row.core.rules).toBe(LIVE_DRAFT_RULES)
    expect(row.core.rules).toBe(3)
    expect(row.heavy.deck.length).toBeGreaterThan(0)
    expect(row.state.rounds).toEqual([])
  })

  it('reports a pool it cannot build and stores nothing', async () => {
    const fake = fakeDb()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await initLiveDraft(fake.db, { room, players, pools: {}, nowMs: T0 })).toBe(false)
    expect(fake.calls.upserts).toBe(0)
    expect(consoleError).toHaveBeenCalled()
  })

  it('answers the intro without a write and without the heavy read', async () => {
    const fake = await startedDraft()
    setNow(T0 + 1_000)
    const outcome = await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: null })
    expect(outcome.body.liveDraft.phase).toBe('intro')
    expect(outcome.body.liveDraft.version).toBe(0)
    expect(outcome.body.liveDraft.me).toBeNull()
    expect(outcome.body.roomStatus).toBe('drafting')
    expect(fake.calls.writes).toBe(0)
    expect(fake.calls.heavyReads).toBe(0)
  })

  it('opens round 1, stores a choice, and closes an act for another round', async () => {
    const fake = await startedDraft()
    setNow(T0 + 6_000)
    const state = await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: 'p1' })
    expect(state.body.liveDraft.phase).toBe('choose')
    expect(state.body.liveDraft.round).toBe(1)
    expect(state.body.liveDraft.version).toBe(1)
    const choice = state.body.liveDraft.me!.eligible[0]

    const chosen = await handleLiveDraftAct(fake.db, { room, players, playerId: 'p1', round: 1, squadIndex: choice })
    expect(chosen.body.result).toBe('chosen')
    expect(chosen.body.liveDraft.me?.choice).toBe(choice)

    const wrongRound = await handleLiveDraftAct(fake.db, { room, players, playerId: 'p1', round: 2, squadIndex: choice })
    expect(wrongRound.body.result).toBe('closed')

    const spectator = await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: null })
    expect(JSON.stringify(spectator.body)).not.toContain('"choices"')
  })

  it('passes the ranked list of squadIndexes to the rules and returns it to its owner only', async () => {
    const fake = await startedDraft()
    fake.useRules2()
    setNow(T0 + 6_000)
    const state = await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: 'p1' })
    const eligible = state.body.liveDraft.me!.eligible
    expect(state.body.liveDraft.rules).toBe(2)
    const list = [eligible[2], eligible[0], eligible[1]]

    const chosen = await handleLiveDraftAct(fake.db, { room, players, playerId: 'p1', round: 1, squadIndexes: list })
    expect(chosen.body.result).toBe('chosen')
    expect(chosen.body.liveDraft.me).toMatchObject({ list, choice: list[0] })
    expect(fake.row()!.state.rounds[0].lists).toEqual({ p1: list })
    expect(fake.row()!.state.rounds[0].choices).toEqual({ p1: list[0] })

    // The other human and a spectator see neither the list nor the choice.
    const other = await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: 'p2' })
    expect(other.body.liveDraft.me).toMatchObject({ list: [], choice: null })
    const spectator = await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: null })
    for (const body of [chosen.body, other.body, spectator.body]) {
      expect(JSON.stringify(body.liveDraft.contested)).toBe('[]')
    }
    expect(JSON.stringify(spectator.body)).not.toContain('"choices"')
    expect(JSON.stringify(spectator.body)).not.toContain('"lists"')
    expect(JSON.stringify(other.body)).not.toContain('"lists"')

    // A list that is not valid keeps the old list.
    const bad = await handleLiveDraftAct(fake.db, { room, players, playerId: 'p1', round: 1, squadIndexes: [eligible[0], eligible[0]] })
    expect(bad.body.result).toBe('not-eligible')
    expect(fake.row()!.state.rounds[0].lists).toEqual({ p1: list })

    // Both humans hold a full list or have one choice only: the phase ends when every list is full.
    const eligibleOther = other.body.liveDraft.me!.eligible
    await handleLiveDraftAct(fake.db, { room, players, playerId: 'p2', round: 1, squadIndexes: eligibleOther.slice(0, 5) })
    await handleLiveDraftAct(fake.db, { room, players, playerId: 'p1', round: 1, squadIndexes: eligible.slice(0, 5) })
    const settled = fake.row()!.state.rounds[0]
    expect(settled.chooseSettled).toBe(true)
    expect(settled.raceEndsAt).toBe(settled.chooseEndsAt + LIVE_DRAFT_LIST_TIMING.revealMs)
    const after = await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: 'p1' })
    expect(after.body.liveDraft.phase).toBe('reveal')
    expect(after.body.liveDraft.roundPicks).toHaveLength(2)
  })

  it('reads again and repeats the act after a version conflict', async () => {
    const fake = await startedDraft()
    setNow(T0 + 6_000)
    const state = await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: 'p2' })
    fake.conflictNext(2)
    const outcome = await handleLiveDraftAct(fake.db, {
      room,
      players,
      playerId: 'p2',
      round: 1,
      squadIndex: state.body.liveDraft.me!.eligible[0],
    })
    expect(outcome.body.result).toBe('chosen')
    expect(fake.row()!.state.rounds[0].choices.p2).toBe(state.body.liveDraft.me!.eligible[0])
  })

  it('settles a race that a claim ended early, with a filler for an absent human (rules 1 draft)', async () => {
    const fake = await startedDraft()
    // A draft without core.rules plays the race. It started before rules 2 were deployed.
    fake.useRules1()
    const raceStartsAt = T0 + 200_000
    // Round 3: one goalkeeper only. Human p2 never acted, so p2 is absent and holds no phase open.
    fake.setState({
      ...fake.row()!.state,
      rounds: [{
        round: 3,
        deckIndex: 0,
        squad: { id: 'k2', club: 'Clube K2', year: 2000, players: [{ i: 0, name: 'Goleiro Unico', overall: 80, pos: ['GOL'] }] },
        startsAt: raceStartsAt - 18_000,
        chooseEndsAt: raceStartsAt - 3_000,
        chooseSettled: true,
        raceStartsAt,
        raceEndsAt: raceStartsAt + 15_000,
        raceSettled: false,
        choices: {},
        contested: [],
      }],
      lastActRound: {},
    })
    setNow(raceStartsAt + 1_000)
    const outcome = await handleLiveDraftAct(fake.db, { room, players, playerId: 'p1', round: 3, squadIndex: 0 })
    expect(outcome.body.result).toBe('claimed')
    const view = outcome.body.liveDraft
    // The claim took the only goalkeeper. The answer already shows the settled race.
    expect(view.phase).toBe('gap')
    expect(view.phaseEndsAt).toBe(raceStartsAt + 1_000 + 2_000)
    expect(view.roundPicks.map((pick) => [pick.playerId, pick.source]).sort()).toEqual([['p1', 'race'], ['p2', 'filler']])
    expect(fake.row()!.state.rounds[0].raceSettled).toBe(true)
    expect(fake.calls.writes).toBe(1)
  })

  it('settles a list that needs a filler in the answer of the act that ended the phase (rules 2 draft)', async () => {
    const fake = await startedDraft()
    fake.useRules2()
    const startsAt = T0 + 5_000
    // Round 3: one goalkeeper only, and p2 never acted, so p2 is absent and holds no phase open.
    fake.setState({
      ...fake.row()!.state,
      rounds: [{
        round: 3,
        deckIndex: 0,
        squad: { id: 'k2', club: 'Clube K2', year: 2000, players: [{ i: 0, name: 'Goleiro Unico', overall: 80, pos: ['GOL'] }] },
        startsAt,
        chooseEndsAt: startsAt + LIVE_DRAFT_LIST_TIMING.chooseMs,
        chooseSettled: false,
        raceStartsAt: null,
        raceEndsAt: null,
        raceSettled: false,
        choices: {},
        lists: {},
        contested: [],
      }],
      lastActRound: { p1: 2 },
    })
    setNow(startsAt + 1_000)
    const outcome = await handleLiveDraftAct(fake.db, { room, players, playerId: 'p1', round: 3, squadIndexes: [0] })
    expect(outcome.body.result).toBe('chosen')
    const view = outcome.body.liveDraft
    // The list of p1 is full, so the phase ended. The settlement needed fillers, and the server read heavy.
    expect(view.phase).toBe('reveal')
    expect(view.phaseEndsAt).toBe(startsAt + 1_000 + LIVE_DRAFT_LIST_TIMING.revealMs)
    expect(view.roundPicks.map((pick) => [pick.playerId, pick.source]).sort()).toEqual([['p1', 'priority'], ['p2', 'filler']])
    expect(fake.row()!.state.rounds[0].chooseSettled).toBe(true)
    expect(fake.calls.writes).toBe(1)
  })

  it('commits each human XI once when two polls see the end of the draft', async () => {
    const fake = await startedDraft()
    const doneAt = idleDoneState(fake).doneAt!
    setNow(doneAt + 100)
    const [first, second] = await Promise.all([
      handleLiveDraftState(fake.db, { room, players, viewerPlayerId: 'p1' }),
      handleLiveDraftState(fake.db, { room, players, viewerPlayerId: 'p2' }),
    ])
    expect(first.body.liveDraft.done).toBe(true)
    expect(second.body.liveDraft.done).toBe(true)
    expect(fake.calls.commits.map((commit) => commit.playerId).sort()).toEqual(['p1', 'p2'])
    expect(fake.calls.commits.every((commit) => commit.xi.length === 11)).toBe(true)
    expect(fake.calls.commits[0].startedAt).toBe(room.started_at)
    // One RPC stores every XI. A per-human RPC that raises 40001 makes PostgREST retry in a loop.
    expect(fake.calls.batches).toBe(1)
    expect(first.roomChanged || second.roomChanged).toBe(true)
    expect(fake.row()!.state.committed).toBe(true)
  })

  it('repeats an unfinished commit only after the retry delay', async () => {
    const fake = await startedDraft()
    const done = idleDoneState(fake)
    fake.setState({ ...done, committed: true })

    setNow(done.doneAt! + 5_000)
    await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: null })
    expect(fake.calls.commits).toHaveLength(0)

    setNow(done.doneAt! + 10_001)
    await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: null })
    expect(fake.calls.commits.map((commit) => commit.playerId).sort()).toEqual(['p1', 'p2'])

    const confirmed = players.map((row) => ({ ...row, draft_status: 'confirmed' }))
    await handleLiveDraftState(fake.db, { room, players: confirmed, viewerPlayerId: null })
    expect(fake.calls.commits).toHaveLength(2)
  })

  it('force-finishes the draft at the timeout and commits the live XIs', async () => {
    const fake = await startedDraft()
    const result = await forceFinishLiveDraft(fake.db, { room, players })
    expect(result.committed).toBe(2)
    const row = fake.row()!
    expect(row.state.done).toBe(true)
    expect(row.state.committed).toBe(true)
    expect(fake.calls.commits.every((commit) => !String(commit.xi[0].name).startsWith('Fallback'))).toBe(true)
    const loaded = await loadLiveDraft(fake.db, 'room-1', { heavy: false })
    expect(loaded?.heavy).toBeNull()
  })

  it('flags the live weekend rooms of the public listing and leaves the other rooms alone', () => {
    const summary = (id: string, competition: string, status: string) => ({
      room: { id, code: id.toUpperCase(), competition, capacity: 32, status, settings: { lobbyReadyAt: null, stars: true, encyclopedia: false } },
      humanCount: 3,
      onlineHumans: 3,
    })
    const listing = {
      rooms: [summary('w1', 'weekend', 'lobby'), summary('b1', 'brasileirao', 'lobby')],
      activeRooms: [summary('w2', 'weekend', 'drafting'), summary('w3', 'weekend', 'live')],
    }
    expect(weekendSummaryRoomIds(listing).sort()).toEqual(['w1', 'w2', 'w3'])
    expect(weekendSummaryRoomIds({})).toEqual([])

    const flagged = flagLiveDraftSummaries(listing, new Set(['w1', 'w2'])) as typeof listing
    const settings = (list: typeof listing.rooms, index: number) => list[index].room.settings as Record<string, unknown>
    expect(settings(flagged.rooms, 0)).toEqual({ lobbyReadyAt: null, stars: true, encyclopedia: false, liveDraft: 1 })
    expect(settings(flagged.rooms, 1).liveDraft).toBeUndefined()
    expect(settings(flagged.activeRooms, 0).liveDraft).toBe(1)
    expect(settings(flagged.activeRooms, 1).liveDraft).toBeUndefined()
    expect(flagged.rooms[0].onlineHumans).toBe(3)
    // The input listing does not change, and an empty set returns the same object.
    expect(settings(listing.rooms, 0).liveDraft).toBeUndefined()
    expect(flagLiveDraftSummaries(listing, new Set())).toBe(listing)
  })

  it('commits the stored fallback XI when the live draft row is missing', async () => {
    const fake = fakeDb()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const result = await forceFinishLiveDraft(fake.db, { room, players })
    expect(result.committed).toBe(2)
    expect(fake.calls.commits.map((commit) => commit.xi)).toEqual([players[0].xi, players[1].xi])
    expect(consoleError).toHaveBeenCalled()
  })
})

describe('live draft server hardening', () => {
  // Decision 17: the room seed is public and 32 bits, so nothing of the draft may derive from it.
  const crowd = Array.from({ length: 16 }, (_, k) => humanRow(`h${k}`, k + 1))

  it('shuffles the seats and the deck with the CSPRNG: two inits of the same room differ', async () => {
    const first = fakeDb()
    const second = fakeDb()
    expect(await initLiveDraft(first.db, { room, players: crowd, pools: pools(), nowMs: T0 })).toBe(true)
    expect(await initLiveDraft(second.db, { room, players: crowd, pools: pools(), nowMs: T0 })).toBe(true)
    const a = first.row()!
    const b = second.row()!
    // 16! seat orders and 70 shuffled star squads: equal results mean a seeded shuffle.
    expect(a.core.humans.map((human) => human.playerId)).not.toEqual(b.core.humans.map((human) => human.playerId))
    expect(a.heavy.deck.map((entry) => entry.id)).not.toEqual(b.heavy.deck.map((entry) => entry.id))
    expect(a.heavy.streams).not.toEqual(b.heavy.streams)
    expect(a.core.seed).not.toBe(b.core.seed)
    expect(a.heavy.streams!.random).toHaveLength(11)
    expect(a.heavy.streams!.random[0]).toHaveLength(16)
  })

  it('derives no seed from the room seed', async () => {
    // A fixed CSPRNG output: rooms that differ only in the room seed get the same draft.
    const getRandomValues = vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
      const values = array as unknown as Uint32Array
      for (let k = 0; k < values.length; k++) values[k] = Math.imul(k + 1, 0x9e3779b1) >>> 0
      return array
    })
    const rows = []
    for (const seed of [12345, 777, 0, 0xffffffff]) {
      const fake = fakeDb()
      expect(await initLiveDraft(fake.db, { room: { ...room, seed }, players: crowd, pools: pools(), nowMs: T0 })).toBe(true)
      rows.push(fake.row()!)
    }
    expect(getRandomValues).toHaveBeenCalled()
    for (const row of rows.slice(1)) {
      expect(row.core).toEqual(rows[0].core)
      expect(row.heavy).toEqual(rows[0].heavy)
    }
    // The rollback guard seed and the stored stream seeds are not the room seed or its salted hash.
    expect(rows[0].core.seed).not.toBe(12345)
    expect(rows[0].core.seed).not.toBe(LEGACY_CORE_SEED)
    expect(rows[0].heavy.streams!.random.flat()).not.toContain(12345)
    expect(rows[0].heavy.streams!.filler.flat()).not.toContain(12345)
  })

  it('does not serve the cached heavy of an earlier init of the same room', async () => {
    // Two inits at the same moment have the same start time but a different deck.
    const fake = fakeDb()
    await initLiveDraft(fake.db, { room, players: crowd, pools: pools(), nowMs: T0 + 1 })
    const firstCore = fake.row()!.core
    setNow(firstCore.startsAt + 1_000)
    await handleLiveDraftState(fake.db, { room, players: crowd, viewerPlayerId: null })
    await initLiveDraft(fake.db, { room, players: crowd, pools: pools(), nowMs: T0 + 1 })
    const second = fake.row()!
    expect(second.core.startsAt).toBe(firstCore.startsAt)
    expect(second.core.id).not.toBe(firstCore.id)
    const reads = fake.calls.heavyReads
    const view = await handleLiveDraftState(fake.db, { room, players: crowd, viewerPlayerId: null })
    expect(fake.calls.heavyReads).toBe(reads + 1)
    const round = fake.row()!.state.rounds[0]
    expect(view.body.liveDraft.squad!.id).toBe(second.heavy.deck[round.deckIndex].id)
  })

  it('reads the CSPRNG in blocks of uniform uint32 values', () => {
    const fill = vi.spyOn(crypto, 'getRandomValues')
    const random = liveDraftCsprng()
    const values = Array.from({ length: 3000 }, () => random())
    expect(fill).toHaveBeenCalledTimes(3)
    expect(values.every((value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff)).toBe(true)
    expect(new Set(values).size).toBeGreaterThan(2990)
  })

  it('does not start the live draft when the CSPRNG fails', async () => {
    vi.spyOn(crypto, 'getRandomValues').mockImplementation(() => { throw new Error('no entropy') })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fake = fakeDb()
    expect(await initLiveDraft(fake.db, { room, players, pools: pools(), nowMs: T0 })).toBe(false)
    expect(fake.calls.upserts).toBe(0)
    expect(consoleError).toHaveBeenCalledWith('[multiplayer-room] live draft build failed', 'room-1', 'no entropy')
  })

  it('draws the idle picks of a new draft from the stored stream seeds', async () => {
    const fake = await startedDraft()
    fake.useRules1()
    setNow(fake.row()!.core.startsAt + DAY_MS)
    await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: null })
    const row = fake.row()!
    expect(row.state.done).toBe(true)
    expect(row.state.picks.some((pick) => pick.source === 'random')).toBe(true)
    expect(fake.calls.heavyReads).toBeGreaterThan(0)
    expect(fake.calls.commits.map((commit) => commit.playerId).sort()).toEqual(['p1', 'p2'])
  })

  it('finishes a new draft after a rollback with the stored CSPRNG guard seed', async () => {
    // The edge function before decision 17 ignores core.id and heavy.streams and draws from
    // core.seed. useLegacySeed(core.seed) shows the stored row to that code path. Its own start
    // time keeps the per-isolate heavy cache (keyed by room, start and id) apart from other tests.
    const fake = fakeDb()
    expect(await initLiveDraft(fake.db, { room, players, pools: pools(), nowMs: T0 + 7 })).toBe(true)
    fake.useRules1()
    const guard = fake.row()!.core.seed!
    expect(Number.isInteger(guard)).toBe(true)
    expect(guard).not.toBe(LEGACY_CORE_SEED)
    fake.useLegacySeed(guard)
    setNow(fake.row()!.core.startsAt + DAY_MS)
    await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: null })
    const row = fake.row()!
    expect(row.state.done).toBe(true)
    expect(row.state.picks).toHaveLength(22)
    expect(fake.calls.commits.map((commit) => commit.playerId).sort()).toEqual(['p1', 'p2'])
  })

  it('finishes a draft that started before the CSPRNG deploy (legacy core.seed, no stream seeds)', async () => {
    const fake = await startedDraft()
    fake.useRules1()
    fake.useLegacySeed(LEGACY_CORE_SEED)
    expect(fake.row()!.heavy.streams).toBeUndefined()
    const startsAt = fake.row()!.core.startsAt
    // Round 1 opens and both humans stay idle: the race settles with legacy random draws.
    setNow(startsAt + 1_000)
    await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: 'p1' })
    setNow(startsAt + 40_000)
    const mid = await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: 'p1' })
    expect(mid.body.liveDraft.round).toBeGreaterThanOrEqual(2)
    const legacy = fake.row()!
    const roundOne = legacy.state.picks.filter((pick) => pick.round === 1)
    expect(roundOne.map((pick) => pick.source)).toEqual(['random', 'random'])
    // Replayed from scratch the legacy row gives the same draws: they come from core.seed.
    const replay = advanceLiveDraft(legacy.core, initialLiveDraftState(legacy.core), legacy.heavy, startsAt + 40_000).state
    expect(replay.picks.filter((pick) => pick.round === 1)).toEqual(roundOne)
    setNow(startsAt + DAY_MS)
    await handleLiveDraftState(fake.db, { room, players, viewerPlayerId: null })
    const row = fake.row()!
    expect(row.state.done).toBe(true)
    expect(row.state.picks).toHaveLength(22)
    expect(fake.calls.commits.map((commit) => commit.playerId).sort()).toEqual(['p1', 'p2'])
  })

  it('wires the CPU pool, the kill switch and the act budget in the edge function', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const start = fn.slice(fn.indexOf('async function startDraft'), fn.indexOf('async function startLiveDraft'))
    const finalize = fn.slice(fn.indexOf('async function finalizeExpiredDraft'), fn.indexOf('async function mergeExpiredLiveReady'))
    const startLive = fn.slice(fn.indexOf('async function startLiveDraft'), fn.indexOf('function liveDraftDatabase'))
    const act = fn.slice(fn.indexOf('async function liveDraftAct'), fn.indexOf('async function updateProgress'))
    // CPU seats of a live room do not use the star squads that the humans draft.
    expect(start).toContain('buildAuthoritativeMultiplayerAutoDraftsWithFallback(room, claimedPlayers, cpuReplayPools(room, replayPools))')
    expect(finalize).toContain('cpuReplayPools(room, replayPools)')
    // WEEKEND_LIVE_DRAFT=0 also stops a lobby that already has the flag, and a start error falls back.
    expect(startLive).toContain('if (weekendLiveDraftEnabled()) {')
    expect(startLive).toContain("console.error('[multiplayer-room] live draft start failed'")
    expect(act).toContain("admin.rpc('consume_multiplayer_user_budget'")
    expect(act).toContain("throw new Error('rate-limit')")
  })

  it('accepts a ranked squadIndexes list or one squadIndex in the act endpoint', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const act = fn.slice(fn.indexOf('async function liveDraftAct'), fn.indexOf('async function updateProgress'))
    expect(act).toContain('Array.isArray(body.squadIndexes)')
    expect(act).toContain('body.squadIndexes.map(int)')
    expect(act).toContain('int(body.squadIndex)')
    expect(act).toContain("throw new Error('invalid-live-draft-act')")
    // Only non-negative integers pass. The rules module checks the length, duplicates and fit.
    expect(act).toContain('value >= 0')
    expect(act).toContain('squadIndex >= 0')
    expect(act).toContain('...act,')
  })

  it('starts a full live Weekend room from the entrant that fills it', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const enter = fn.slice(fn.indexOf('async function enterWeekendRoom'), fn.indexOf('async function enterDailyRoom'))
    // The 16th seat starts the room on the server, so the queue can open the next lobby. Weekend
    // rotation rooms (16 seats, live or classic draft) start the same way.
    expect(enter).toContain("if (room.status === 'lobby' && startsWhenSeatsFill(room) && seated >= liveDraftHumanCap(room, Number(room.capacity))) {")
    expect(enter).toContain('await startDraft(admin, { code, playerId, playerToken: token, _authUserId: user.id })')
    // A failed start keeps the seat: the lobby timer or the clients start the room later.
    expect(enter).toContain("console.error('[multiplayer-room] weekend full start failed'")
    const migration = readFileSync(join(process.cwd(), 'supabase/migrations/0160_weekend_parallel_rooms.sql'), 'utf8')
    expect(migration).toContain("jsonb_build_object('weekendStartedFull', human_count>=human_cap)")
    // The card offers the watch button only for a room that holds the queue.
    const status = fn.slice(fn.indexOf('async function weekendStatus'), fn.indexOf('async function enterWeekendRoom'))
    expect(status).toContain('const holding = (active.data ?? []).map(record).find((room) => record(room.settings).weekendStartedFull !== true)')
  })

  it('opens 16-seat group rooms only for clients that show them', () => {
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    const enter = fn.slice(fn.indexOf('async function enterWeekendRoom'), fn.indexOf('async function enterDailyRoom'))
    expect(fn).toContain("return weekendLiveDraftEnabled() && Deno.env.get('WEEKEND_GROUPS') !== '0'")
    expect(enter).toContain('if (groups && body.weekendGroups !== 1) throw new Error(CLIENT_BUILD_STALE_ERROR)')
    expect(enter).toContain('p_groups: groups,')
    const client = readFileSync(join(process.cwd(), 'src/screens/Multiplayer.tsx'), 'utf8')
    expect(client).toContain('weekendGroups: 1,')
  })
})
