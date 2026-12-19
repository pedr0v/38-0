import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { loadPool } from '../src/data/squads'
import type { Squad } from '../src/data/types'
import { replayPoolKey } from '../src/engine/dailyReplay'
import { squadRatings } from '../src/engine/team'
import { FORMATIONS } from '../src/engine/formations'
import { WEEKEND_POOL_REQUIREMENTS, combineWeekendPools } from '../src/engine/weekendPool'
import {
  LIVE_DRAFT_DECK_SIZE,
  LIVE_DRAFT_FILLERS_PER_OVERALL,
  LIVE_DRAFT_FILLER_MAX_OVERALL,
  LIVE_DRAFT_FORMATION_SLOTS,
  LIVE_DRAFT_LIST_MAX,
  LIVE_DRAFT_LIST_TIMING,
  LIVE_DRAFT_ROUNDS,
  LIVE_DRAFT_RULES,
  LIVE_DRAFT_TIMING,
  LIVE_DRAFT_WEEKEND_POOL_KEYS,
  advanceLiveDraft,
  applyLiveDraftAct,
  buildLiveDraftStatics,
  combineLiveDraftPool,
  initialLiveDraftState,
  liveDraftCurrentRound,
  liveDraftNeedsHeavy,
  liveDraftNormalizeName,
  liveDraftPriorityTable,
  liveDraftView,
  liveDraftXI,
  type LiveDraftCore,
  type LiveDraftFiller,
  type LiveDraftHeavy,
  type LiveDraftPos,
  type LiveDraftRandom,
  type LiveDraftRules,
  type LiveDraftSourceSquad,
  type LiveDraftSquad,
  type LiveDraftState,
} from '../src/multiplayerLiveDraft'
import { LIVE_DRAFT_PRIORITY_TABLES } from '../src/multiplayerLiveDraftOrder'
import { LIVE_DRAFT_STAR_SQUAD_IDS } from '../src/multiplayerLiveDraftStars'
import { ENGINE_VERSION } from '../src/engine/engineVersion'

const T = LIVE_DRAFT_TIMING
const T0 = 1_800_000_000_000
const SLOTS_433 = LIVE_DRAFT_FORMATION_SLOTS['4-3-3']

// Squad layout that serves every 4-3-3 slot many times over.
const FULL_LAYOUT: [LiveDraftPos, number][] = [
  ['GOL', 2], ['LD', 3], ['ZAG', 4], ['LE', 3], ['VOL', 3], ['MEI', 4], ['PD', 3], ['PE', 3], ['CA', 3],
]

function squad(id: string, players: [string, number, LiveDraftPos[]][]): LiveDraftSquad {
  return { id, club: `Club ${id}`, year: 2000, players: players.map(([name, overall, pos], i) => ({ i, name, overall, pos })) }
}

function fullSquad(id: string, base = 80): LiveDraftSquad {
  const players: [string, number, LiveDraftPos[]][] = []
  for (const [pos, count] of FULL_LAYOUT) {
    for (let k = 0; k < count; k++) players.push([`${id} ${pos} ${k}`, base + ((players.length * 7) % 11), [pos]])
  }
  return squad(id, players)
}

function fillersFor(names: string[], from = 55): Partial<Record<LiveDraftPos, LiveDraftFiller[]>> {
  const fillers: Partial<Record<LiveDraftPos, LiveDraftFiller[]>> = {}
  for (const [pos] of FULL_LAYOUT) {
    fillers[pos] = names.map((name, k) => ({ name: `${name} ${pos}`, overall: from + k, pos: [pos], squadId: 'weak', club: 'Weak', year: 1990 }))
  }
  return fillers
}

function manualCore(slotsList: LiveDraftPos[][], seed = 7, rules?: LiveDraftRules): LiveDraftCore {
  const core: LiveDraftCore = {
    v: 1,
    seed,
    startsAt: T0,
    humans: slotsList.map((slots, seat) => ({ playerId: `p${seat}`, displayName: `Player ${seat}`, seat, slots: [...slots] })),
  }
  if (rules === 2 || rules === 3) core.rules = rules
  return core
}

// A seeded uint32 source for the builder (the server passes the CSPRNG).
function seededRandom(seed: number): LiveDraftRandom {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return (t ^ (t >>> 14)) >>> 0
  }
}

function humans433(n: number): LiveDraftPos[][] {
  return Array.from({ length: n }, () => [...SLOTS_433])
}

// Mirrors the server flow: advance (with heavy only when needed), then act.
function driver(core: LiveDraftCore, heavy: LiveDraftHeavy) {
  let state = initialLiveDraftState(core)
  const tick = (now: number) => {
    const needs = liveDraftNeedsHeavy(core, state, now)
    state = advanceLiveDraft(core, state, needs ? heavy : null, now).state
    return state
  }
  return {
    get state() { return state },
    set state(next: LiveDraftState) { state = next },
    tick,
    act(playerId: string, squadIndex: number | readonly number[], now: number) {
      tick(now)
      const result = applyLiveDraftAct(core, state, playerId, squadIndex, now)
      state = result.state
      return result.result
    },
    current() { return state.rounds[state.rounds.length - 1] },
    view(playerId: string | null, now: number) { return liveDraftView(core, state, playerId, now) },
  }
}

function roundPicks(state: LiveDraftState, round: number) {
  return state.picks.filter((pick) => pick.round === round)
}

function expectDraftInvariants(core: LiveDraftCore, state: LiveDraftState) {
  expect(state.done).toBe(true)
  for (const human of core.humans) {
    const mine = state.picks.filter((pick) => pick.playerId === human.playerId)
    expect(mine).toHaveLength(LIVE_DRAFT_ROUNDS)
    // One pick per round, 11 distinct slots, the slot position matches.
    expect(new Set(mine.map((pick) => pick.round)).size).toBe(LIVE_DRAFT_ROUNDS)
    expect(new Set(mine.map((pick) => pick.slot)).size).toBe(LIVE_DRAFT_ROUNDS)
    for (const pick of mine) expect(pick.pos).toBe(human.slots[pick.slot])
    // No person twice in one XI.
    expect(new Set(mine.map((pick) => liveDraftNormalizeName(pick.name))).size).toBe(LIVE_DRAFT_ROUNDS)
    const xi = liveDraftXI(core, state, human.playerId)!
    expect(xi).toHaveLength(11)
    xi.forEach((entry, slot) => {
      expect(entry.pos).toBe(human.slots[slot])
      expect(typeof entry.name).toBe('string')
      expect(Number.isFinite(entry.overall)).toBe(true)
    })
  }
  // No squad player picked twice in a round.
  for (let round = 1; round <= LIVE_DRAFT_ROUNDS; round++) {
    const taken = roundPicks(state, round).filter((pick) => pick.squadIndex !== null).map((pick) => pick.squadIndex)
    expect(new Set(taken).size).toBe(taken.length)
  }
}

function fixture(n: number, seed = 7, rules?: LiveDraftRules) {
  const core = manualCore(humans433(n), seed, rules)
  const heavy: LiveDraftHeavy = {
    deck: Array.from({ length: 14 }, (_, k) => fullSquad(`s${k}`, 78 + k)),
    fillers: fillersFor(['Weak A', 'Weak B', 'Weak C', 'Weak D']),
  }
  return { core, heavy, draft: driver(core, heavy) }
}

describe('live draft static data', () => {
  it('mirrors the engine formations and the Weekend League pool keys', () => {
    expect(Object.keys(LIVE_DRAFT_FORMATION_SLOTS).sort()).toEqual(FORMATIONS.map((formation) => formation.id).sort())
    for (const formation of FORMATIONS) {
      expect(LIVE_DRAFT_FORMATION_SLOTS[formation.id]).toEqual(formation.slots.map((slot) => slot.pos))
    }
    expect(LIVE_DRAFT_WEEKEND_POOL_KEYS).toEqual(WEEKEND_POOL_REQUIREMENTS.map(({ league, isCup }) => replayPoolKey(league, isCup)))
  })

  it('has a permutation of ranks per round for every human count', () => {
    for (let n = 1; n <= 20; n++) {
      const table = liveDraftPriorityTable(n)
      expect(table).toHaveLength(LIVE_DRAFT_ROUNDS)
      for (const row of table) expect([...row].sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, k) => k + 1))
      if (n <= 16) expect(table).toEqual(LIVE_DRAFT_PRIORITY_TABLES[n])
    }
    // The function returns a copy.
    liveDraftPriorityTable(16)[0][0] = 99
    expect(LIVE_DRAFT_PRIORITY_TABLES[16][0][0]).not.toBe(99)
  })

  it('keeps the shared files free of engine and app imports', () => {
    const read = (file: string) => readFileSync(resolve(__dirname, '..', file), 'utf8')
    const imports = (text: string) => text.split('\n').filter((line) => /^\s*(import|export .* from)\b/.test(line))
    expect(imports(read('src/multiplayerLiveDraftOrder.ts'))).toEqual([])
    expect(imports(read('src/multiplayerLiveDraftStars.ts'))).toEqual([])
    expect(imports(read('src/multiplayerLiveDraft.ts'))).toEqual([
      "import { LIVE_DRAFT_PRIORITY_TABLES, LIVE_DRAFT_PRIORITY_TABLES_V2 } from './multiplayerLiveDraftOrder.ts'",
    ])
  })

  it('builds the same statics for the same input in any row order', () => {
    const pool: LiveDraftSourceSquad[] = Array.from({ length: 30 }, (_, k) => {
      const { id, club, year, players } = fullSquad(`q${k}`, 70 + (k % 20))
      return { id, club, year, players: players.map(({ name, overall, pos }) => ({ name, overall, pos })) }
    })
    const humans = Array.from({ length: 6 }, (_, k) => ({ playerId: `h${k}`, displayName: `H${k}`, formationId: k === 2 ? '3-5-2' : k === 3 ? null : '4-3-3' }))
    const input = { nowMs: T0, humans, pool, starIds: pool.slice(0, 20).map((s) => s.id) }
    const a = buildLiveDraftStatics({ ...input, random: seededRandom(11) })
    const b = buildLiveDraftStatics({ ...input, random: seededRandom(11), humans: [...humans].reverse() })
    expect(b).toEqual(a)
    expect(a.core.startsAt).toBe(T0 + T.introMs)
    expect(a.core.humans.map((human) => human.seat)).toEqual([0, 1, 2, 3, 4, 5])
    expect(a.core.humans.find((human) => human.playerId === 'h2')!.slots).toEqual(LIVE_DRAFT_FORMATION_SLOTS['3-5-2'])
    expect(a.core.humans.find((human) => human.playerId === 'h3')!.slots).toEqual(SLOTS_433)
    expect(a.heavy.deck).toHaveLength(20)
    expect(a.heavy.deck.every((s) => input.starIds.includes(s.id))).toBe(true)
    expect(JSON.parse(JSON.stringify(a))).toEqual(a)
  })
})

describe('live draft rounds', () => {
  it('gives a contested choice to the best priority and reveals before the race (16 humans)', () => {
    const { core, draft } = fixture(16)
    draft.tick(T0)
    const round = draft.current()
    expect(round.round).toBe(1)
    const order = draft.view(null, T0).order
    expect(order.map((entry) => entry.rank)).toEqual(Array.from({ length: 16 }, (_, k) => k + 1))
    const best = order[0].playerId
    const worst = order[15].playerId
    expect(draft.act(best, 0, T0 + 1000)).toBe('chosen')
    expect(draft.act(worst, 0, T0 + 1500)).toBe('chosen')
    // A choice can change until the phase ends.
    expect(draft.act(order[1].playerId, 5, T0 + 1600)).toBe('chosen')
    for (let k = 1; k < 15; k++) expect(draft.act(order[k].playerId, k, T0 + 2000 + k)).toBe('chosen')
    // Every counted human holds a choice: the choose phase ended at the last act and settled.
    const now = T0 + 2014
    const settled = draft.current()
    expect(settled.chooseSettled).toBe(true)
    expect(settled.chooseEndsAt).toBe(now)
    expect(settled.contested).toEqual([{ i: 0, winner: best, contenders: 2 }])
    expect(roundPicks(draft.state, 1).map((pick) => [pick.playerId, pick.squadIndex, pick.source])).toEqual(
      order.slice(0, 15).map((entry, k) => [entry.playerId, k, 'priority']),
    )
    expect(settled.raceStartsAt).toBe(now + T.revealMs)
    expect(settled.raceEndsAt).toBe(now + T.revealMs + T.raceMs)
    expect(draft.view(worst, now + 1).phase).toBe('reveal')
    expect(draft.act(worst, 20, now + 1)).toBe('reveal')
    const raceAt = now + T.revealMs
    expect(draft.view(worst, raceAt).phase).toBe('race')
    expect(draft.act(worst, 0, raceAt)).toBe('taken')
    expect(draft.act(best, 20, raceAt + 1)).toBe('already-picked')
    expect(draft.act(worst, 20, raceAt + 2)).toBe('claimed')
    // Nobody counted still lacks a pick: the race ended at the claim and settled.
    expect(draft.current().raceEndsAt).toBe(raceAt + 2)
    expect(draft.current().raceSettled).toBe(true)
    expect(roundPicks(draft.state, 1).find((pick) => pick.playerId === worst)).toMatchObject({ squadIndex: 20, source: 'race', at: raceAt + 2 })
    expect(draft.view(worst, raceAt + 3)).toMatchObject({ phase: 'gap', phaseEndsAt: raceAt + 2 + T.gapMs })
    // The next round opens at the planned start.
    draft.tick(raceAt + 2 + T.gapMs + 5000)
    expect(draft.current()).toMatchObject({ round: 2, startsAt: raceAt + 2 + T.gapMs })
    expect(core.humans).toHaveLength(16)
  })

  it('lets the first claim win the race (16 humans)', () => {
    const { draft } = fixture(16)
    draft.tick(T0 + T.chooseMs)
    const round = draft.current()
    expect(round.chooseSettled).toBe(true)
    expect(round.raceEndsAt).toBe(T0 + T.chooseMs + T.revealMs + T.raceMs)
    const raceAt = T0 + T.chooseMs + T.revealMs
    expect(draft.act('p3', 4, raceAt - 1)).toBe('reveal')
    expect(draft.act('p3', 4, raceAt + 100)).toBe('claimed')
    expect(draft.act('p9', 4, raceAt + 101)).toBe('taken')
    expect(draft.act('p9', 6, raceAt + 102)).toBe('claimed')
    expect(draft.current().raceEndsAt).toBe(T0 + T.chooseMs + T.revealMs + T.raceMs)
    draft.tick(T0 + T.chooseMs + T.revealMs + T.raceMs)
    const picks = roundPicks(draft.state, 1)
    expect(picks).toHaveLength(16)
    expect(picks.filter((pick) => pick.source === 'race').map((pick) => pick.playerId)).toEqual(['p3', 'p9'])
    expect(picks.filter((pick) => pick.source === 'random')).toHaveLength(14)
    expect(new Set(picks.map((pick) => pick.squadIndex)).size).toBe(16)
  })

  it('catches up when nobody polled and finishes with 11 picks per human', () => {
    const { core, draft } = fixture(16)
    expect(liveDraftNeedsHeavy(core, draft.state, T0 - 1)).toBe(false)
    expect(liveDraftNeedsHeavy(core, draft.state, T0)).toBe(true)
    expect(() => advanceLiveDraft(core, draft.state, null, T0)).toThrow('live-draft-heavy-required')
    const initial = draft.state
    const before = JSON.stringify(initial)
    draft.tick(T0 + 24 * 60 * 60 * 1000)
    // advanceLiveDraft does not change its input.
    expect(JSON.stringify(initial)).toBe(before)
    const state = draft.state
    expectDraftInvariants(core, state)
    expect(state.rounds).toHaveLength(LIVE_DRAFT_ROUNDS)
    expect(state.rounds.slice(0, -1).every((round) => round.squad === null)).toBe(true)
    expect(new Set(state.rounds.map((round) => round.deckIndex)).size).toBe(LIVE_DRAFT_ROUNDS)
    // Rounds 1 and 2 run the full clock. From round 3 every human is absent: no phase waits.
    const [r1, r2, r3] = state.rounds
    expect(r1.raceEndsAt).toBe(T0 + T.chooseMs + T.revealMs + T.raceMs)
    expect(r2.startsAt).toBe(r1.raceEndsAt! + T.gapMs)
    expect(r3.startsAt).toBe(r2.raceEndsAt! + T.gapMs)
    expect(r3.chooseEndsAt).toBe(r3.startsAt)
    expect(r3.raceEndsAt).toBe(r3.startsAt + T.revealMs)
    expect(state.doneAt).toBe(state.rounds[10].raceEndsAt)
    expect(state.picks.every((pick) => pick.source === 'random' || pick.source === 'filler')).toBe(true)
    expect(liveDraftView(core, state, 'p0', state.doneAt! + 1)).toMatchObject({ phase: 'done', done: true, phaseEndsAt: null })
    // Deterministic: the same inputs give the same state, also step by step.
    const again = driver(core, fixture(16).heavy)
    for (let now = T0 - 1000; !again.state.done; now += 700) again.tick(now)
    expect(again.state.picks).toEqual(state.picks)
  })

  it('stops waiting for absent humans and clears absence on any act', () => {
    const { core, draft } = fixture(2)
    // Round 1: only p0 acts. Nobody is absent before round 3.
    draft.tick(T0)
    expect(draft.act('p0', 0, T0 + 100)).toBe('chosen')
    expect(draft.current().chooseSettled).toBe(false)
    draft.tick(T0 + T.chooseMs + T.revealMs + T.raceMs + T.gapMs)
    expect(draft.current().round).toBe(2)
    const r2 = draft.current()
    expect(draft.act('p0', draft.view('p0', r2.startsAt + 100).me!.eligible[0], r2.startsAt + 100)).toBe('chosen')
    draft.tick(r2.startsAt + T.chooseMs + T.revealMs + T.raceMs + T.gapMs)
    const r3 = draft.current()
    expect(r3.round).toBe(3)
    const view = draft.view('p0', r3.startsAt)
    expect(view.order.find((entry) => entry.playerId === 'p1')!.absent).toBe(true)
    expect(view.order.find((entry) => entry.playerId === 'p0')!.absent).toBe(false)
    expect(view.me!.absent).toBe(false)
    // p0 is the only counted human: the choice ends the phase at once.
    const at = r3.startsAt + 50
    expect(draft.act('p0', view.me!.eligible[0], at)).toBe('chosen')
    expect(draft.current()).toMatchObject({ chooseSettled: true, chooseEndsAt: at, raceEndsAt: at + T.revealMs })
    draft.tick(at + T.revealMs)
    expect(roundPicks(draft.state, 3).find((pick) => pick.playerId === 'p1')!.source).toBe('random')
    // An act of the absent human clears the absence.
    expect(draft.act('p1', 3, at + T.revealMs + 10)).toBe('closed')
    expect(draft.state.lastActRound.p1).toBe(3)
    draft.tick(at + T.revealMs + T.gapMs)
    expect(draft.view(null, at + T.revealMs + T.gapMs).order.every((entry) => !entry.absent)).toBe(true)
    expect(core.humans).toHaveLength(2)
  })

  it('rejects acts outside the draft and players that do not fit', () => {
    const core = manualCore([['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'CA', 'PE']])
    const heavy: LiveDraftHeavy = {
      deck: [
        squad('a', [['Zico', 90, ['MEI']], ['Keeper A', 80, ['GOL']], ['Nobody', 99, []]]),
        squad('b', [['ZICÓ ', 91, ['MEI']], ['Keeper B', 81, ['GOL']]]),
      ],
      fillers: fillersFor(['Weak']),
    }
    const draft = driver(core, heavy)
    expect(applyLiveDraftAct(core, draft.state, 'p0', 0, T0 - 1)).toMatchObject({ result: 'closed', changed: false })
    expect(draft.act('ghost', 0, T0)).toBe('not-in-draft')
    expect(draft.act('p0', 2, T0 + 10)).toBe('not-eligible')
    expect(draft.act('p0', 99, T0 + 10)).toBe('not-eligible')
    expect(draft.act('p0', 0, T0 + 20)).toBe('chosen')
    // One human: the choice ends the choose phase, and no race is needed.
    const r1 = draft.current()
    expect(r1).toMatchObject({ chooseSettled: true, raceEndsAt: r1.raceStartsAt })
    expect(roundPicks(draft.state, 1)[0]).toMatchObject({ name: 'Zico', slot: 6, pos: 'MEI', source: 'priority' })
    const r2Start = r1.raceEndsAt! + T.gapMs
    draft.tick(r2Start)
    expect(draft.current().squad!.id).toBe('b')
    // The same person (accents and case do not matter) cannot play twice.
    expect(draft.act('p0', 0, r2Start + 10)).toBe('not-eligible')
    expect(draft.view('p0', r2Start + 10).me!.eligible).toEqual([1])
    expect(draft.act('p0', 1, r2Start + 20)).toBe('chosen')
    expect(roundPicks(draft.state, 2)[0]).toMatchObject({ name: 'Keeper B', slot: 0, pos: 'GOL' })
  })

  it('deals the squad that serves the most humans, and ties go to the lower deck index', () => {
    const lb: LiveDraftPos[] = Array.from({ length: 11 }, () => 'LE')
    const core = manualCore([lb, lb])
    const noLeftBack = squad('none', [['A', 90, ['CA']], ['B', 90, ['ZAG']]])
    const oneLeftBack = squad('one', [['C', 80, ['LE']]])
    const twoLeftBacks = squad('two', [['D', 80, ['LE']], ['E', 79, ['LE']]])
    const twoMore = squad('two-more', [['F', 80, ['LE']], ['G', 79, ['LE']]])
    const heavy: LiveDraftHeavy = { deck: [noLeftBack, oneLeftBack, twoLeftBacks, twoMore], fillers: fillersFor(['Weak']) }
    const draft = driver(core, heavy)
    draft.tick(T0)
    expect(draft.current()).toMatchObject({ deckIndex: 2 })
  })

  it('gives a weak filler below the worst squad player at round start', () => {
    const lb: LiveDraftPos[] = Array.from({ length: 11 }, () => 'LE')
    const core = manualCore([lb])
    const fillers: Partial<Record<LiveDraftPos, LiveDraftFiller[]>> = {
      LE: [
        { name: 'Low One', overall: 60, pos: ['LE'], squadId: 'w1', club: 'W1', year: 1980 },
        { name: 'Squad Name', overall: 62, pos: ['LE'], squadId: 'w2', club: 'W2', year: 1981 },
        { name: 'Low Two', overall: 65, pos: ['LE'], squadId: 'w3', club: 'W3', year: 1982 },
        { name: 'High', overall: 75, pos: ['LE'], squadId: 'w4', club: 'W4', year: 1983 },
      ],
    }
    const deck = [squad('no-lb', [['Squad Name', 70, ['CA']], ['Other', 88, ['ZAG']]])]
    const draft = driver(core, { deck, fillers })
    draft.tick(T0)
    const round = draft.current()
    // No counted human: the choose phase ends at the round start.
    expect(round.chooseEndsAt).toBe(T0)
    const pick = roundPicks(draft.state, 1)[0]
    expect(pick).toMatchObject({ source: 'filler', squadIndex: null, at: T0, slot: 0, pos: 'LE' })
    expect(['Low One', 'Low Two']).toContain(pick.name)
    expect(pick.overall).toBeLessThan(70)
    const view = draft.view('p0', T0)
    expect(view.roundPicks).toHaveLength(1)
    expect(view.me!.pick).toMatchObject({ source: 'filler' })

    // When no player is below the squad minimum, the filler is the weakest of the position.
    const strong = driver(core, { deck: [squad('weak-squad', [['Tiny', 40, ['CA']]])], fillers })
    strong.tick(T0)
    expect(roundPicks(strong.state, 1)[0]).toMatchObject({ name: 'Low One', overall: 60, source: 'filler' })
  })

  it('never shows the choices of other humans', () => {
    const viewsFor = (otherChoice: number | null) => {
      const { draft } = fixture(3)
      draft.tick(T0)
      draft.act('p0', 2, T0 + 100)
      if (otherChoice !== null) draft.act('p1', otherChoice, T0 + 200)
      return { mine: draft.view('p0', T0 + 300), spectator: draft.view(null, T0 + 300), state: draft.state }
    }
    const a = viewsFor(2)
    const b = viewsFor(7)
    const c = viewsFor(null)
    expect(a.state.rounds[0].choices.p1).toBe(2)
    expect(a.mine.me!.choice).toBe(2)
    expect(a.mine).toEqual(b.mine)
    expect(a.mine).toEqual(c.mine)
    expect(a.spectator).toEqual(c.spectator)
    expect(a.spectator.me).toBeNull()
    expect(JSON.stringify(a.mine)).not.toContain('choices')
    expect(a.mine.phase).toBe('choose')
    expect(a.mine.contested).toEqual([])
    expect(a.mine.roundPicks).toEqual([])
  })

  it('round-trips the state through JSON at every step', () => {
    const { core, heavy } = fixture(5, 99)
    const direct = driver(core, heavy)
    const stored = driver(core, heavy)
    for (let now = T0 - 2000; !direct.state.done; now += 400) {
      direct.tick(now)
      stored.state = JSON.parse(JSON.stringify(stored.state))
      stored.tick(now)
      const round = liveDraftCurrentRound(direct.state)
      if (round > 0 && now % 3 === 0) {
        const index = (now / 400) % 20
        expect(direct.act('p1', index, now)).toBe(stored.act('p1', index, now))
      }
      expect(JSON.parse(JSON.stringify(direct.state))).toEqual(direct.state)
      expect(stored.state).toEqual(JSON.parse(JSON.stringify(direct.state)))
    }
    expectDraftInvariants(core, direct.state)
    expect(liveDraftXI(core, initialLiveDraftState(core), 'p0')).toBeNull()
  })
})

describe('live draft rules 2 (ranked list)', () => {
  const chooseMs = LIVE_DRAFT_LIST_TIMING.chooseMs
  const revealMs = LIVE_DRAFT_LIST_TIMING.revealMs

  // A rules 2 draft with round 1 open. order = player ids by priority of round 1, best first.
  function started(n: number, seed = 7) {
    const built = fixture(n, seed, 2)
    built.draft.tick(T0)
    return { ...built, order: built.draft.view(null, T0).order.map((entry) => entry.playerId) }
  }

  const pickOf = (state: LiveDraftState, round: number, playerId: string) =>
    roundPicks(state, round).find((pick) => pick.playerId === playerId)!

  it('sets core.rules only when the builder asks for rules 2', () => {
    const pool: LiveDraftSourceSquad[] = Array.from({ length: 14 }, (_, k) => {
      const { id, club, year, players } = fullSquad(`r${k}`, 70 + k)
      return { id, club, year, players: players.map(({ name, overall, pos }) => ({ name, overall, pos })) }
    })
    const input = (rules?: LiveDraftRules) => ({
      random: seededRandom(3),
      nowMs: T0,
      humans: [{ playerId: 'a', displayName: 'A', formationId: null }],
      pool,
      starIds: pool.map((entry) => entry.id),
      rules,
    })
    const plain = buildLiveDraftStatics(input())
    expect('rules' in plain.core).toBe(false)
    expect('rules' in buildLiveDraftStatics(input(1)).core).toBe(false)
    const listed = buildLiveDraftStatics(input(2))
    expect(listed.core.rules).toBe(2)
    expect(listed.core).toEqual({ ...plain.core, rules: 2 })
    expect(listed.heavy).toEqual(plain.heavy)
    expect(LIVE_DRAFT_RULES).toBe(3)
    expect(LIVE_DRAFT_LIST_MAX).toBe(5)
    expect(chooseMs).toBe(20_000)
    expect(revealMs).toBe(4_000)
  })

  it('gives a contested player to the better rank and the second entry to the other', () => {
    const { draft, order } = started(4)
    const [best, second, third, fourth] = order
    expect(draft.act(best, [10, 11, 12], T0 + 1000)).toBe('chosen')
    expect(draft.act(second, [10, 13, 14], T0 + 1100)).toBe('chosen')
    expect(draft.act(fourth, [20], T0 + 1200)).toBe('chosen')
    // The third human holds no list, so nobody ended the phase.
    expect(draft.current()).toMatchObject({ chooseSettled: false, chooseEndsAt: T0 + chooseMs })
    draft.tick(T0 + chooseMs)
    const round = draft.current()
    expect(round).toMatchObject({ round: 1, chooseSettled: true, chooseEndsAt: T0 + chooseMs })
    expect(pickOf(draft.state, 1, best)).toMatchObject({ squadIndex: 10, source: 'priority', at: T0 + chooseMs })
    expect(pickOf(draft.state, 1, second)).toMatchObject({ squadIndex: 13, source: 'priority' })
    expect(pickOf(draft.state, 1, fourth)).toMatchObject({ squadIndex: 20, source: 'priority' })
    // The list of the third human ran out: it takes the best free player that fits, not a draw.
    const thirdPick = pickOf(draft.state, 1, third)
    expect(thirdPick.source).toBe('best')
    expect([10, 13, 20]).not.toContain(thirdPick.squadIndex)
    const free = round.squad!.players.filter((player) => ![10, 13, 20].includes(player.i) && player.pos.includes(thirdPick.pos))
    expect(thirdPick.overall).toBe(Math.max(...free.map((player) => player.overall)))
    expect(round.contested).toEqual([{ i: 10, winner: best, contenders: 2 }])
    expect(draft.view(null, T0 + chooseMs).contested).toEqual([{ i: 10, winner: best, contenders: 2 }])
  })

  it('counts only the humans whose list reached the player as contenders', () => {
    const { draft, order } = started(4)
    draft.act(order[0], [10, 11], T0 + 100)
    draft.act(order[1], [11], T0 + 200)
    draft.act(order[2], [10, 11, 12], T0 + 300)
    draft.tick(T0 + chooseMs)
    // Rank 1 takes 10, rank 2 takes 11, rank 3 finds 10 and 11 taken and takes 12.
    expect(pickOf(draft.state, 1, order[0])).toMatchObject({ squadIndex: 10, source: 'priority' })
    expect(pickOf(draft.state, 1, order[1])).toMatchObject({ squadIndex: 11, source: 'priority' })
    expect(pickOf(draft.state, 1, order[2])).toMatchObject({ squadIndex: 12, source: 'priority' })
    // Rank 1 listed 11 only as a backup after the player it took. That entry had no effect, so it
    // does not count and stays secret. Contested entries come in priority order of the winner.
    expect(draft.current().contested).toEqual([
      { i: 10, winner: order[0], contenders: 2 },
      { i: 11, winner: order[1], contenders: 2 },
    ])
    expect(JSON.stringify(draft.view(order[3], T0 + chooseMs))).not.toContain('"contenders":3')
  })

  it('falls back to a random player when every entry of a list is taken earlier in the pass', () => {
    // 4 players for 4 humans: the list pass of every human runs before the fallback pass.
    for (let seed = 1; seed <= 12; seed++) {
      const core = manualCore(humans433(4), seed, 2)
      const tiny = squad('tiny', [['A', 80, ['MEI']], ['B', 79, ['MEI']], ['C', 78, ['MEI']], ['D', 77, ['MEI']]])
      const draft = driver(core, { deck: [tiny], fillers: fillersFor(['Weak']) })
      draft.tick(T0)
      const [a, b, c, d] = draft.view(null, T0).order.map((entry) => entry.playerId)
      draft.act(a, [0], T0 + 100)
      draft.act(b, [0], T0 + 200)
      draft.act(d, [1, 2], T0 + 300)
      draft.tick(T0 + chooseMs)
      const label = `seed ${seed}`
      expect(pickOf(draft.state, 1, a), label).toMatchObject({ squadIndex: 0, source: 'priority' })
      expect(pickOf(draft.state, 1, d), label).toMatchObject({ squadIndex: 1, source: 'priority' })
      // The fallback is the best free player in priority order: b gets C (78), c gets D (77).
      expect(pickOf(draft.state, 1, b), label).toMatchObject({ squadIndex: 2, source: 'best' })
      expect(pickOf(draft.state, 1, c), label).toMatchObject({ squadIndex: 3, source: 'best' })
      expect(roundPicks(draft.state, 1).map((pick) => pick.squadIndex).sort(), label).toEqual([0, 1, 2, 3])
      expect(draft.current().contested, label).toEqual([{ i: 0, winner: a, contenders: 2 }])
    }
  })

  it('gives an empty list a random player and clears the stored list and choice', () => {
    const { draft, order } = started(3)
    const [a] = order
    expect(draft.act(a, [10, 11], T0 + 100)).toBe('chosen')
    expect(draft.view(a, T0 + 100).me).toMatchObject({ choice: 10, list: [10, 11] })
    expect(draft.current().choices[a]).toBe(10)
    expect(draft.act(a, [], T0 + 200)).toBe('chosen')
    expect(draft.view(a, T0 + 200).me).toMatchObject({ choice: null, list: [] })
    expect(Object.keys(draft.current().lists!)).not.toContain(a)
    expect(Object.keys(draft.current().choices)).not.toContain(a)
    draft.tick(T0 + chooseMs)
    expect(pickOf(draft.state, 1, a).source).toBe('best')
    expect(draft.current().contested).toEqual([])
  })

  it('gives a filler when no player of the list fits and needs heavy to settle it', () => {
    const lb: LiveDraftPos[] = Array.from({ length: 11 }, () => 'LE')
    const core = manualCore([lb, lb], 7, 2)
    const deck = [squad('one-lb', [['Left Back', 80, ['LE']], ['Striker', 85, ['CA']]])]
    const heavy: LiveDraftHeavy = { deck, fillers: fillersFor(['Weak']) }
    const draft = driver(core, heavy)
    draft.tick(T0)
    const [best, other] = draft.view(null, T0).order.map((entry) => entry.playerId)
    // One eligible player: a list of one is a full list.
    expect(draft.act(best, [0], T0 + 100)).toBe('chosen')
    expect(draft.current().chooseSettled).toBe(false)
    expect(draft.act(other, [0], T0 + 200)).toBe('chosen')
    expect(draft.current()).toMatchObject({ chooseEndsAt: T0 + 200, chooseSettled: false })
    // The loser needs a filler, and only heavy holds the fillers.
    expect(liveDraftNeedsHeavy(core, draft.state, T0 + 200)).toBe(true)
    expect(() => advanceLiveDraft(core, draft.state, null, T0 + 200)).toThrow('live-draft-heavy-required')
    expect(draft.view(null, T0 + 200).roundPicks).toEqual([])
    draft.tick(T0 + 200)
    expect(draft.current()).toMatchObject({ chooseSettled: true })
    expect(pickOf(draft.state, 1, best)).toMatchObject({ squadIndex: 0, source: 'priority', at: T0 + 200 })
    expect(pickOf(draft.state, 1, other)).toMatchObject({ squadIndex: null, source: 'filler', name: 'Weak LE', at: T0 + 200 })
    expect(draft.current().contested).toEqual([{ i: 0, winner: best, contenders: 2 }])
    expect(liveDraftNeedsHeavy(core, draft.state, T0 + 200)).toBe(false)
  })

  it('ends the choose phase early only when every counted human holds a full list', () => {
    const { draft } = started(2)
    const planned = T0 + chooseMs
    // A single index is a list of one. It is not full while the human has more eligible players.
    expect(draft.act('p0', 10, T0 + 100)).toBe('chosen')
    expect(draft.act('p1', [1, 2, 3, 4, 5], T0 + 200)).toBe('chosen')
    expect(draft.current()).toMatchObject({ chooseSettled: false, chooseEndsAt: planned })
    expect(draft.act('p0', [10, 11, 12, 13], T0 + 300)).toBe('chosen')
    expect(draft.current()).toMatchObject({ chooseSettled: false, chooseEndsAt: planned })
    expect(draft.act('p0', [10, 11, 12, 13, 14], T0 + 400)).toBe('chosen')
    expect(draft.current()).toMatchObject({ chooseSettled: true, chooseEndsAt: T0 + 400 })
  })

  it('counts a list as full at the number of eligible players when there are fewer than the maximum', () => {
    const core = manualCore(humans433(2), 7, 2)
    const small = squad('small', [['A', 80, ['MEI']], ['B', 79, ['MEI']], ['C', 78, ['MEI']]])
    const draft = driver(core, { deck: [small], fillers: fillersFor(['Weak']) })
    draft.tick(T0)
    expect(draft.act('p0', [0, 1, 2], T0 + 100)).toBe('chosen')
    expect(draft.act('p1', [2, 1], T0 + 200)).toBe('chosen')
    expect(draft.current().chooseSettled).toBe(false)
    expect(draft.act('p1', [2, 1, 0], T0 + 300)).toBe('chosen')
    expect(draft.current()).toMatchObject({ chooseSettled: true, chooseEndsAt: T0 + 300 })
    // p0 ranks the players A, B, C and p1 ranks C, B, A. Each human takes the first free entry.
    const [best, other] = draft.view(null, T0 + 300).order.map((entry) => entry.playerId)
    const firstEntry = best === 'p0' ? 0 : 2
    expect(pickOf(draft.state, 1, best)).toMatchObject({ squadIndex: firstEntry, source: 'priority' })
    expect(pickOf(draft.state, 1, other)).toMatchObject({ squadIndex: 2 - firstEntry, source: 'priority' })
  })

  it('stops waiting for an absent human', () => {
    const { draft } = fixture(2, 7, 2)
    const fullList = (now: number) => draft.view('p0', now).me!.eligible.slice(0, LIVE_DRAFT_LIST_MAX)
    draft.tick(T0)
    // Rounds 1 and 2: only p0 acts. p1 holds the phase open until the planned end.
    let startsAt = T0
    for (let round = 1; round <= 2; round++) {
      expect(draft.act('p0', fullList(startsAt + 100), startsAt + 100)).toBe('chosen')
      expect(draft.current()).toMatchObject({ round, chooseSettled: false, chooseEndsAt: startsAt + chooseMs })
      startsAt += chooseMs + revealMs
      draft.tick(startsAt)
    }
    expect(draft.current()).toMatchObject({ round: 3, startsAt })
    expect(draft.view('p0', startsAt).order.find((entry) => entry.playerId === 'p1')!.absent).toBe(true)
    // Round 3: p1 is absent, so a full list of p0 ends the phase at once.
    const at = startsAt + 50
    expect(draft.act('p0', fullList(at), at)).toBe('chosen')
    expect(draft.current()).toMatchObject({ round: 3, chooseSettled: true, chooseEndsAt: at })
    expect(pickOf(draft.state, 3, 'p0').source).toBe('priority')
    expect(pickOf(draft.state, 3, 'p1').source).toBe('best')
    // An act of the absent human clears the absence in the next round.
    draft.tick(at + revealMs)
    expect(draft.act('p1', draft.view('p1', at + revealMs).me!.eligible.slice(0, 2), at + revealMs + 10)).toBe('chosen')
    expect(draft.state.lastActRound.p1).toBe(4)
  })

  it('rejects a list that is too long, has a duplicate, does not fit or names an unknown player', () => {
    const lb: LiveDraftPos[] = Array.from({ length: 11 }, () => 'LE')
    const core = manualCore([lb, lb], 7, 2)
    const names = ['A', 'B', 'C', 'D', 'E', 'F']
    const dealt = squad('v', [...names.map((name, k): [string, number, LiveDraftPos[]] => [name, 80 - k, ['LE']]), ['Striker', 85, ['CA']]])
    const draft = driver(core, { deck: [dealt], fillers: fillersFor(['Weak']) })
    draft.tick(T0)
    expect(draft.act('p0', [0, 1], T0 + 100)).toBe('chosen')
    const before = draft.state
    const tooLong = Array.from({ length: LIVE_DRAFT_LIST_MAX + 1 }, (_, k) => k)
    const invalid: number[][] = [tooLong, [2, 2], [1, 0, 1], [0, 6], [6], [0, 99], [-1], [0.5], [Number.NaN]]
    for (const list of invalid) {
      expect(draft.act('p0', list, T0 + 200), JSON.stringify(list)).toBe('not-eligible')
      expect(draft.state, JSON.stringify(list)).toBe(before)
      expect(draft.current().lists!.p0, JSON.stringify(list)).toEqual([0, 1])
      expect(draft.view('p0', T0 + 200).me).toMatchObject({ choice: 0, list: [0, 1] })
    }
    // The maximum length is valid and replaces the old list.
    expect(draft.act('p0', tooLong.slice(0, LIVE_DRAFT_LIST_MAX), T0 + 300)).toBe('chosen')
    expect(draft.current().lists!.p0).toEqual([0, 1, 2, 3, 4])
    // A human in the draft may act again with a shorter list.
    expect(draft.act('p0', [5], T0 + 400)).toBe('chosen')
    expect(draft.current().lists!.p0).toEqual([5])
    expect(draft.current().choices.p0).toBe(5)
  })

  it('answers already-picked to a human that got a filler at the round start', () => {
    const lb: LiveDraftPos[] = Array.from({ length: 11 }, () => 'LE')
    const core = manualCore([lb, [...SLOTS_433]], 7, 2)
    const deck = [squad('no-lb', [['Striker', 85, ['CA']], ['Mid', 80, ['MEI']]])]
    const draft = driver(core, { deck, fillers: fillersFor(['Weak']) })
    draft.tick(T0)
    // p0 has no eligible player: the filler comes at the round start and p1 holds the phase open.
    expect(pickOf(draft.state, 1, 'p0')).toMatchObject({ source: 'filler', squadIndex: null, at: T0 })
    expect(draft.current().chooseSettled).toBe(false)
    expect(draft.act('p0', [0], T0 + 100)).toBe('already-picked')
    expect(draft.view('p0', T0 + 100).me).toMatchObject({ list: [], choice: null, pick: { source: 'filler' } })
    expect(draft.view(null, T0 + 100).roundPicks.map((pick) => pick.playerId)).toEqual(['p0'])
    // Two eligible players: a list of two is full and ends the phase.
    expect(draft.act('p1', [1, 0], T0 + 200)).toBe('chosen')
    expect(draft.current()).toMatchObject({ chooseSettled: true, chooseEndsAt: T0 + 200 })
    expect(pickOf(draft.state, 1, 'p1')).toMatchObject({ squadIndex: 1, source: 'priority' })
  })

  it('reveals at once when no human can pick', () => {
    const lb: LiveDraftPos[] = Array.from({ length: 11 }, () => 'LE')
    const core = manualCore([lb], 7, 2)
    const deck = [squad('no-lb', [['Squad Name', 70, ['CA']], ['Other', 88, ['ZAG']]])]
    const draft = driver(core, { deck, fillers: fillersFor(['Weak']) })
    draft.tick(T0)
    // No counted human: the choose phase ends at the round start, and the reveal runs at once.
    expect(draft.current()).toMatchObject({ chooseEndsAt: T0, chooseSettled: true, raceEndsAt: T0 + revealMs })
    expect(pickOf(draft.state, 1, 'p0')).toMatchObject({ source: 'filler', at: T0 })
    expect(draft.view('p0', T0 + 1).phase).toBe('reveal')
    expect(draft.act('p0', [0], T0 + 1)).toBe('reveal')
    draft.tick(T0 + revealMs)
    expect(draft.current()).toMatchObject({ round: 2, startsAt: T0 + revealMs })
  })

  it('answers reveal during the reveal and closed once the rounds have moved on', () => {
    const { core, draft } = started(2)
    expect(draft.act('p0', [1, 2, 3, 4, 5], T0 + 100)).toBe('chosen')
    expect(draft.act('p1', [6, 7, 8, 9, 10], T0 + 200)).toBe('chosen')
    const endsAt = T0 + 200
    expect(draft.current().chooseSettled).toBe(true)
    expect(draft.act('p0', [1], endsAt)).toBe('reveal')
    expect(draft.act('p0', [1], endsAt + revealMs - 1)).toBe('reveal')
    // A state that the clock has passed but nobody advanced: the rules module closes the act.
    expect(applyLiveDraftAct(core, draft.state, 'p0', [1], endsAt + revealMs)).toMatchObject({ result: 'closed', changed: false })
    // With the clock advanced, the act belongs to round 2, which opened exactly at the reveal end.
    draft.tick(endsAt + revealMs)
    const eligible = draft.view('p0', endsAt + revealMs).me!.eligible
    expect(draft.act('p0', eligible.slice(0, 2), endsAt + revealMs)).toBe('chosen')
    expect(draft.current()).toMatchObject({ round: 2, startsAt: endsAt + revealMs })
    // A pick in the settled round never changes after the reveal.
    expect(roundPicks(draft.state, 1)).toHaveLength(2)
  })

  it('shows a 4 s reveal, then opens the next round at its end with no gap', () => {
    const { draft } = started(3)
    draft.act('p0', [1, 2, 3, 4, 5], T0 + 100)
    draft.act('p1', [6, 7, 8, 9, 10], T0 + 200)
    expect(draft.view('p0', T0 + 250).phase).toBe('choose')
    draft.act('p2', [11, 12, 13, 14, 15], T0 + 300)
    const at = T0 + 300
    expect(draft.view('p0', at)).toMatchObject({ rules: 2, round: 1, phase: 'reveal', phaseEndsAt: at + revealMs, raceStartsAt: at + revealMs })
    expect(draft.current()).toMatchObject({ raceStartsAt: at + revealMs, raceEndsAt: at + revealMs, raceSettled: true })
    expect(draft.view('p0', at + revealMs - 1).phase).toBe('reveal')
    draft.tick(at + revealMs - 1)
    expect(draft.current().round).toBe(1)
    draft.tick(at + revealMs)
    expect(draft.current()).toMatchObject({ round: 2, startsAt: at + revealMs, chooseEndsAt: at + revealMs + chooseMs, chooseSettled: false })
    expect(draft.current().lists).toEqual({})
    expect(draft.view('p0', at + revealMs)).toMatchObject({
      round: 2,
      phase: 'choose',
      phaseEndsAt: at + revealMs + chooseMs,
      raceStartsAt: null,
      roundPicks: [],
      contested: [],
    })
    expect(draft.view('p0', at + revealMs).me).toMatchObject({ choice: null, list: [], pick: null })
  })

  it('reveals round 11 and finishes the draft at the end of that reveal', () => {
    const { core, heavy, draft } = fixture(2, 7, 2)
    draft.tick(T0 + 24 * 60 * 60 * 1000)
    const idle = draft.state
    expectDraftInvariants(core, idle)
    const [r1, r2, r3] = idle.rounds
    const last = idle.rounds[LIVE_DRAFT_ROUNDS - 1]
    // Rounds 1 and 2 run the full clock. From round 3 both humans are absent: only the reveal runs.
    expect(r1.raceEndsAt).toBe(T0 + chooseMs + revealMs)
    expect(r2.startsAt).toBe(r1.raceEndsAt)
    expect(r3.startsAt).toBe(r2.raceEndsAt)
    expect(r3.chooseEndsAt).toBe(r3.startsAt)
    expect(idle.doneAt).toBe(T0 + 2 * (chooseMs + revealMs) + 9 * revealMs)
    expect(idle.doneAt).toBe(last.raceEndsAt)
    expect(idle.doneAt).toBe(last.chooseEndsAt + revealMs)

    const stepped = driver(core, heavy)
    stepped.tick(idle.doneAt! - 1)
    expect(stepped.state.done).toBe(false)
    expect(stepped.current()).toMatchObject({ round: LIVE_DRAFT_ROUNDS, chooseSettled: true })
    expect(stepped.view('p0', idle.doneAt! - 1)).toMatchObject({ phase: 'reveal', phaseEndsAt: idle.doneAt, done: false })
    expect(stepped.act('p0', [1], idle.doneAt! - 1)).toBe('reveal')
    stepped.tick(idle.doneAt!)
    expect(stepped.state).toMatchObject({ done: true, doneAt: idle.doneAt })
    expect(stepped.view('p0', idle.doneAt!)).toMatchObject({ phase: 'done', phaseEndsAt: null, done: true })
    expect(stepped.act('p0', [1], idle.doneAt! + 1)).toBe('closed')
    expect(stepped.state.picks).toEqual(idle.picks)
  })

  it('reads a single index as a list of one on a rules 2 draft', () => {
    const { draft } = started(2)
    expect(draft.act('p0', 10, T0 + 100)).toBe('chosen')
    expect(draft.current().lists!.p0).toEqual([10])
    expect(draft.view('p0', T0 + 100).me).toMatchObject({ choice: 10, list: [10] })
    expect(draft.act('p0', 11, T0 + 200)).toBe('chosen')
    expect(draft.current().lists!.p0).toEqual([11])
    // The same list again changes nothing.
    const before = draft.state
    expect(draft.act('p0', [11], T0 + 300)).toBe('chosen')
    expect(draft.state).toBe(before)
  })

  it('uses the first entry of a list on a rules 1 draft and rejects an empty list', () => {
    const { draft } = fixture(3)
    draft.tick(T0)
    expect(draft.view('p0', T0 + 50)).toMatchObject({ rules: 1 })
    expect(draft.view('p0', T0 + 50).me).toMatchObject({ choice: null, list: [] })
    expect(draft.act('p0', [4, 5, 6], T0 + 100)).toBe('chosen')
    expect(draft.current().choices.p0).toBe(4)
    expect(draft.current().lists).toBeUndefined()
    expect(draft.view('p0', T0 + 100).me).toMatchObject({ choice: 4, list: [4] })
    expect(draft.act('p0', [], T0 + 200)).toBe('not-eligible')
    expect(draft.current().choices.p0).toBe(4)
    // A rules 1 race still works with a list of one.
    draft.tick(T0 + T.chooseMs)
    expect(draft.view('p0', T0 + T.chooseMs).phase).toBe('reveal')
    expect(draft.view('p0', T0 + T.chooseMs + T.revealMs).phase).toBe('race')
    expect(draft.act('p1', [9, 10], T0 + T.chooseMs + T.revealMs + 5)).toBe('claimed')
  })

  it('never shows the list or the choice of another human', () => {
    const viewsFor = (other: number[] | null) => {
      const { draft } = fixture(3, 7, 2)
      draft.tick(T0)
      draft.act('p0', [2, 3], T0 + 100)
      if (other) draft.act('p1', other, T0 + 200)
      return { mine: draft.view('p0', T0 + 300), spectator: draft.view(null, T0 + 300), draft }
    }
    const a = viewsFor([2, 9, 8])
    const b = viewsFor([7])
    const c = viewsFor(null)
    expect(a.draft.state.rounds[0].lists!.p1).toEqual([2, 9, 8])
    expect(a.mine.me).toMatchObject({ choice: 2, list: [2, 3] })
    expect(a.mine).toEqual(b.mine)
    expect(a.mine).toEqual(c.mine)
    expect(a.spectator).toEqual(c.spectator)
    expect(a.spectator.me).toBeNull()
    expect(a.mine.phase).toBe('choose')
    expect(a.mine.contested).toEqual([])
    expect(a.mine.roundPicks).toEqual([])
    // After the settlement the view shows the picks and the contest, still no list and no choice.
    a.draft.tick(T0 + chooseMs)
    for (const viewer of ['p0', 'p1', null]) {
      const json = JSON.stringify(a.draft.view(viewer, T0 + chooseMs))
      expect(json).not.toContain('"choices"')
      expect(json).not.toContain('"lists"')
    }
    expect(a.draft.view('p1', T0 + chooseMs).me).toMatchObject({ list: [2, 9, 8] })
    expect(a.draft.view(null, T0 + chooseMs).me).toBeNull()
  })

  it('round-trips the rules 2 state through JSON at every step', () => {
    const { core, heavy } = fixture(5, 99, 2)
    const direct = driver(core, heavy)
    const stored = driver(core, heavy)
    const results = new Set<string>()
    let step = 0
    for (let now = T0 - 2000; !direct.state.done; now += 400, step++) {
      direct.tick(now)
      stored.state = JSON.parse(JSON.stringify(stored.state))
      stored.tick(now)
      if (liveDraftCurrentRound(direct.state) > 0 && step % 4 === 0) {
        const index = step % 20
        const list = step % 8 === 0 ? [index, (index + 3) % 20, (index + 7) % 20] : [index]
        const result = direct.act('p1', list, now)
        results.add(result)
        expect(stored.act('p1', list, now)).toBe(result)
      }
      expect(JSON.parse(JSON.stringify(direct.state))).toEqual(direct.state)
      expect(stored.state).toEqual(JSON.parse(JSON.stringify(direct.state)))
      expect(['intro', 'choose', 'reveal', 'done']).toContain(direct.view('p1', now).phase)
    }
    expect(results.has('chosen')).toBe(true)
    expect(results.has('claimed') || results.has('taken')).toBe(false)
    expectDraftInvariants(core, direct.state)
  })
})

describe('live draft rules 3 (2 picks + race)', () => {
  const pickOf = (state: LiveDraftState, round: number, playerId: string) =>
    roundPicks(state, round).find((pick) => pick.playerId === playerId)

  function started(n: number, seed = 7) {
    const built = fixture(n, seed, 3)
    built.draft.tick(T0)
    return { ...built, order: built.draft.view(null, T0).order.map((entry) => entry.playerId) }
  }

  it('settles lists of 2 in priority order, then the others race', () => {
    const { draft, order } = started(3)
    expect(draft.view(order[0], T0)).toMatchObject({ rules: 3, phase: 'choose', phaseEndsAt: T0 + T.chooseMs })
    const [x, y, z] = draft.view(order[0], T0).me!.eligible
    expect(draft.act(order[0], [x, y], T0 + 100)).toBe('chosen')
    expect(draft.act(order[1], [x, y], T0 + 200)).toBe('chosen')
    // A list of one is not full while two players fit, so the phase stays open.
    expect(draft.act(order[2], [x], T0 + 300)).toBe('chosen')
    expect(draft.current().chooseSettled).toBe(false)
    draft.tick(T0 + T.chooseMs)
    // Rank 1 takes x, rank 2 takes its second entry y, rank 3 lost its only entry and races.
    expect(pickOf(draft.state, 1, order[0])).toMatchObject({ squadIndex: x, source: 'priority' })
    expect(pickOf(draft.state, 1, order[1])).toMatchObject({ squadIndex: y, source: 'priority' })
    expect(pickOf(draft.state, 1, order[2])).toBeUndefined()
    expect(draft.current().contested).toEqual([{ i: x, winner: order[0], contenders: 3 }])
    const raceStartsAt = T0 + T.chooseMs + T.revealMs
    expect(draft.view(order[2], T0 + T.chooseMs + 10)).toMatchObject({ phase: 'reveal', phaseEndsAt: raceStartsAt })
    expect(draft.act(order[2], z, T0 + T.chooseMs + 10)).toBe('reveal')
    expect(draft.view(order[2], raceStartsAt)).toMatchObject({ phase: 'race', phaseEndsAt: raceStartsAt + T.raceMs })
    // In the race a list counts as one claim of its first entry. The race ends with the last claim.
    expect(draft.act(order[2], [z, x], raceStartsAt + 50)).toBe('claimed')
    expect(pickOf(draft.state, 1, order[2])).toMatchObject({ squadIndex: z, source: 'race' })
    expect(draft.current()).toMatchObject({ raceSettled: true, raceEndsAt: raceStartsAt + 50 })
  })

  it('ends the choose phase early only when every list is full', () => {
    const { draft, order } = started(2)
    const [x, y] = draft.view(order[0], T0).me!.eligible
    draft.act(order[0], [x, y], T0 + 100)
    draft.act(order[1], [y], T0 + 200)
    expect(draft.current().chooseSettled).toBe(false)
    draft.act(order[1], [y, x], T0 + 300)
    expect(draft.current()).toMatchObject({ chooseSettled: true, chooseEndsAt: T0 + 300 })
  })

  it('gives the best free player that fits at the end of the race, never a draw', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const { draft, order } = started(4, seed)
      draft.tick(T0 + T.chooseMs)
      draft.tick(T0 + T.chooseMs + T.revealMs + T.raceMs)
      // Nobody acted: every human gets the best free player, in priority order.
      for (const human of order) expect(pickOf(draft.state, 1, human)!.source, `seed ${seed}`).toBe('best')
      const overalls = order.map((human) => pickOf(draft.state, 1, human)!.overall)
      expect([...overalls].sort((a, b) => b - a), `seed ${seed}`).toEqual(overalls)
      expect(draft.state.picks.some((pick) => pick.source === 'random')).toBe(false)
    }
  })

  it('rejects a list of 3, and takes one index from an old client as a list of one', () => {
    const { draft, order } = started(2)
    const [x, y, z] = draft.view(order[0], T0).me!.eligible
    expect(draft.act(order[0], [x, y, z], T0 + 100)).toBe('not-eligible')
    expect(draft.view(order[0], T0 + 100).me!.list).toEqual([])
    expect(draft.act(order[0], y, T0 + 200)).toBe('chosen')
    expect(draft.view(order[0], T0 + 200).me).toMatchObject({ list: [y], choice: y })
    expect(JSON.stringify(draft.view(order[1], T0 + 200))).not.toContain('"lists"')
    expect(JSON.stringify(draft.view(order[1], T0 + 200))).not.toContain('"choices"')
  })

  it('uses the rotation priority tables', () => {
    const { core, draft } = started(5)
    const table = liveDraftPriorityTable(5, 3)
    expect(table).toEqual(liveDraftPriorityTable(5, 2))
    const ranks = draft.view(null, T0).order.map((entry) => [core.humans.find((human) => human.playerId === entry.playerId)!.seat, entry.rank])
    for (const [seat, rank] of ranks) expect(rank).toBe(table[0][seat])
  })
})

describe('live draft over the real Weekend League pool', () => {
  let parts: Squad[][] = []
  let pool: Squad[] = []

  beforeAll(async () => {
    parts = await Promise.all(WEEKEND_POOL_REQUIREMENTS.map(({ league, isCup }) => loadPool(league, isCup, ENGINE_VERSION)))
    pool = combineWeekendPools(parts)
  }, 60_000)

  it('keeps the committed stars list equal to the strongest fifth of the pool', () => {
    const sorted = pool
      .map((squad, index) => ({ squad, index, overall: squadRatings(squad).overall }))
      .sort((a, b) => a.overall - b.overall || a.index - b.index)
    const fifth = Math.ceil(sorted.length / 5)
    expect(LIVE_DRAFT_STAR_SQUAD_IDS).toEqual(sorted.slice(sorted.length - fifth).map(({ squad }) => squad.id))
    // Every squad in the list is at least as strong as every squad left out.
    const weakestIn = sorted[sorted.length - fifth].overall
    expect(sorted.slice(0, sorted.length - fifth).every(({ overall }) => overall <= weakestIn)).toBe(true)
  }, 60_000)

  it('runs a full 16-human draft to the end', () => {
    const pools = Object.fromEntries(LIVE_DRAFT_WEEKEND_POOL_KEYS.map((key, k) => [key, parts[k] as unknown[]]))
    const combined = combineLiveDraftPool(pools)
    expect(combined.map((s) => s.id)).toEqual(pool.map((s) => s.id))
    expect(() => combineLiveDraftPool({ ...pools, 'euro:base': [] })).toThrow('live-draft-pool-missing:euro:base')

    const initAt = T0 - T.introMs
    const humans = Array.from({ length: 16 }, (_, k) => ({ playerId: `u${k}`, displayName: `User ${k}`, formationId: '4-3-3' }))
    const { core, heavy } = buildLiveDraftStatics({ random: seededRandom(4242), nowMs: initAt, humans, pool: combined, starIds: LIVE_DRAFT_STAR_SQUAD_IDS })
    expect(core.startsAt).toBe(T0)
    expect(heavy.deck).toHaveLength(LIVE_DRAFT_DECK_SIZE)
    const stars = new Set(LIVE_DRAFT_STAR_SQUAD_IDS)
    expect(heavy.deck.every((s) => stars.has(s.id))).toBe(true)
    for (const [pos, list] of Object.entries(heavy.fillers)) {
      expect(list!.length, pos).toBeGreaterThan(0)
      expect(list!.every((entry) => entry.overall <= LIVE_DRAFT_FILLER_MAX_OVERALL && entry.pos.includes(pos as LiveDraftPos))).toBe(true)
      expect(list!.map((entry) => entry.overall)).toEqual(list!.map((entry) => entry.overall).sort((a, b) => a - b))
      const perOverall = new Map<number, number>()
      for (const entry of list!) perOverall.set(entry.overall, (perOverall.get(entry.overall) ?? 0) + 1)
      expect(Math.max(...perOverall.values())).toBeLessThanOrEqual(LIVE_DRAFT_FILLERS_PER_OVERALL)
    }

    // Seeded behaviour: 10 humans act in both phases, 3 act only in the race, 3 never act.
    let seed = 12345
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 4294967296
    }
    const draft = driver(core, heavy)
    let now = initAt
    for (; !draft.state.done && now < initAt + T.draftTimeoutMs; now += 250) {
      draft.state = JSON.parse(JSON.stringify(draft.state))
      draft.tick(now)
      for (let k = 0; k < 13; k++) {
        const view = draft.view(`u${k}`, now)
        const me = view.me!
        if (!me.eligible.length || !view.squad) continue
        const best = me.eligible
          .map((i) => view.squad!.players.find((player) => player.i === i)!)
          .sort((a, b) => b.overall - a.overall)
        if (view.phase === 'choose' && k < 10 && me.choice === null && rnd() < 0.12) {
          expect(['chosen', 'reveal']).toContain(draft.act(`u${k}`, best[Math.floor(rnd() * Math.min(3, best.length))].i, now))
        } else if (view.phase === 'race' && !me.pick && rnd() < 0.2) {
          expect(['claimed', 'taken', 'closed']).toContain(draft.act(`u${k}`, best[Math.floor(rnd() * best.length)].i, now))
        }
      }
    }
    expectDraftInvariants(core, draft.state)
    expect(draft.state.doneAt! - initAt).toBeLessThan(T.draftTimeoutMs)
    const sources = new Set(draft.state.picks.map((pick) => pick.source))
    expect(sources.has('priority')).toBe(true)
    expect(sources.has('random')).toBe(true)
    // Every squad pick fits its slot, and every filler is below the round squad when it can be.
    for (const pick of draft.state.picks) {
      const round = draft.state.rounds[pick.round - 1]
      const dealt = heavy.deck[round.deckIndex]
      if (pick.squadIndex !== null) {
        const player = dealt.players.find((entry) => entry.i === pick.squadIndex)!
        expect(player.pos).toContain(pick.pos)
        expect(pick.squadId).toBe(dealt.id)
      } else {
        const minimum = Math.min(...dealt.players.map((entry) => entry.overall))
        const lowest = Math.min(...heavy.fillers[pick.pos]!.map((entry) => entry.overall))
        expect(pick.overall < minimum || pick.overall === lowest || lowest >= minimum).toBe(true)
      }
    }
    // The idle humans are absent at the end and still have a full XI.
    const view = liveDraftView(core, draft.state, 'u15', now)
    expect(view.order.find((entry) => entry.playerId === 'u15')!.absent).toBe(true)
    expect(liveDraftXI(core, draft.state, 'u15')).toHaveLength(11)
  }, 120_000)

  it('runs a full 16-human rules 3 draft to the end', () => {
    const pools = Object.fromEntries(LIVE_DRAFT_WEEKEND_POOL_KEYS.map((key, k) => [key, parts[k] as unknown[]]))
    const combined = combineLiveDraftPool(pools)
    const initAt = T0 - T.introMs
    const humans = Array.from({ length: 16 }, (_, k) => ({ playerId: `u${k}`, displayName: `User ${k}`, formationId: k % 3 === 0 ? '4-4-2' : '4-3-3' }))
    const { core, heavy } = buildLiveDraftStatics({ random: seededRandom(5151), nowMs: initAt, humans, pool: combined, starIds: LIVE_DRAFT_STAR_SQUAD_IDS, rules: 3 })
    expect(core.rules).toBe(3)
    // Seeded behaviour: 10 humans send 2 picks, 2 send one index (old app), 4 never act.
    // In the race, a human without a pick claims its best free player now and then.
    let seed = 24680
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 4294967296
    }
    const draft = driver(core, heavy)
    const phases = new Set<string>()
    let now = initAt
    for (; !draft.state.done && now < initAt + T.draftTimeoutMs; now += 250) {
      draft.state = JSON.parse(JSON.stringify(draft.state))
      draft.tick(now)
      for (let k = 0; k < 12; k++) {
        const view = draft.view(`u${k}`, now)
        phases.add(view.phase)
        const me = view.me!
        if (!view.squad || me.pick || !me.eligible.length || rnd() > 0.15) continue
        const best = me.eligible
          .map((i) => view.squad!.players.find((player) => player.i === i)!)
          .sort((a, b) => b.overall - a.overall)
          .map((player) => player.i)
        if (view.phase === 'choose' && me.list.length === 0) {
          const offset = Math.floor(rnd() * 3)
          const list = best.slice(offset, offset + (k < 10 ? 2 : 1))
          expect(draft.act(`u${k}`, k < 10 ? list : list[0], now)).toBe('chosen')
        } else if (view.phase === 'race') {
          expect(['claimed', 'taken', 'closed']).toContain(draft.act(`u${k}`, best[0], now))
        }
      }
    }
    expectDraftInvariants(core, draft.state)
    expect(draft.state.doneAt! - initAt).toBeLessThan(T.draftTimeoutMs)
    expect(phases.has('race') && phases.has('reveal') && phases.has('choose')).toBe(true)
    const sources = new Set(draft.state.picks.map((pick) => pick.source))
    expect(sources.has('priority') && sources.has('race') && sources.has('best')).toBe(true)
    expect(sources.has('random')).toBe(false)
    // Every list holds at most 2 entries, and a priority pick is the first free entry of its list.
    for (const round of draft.state.rounds) {
      for (const list of Object.values(round.lists ?? {})) expect(list.length).toBeLessThanOrEqual(2)
    }
  }, 60_000)

  it('runs a full 16-human rules 2 draft to the end', () => {
    const pools = Object.fromEntries(LIVE_DRAFT_WEEKEND_POOL_KEYS.map((key, k) => [key, parts[k] as unknown[]]))
    const combined = combineLiveDraftPool(pools)
    const initAt = T0 - T.introMs
    const humans = Array.from({ length: 16 }, (_, k) => ({ playerId: `u${k}`, displayName: `User ${k}`, formationId: k % 3 === 0 ? '4-4-2' : '4-3-3' }))
    const { core, heavy } = buildLiveDraftStatics({
      random: seededRandom(777),
      nowMs: initAt,
      humans,
      pool: combined,
      starIds: LIVE_DRAFT_STAR_SQUAD_IDS,
      rules: 2,
    })
    expect(core.rules).toBe(2)
    expect(core.humans).toHaveLength(16)

    // Seeded behaviour: 10 humans send a full list, 2 send one index, 4 never act.
    let seed = 98765
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 4294967296
    }
    const draft = driver(core, heavy)
    const results = new Set<string>()
    const phases = new Set<string>()
    let now = initAt
    for (; !draft.state.done && now < initAt + T.draftTimeoutMs; now += 250) {
      draft.state = JSON.parse(JSON.stringify(draft.state))
      draft.tick(now)
      for (let k = 0; k < 12; k++) {
        const view = draft.view(`u${k}`, now)
        phases.add(view.phase)
        const me = view.me!
        if (view.phase !== 'choose' || !view.squad || me.pick || me.list.length > 0 || !me.eligible.length || rnd() > 0.1) continue
        const best = me.eligible
          .map((i) => view.squad!.players.find((player) => player.i === i)!)
          .sort((a, b) => b.overall - a.overall)
          .slice(0, 8)
          .map((player) => player.i)
        // Fisher-Yates with the seeded generator.
        for (let i = best.length - 1; i > 0; i--) {
          const j = Math.floor(rnd() * (i + 1))
          ;[best[i], best[j]] = [best[j], best[i]]
        }
        const list = k < 10 ? best.slice(0, LIVE_DRAFT_LIST_MAX) : best.slice(0, 1)
        results.add(draft.act(`u${k}`, list, now))
      }
    }
    expectDraftInvariants(core, draft.state)
    expect(draft.state.doneAt! - initAt).toBeLessThan(T.draftTimeoutMs)
    // Rules 2 never use the race and gap phases, and never answer claimed or taken.
    expect([...phases].every((phase) => ['intro', 'choose', 'reveal', 'done'].includes(phase))).toBe(true)
    expect(phases.has('reveal') && phases.has('choose')).toBe(true)
    expect(results.has('chosen')).toBe(true)
    expect(results.has('claimed') || results.has('taken')).toBe(false)
    const sources = new Set(draft.state.picks.map((pick) => pick.source))
    expect(sources.has('priority')).toBe(true)
    expect(sources.has('best')).toBe(true)
    // Rules 2 never draw a squad player and never use the race.
    expect(sources.has('random')).toBe(false)
    expect(sources.has('race')).toBe(false)
    // The timeline has no gap: every round opens where the reveal of the previous round ends.
    const rounds = draft.state.rounds
    rounds.forEach((round, index) => {
      expect(round.chooseSettled && round.raceSettled).toBe(true)
      expect(round.raceEndsAt).toBe(round.chooseEndsAt + LIVE_DRAFT_LIST_TIMING.revealMs)
      expect(round.chooseEndsAt).toBeLessThanOrEqual(round.startsAt + LIVE_DRAFT_LIST_TIMING.chooseMs)
      if (index > 0) expect(round.startsAt).toBe(rounds[index - 1].raceEndsAt)
    })
    expect(draft.state.doneAt).toBe(rounds[LIVE_DRAFT_ROUNDS - 1].raceEndsAt)

    // The settlement follows the lists: a priority pick is the first free entry at the turn of the
    // human, and a human with another source found every entry of its list taken before its turn.
    const table = liveDraftPriorityTable(16, 2)
    let listPicks = 0
    for (const round of rounds) {
      const taken = new Set<number>()
      const ranked = [...core.humans].sort((a, b) => table[round.round - 1][a.seat] - table[round.round - 1][b.seat])
      for (const human of ranked) {
        const pick = roundPicks(draft.state, round.round).find((entry) => entry.playerId === human.playerId)!
        const list = round.lists?.[human.playerId] ?? []
        expect(list.length).toBeLessThanOrEqual(LIVE_DRAFT_LIST_MAX)
        expect(round.choices[human.playerId]).toBe(list[0])
        if (pick.source === 'priority') {
          expect(pick.squadIndex).toBe(list.find((i) => !taken.has(i)))
          taken.add(pick.squadIndex!)
          listPicks++
        } else {
          expect(list.every((i) => taken.has(i))).toBe(true)
        }
      }
    }
    expect(listPicks).toBeGreaterThan(0)
    // The idle humans are absent at the end and still have a full XI.
    const view = liveDraftView(core, draft.state, 'u15', now)
    expect(view.order.find((entry) => entry.playerId === 'u15')!.absent).toBe(true)
    expect(liveDraftXI(core, draft.state, 'u15')).toHaveLength(11)
    expect(liveDraftXI(core, draft.state, 'u0')).toHaveLength(11)
  }, 120_000)
})

// Decision 17: a new draft takes every random choice from the builder source (the server CSPRNG)
// and stores it; nothing derives from a seed. A draft that started before the change keeps its
// core.seed and must end exactly as the old code would have ended it.
describe('live draft randomness', () => {
  const pool: LiveDraftSourceSquad[] = Array.from({ length: 40 }, (_, k) => {
    const { id, club, year, players } = fullSquad(`c${k}`, 70 + (k % 20))
    return { id, club, year, players: players.map(({ name, overall, pos }) => ({ name, overall, pos })) }
  })
  const humans = Array.from({ length: 16 }, (_, k) => ({ playerId: `h${k}`, displayName: `H${k}`, formationId: '4-3-3' }))
  const build = (random: LiveDraftRandom, rules?: LiveDraftRules) =>
    buildLiveDraftStatics({ random, nowMs: T0, humans, pool, starIds: pool.map((entry) => entry.id), rules })

  // Every pick of a draft where nobody acts, as round:player:source:squad index or filler name.
  function idlePicks(core: LiveDraftCore, heavy: LiveDraftHeavy): string[] {
    let state = initialLiveDraftState(core)
    for (let now = T0; now < T0 + T.draftTimeoutMs && !state.done; now += 1000) {
      state = advanceLiveDraft(core, state, liveDraftNeedsHeavy(core, state, now) ? heavy : null, now).state
    }
    expect(state.done).toBe(true)
    return state.picks.map((p) => `${p.round}:${p.playerId}:${p.source}:${p.squadIndex ?? p.name}`)
  }

  const fullHeavy = (): LiveDraftHeavy => ({
    deck: Array.from({ length: 14 }, (_, k) => fullSquad(`s${k}`, 78 + k)),
    fillers: fillersFor(['Weak A', 'Weak B', 'Weak C', 'Weak D']),
  })
  const raceEndsAt = T0 + T.chooseMs + T.revealMs + T.raceMs

  const tinyHeavy = (): LiveDraftHeavy => ({
    deck: [squad('tiny', [['A', 80, ['MEI']], ['B', 79, ['MEI']], ['C', 78, ['MEI']]])],
    fillers: fillersFor(['Weak A', 'Weak B', 'Weak C', 'Weak D']),
  })

  it('stores the seats, the deck, one stream seed per round and seat, and a rollback guard seed', () => {
    const { core, heavy } = build(seededRandom(1))
    // core.id marks a new core. core.seed is only the rollback guard, a fresh uint32.
    expect(typeof core.id).toBe('string')
    expect(Number.isInteger(core.seed) && core.seed! >= 0 && core.seed! <= 0xffffffff).toBe(true)
    expect(heavy.streams).toBeDefined()
    for (const tag of ['random', 'filler'] as const) {
      expect(heavy.streams![tag]).toHaveLength(LIVE_DRAFT_ROUNDS)
      for (const row of heavy.streams![tag]) {
        expect(row).toHaveLength(humans.length)
        for (const value of row) expect(Number.isInteger(value) && value >= 0 && value <= 0xffffffff).toBe(true)
      }
    }
    // Stored values survive the JSON column.
    expect(JSON.parse(JSON.stringify(heavy))).toEqual(heavy)
  })

  it('gives different seats, deck and stream seeds for different random sources', () => {
    const a = build(seededRandom(1))
    const b = build(seededRandom(2))
    expect(a.core.humans.map((human) => human.playerId)).not.toEqual(b.core.humans.map((human) => human.playerId))
    expect(a.heavy.deck.map((entry) => entry.id)).not.toEqual(b.heavy.deck.map((entry) => entry.id))
    expect(a.heavy.streams).not.toEqual(b.heavy.streams)
    expect(a.core.seed).not.toBe(b.core.seed)
    // The same source gives the same statics: the builder adds no hidden input.
    expect(build(seededRandom(1))).toEqual(a)
  })

  describe('seat shuffle', () => {
    // 4 humans, 4! = 24 orders. A fair shuffle gives each order 1/24 of the runs. Pearson's
    // chi-square over the 24 cells has 23 degrees of freedom; 70 is about its 1e-6 tail, so a fair
    // shuffle passes with a wide margin. The sources are seeded, so the result is deterministic and
    // the run count only sets the power: 2400 runs (100 per order) already put the classic biased
    // shuffles far above 70 (see the next tests), and the empty pool keeps each build cheap.
    const four = humans.slice(0, 4)
    const RUNS = 2_400
    const ORDERS = 24
    const CHI_SQUARE_LIMIT = 70

    function chiSquare(orders: Iterable<string>): { cells: number; statistic: number } {
      const counts = new Map<string, number>()
      let runs = 0
      for (const order of orders) {
        counts.set(order, (counts.get(order) ?? 0) + 1)
        runs++
      }
      const expected = runs / ORDERS
      let statistic = (ORDERS - counts.size) * expected // orders that never showed up
      for (const count of counts.values()) statistic += (count - expected) ** 2 / expected
      return { cells: counts.size, statistic }
    }

    function* seatOrders(random: LiveDraftRandom): Generator<string> {
      for (let k = 0; k < RUNS; k++) {
        const { core } = buildLiveDraftStatics({ random, nowMs: T0, humans: four, pool: [], starIds: [] })
        yield core.humans.map((human) => human.playerId).join()
      }
    }

    // A shuffle of the four ids written in the test, to prove the check catches a biased algorithm.
    function* testShuffleOrders(swapWith: (i: number, random: LiveDraftRandom) => number, random: LiveDraftRandom): Generator<string> {
      const ids = four.map((human) => human.playerId).sort()
      for (let k = 0; k < RUNS; k++) {
        const out = [...ids]
        for (let i = out.length - 1; i > 0; i--) {
          const j = swapWith(i, random)
          ;[out[i], out[j]] = [out[j], out[i]]
        }
        yield out.join()
      }
    }

    it('shuffles the seats without bias', () => {
      for (const seed of [99, 7, 2026]) {
        const { cells, statistic } = chiSquare(seatOrders(seededRandom(seed)))
        expect(cells).toBe(ORDERS)
        expect(statistic).toBeLessThan(CHI_SQUARE_LIMIT)
      }
    })

    it('catches a biased shuffle algorithm', () => {
      const fair = (i: number, random: LiveDraftRandom) => (random() >>> 0) % (i + 1)
      // Naive swap with any position: n^n paths over n! orders, some orders more likely.
      const naive = (_i: number, random: LiveDraftRandom) => (random() >>> 0) % 4
      // Sattolo by mistake (j < i): only cyclic orders, 6 of the 24.
      const offByOne = (i: number, random: LiveDraftRandom) => (random() >>> 0) % i
      for (const seed of [99, 7, 2026]) {
        expect(chiSquare(testShuffleOrders(fair, seededRandom(seed))).statistic).toBeLessThan(CHI_SQUARE_LIMIT)
        expect(chiSquare(testShuffleOrders(naive, seededRandom(seed))).statistic).toBeGreaterThan(2 * CHI_SQUARE_LIMIT)
        expect(chiSquare(testShuffleOrders(offByOne, seededRandom(seed))).statistic).toBeGreaterThan(2 * CHI_SQUARE_LIMIT)
      }
    })

    it('catches a biased random source through the real builder', () => {
      // The lowest bit stuck at 0, the classic weak LCG flaw: every draw below 2 or 4 is even.
      for (const seed of [99, 7, 2026]) {
        const uniform = seededRandom(seed)
        const stuckLowBit: LiveDraftRandom = () => (uniform() & 0xfffffffe) >>> 0
        expect(chiSquare(seatOrders(stuckLowBit)).statistic).toBeGreaterThan(2 * CHI_SQUARE_LIMIT)
      }
    })
  })

  it('draws the random and filler picks of a new draft from heavy.streams', () => {
    const core = { ...manualCore(humans433(4)), id: 'new-core' }
    const heavy = tinyHeavy()
    heavy.streams = { random: build(seededRandom(5)).heavy.streams!.random.map((row) => row.slice(0, 4)), filler: build(seededRandom(6)).heavy.streams!.filler.map((row) => row.slice(0, 4)) }
    const picks = idlePicks(core, heavy)
    expect(picks.some((pick) => pick.includes(':random:'))).toBe(true)
    expect(picks.some((pick) => pick.includes(':filler:'))).toBe(true)
    // Other stream seeds give other draws: the picks depend on heavy.streams only.
    const other = { ...heavy, streams: { random: heavy.streams.filler, filler: heavy.streams.random } }
    expect(idlePicks(core, other)).not.toEqual(picks)
    expect(idlePicks(core, heavy)).toEqual(picks)
    // A new draft never reads core.seed (the rollback guard).
    expect(idlePicks({ ...core, seed: 12345 }, heavy)).toEqual(picks)
    // A random draw of a new draft needs heavy (the stream seeds), so the server loads it for the
    // settlement. With the full deck every idle human gets a random player, no filler.
    const full = { ...fullHeavy(), streams: heavy.streams }
    const state = advanceLiveDraft(core, initialLiveDraftState(core), full, T0).state
    expect(liveDraftNeedsHeavy(core, state, raceEndsAt)).toBe(true)
    const settled = advanceLiveDraft(core, state, full, raceEndsAt).state
    expect(roundPicks(settled, 1).map((pick) => pick.source)).toEqual(['random', 'random', 'random', 'random'])
    // A new core without stream seeds stops instead of drawing from anything else.
    expect(() => advanceLiveDraft(core, state, fullHeavy(), raceEndsAt)).toThrow('live-draft-stream-missing')
  })

  it('keeps the draws of a new draft secret after a rollback to the code before heavy.streams', () => {
    // The code before the change reads core.seed for every random and filler draw and ignores
    // core.id and heavy.streams. The legacy path below is that code (see the golden test next), so
    // dropping id and streams replays a new draft under a rolled-back edge function.
    const rolledBack = (statics: { core: LiveDraftCore; heavy: LiveDraftHeavy }) => {
      const core = structuredClone(statics.core)
      delete core.id
      const heavy = structuredClone(statics.heavy)
      delete heavy.streams
      return idlePicks(core, heavy)
    }
    const a = build(seededRandom(1))
    const b = build(seededRandom(2))
    const picks = rolledBack(a)
    expect(picks.some((pick) => pick.includes(':random:'))).toBe(true)
    // The draws come from the CSPRNG guard seed: another seed gives other draws, and so does
    // another init. Before the guard the old code hashed undefined, the same for every draft.
    expect(rolledBack({ core: { ...a.core, seed: (a.core.seed! + 1) >>> 0 }, heavy: a.heavy })).not.toEqual(picks)
    expect(rolledBack({ core: { ...a.core, seed: b.core.seed }, heavy: a.heavy })).not.toEqual(picks)
    // A core with neither id nor seed stops instead of drawing from a constant.
    const broken = manualCore(humans433(4))
    delete broken.seed
    const state = advanceLiveDraft(broken, initialLiveDraftState(broken), fullHeavy(), T0).state
    expect(() => advanceLiveDraft(broken, state, fullHeavy(), raceEndsAt)).toThrow('live-draft-core-seed-missing')
  })

  it('ends a legacy draft (core.seed, no heavy.streams) exactly as the old code did', () => {
    // Golden picks computed with the code before the change (seeded stream derivation from core.seed).
    expect(idlePicks(manualCore(humans433(4), 7), fullHeavy())).toEqual([
    '1:p2:random:7,1:p3:random:19,1:p1:random:2,1:p0:random:5',
    '2:p3:random:23,2:p1:random:19,2:p0:random:24,2:p2:random:8',
    '3:p2:random:24,3:p1:random:15,3:p3:random:8,3:p0:random:13',
    '4:p0:random:9,4:p2:random:3,4:p3:random:5,4:p1:random:7',
    '5:p0:random:8,5:p3:random:9,5:p1:random:1,5:p2:random:0',
    '6:p1:random:7,6:p0:random:25,6:p3:random:2,6:p2:random:21',
    '7:p1:random:10,7:p3:random:0,7:p2:random:16,7:p0:random:4',
    '8:p0:random:18,8:p2:random:16,8:p3:random:26,8:p1:random:25',
    '9:p1:random:12,9:p2:random:11,9:p0:random:17,9:p3:random:16',
    '10:p3:random:18,10:p0:random:21,10:p1:random:17,10:p2:random:27',
    '11:p2:random:12,11:p0:random:1,11:p3:random:14,11:p1:random:23',
    ].join(',').split(','))
    expect(idlePicks(manualCore(humans433(4), 99), tinyHeavy())).toEqual([
    '1:p2:random:2,1:p3:random:1,1:p1:random:0,1:p0:filler:Weak C LE',
    '2:p3:random:2,2:p1:random:1,2:p0:random:0,2:p2:filler:Weak A LE',
    '3:p1:filler:Weak A LE,3:p3:filler:Weak A LE,3:p2:random:1,3:p0:random:2',
    '4:p0:filler:Weak D LD,4:p2:filler:Weak A LD,4:p3:filler:Weak D LD,4:p1:filler:Weak C LD',
    '5:p0:filler:Weak D PD,5:p3:filler:Weak A PD,5:p1:filler:Weak D PD,5:p2:filler:Weak A PD',
    '6:p1:filler:Weak D PE,6:p0:filler:Weak B PE,6:p3:filler:Weak B PE,6:p2:filler:Weak B PE',
    '7:p1:filler:Weak B GOL,7:p3:filler:Weak C GOL,7:p2:filler:Weak C GOL,7:p0:filler:Weak B GOL',
    '8:p0:filler:Weak C VOL,8:p2:filler:Weak C VOL,8:p3:filler:Weak A VOL,8:p1:filler:Weak C VOL',
    '9:p1:filler:Weak C CA,9:p2:filler:Weak D CA,9:p0:filler:Weak C CA,9:p3:filler:Weak C CA',
    '10:p3:filler:Weak C ZAG,10:p0:filler:Weak C ZAG,10:p1:filler:Weak A ZAG,10:p2:filler:Weak A ZAG',
    '11:p2:filler:Weak D ZAG,11:p0:filler:Weak A ZAG,11:p3:filler:Weak D ZAG,11:p1:filler:Weak B ZAG',
    ].join(',').split(','))
    // A legacy random draw does not need heavy, as before.
    const core = manualCore(humans433(4), 7)
    const state = advanceLiveDraft(core, initialLiveDraftState(core), fullHeavy(), T0).state
    expect(liveDraftNeedsHeavy(core, state, raceEndsAt)).toBe(false)
    expect(roundPicks(advanceLiveDraft(core, state, null, raceEndsAt).state, 1).map((pick) => pick.source)).toEqual(['random', 'random', 'random', 'random'])
  })
})
